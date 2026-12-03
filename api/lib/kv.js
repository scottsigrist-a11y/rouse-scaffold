// Vercel KV access over the Upstash REST API (no npm dependency).
// Env vars (set in the Vercel dashboard; KV_REST_API_URL and
// KV_REST_API_TOKEN are added automatically when a KV store is linked):
//   KV_REST_API_URL, KV_REST_API_TOKEN
// Values are stored as JSON strings and parsed back on read.

function kvEnv() {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) {
    throw new Error(
      'KV is not configured: KV_REST_API_URL / KV_REST_API_TOKEN are missing. ' +
      'Create a Vercel KV store in the dashboard and link it to this project.'
    );
  }
  return { url: url.replace(/\/$/, ''), token };
}

async function kvFetch(path, { method = 'GET', body = undefined } = {}) {
  const { url, token } = kvEnv();
  const res = await fetch(`${url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`KV request failed (${res.status} ${path}): ${text.slice(0, 200)}`);
  }
  return res.json();
}

function parseStored(result) {
  if (result === null || result === undefined) return null;
  if (typeof result === 'string') {
    try {
      return JSON.parse(result);
    } catch {
      return result;
    }
  }
  return result;
}

export async function kvGet(key) {
  const data = await kvFetch(`/get/${encodeURIComponent(key)}`);
  return parseStored(data.result);
}

export async function kvSet(key, value) {
  await kvFetch(`/set/${encodeURIComponent(key)}`, {
    method: 'POST',
    body: JSON.stringify(value),
  });
  return true;
}

export async function kvDel(key) {
  await kvFetch(`/del/${encodeURIComponent(key)}`, { method: 'POST' });
  return true;
}

// --- Key layout ---------------------------------------------------------
// rouse:config          -> (not stored; config.json is the source of truth)
// rouse:projects        -> { id: project, ... }
// rouse:versions        -> { id: version, ... }
// rouse:run:<runId>     -> run object (status, progress, results)
// rouse:runs:<projectId>-> [ runId, ... ] newest first
// rouse:queue           -> [ runId, ... ] FIFO, oldest first
export const KEYS = {
  projects: 'rouse:projects',
  versions: 'rouse:versions',
  run: (runId) => `rouse:run:${runId}`,
  runsIndex: (projectId) => `rouse:runs:${projectId}`,
  queue: 'rouse:queue',
};

export function newId(prefix) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rand}`;
}

export function nowIso() {
  return new Date().toISOString();
}
