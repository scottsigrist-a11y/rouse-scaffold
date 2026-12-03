// Store layer over Vercel KV: projects, detector versions, runs, job queue.
// Seeded detector versions (Dec 2, 2026):
//   v3-detector  — original v3 detector, raw scoring. Hot Springs top-20 0/20.
//   v4-ranker    — v4 baseline ranker (logistic regression, 7 positives,
//                  Luna's Jacal held out). CURRENT BEST and the default.
//                  Hot Springs top-20 1/20 (3.4 m flag, rank 168 -> 7);
//                  Luna hold-out 1/20 (44.5 m survivor, rank 20 of 722).
//   cnn-probe-v1 — small CNN probe, Dec 2, 2026. FAILED its pass bar
//                  (Hot Springs top-20 2, Luna nearest rank 101, synthetic
//                  control AUC 0.602). Selectable for comparison only —
//                  it cannot run new analyses.
// Measured runtimes are per 2x2 km tile (988 acres), measured on the VM
// Dec 3, 2026: detector 29 s, ranker feature/scoring 30 s, DEM fetch
// ~90 s (estimate until the poller measures it on a real job).

import { kvGet, kvSet, kvDel, KEYS, newId, nowIso } from './kv.js';

export function seedVersions() {
  return {
    'v3-detector': {
      id: 'v3-detector',
      label: 'v3-detector',
      versionNumber: 3,
      status: 'active',
      isDefault: false,
      runnable: true,
      notes:
        'Original v3 detector with raw scoring (mean |relief| x sqrt(size)). ' +
        'Hot Springs top-20: 0 of 20 hits (nearest flag 271.8 m). Kept for comparison.',
      createdAt: '2026-11-22T00:00:00.000Z',
      measured: { detectSecPerTile: 29, scoreSecPerTile: 0, demFetchSecPerTile: 90, runs: 0, samples: 0 },
      eval: { hotSpringsTop20Hits: 0, hotSpringsNearestM: 271.8, lunaTop20Hits: null, lunaNearestRank: null },
    },
    'v4-ranker': {
      id: 'v4-ranker',
      label: 'v4-ranker',
      versionNumber: 4,
      status: 'active',
      isDefault: true,
      runnable: true,
      notes:
        'Current best. Baseline blob-feature ranker (logistic regression, 7 verified ' +
        'positives, Luna\'s Jacal held out). Hot Springs top-20: 1 of 20 (3.4 m flag, ' +
        'rank 168 -> 7). Luna hold-out: 1 of 20 (44.5 m survivor, rank 20 of 722). ' +
        'Still 19 of 20 false positives on Hot Springs — every flag is a candidate ' +
        'to check in person, not a confirmed site.',
      createdAt: '2026-11-22T00:00:00.000Z',
      measured: { detectSecPerTile: 29, scoreSecPerTile: 30, demFetchSecPerTile: 90, runs: 0, samples: 0 },
      eval: { hotSpringsTop20Hits: 1, hotSpringsNearestM: 3.4, lunaTop20Hits: 1, lunaNearestRank: 20 },
    },
    'cnn-probe-v1': {
      id: 'cnn-probe-v1',
      label: 'cnn-probe-v1',
      versionNumber: 0,
      status: 'failed',
      isDefault: false,
      runnable: false,
      notes:
        'FAILED its pass bar (Dec 2, 2026). Small CNN, 93,665 parameters. Hot Springs ' +
        'top-20: 2 hits, but Luna hold-out nearest rank 101 (top-20: 0), and the ' +
        'synthetic control failed (held-out AUC 0.602, bar > 0.80). Diagnosis: the ' +
        'relief signal is weak, not absent, and 7 structures is too little training ' +
        'data. Selectable here for comparison only — it cannot run new analyses.',
      createdAt: '2026-12-03T00:00:00.000Z',
      measured: { detectSecPerTile: null, scoreSecPerTile: null, demFetchSecPerTile: null, runs: 0, samples: 0 },
      eval: { hotSpringsTop20Hits: 2, hotSpringsNearestM: 33.1, lunaTop20Hits: 0, lunaNearestRank: 101, syntheticAuc: 0.602 },
    },
  };
}

export async function getVersions() {
  let versions = await kvGet(KEYS.versions);
  if (!versions || Object.keys(versions).length === 0) {
    versions = seedVersions();
    await kvSet(KEYS.versions, versions);
  }
  return versions;
}

export async function getVersion(id) {
  const versions = await getVersions();
  return versions[id] || null;
}

export async function saveVersions(versions) {
  await kvSet(KEYS.versions, versions);
}

export function defaultVersion(versions) {
  return Object.values(versions).find((v) => v.isDefault) || null;
}

// Create the next version entry (v5, v6, ...) when the analysis is
// adjusted. It copies the current default's measured runtimes as its
// initial time estimate, and becomes the new default.
export async function createNextVersion(notes = '') {
  const versions = await getVersions();
  const nextNumber = Math.max(0, ...Object.values(versions).map((v) => v.versionNumber || 0)) + 1;
  const prev = defaultVersion(versions);
  const id = `v${nextNumber}`;
  const created = {
    id,
    label: id,
    versionNumber: nextNumber,
    status: 'active',
    isDefault: true,
    runnable: true,
    notes:
      notes ||
      `Created from ${prev ? prev.label : 'nothing'} — adjust the analysis, then run to measure it.`,
    createdAt: nowIso(),
    measured: prev
      ? { ...prev.measured, runs: 0, samples: 0 }
      : { detectSecPerTile: 29, scoreSecPerTile: 30, demFetchSecPerTile: 90, runs: 0, samples: 0 },
    eval: null,
  };
  for (const v of Object.values(versions)) v.isDefault = false;
  versions[id] = created;
  await saveVersions(versions);
  return created;
}

// Time estimate for a run, in seconds, from the version's measured
// per-tile runtimes. DEM fetch is part of the estimate because it is
// usually the longest step.
export function estimateSeconds(version, tileCount) {
  const m = version.measured || {};
  const perTile =
    (m.demFetchSecPerTile || 0) + (m.detectSecPerTile || 0) + (m.scoreSecPerTile || 0);
  return Math.max(30, Math.round(perTile * tileCount));
}

export function formatDuration(totalSec) {
  if (totalSec === null || totalSec === undefined) return '—';
  const s = Math.round(totalSec);
  if (s < 60) return `~${s} seconds`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `~${m} min ${r} sec` : `~${m} min`;
  const h = Math.floor(m / 60);
  return `~${h} h ${m % 60} min`;
}

// --- Projects -----------------------------------------------------------
export async function getProjects() {
  return (await kvGet(KEYS.projects)) || {};
}

export async function getProject(id) {
  const projects = await getProjects();
  return projects[id] || null;
}

export async function saveProject(project) {
  const projects = await getProjects();
  projects[project.id] = project;
  await kvSet(KEYS.projects, projects);
  return project;
}

export async function deleteProject(id) {
  const projects = await getProjects();
  delete projects[id];
  await kvSet(KEYS.projects, projects);
  // Remove its runs and queue entries.
  const runIds = (await kvGet(KEYS.runsIndex(id))) || [];
  for (const runId of runIds) await kvDel(KEYS.run(runId));
  await kvDel(KEYS.runsIndex(id));
  const queue = (await kvGet(KEYS.queue)) || [];
  await kvSet(KEYS.queue, queue.filter((r) => !runIds.includes(r)));
}

// --- Runs / jobs --------------------------------------------------------
export async function getRun(runId) {
  return kvGet(KEYS.run(runId));
}

export async function saveRun(run) {
  await kvSet(KEYS.run(run.id), run);
}

export async function listRuns(projectId) {
  const ids = (await kvGet(KEYS.runsIndex(projectId))) || [];
  const runs = [];
  for (const id of ids) {
    const run = await getRun(id);
    if (run) runs.push(run);
  }
  return runs;
}

export async function listActiveRuns() {
  // Runs currently queued or running, across all projects, oldest first.
  // Each carries its project title so the queue list can name the job.
  // No locations: titles only, no coordinates or addresses.
  const projects = await getProjects();
  const out = [];
  for (const p of Object.values(projects)) {
    const runs = await listRuns(p.id);
    for (const r of runs) {
      if (r.status === 'queued' || r.status === 'running') {
        out.push({ ...r, projectTitle: p.title });
      }
    }
  }
  return out.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}

export async function createRun(project, version, tiles) {
  const run = {
    id: newId('run'),
    projectId: project.id,
    versionId: version.id,
    versionLabel: version.label,
    status: 'queued',
    tiles,
    tilesTotal: tiles.length,
    tilesDone: 0,
    estimateSec: estimateSeconds(version, tiles.length),
    createdAt: nowIso(),
    startedAt: null,
    finishedAt: null,
    elapsedSec: 0,
    etaSec: null,
    progressMessage: 'Queued — waiting for the runner.',
    results: null,
    error: null,
  };
  await saveRun(run);
  const ids = (await kvGet(KEYS.runsIndex(project.id))) || [];
  await kvSet(KEYS.runsIndex(project.id), [run.id, ...ids]);
  const queue = (await kvGet(KEYS.queue)) || [];
  await kvSet(KEYS.queue, [...queue, run.id]);
  return run;
}

// Fold a real per-tile measurement into the version's running averages.
export async function recordMeasurement(versionId, tileSeconds) {
  const versions = await getVersions();
  const v = versions[versionId];
  if (!v || !v.measured) return;
  const m = v.measured;
  const n = m.samples || 0;
  const total = (m.detectSecPerTile || 0) + (m.scoreSecPerTile || 0) + (m.demFetchSecPerTile || 0);
  const next = Math.round((total * n + tileSeconds) / (n + 1));
  // Keep the split proportional to the previous split (we only measure
  // the whole tile, not the steps, from the runner).
  const prevTotal = total || 1;
  m.detectSecPerTile = Math.round(((m.detectSecPerTile || 0) / prevTotal) * next);
  m.scoreSecPerTile = Math.round(((m.scoreSecPerTile || 0) / prevTotal) * next);
  m.demFetchSecPerTile = Math.max(0, next - m.detectSecPerTile - m.scoreSecPerTile);
  m.samples = n + 1;
  m.runs = (m.runs || 0) + 1;
  m.measuredAt = nowIso();
  await saveVersions(versions);
}

export { newId, nowIso };
