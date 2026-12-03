// Shared geography helpers (server side). The Python poller mirrors this
// math in poller/pipeline.py — keep the two in agreement:
//   1 deg latitude ~= 111,000 m; 1 deg longitude ~= 111,000 * cos(lat) m.
//   Tile = 2,000 x 2,000 m, centred on (lat, lon).

export const METERS_PER_DEG_LAT = 111000;
export const ACRES_PER_SQ_M = 1 / 4046.8564224;

export function haversineM(lat1, lon1, lat2, lon2) {
  const r = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dphi = ((lat2 - lat1) * Math.PI) / 180;
  const dlmb = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dphi / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dlmb / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

// Bearing from (lat1, lon1) to (lat2, lon2): { degrees, compass }.
export function bearing(lat1, lon1, lat2, lon2) {
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(dl) * Math.cos(p2);
  const x =
    Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const points = [
    'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
  ];
  return { degrees: Math.round(deg), compass: points[Math.round(deg / 22.5) % 16] };
}

// Approximate planar area of a lon/lat polygon ring in acres
// (equirectangular projection about the ring centroid — fine for the
// size-cap check at these scales; GIS_AREA from the parcel record is
// authoritative when a parcel is selected).
export function polygonAcres(ring) {
  if (!ring || ring.length < 4) return 0;
  const lat0 = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const kx = METERS_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);
  const ky = METERS_PER_DEG_LAT;
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = [ring[i][0] * kx, ring[i][1] * ky];
    const [x2, y2] = [ring[i + 1][0] * kx, ring[i + 1][1] * ky];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a / 2) * ACRES_PER_SQ_M;
}

export function bboxOfPolygon(polygon) {
  const ring = polygon.coordinates[0];
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const [lon, lat] of ring) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  return { minLat, maxLat, minLon, maxLon };
}

// 2 km x 2 km tile centres covering a polygon's bounding box.
// Centres are placed on a regular grid anchored at the bbox centre so a
// small project (<= ~988 acres) normally needs exactly one tile.
export function tileGridForPolygon(polygon, tileSizeM = 2000) {
  const { minLat, maxLat, minLon, maxLon } = bboxOfPolygon(polygon);
  const latC = (minLat + maxLat) / 2;
  const lonC = (minLon + maxLon) / 2;
  const dlat = tileSizeM / METERS_PER_DEG_LAT;
  const dlon = tileSizeM / (METERS_PER_DEG_LAT * Math.cos((latC * Math.PI) / 180));
  // Number of tiles each way: span / tile, rounded up, at least 1.
  const nLat = Math.max(1, Math.ceil((maxLat - minLat) / dlat));
  const nLon = Math.max(1, Math.ceil((maxLon - minLon) / dlon));
  // Anchor the grid on the bbox centre so the first tile is centred.
  const lat0 = latC - ((nLat - 1) / 2) * dlat;
  const lon0 = lonC - ((nLon - 1) / 2) * dlon;
  const tiles = [];
  for (let i = 0; i < nLat; i++) {
    for (let j = 0; j < nLon; j++) {
      tiles.push({
        lat: +(lat0 + i * dlat).toFixed(6),
        lon: +(lon0 + j * dlon).toFixed(6),
        status: 'pending',
        seconds: null,
      });
    }
  }
  return tiles;
}

// Esri World Imagery export URL for a satellite photo centred on a point.
// widthM = the ground width of the image (e.g. 100, 300, 1000).
// No key required. Used for anomaly thumbnails in the app and, via
// /api/image, for embedding in the PDF report.
export function esriExportUrl(lat, lon, widthM, size = 400) {
  const dlat = widthM / 2 / METERS_PER_DEG_LAT;
  const dlon = widthM / 2 / (METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
  const bbox = [lon - dlon, lat - dlat, lon + dlon, lat + dlat]
    .map((v) => v.toFixed(6))
    .join(',');
  return (
    'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export' +
    `?bbox=${bbox}&bboxSR=4326&size=${size},${size}&format=jpg&f=image`
  );
}

export function rectanglePolygon(minLat, minLon, maxLat, maxLon) {
  return {
    type: 'Polygon',
    coordinates: [[
      [minLon, minLat],
      [maxLon, minLat],
      [maxLon, maxLat],
      [minLon, maxLat],
      [minLon, minLat],
    ]],
  };
}
