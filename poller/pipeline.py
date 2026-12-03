"""Run one Rouse analysis job: tile -> DEM -> detect -> rank -> results.

The runner interface is defined by the job payload (see docs/runner-interface.md):
the job carries the project snapshot, the detector version, and the tile
grid. This module implements the VM runner; the planned Kaggle runner
implements the same contract.

Detector: the v3 pipeline in ~/workspace/big-bend-poc/poc-v4-west.py.
It is copied into the job workdir at run time so its outputs (flags,
survivors, HTML) never land in the PoC directory — the source of truth
stays in big-bend-poc. The detector needs a ground-truth file; a project
with no verified structures gets a single placeholder structure at the
tile centre (the detector's signal diagnostic indexes the grid without
a bounds check, so the placeholder must sit inside the grid), and the
pipeline then nulls distance/nearest/hit on every survivor (they are
meaningless without ground truth).

Versions:
  v3-detector — detector only, ranked by the detector's own v3 score.
  v4-ranker   — detector + the saved v4 logistic model (model-v4.json).
  Anything else is rejected: the poller only runs versions it has code
  and a model artifact for. A new version (v5, ...) runs as v4-ranker
  until its own code/model is registered — see register_version().

Measured runtimes on this VM (Dec 3, 2026): detector ~29 s/tile,
ranker feature/scoring ~30 s/tile. DEM fetch is network-bound (~300 MB
per tile) and is measured per job; the poller reports real per-tile
seconds back to the API, which folds them into the version's estimates.
"""
import json
import math
import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
POC_DIR = os.path.expanduser("~/workspace/big-bend-poc")
VENV_PY = os.path.expanduser("~/workspace/beamng-poc/venv/bin/python")
MODEL_PATH = os.path.join(HERE, "model-v4.json")

sys.path.insert(0, POC_DIR)
sys.path.insert(0, HERE)
import dem as dem_mod  # noqa: E402
import score as score_mod  # noqa: E402

METERS_PER_DEG_LAT = 111000.0
TILE_SIZE_M = 2000.0


def tile_grid_for_polygon(polygon, tile_size_m=TILE_SIZE_M):
    ring = polygon["coordinates"][0]
    min_lat = min(p[1] for p in ring)
    max_lat = max(p[1] for p in ring)
    min_lon = min(p[0] for p in ring)
    max_lon = max(p[0] for p in ring)
    lat_c = (min_lat + max_lat) / 2
    lon_c = (min_lon + max_lon) / 2
    dlat = tile_size_m / METERS_PER_DEG_LAT
    dlon = tile_size_m / (METERS_PER_DEG_LAT * math.cos(math.radians(lat_c)))
    n_lat = max(1, math.ceil((max_lat - min_lat) / dlat))
    n_lon = max(1, math.ceil((max_lon - min_lon) / dlon))
    lat0 = lat_c - ((n_lat - 1) / 2) * dlat
    lon0 = lon_c - ((n_lon - 1) / 2) * dlon
    return [{"lat": round(lat0 + i * dlat, 6), "lon": round(lon0 + j * dlon, 6)}
            for i in range(n_lat) for j in range(n_lon)]


def haversine_m(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlmb = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def bearing(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    deg = (math.degrees(math.atan2(y, x)) + 360) % 360
    points = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
              "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
    return {"degrees": round(deg), "compass": points[round(deg / 22.5) % 16]}


def esri_export_url(lat, lon, width_m, size=400):
    dlat = width_m / 2 / METERS_PER_DEG_LAT
    dlon = width_m / 2 / (METERS_PER_DEG_LAT * math.cos(math.radians(lat)))
    bbox = ",".join(f"{v:.6f}" for v in
                    [lon - dlon, lat - dlat, lon + dlon, lat + dlat])
    return ("https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export"
            f"?bbox={bbox}&bboxSR=4326&size={size},{size}&format=jpg&f=image")


def register_version(version_id):
    """Map a version id to its runner. v5+ run as v4-ranker until their own
    code/model is registered here — the version record is the place where
    a new analysis is described, and this function is where it is wired
    to code. Returns (kind, model_path) where kind is 'v3' or 'v4'."""
    if version_id == "v3-detector":
        return ("v3", None)
    if version_id == "v4-ranker":
        return ("v4", MODEL_PATH)
    if version_id.startswith("v") and version_id[1:].isdigit():
        # New versions default to the current best pipeline until a
        # dedicated implementation is registered.
        return ("v4", MODEL_PATH)
    raise ValueError(f"Unknown detector version: {version_id}")


def run_detector(tile, dem_paths, gt_path, workdir, prefix):
    """Run the v3 detector (poc-v4-west.py) on one tile. Returns the
    survivors list (dicts) or raises."""
    detector_src = os.path.join(POC_DIR, "poc-v4-west.py")
    detector_copy = os.path.join(workdir, "detector.py")
    shutil.copyfile(detector_src, detector_copy)
    dem_dir = os.path.join(workdir, "dem")
    os.makedirs(dem_dir, exist_ok=True)
    dem_files = []
    for p in dem_paths:
        name = os.path.basename(p)
        link = os.path.join(dem_dir, name)
        if not os.path.exists(link):
            try:
                os.symlink(p, link)
            except OSError:
                shutil.copyfile(p, link)
        dem_files.append(name)
    surv_out = os.path.join(workdir, f"{prefix}-survivors.json")
    cmd = [VENV_PY, detector_copy,
           "--lat", str(tile["lat"]), "--lon", str(tile["lon"]),
           "--dem-dir", dem_dir, "--dem-files", ",".join(dem_files),
           "--gt-json", gt_path, "--out-prefix", prefix,
           "--dump-survivors", "--survivors-out", surv_out]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    if proc.returncode != 0:
        raise RuntimeError(
            f"Detector failed on tile {tile}: {proc.stderr.strip()[-500:]}")
    with open(surv_out) as f:
        return json.load(f)


def build_anomalies(scored, project, version_label):
    """Top 20, with the why/how text, images, and field directions."""
    centre = project.get("centre") or {}
    clat, clon = centre.get("lat"), centre.get("lon")
    out = []
    for rank, s in enumerate(scored[:20], 1):
        prob = s.get("probability")
        score = s.get("score")
        kind = "low mound" if s["mean_relief"] > 0 else "shallow depression"
        why = (
            f"A compact {s['pixel_count']} m² {kind} ({s['mean_relief']:+.2f} m mean relief, "
            f"fill ratio {s['fill_ratio']:.2f}) standing out against the surrounding terrain "
            f"(sky-view factor {s['mean_svf']:.3f}, {s['dist_to_nodata_m']:.0f} m from the nearest "
            f"data edge). The {version_label} ranker scored it "
            f"{prob:.3f}" if prob is not None else f"The detector scored it {score:.2f}"
        ) + (". Natural mounds and shallow depressions are the detector's main false-positive "
             "mode — this needs eyes on the ground, not a conclusion from the screen.")
        if clat is not None:
            d = haversine_m(clat, clon, s["latitude"], s["longitude"])
            b = bearing(clat, clon, s["latitude"], s["longitude"])
            how = (f"{d:,.0f} m {b['compass']} ({b['degrees']}°) from the project centre "
                   f"(the validated address point).")
            detail = (
                f"From the project centre, walk {b['compass']} ({b['degrees']}°) for about "
                f"{d:,.0f} m. The feature is about {s['bbox_h']} x {s['bbox_w']} m across. "
                f"Coordinates: {s['latitude']:.5f}, {s['longitude']:.5f} — private, in-app only, "
                f"do not publish.")
        else:
            how = "Project centre unknown — use the coordinates below."
            detail = (f"Coordinates: {s['latitude']:.5f}, {s['longitude']:.5f} — private, "
                      f"in-app only, do not publish.")
        out.append({
            "rank": rank,
            "lat": s["latitude"],
            "lon": s["longitude"],
            "score": round(float(score), 2) if score is not None else None,
            "probability": prob,
            "reason": s["reason"],
            "pixelCount": s["pixel_count"],
            "bboxM": f"{s['bbox_h']} x {s['bbox_w']} m",
            "fillRatio": round(float(s["fill_ratio"]), 2),
            "meanReliefM": round(float(s["mean_relief"]), 2),
            "meanSvf": round(float(s["mean_svf"]), 3),
            "versionLabel": version_label,
            "why": why,
            "howToFind": how,
            "howToFindDetail": detail,
            "images": {
                "close": esri_export_url(s["latitude"], s["longitude"], 200),
                "medium": esri_export_url(s["latitude"], s["longitude"], 300),
                "wide": esri_export_url(s["latitude"], s["longitude"], 1000),
            },
        })
    return out


def run_job(job, workdir, progress=None, cache_dir=None):
    """Run one job end to end. progress(tiles_done, message, tile_seconds)
    is called after each tile. Returns the results object for the API."""
    project = job["project"]
    version_id = job["versionId"]
    version_label = job.get("versionLabel", version_id)
    kind, model_path = register_version(version_id)
    tiles = job["tiles"]
    cache_dir = cache_dir or os.path.join(HERE, "cache", "dem")
    os.makedirs(workdir, exist_ok=True)

    # Ground truth: the project's verified structures, if any; otherwise
    # a single placeholder structure AT THE TILE CENTRE. The detector's
    # "signal at structure" diagnostic indexes the grid without a bounds
    # check, so the placeholder must sit inside the grid — (0, 0) crashes
    # it. The placeholder is named so the log is self-explanatory, and
    # the pipeline nulls every distance/nearest/hit field it produces
    # (see the per-tile loop below) — it never reaches any output.
    verified = project.get("verifiedStructures") or []
    gt_path = os.path.join(workdir, "ground-truth.json")

    model = score_mod.load_model(model_path) if kind == "v4" else None
    all_survivors = []
    failed_tiles = []
    tile_times = []
    for i, tile in enumerate(tiles, 1):
        t0 = time.time()
        try:
            if verified:
                gt = {"verified_structures": verified}
            else:
                gt = {"verified_structures": [
                    {"name": "NO_VERIFIED_STRUCTURES (placeholder, not a real structure)",
                     "lat": tile["lat"], "lon": tile["lon"], "status": "VERIFIED"}]}
            with open(gt_path, "w") as f:
                json.dump(gt, f)
            dem_paths, err = dem_mod.resolve_dem(tile["lat"], tile["lon"], cache_dir)
            if err or not dem_paths:
                raise RuntimeError(err or "No DEM tiles resolved.")
            prefix = f"tile-{i:02d}"
            surv = run_detector(tile, dem_paths, gt_path, workdir, prefix)
            if not verified:
                for s in surv:
                    s["distance_m"] = None
                    s["nearest_structure"] = None
                    s["hit"] = False
            if kind == "v4":
                import ranker  # noqa: F401  (feature code lives in ranker.py)
                tile_grids = ranker.load_tile(
                    prefix, tile["lat"], tile["lon"],
                    os.path.join(workdir, "dem"),
                    [os.path.basename(p) for p in dem_paths])
                surv = score_mod.score_survivors(tile_grids, surv, model)
            else:
                surv = sorted(surv, key=lambda s: -s["score"])
                for s in surv:
                    s["probability"] = None
            for s in surv:
                s["_tile"] = i
            all_survivors.extend(surv)
        except Exception as e:
            failed_tiles.append({"tile": tile, "error": str(e)[:300]})
        secs = time.time() - t0
        tile_times.append(round(secs, 1))
        if progress:
            progress(i, f"Tile {i} of {len(tiles)} done "
                        f"({len(all_survivors)} candidates so far).",
                     tile_seconds=round(secs, 1))

    if not all_survivors and failed_tiles:
        raise RuntimeError(
            "All tiles failed: " + "; ".join(t["error"] for t in failed_tiles))

    # Merge across tiles: a blob straddling a tile edge is split in two,
    # so dedupe within 10 m — but ONLY across different tiles. Within one
    # tile, close blobs are distinct features and are all kept (this also
    # keeps single-tile results identical to the published baselines).
    def sort_key(s):
        return -(s.get("probability") if s.get("probability") is not None else s["score"])
    all_survivors.sort(key=sort_key)
    merged = []
    for s in all_survivors:
        dup = False
        for m in merged:
            if m.get("_tile") != s.get("_tile") and haversine_m(
                    s["latitude"], s["longitude"], m["latitude"], m["longitude"]) <= 10:
                dup = True
                break
        if not dup:
            merged.append(s)
    for s in merged:
        s.pop("_tile", None)

    anomalies = build_anomalies(merged, project, version_label)
    return {
        "survivorsTotal": len(merged),
        "tilesRun": len(tiles) - len(failed_tiles),
        "tilesFailed": failed_tiles,
        "detector": "v3",
        "ranker": version_label if kind == "v4" else None,
        "versionLabel": version_label,
        "tileSeconds": tile_times,
        "anomalies": anomalies,
    }
