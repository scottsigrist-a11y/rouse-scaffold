// /api/runs — start an analysis and read its results.
//   POST /api/runs { projectId, versionId? }
//        -> validates the project and version, tiles the project polygon
//           into 2x2 km tiles, computes a time estimate from the version's
//           MEASURED runtimes, creates the run (status: queued) and puts
//           the job on the queue for the runner. The estimate is returned
//           BEFORE the run starts — the UI shows it and asks for confirm.
//           A failed version (cnn-probe-v1) cannot be run.
//   GET  /api/runs?projectId=... -> runs for a project, newest first
//   GET  /api/runs?id=...         -> one run, with results when complete
import { tileGridForPolygon } from './lib/geo.js';
import {
  getProject, getVersion, getVersions, defaultVersion,
  createRun, listRuns, getRun, formatDuration, estimateSeconds,
} from './lib/store.js';

function send(res, status, body) {
  res.status(status).json(body);
}

export default async function handler(req, res) {
  try {
    if (req.method === 'POST') {
      const { projectId, versionId } = req.body || {};
      if (!projectId) return send(res, 400, { error: 'projectId is required.' });
      const project = await getProject(projectId);
      if (!project) return send(res, 404, { error: 'Project not found.' });
      const versions = await getVersions();
      const version = versionId
        ? versions[versionId]
        : defaultVersion(versions);
      if (!version) return send(res, 400, { error: 'No detector version selected and no default is set.' });
      if (version.status === 'failed' || version.runnable === false) {
        return send(res, 400, {
          error:
            `${version.label} failed its pass bar and cannot run new analyses. ` +
            'Its recorded probe results are shown in the version details for comparison. ' +
            'Pick the default version or create a new version.',
        });
      }
      const tiles = tileGridForPolygon(project.polygon);
      // Preview mode: return the estimate without creating a run, so the
      // UI can show the time estimate BEFORE the run starts.
      if (req.body?.preview === true) {
        const previewEstimate = estimateSeconds(version, tiles.length);
        return send(res, 200, {
          preview: true,
          versionId: version.id,
          versionLabel: version.label,
          tiles: tiles.length,
          estimateSec: previewEstimate,
          estimate: formatDuration(previewEstimate),
        });
      }
      const run = await createRun(project, version, tiles);
      return send(res, 201, {
        run,
        estimate: formatDuration(run.estimateSec),
        estimateSec: run.estimateSec,
        tiles: tiles.length,
        acresPerTile: 988,
      });
    }

    if (req.method === 'GET') {
      const { id, projectId } = req.query || {};
      if (id) {
        const run = await getRun(id);
        if (!run) return send(res, 404, { error: 'Run not found.' });
        return send(res, 200, { run });
      }
      if (!projectId) return send(res, 400, { error: 'projectId or id is required.' });
      const runs = await listRuns(projectId);
      return send(res, 200, { runs });
    }

    return send(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    return send(res, 500, { error: err.message });
  }
}
