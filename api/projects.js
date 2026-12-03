// /api/projects — project CRUD.
//   GET    /api/projects            -> list (newest first), each with
//                                      lastRun (newest completed run with
//                                      results, or null) and runCounts.
//   GET    /api/projects?id=...     -> one project
//   POST   /api/projects            -> create { title, ownerName, address,
//                                      addressValidated { displayName, lat, lon },
//                                      polygon, polygonSource, parcel }
//   PATCH  /api/projects?id=...     -> edit title / ownerName / address / polygon
//   DELETE /api/projects?id=...     -> delete project and its runs
// Size rule (config.json): a project may not exceed maxAcres (1000). The
// cap is a product/testing decision, not a compute limit — see docs/capacity.md.
// The UI enforces the cap while drawing; the API enforces it again here.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { polygonAcres } from './lib/geo.js';
import {
  getProjects, getProject, saveProject, deleteProject, newId, nowIso, listRuns,
} from './lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function loadConfig() {
  const raw = await readFile(path.join(__dirname, '..', 'config.json'), 'utf8');
  return JSON.parse(raw);
}

function send(res, status, body) {
  res.status(status).json(body);
}

export default async function handler(req, res) {
  try {
    const config = await loadConfig();
    const { id } = req.query || {};

    if (req.method === 'GET') {
      if (id) {
        const project = await getProject(id);
        if (!project) return send(res, 404, { error: 'Project not found.' });
        return send(res, 200, { project });
      }
      const projects = await getProjects();
      const list = Object.values(projects).sort(
        (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)
      );
      // Attach each project's last successful run and run counts so the
      // project cards can show high-level results without extra fetches.
      const enriched = [];
      for (const p of list) {
        const runs = await listRuns(p.id);
        const completed = runs.filter((r) => r.status === 'completed' && r.results);
        const last = completed[0] || null;
        enriched.push({
          ...p,
          lastRun: last
            ? {
                id: last.id,
                versionLabel: last.versionLabel,
                finishedAt: last.finishedAt,
                elapsedSec: last.elapsedSec,
                survivorsTotal: last.results.survivorsTotal,
                anomalies: (last.results.anomalies || []).length,
              }
            : null,
          runCounts: {
            total: runs.length,
            completed: completed.length,
            failed: runs.filter((r) => r.status === 'failed').length,
            active: runs.filter((r) => r.status === 'queued' || r.status === 'running').length,
          },
        });
      }
      return send(res, 200, { projects: enriched });
    }

    if (req.method === 'POST') {
      const b = req.body || {};
      const title = (b.title || '').trim();
      const ownerName = (b.ownerName || '').trim();
      const address = (b.address || '').trim();
      if (!title) return send(res, 400, { error: 'A project title is required.' });
      if (!ownerName) return send(res, 400, { error: 'An owner name is required.' });
      if (!address) return send(res, 400, { error: 'A land address is required.' });
      if (!b.addressValidated || !Number.isFinite(b.addressValidated.lat)) {
        return send(res, 400, {
          error: 'The address must be validated first (use "Validate address" — unresolvable addresses are not accepted).',
        });
      }
      if (!b.polygon || b.polygon.type !== 'Polygon' || !b.polygon.coordinates?.[0]?.length) {
        return send(res, 400, {
          error: 'A property boundary is required — select the parcel on the map or draw a rectangle.',
        });
      }
      const acres = polygonAcres(b.polygon.coordinates[0]);
      if (acres > config.maxAcres) {
        return send(res, 400, {
          error:
            `That boundary is ${Math.round(acres)} acres — projects are currently limited to ` +
            `${config.maxAcres} acres. Select a smaller area inside the property.`,
          acres: Math.round(acres),
          maxAcres: config.maxAcres,
        });
      }
      const project = {
        id: newId('proj'),
        title,
        ownerName,
        address,
        addressValidated: {
          displayName: b.addressValidated.displayName || address,
          lat: b.addressValidated.lat,
          lon: b.addressValidated.lon,
          validatedAt: nowIso(),
        },
        polygon: b.polygon,
        polygonSource: b.polygonSource || 'manual',
        parcel: b.parcel || null,
        areaAcres: Math.round(acres * 10) / 10,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      await saveProject(project);
      return send(res, 201, { project });
    }

    if (req.method === 'PATCH') {
      if (!id) return send(res, 400, { error: 'Project id is required.' });
      const project = await getProject(id);
      if (!project) return send(res, 404, { error: 'Project not found.' });
      const b = req.body || {};
      if (typeof b.title === 'string' && b.title.trim()) project.title = b.title.trim();
      if (typeof b.ownerName === 'string' && b.ownerName.trim()) project.ownerName = b.ownerName.trim();
      if (typeof b.address === 'string' && b.address.trim()) project.address = b.address.trim();
      if (b.polygon) {
        const acres = polygonAcres(b.polygon.coordinates[0]);
        if (acres > config.maxAcres) {
          return send(res, 400, {
            error: `That boundary is ${Math.round(acres)} acres — the current limit is ${config.maxAcres} acres.`,
          });
        }
        project.polygon = b.polygon;
        project.polygonSource = b.polygonSource || project.polygonSource;
        project.parcel = b.parcel !== undefined ? b.parcel : project.parcel;
        project.areaAcres = Math.round(acres * 10) / 10;
      }
      project.updatedAt = nowIso();
      await saveProject(project);
      return send(res, 200, { project });
    }

    if (req.method === 'DELETE') {
      if (!id) return send(res, 400, { error: 'Project id is required.' });
      const project = await getProject(id);
      if (!project) return send(res, 404, { error: 'Project not found.' });
      await deleteProject(id);
      return send(res, 200, { deleted: id });
    }

    return send(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    return send(res, 500, { error: err.message });
  }
}
