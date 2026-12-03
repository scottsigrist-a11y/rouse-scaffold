// GET /api/config — serves the single source of truth for the project
// name, size caps, and map settings. The name lives ONLY in config.json.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  try {
    const raw = await readFile(path.join(__dirname, '..', 'config.json'), 'utf8');
    res.setHeader('Cache-Control', 'no-cache');
    res.status(200).json(JSON.parse(raw));
  } catch (err) {
    res.status(500).json({ error: `Could not read config: ${err.message}` });
  }
}
