// GET /api/image?lat=&lon=&width=&size= — satellite image proxy.
// Fetches the Esri World Imagery export server-side and returns the JPEG
// bytes. The app's <img> tags can use the Esri URL directly, but the PDF
// report generator (jsPDF, in the browser) needs same-origin image bytes
// to embed them — that is what this endpoint is for. No key required;
// Esri's export service is public. Coordinates in the query are the
// anomaly being pictured — the same information the map tiles already
// reveal to the imagery provider when the map is viewed.

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const lat = parseFloat(req.query.lat);
  const lon = parseFloat(req.query.lon);
  const widthM = parseFloat(req.query.width) || 300;
  const size = Math.min(800, Math.max(100, parseInt(req.query.size || '400', 10)));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    res.status(400).json({ error: 'lat and lon are required.' });
    return;
  }
  const dlat = widthM / 2 / 111000;
  const dlon = widthM / 2 / (111000 * Math.cos((lat * Math.PI) / 180));
  const bbox = [lon - dlon, lat - dlat, lon + dlon, lat + dlat]
    .map((v) => v.toFixed(6))
    .join(',');
  const url =
    'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export' +
    `?bbox=${bbox}&bboxSR=4326&size=${size},${size}&format=jpg&f=image`;
  try {
    const r = await fetch(url);
    if (!r.ok) {
      res.status(502).json({ error: `Imagery service failed (${r.status}).` });
      return;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.status(200).send(buf);
  } catch (err) {
    res.status(502).json({ error: `Imagery fetch failed: ${err.message}` });
  }
}
