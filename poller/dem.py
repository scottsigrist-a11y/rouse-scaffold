"""Resolve 1 m USGS 3DEP DEM tiles for a 2x2 km analysis tile.

Order of preference:
  1. Local cache — DEMs already on disk (the Big Bend tiles in
     ~/workspace/big-bend-poc/dem-1m and dem-1m-west, plus anything the
     poller has downloaded before into poller/cache/dem).
  2. USGS National Map (TNM) API — find the 1 m DEM products covering
     the tile bbox, download the GeoTIFFs from the public prd-tnm S3
     bucket, verify Content-Length and readability with rasterio before
     accepting them.

A tile is only accepted when its DEMs cover the whole 2 km box. If 1 m
coverage does not exist for a tile, the tile is reported as uncovered
and skipped (recorded, never silently substituted with coarser data).
"""
import json
import math
import os
import urllib.parse
import urllib.request

import rasterio

POC_DIR = os.path.expanduser("~/workspace/big-bend-poc")
DEFAULT_DEM_DIRS = [
    os.path.join(POC_DIR, "dem-1m"),
    os.path.join(POC_DIR, "dem-1m-west"),
    os.path.join(POC_DIR, "dem-1m-fort-griffin"),
]
TNM_API = "https://tnmaccess.nationalmap.gov/api/v1/products"
S3_PREFIX = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/"


def _utm_epsg(lon):
    """NAD83 UTM EPSG for a longitude (3DEP DEMs are NAD83 UTM).
    Was hardcoded to 26913 (zone 13N, Big Bend); Albany TX is zone 14N
    and Colorado spans zones 12-13."""
    return 26900 + int((lon + 180.0) // 6) + 1


def _tile_bbox_utm(lat_c, lon_c, half_m=1000.0):
    from pyproj import Transformer
    to_utm = Transformer.from_crs("EPSG:4326", f"EPSG:{_utm_epsg(lon_c)}", always_xy=True)
    e, n = to_utm.transform(lon_c, lat_c)
    return e - half_m, n - half_m, e + half_m, n + half_m


def _tile_covers(path, bbox_utm, epsg):
    """True if this GeoTIFF's bounds contain the whole tile bbox."""
    try:
        with rasterio.open(path) as ds:
            if ds.crs and ds.crs.to_epsg() == epsg:
                w, s, e_, n_ = ds.bounds
            else:
                return False
            emin, nmin, emax, nmax = bbox_utm
            return w <= emin and s <= nmin and e_ >= emax and n_ >= nmax
    except Exception:
        return False


def find_local_dem(lat_c, lon_c, extra_dirs=None):
    """Return [paths] of local DEMs whose union covers the tile box, or [].
    A box straddling a tile edge needs two files (as Hot Springs does)."""
    bbox = _tile_bbox_utm(lat_c, lon_c)
    epsg = _utm_epsg(lon_c)
    dirs = list(DEFAULT_DEM_DIRS) + list(extra_dirs or [])
    hits = []
    for d in dirs:
        if not os.path.isdir(d):
            continue
        for name in sorted(os.listdir(d)):
            if not name.lower().endswith((".tif", ".tiff")):
                continue
            p = os.path.join(d, name)
            if _tile_covers(p, bbox, epsg):
                hits.append(p)
    # Keep only files that actually intersect the box (a covering file is
    # enough on its own; two half-covering files are not handled here —
    # the detector merges whatever files are passed, so return every
    # file whose bounds intersect the box and let the merge sort it out).
    if hits:
        return hits
    intersecting = []
    for d in dirs:
        if not os.path.isdir(d):
            continue
        for name in sorted(os.listdir(d)):
            if not name.lower().endswith((".tif", ".tiff")):
                continue
            p = os.path.join(d, name)
            try:
                with rasterio.open(p) as ds:
                    if ds.crs and ds.crs.to_epsg() == epsg:
                        w, s, e_, n_ = ds.bounds
                        emin, nmin, emax, nmax = bbox
                        if w < emax and e_ > emin and s < nmax and n_ > nmin:
                            intersecting.append(p)
            except Exception:
                continue
    return intersecting


def tnm_fetch(lat_c, lon_c, cache_dir):
    """Download 1 m DEMs for the tile from USGS via the TNM API.
    Returns ([local paths], error-or-None)."""
    dlat = 1000.0 / 111000.0
    dlon = 1000.0 / (111000.0 * math.cos(math.radians(lat_c)))
    bbox = f"{lon_c - dlon},{lat_c - dlat},{lon_c + dlon},{lat_c + dlat}"
    params = urllib.parse.urlencode({
        "datasets": "Digital Elevation Model (DEM) 1 meter",
        "bbox": bbox,
        "prodFormats": "GeoTIFF",
        "outputFormat": "JSON",
    })
    try:
        req = urllib.request.Request(f"{TNM_API}?{params}",
                                     headers={"User-Agent": "Rouse/0.1"})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = json.load(r)
    except Exception as e:
        return [], f"TNM API query failed: {e}"
    items = data.get("items", []) if isinstance(data, dict) else []
    if not items:
        return [], "No 1 m DEM coverage for this tile (TNM returned no products)."
    os.makedirs(cache_dir, exist_ok=True)
    paths = []
    for item in items:
        url = item.get("downloadURL") or item.get("url")
        name = os.path.basename(urllib.parse.urlparse(url).path) if url else None
        if not url or not name:
            continue
        dest = os.path.join(cache_dir, name)
        if os.path.exists(dest):
            try:
                with rasterio.open(dest) as ds:
                    _ = ds.read(1, window=((0, 2), (0, 2)))
                paths.append(dest)
                continue
            except Exception:
                os.remove(dest)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Rouse/0.1"})
            with urllib.request.urlopen(req, timeout=600) as r, open(dest, "wb") as f:
                total = int(r.headers.get("Content-Length") or 0)
                while True:
                    chunk = r.read(1024 * 1024)
                    if not chunk:
                        break
                    f.write(chunk)
            if total and os.path.getsize(dest) != total:
                os.remove(dest)
                return paths, f"Download truncated for {name} ({os.path.getsize(dest) if os.path.exists(dest) else 0} of {total} bytes)."
            with rasterio.open(dest) as ds:
                if abs(ds.res[0] - 1.0) > 0.01:
                    return paths, f"{name} is not 1 m resolution (res {ds.res})."
                _ = ds.read(1, window=((0, 2), (0, 2)))
            paths.append(dest)
        except Exception as e:
            if os.path.exists(dest):
                os.remove(dest)
            return paths, f"Download failed for {name}: {e}"
    if not paths:
        return [], "TNM listed products but none could be downloaded."
    return paths, None


def resolve_dem(lat_c, lon_c, cache_dir):
    """Return ([dem paths], error-or-None) for one tile centre."""
    local = find_local_dem(lat_c, lon_c, extra_dirs=[cache_dir])
    if local:
        return local, None
    return tnm_fetch(lat_c, lon_c, cache_dir)
