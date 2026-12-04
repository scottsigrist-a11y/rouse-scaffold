// POST /api/geocode — validate a land address via Nominatim / OpenStreetMap.
// Body: { address: "..." }
// Returns candidate matches (display name + lat/lon) or 404 with a clear
// message when nothing resolves. The client must pick a candidate before
// a project can be created — unresolvable addresses are rejected.
// Nominatim usage policy: identify the application, max 1 request/second
// (a single user-facing lookup is well inside that).

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'Rouse/0.1 (Snooze Licensing land analysis admin)';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const address = (req.body?.address || '').trim();
  if (!address) {
    res.status(400).json({ error: 'An address is required.' });
    return;
  }
  try {
    const url =
      `${NOMINATIM_URL}?format=json&addressdetails=1&limit=5&q=` +
      encodeURIComponent(address);
    const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    if (!r.ok) {
      res.status(502).json({ error: `Address lookup failed (Nominatim ${r.status}). Try again.` });
      return;
    }
    const results = await r.json();
    if (!results || results.length === 0) {
      res.status(404).json({
        error:
          'That address did not resolve. Check the spelling, add the county or a nearby ' +
          'place name (for example "Denver, CO"), or pan the map to the property and ' +
          'use the "Use map centre" button instead.',
      });
      return;
    }
    res.status(200).json({
      candidates: results.map((c) => ({
        displayName: c.display_name,
        lat: parseFloat(c.lat),
        lon: parseFloat(c.lon),
        type: c.addresstype || c.type,
        importance: c.importance,
      })),
    });
  } catch (err) {
    res.status(502).json({ error: `Address lookup failed: ${err.message}` });
  }
}
