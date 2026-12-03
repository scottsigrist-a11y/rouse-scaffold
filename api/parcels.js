// GET /api/parcels?lat=&lon= — parcel lookup for a map tap.
// Tries the TxGIO StratMap ArcGIS REST service (free, public domain).
// KNOWN LIMITATION (verified Dec 3, 2026): the StratMap REST service
// answers its own ?f=json metadata fine, but its query endpoint returns
// "Requested operation is not supported by this service" for point
// queries — the same failure the Nov 22 research found. The service is
// a map viewer, not a query API. So this endpoint is best-effort only:
// when it returns nothing, the UI falls back to drawing the boundary
// manually, and the VM poller resolves the parcel authoritatively from
// the local Brewster shapefile (poller/parcel_lookup.py) when the job
// runs. Dedupe is by PROP_ID (multi-owner records overlap).
//
// Response when found:
//   { found: true, parcel: { propId, owner, gisAcres, situsAddress,
//     geometry: { type: 'Polygon', coordinates: [...] } } }
// Response when not found:
//   { found: false, reason: '...' }

const SERVICE =
  'https://feature.geographic.texas.gov/arcgis/rest/services/Parcels/stratmap_land_parcels_48_most_recent/MapServer/0/query';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const lat = parseFloat(req.query.lat);
  const lon = parseFloat(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    res.status(400).json({ error: 'lat and lon are required.' });
    return;
  }
  try {
    const params = new URLSearchParams({
      geometry: `${lon},${lat}`,
      geometryType: 'esriGeometryPoint',
      spatialRel: 'esriSpatialRelIntersects',
      inSR: '4326',
      outFields: 'PROP_ID,OWNER_NAME,GIS_AREA,SITUS_ADDR,SITUS_CITY',
      returnGeometry: 'true',
      f: 'geojson',
    });
    const r = await fetch(`${SERVICE}?${params.toString()}`);
    if (!r.ok) {
      return res.status(200).json({
        found: false,
        reason:
          'The parcel service did not answer. Draw the property boundary on the map ' +
          'instead — the runner will resolve the parcel from the county file when the job runs.',
      });
    }
    const data = await r.json();
    if (data.error || !data.features || data.features.length === 0) {
      return res.status(200).json({
        found: false,
        reason:
          'No parcel record at that point (roads and rights-of-way are not parceled, ' +
          'and the county service is unreliable for point queries). Draw the property ' +
          'boundary on the map instead.',
      });
    }
    // Dedupe by PROP_ID: co-owners are recorded as separate overlapping
    // polygons of the same parcel. Keep the record with the largest area.
    const byProp = new Map();
    for (const f of data.features) {
      const p = f.properties || {};
      const propId = String(p.PROP_ID ?? '');
      const acres = parseFloat(p.GIS_AREA) || 0;
      if (!byProp.has(propId) || acres > byProp.get(propId).acres) {
        byProp.set(propId, { feature: f, acres, props: p });
      }
    }
    const best = [...byProp.values()].sort((a, b) => b.acres - a.acres)[0];
    const { feature, props } = best;
    res.status(200).json({
      found: true,
      parcel: {
        propId: String(props.PROP_ID ?? ''),
        owner: props.OWNER_NAME || '',
        gisAcres: parseFloat(props.GIS_AREA) || null,
        situsAddress: [props.SITUS_ADDR, props.SITUS_CITY].filter(Boolean).join(', '),
        geometry: feature.geometry,
      },
      matches: byProp.size,
    });
  } catch (err) {
    res.status(200).json({
      found: false,
      reason: `Parcel lookup failed (${err.message}). Draw the boundary on the map instead.`,
    });
  }
}
