// /api/versions — detector version registry.
//   GET  /api/versions            -> all versions (seeded on first use)
//   GET  /api/versions?id=...     -> one version
//   POST /api/versions { action: 'new', notes? }
//        -> creates the next version (v5, v6, ...) when the analysis is
//           adjusted, and makes it the default. Copies the previous
//           default's measured runtimes as the initial time estimate.
//   PATCH /api/versions?id=... { notes?, status?, isDefault? }
//        -> edit a version. A failed version can never become the default.
import {
  getVersions, getVersion, saveVersions, createNextVersion, defaultVersion,
} from './lib/store.js';

function send(res, status, body) {
  res.status(status).json(body);
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const { id } = req.query || {};
      if (id) {
        const v = await getVersion(id);
        if (!v) return send(res, 404, { error: 'Version not found.' });
        return send(res, 200, { version: v });
      }
      const versions = await getVersions();
      const list = Object.values(versions).sort(
        (a, b) => (b.versionNumber || 0) - (a.versionNumber || 0)
      );
      return send(res, 200, { versions: list });
    }

    if (req.method === 'POST') {
      if (req.body?.action !== 'new') {
        return send(res, 400, { error: "Unknown action. Use { action: 'new' }." });
      }
      const created = await createNextVersion(req.body?.notes || '');
      return send(res, 201, { version: created });
    }

    if (req.method === 'PATCH') {
      const { id } = req.query || {};
      if (!id) return send(res, 400, { error: 'Version id is required.' });
      const versions = await getVersions();
      const v = versions[id];
      if (!v) return send(res, 404, { error: 'Version not found.' });
      const b = req.body || {};
      if (typeof b.notes === 'string') v.notes = b.notes;
      if (typeof b.status === 'string' && ['active', 'failed', 'deprecated'].includes(b.status)) {
        v.status = b.status;
        if (b.status === 'failed') v.isDefault = false;
      }
      if (b.isDefault === true) {
        if (v.status === 'failed' || v.runnable === false) {
          return send(res, 400, {
            error: 'A failed version cannot be the default. Pick an active, runnable version.',
          });
        }
        for (const other of Object.values(versions)) other.isDefault = false;
        v.isDefault = true;
      }
      await saveVersions(versions);
      return send(res, 200, { version: v });
    }

    return send(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    return send(res, 500, { error: err.message });
  }
}
