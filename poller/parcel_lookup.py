"""Parcel lookup from the local TxGIO StratMap shapefile.

The TxGIO REST service is NOT a reliable query API (verified Nov 22 and
Dec 3, 2026 — point queries return "operation not supported"), so the
authoritative parcel lookup runs here, against the bulk shapefile on
disk (free, public domain, CC0). Used by the poller to confirm/resolve
the parcel geometry for a job, and as a CLI for testing.

Rules (from parcels-brewster-test.md):
  1. Dedupe by PROP_ID — co-owners are recorded as separate overlapping
     polygons of the same parcel; keep the record with the largest GIS_AREA.
  2. Use GIS_AREA, never LEGAL_AREA (meaningless on NPS holdings).
  3. A tap on a road returns nothing — that is expected, not an error;
     the caller falls back to a drawn rectangle.

Usage:
    python parcel_lookup.py --lat 29.3216 --lon -103.6160 [--shp PATH]
"""
import argparse
import json
import os
import sys

POC_DIR = os.path.expanduser("~/workspace/big-bend-poc")
DEFAULT_SHP = os.path.join(
    POC_DIR, "parcels-brewster", "shp",
    "stratmap-2026-land-parcels-brewster_48043.shp")

_cache = {}


def load_index(shp_path=DEFAULT_SHP):
    if shp_path in _cache:
        return _cache[shp_path]
    import shapefile  # pyshp
    from shapely.geometry import shape
    from shapely.strtree import STRtree
    sf = shapefile.Reader(shp_path)
    fields = [f[0] for f in sf.fields[1:]]
    geoms, records = [], []
    for rec in sf.iterShapeRecords():
        try:
            g = shape(rec.shape.__geo_interface__)
        except Exception:
            continue
        if g.is_empty or g.area == 0:
            continue
        if not g.is_valid:
            g = g.buffer(0)
        geoms.append(g)
        records.append(dict(zip(fields, rec.record)))
    tree = STRtree(geoms)
    idx = {"geoms": geoms, "records": records, "tree": tree}
    _cache[shp_path] = idx
    return idx


def lookup(lat, lon, shp_path=DEFAULT_SHP):
    """Point-in-polygon. Returns the deduped parcel dict or None."""
    from shapely.geometry import Point
    idx = load_index(shp_path)
    pt = Point(lon, lat)
    hits = idx["tree"].query(pt)
    matches = []
    for i in hits:
        g = idx["geoms"][i]
        if g.contains(pt) or g.touches(pt) or g.intersects(pt):
            if g.contains(pt):
                matches.append(idx["records"][i])
    if not matches:
        return None
    # Dedupe by PROP_ID, keep largest GIS_AREA.
    best = {}
    for rec in matches:
        prop = str(rec.get("PROP_ID") or "")
        acres = float(rec.get("GIS_AREA") or 0)
        if prop not in best or acres > best[prop]["acres"]:
            best[prop] = {"record": rec, "acres": acres}
    top = sorted(best.values(), key=lambda b: -b["acres"])[0]
    rec = top["record"]
    # Geometry of the winning record (first matching geometry for it).
    geom = None
    for i in hits:
        if idx["records"][i] is rec:
            geom = idx["geoms"][i]
            break
    return {
        "propId": str(rec.get("PROP_ID") or ""),
        "owner": rec.get("OWNER_NAME") or "",
        "gisAcres": top["acres"],
        "situsAddress": " ".join(str(rec.get(k) or "") for k in
                                 ("SITUS_NUM", "SITUS_STRE", "SITUS_CITY")).strip(),
        "county": rec.get("COUNTY") or "",
        "taxYear": rec.get("TAX_YEAR") or "",
        "geometry": json.loads(json.dumps(geom.__geo_interface__)) if geom is not None else None,
        "matches": len(best),
    }


def main():
    ap = argparse.ArgumentParser(description="TxGIO parcel lookup (local shapefile)")
    ap.add_argument("--lat", type=float, required=True)
    ap.add_argument("--lon", type=float, required=True)
    ap.add_argument("--shp", default=DEFAULT_SHP)
    args = ap.parse_args()
    if not os.path.exists(args.shp):
        print(f"Shapefile not found: {args.shp}", file=sys.stderr)
        sys.exit(1)
    result = lookup(args.lat, args.lon, args.shp)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
