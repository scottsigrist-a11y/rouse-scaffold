// /api/jobs — the runner interface. This is the seam between the web app
// and the compute engine, and it is deliberately engine-agnostic: the live
// runner is the VM poller (poller/poller.py); the planned Kaggle runner
// implements the same four actions (see docs/runner-interface.md).
//
// Auth: the runner must send header `x-rouse-poller-token` matching the
// ROUSE_POLLER_TOKEN env var. Queue depth (GET) is public — it reveals
// only counts, no locations.
//
//   POST { action: 'claim' }    -> pops the oldest queued run, marks it
//                                  running, returns the full job payload.
//   POST { action: 'progress', runId, tilesDone, tileSeconds?, message? }
//        -> updates progress; ETA is recomputed from the version's
//           measured per-tile time and the tiles already finished.
//   POST { action: 'complete', runId, results }
//        -> stores results, marks completed, folds the real per-tile
//           time into the version's measured runtimes.
//   POST { action: 'fail', runId, error } -> marks the run failed.
//   GET  ?action=queue         -> { queued: n, running: [...] }
import { kvGet, kvSet, KEYS } from './lib/kv.js';
import {
  getRun, saveRun, getVersion, getProject, recordMeasurement, estimateSeconds,
  listActiveRuns,
} from './lib/store.js';

function send(res, status, body) {
  res.status(status).json(body);
}

function checkToken(req) {
  const token = process.env.ROUSE_POLLER_TOKEN;
  if (!token) {
    return { ok: false, error: 'ROUSE_POLLER_TOKEN is not set on the server.' };
  }
  const given = req.headers['x-rouse-poller-token'];
  if (!given || given !== token) {
    return { ok: false, error: 'Invalid or missing runner token.' };
  }
  return { ok: true };
}

// One queue-list entry: project title only, no coordinates or addresses
// (locations stay private — the queue list never carries them).
function queueItem(run, position) {
  return {
    runId: run.id,
    projectId: run.projectId,
    projectTitle: run.projectTitle || '',
    versionLabel: run.versionLabel,
    status: run.status,
    position,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    tilesDone: run.tilesDone,
    tilesTotal: run.tilesTotal,
    elapsedSec: run.elapsedSec,
    etaSec: run.etaSec,
    estimateSec: run.estimateSec,
  };
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      if (req.query?.action === 'queue') {
        const queue = (await kvGet(KEYS.queue)) || [];
        const active = await listActiveRuns();
        const byId = new Map(active.map((r) => [r.id, r]));
        // Running jobs first (position 0), then queued jobs in queue order.
        const items = [];
        for (const r of active.filter((x) => x.status === 'running')) {
          items.push(queueItem(r, 0));
        }
        queue.forEach((id, i) => {
          const r = byId.get(id);
          if (r && r.status === 'queued') items.push(queueItem(r, i + 1));
        });
        return send(res, 200, {
          queued: queue.length,
          running: active.filter((r) => r.status === 'running').length,
          items,
        });
      }
      return send(res, 405, { error: 'Method not allowed' });
    }

    if (req.method !== 'POST') {
      return send(res, 405, { error: 'Method not allowed' });
    }

    const auth = checkToken(req);
    if (!auth.ok) return send(res, 401, { error: auth.error });

    const { action, runId } = req.body || {};

    if (action === 'claim') {
      const queue = (await kvGet(KEYS.queue)) || [];
      if (queue.length === 0) return send(res, 200, { job: null });
      const nextId = queue[0];
      await kvSet(KEYS.queue, queue.slice(1));
      const run = await getRun(nextId);
      if (!run) return send(res, 200, { job: null });
      run.status = 'running';
      run.startedAt = new Date().toISOString();
      run.progressMessage = 'Runner picked up the job.';
      await saveRun(run);
      // The job carries the project snapshot so the runner has everything
      // it needs without a second (unauthenticated) fetch. The runner
      // token gates access to this payload.
      const project = await getProject(run.projectId);
      return send(res, 200, {
        job: {
          runId: run.id,
          projectId: run.projectId,
          versionId: run.versionId,
          versionLabel: run.versionLabel,
          tiles: run.tiles,
          project: project
            ? {
                id: project.id,
                title: project.title,
                ownerName: project.ownerName,
                address: project.address,
                centre: project.addressValidated
                  ? { lat: project.addressValidated.lat, lon: project.addressValidated.lon }
                  : null,
                polygon: project.polygon,
                parcel: project.parcel || null,
                verifiedStructures: project.verifiedStructures || [],
              }
            : null,
        },
      });
    }

    if (!runId) return send(res, 400, { error: 'runId is required.' });
    const run = await getRun(runId);
    if (!run) return send(res, 404, { error: 'Run not found.' });

    if (action === 'progress') {
      const { tilesDone, tileSeconds, message } = req.body;
      if (typeof tilesDone === 'number') run.tilesDone = tilesDone;
      if (typeof message === 'string') run.progressMessage = message;
      const started = run.startedAt ? new Date(run.startedAt).getTime() : Date.now();
      run.elapsedSec = Math.round((Date.now() - started) / 1000);
      const remaining = Math.max(0, run.tilesTotal - run.tilesDone);
      // ETA: remaining tiles x measured per-tile time for this version,
      // blended with the actual time the finished tiles took.
      const version = await getVersion(run.versionId);
      const perTile =
        (version?.measured
          ? (version.measured.demFetchSecPerTile || 0) +
            (version.measured.detectSecPerTile || 0) +
            (version.measured.scoreSecPerTile || 0)
          : 150);
      const actualPerTile =
        run.tilesDone > 0 ? run.elapsedSec / run.tilesDone : null;
      const blended = actualPerTile !== null ? (perTile + actualPerTile) / 2 : perTile;
      run.etaSec = Math.round(remaining * blended);
      if (typeof tileSeconds === 'number' && tileSeconds > 0) {
        await recordMeasurement(run.versionId, tileSeconds);
      }
      await saveRun(run);
      return send(res, 200, { run });
    }

    if (action === 'complete') {
      const { results } = req.body;
      if (!results || !Array.isArray(results.anomalies)) {
        return send(res, 400, { error: 'results.anomalies (array) is required.' });
      }
      run.status = 'completed';
      run.finishedAt = new Date().toISOString();
      run.tilesDone = run.tilesTotal;
      run.etaSec = 0;
      const started = run.startedAt ? new Date(run.startedAt).getTime() : Date.now();
      run.elapsedSec = Math.round((Date.now() - started) / 1000);
      run.results = results;
      run.progressMessage = 'Complete.';
      await saveRun(run);
      return send(res, 200, { run });
    }

    if (action === 'fail') {
      run.status = 'failed';
      run.finishedAt = new Date().toISOString();
      run.error = req.body?.error || 'Runner reported failure.';
      run.progressMessage = 'Failed.';
      await saveRun(run);
      return send(res, 200, { run });
    }

    return send(res, 400, { error: `Unknown action: ${action}` });
  } catch (err) {
    return send(res, 500, { error: err.message });
  }
}
