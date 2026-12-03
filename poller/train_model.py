#!/usr/bin/env python3
"""Train the v4 baseline ranker once and save it as a model artifact.

Reuses the exact feature code from ~/workspace/big-bend-poc/ranker.py
(load_tile, window_features, blob_at_point, FEATURES) and the exact
training set construction from ranker.main(): 7 verified structure
positives (Luna's Jacal held out), 2,637 survivor negatives, ambiguous
within-50 m survivors excluded.

Output: poller/model-v4.json — StandardScaler mean/scale + logistic
regression coefficients + training metadata + the evaluation numbers the
model reproduces (Hot Springs top-20 1/20, Luna hold-out rank 20).
The poller (pipeline.py) loads this file to score new projects; it never
retrains. When a new detector version is trained, save it as
model-v<N>.json and point the version at it.

Run with the geospatial venv:
    ~/workspace/beamng-poc/venv/bin/python poller/train_model.py
"""
import json
import os
import sys

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

POC_DIR = os.path.expanduser("~/workspace/big-bend-poc")
sys.path.insert(0, POC_DIR)
import ranker  # noqa: E402  (the v4 ranker code — source of truth)

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_PATH = os.path.join(HERE, "model-v4.json")


def build_examples():
    tiles = {}
    for (prefix, lat_c, lon_c, dem_dir, dem_files, gt_json, site) in ranker.TILES:
        print(f"Loading tile {prefix} ...", flush=True)
        tiles[prefix] = ranker.load_tile(prefix, lat_c, lon_c, dem_dir, dem_files)

    examples = []
    for (prefix, lat_c, lon_c, dem_dir, dem_files, gt_json, site) in ranker.TILES:
        gt = json.load(open(os.path.join(POC_DIR, gt_json)))
        for s in gt["verified_structures"]:
            if s.get("status") != "VERIFIED":
                continue
            if site is not None and s["name"] != site:
                continue
            tile = tiles[prefix]
            r, c = ranker.grid_rc(tile, s["lat"], s["lon"])
            feats = ranker.window_features(tile, r, c)
            feats.update(ranker.blob_at_point(tile, r, c))
            examples.append({"kind": "structure", "tile": prefix, "name": s["name"],
                             "lat": s["lat"], "lon": s["lon"], "dist_m": 0.0,
                             "features": feats})
    for (prefix, lat_c, lon_c, dem_dir, dem_files, gt_json, site) in ranker.TILES:
        tile = tiles[prefix]
        surv = json.load(open(os.path.join(POC_DIR, f"{prefix}-survivors.json")))
        for s in surv:
            r, c = ranker.grid_rc(tile, s["latitude"], s["longitude"])
            feats = ranker.window_features(tile, r, c)
            feats.update({"pixel_count": s["pixel_count"], "fill_ratio": s["fill_ratio"],
                          "mean_relief": s["mean_relief"],
                          "mean_abs_relief": s["mean_abs_relief"],
                          "mean_svf": s["mean_svf"]})
            examples.append({"kind": "survivor", "tile": prefix,
                             "name": f"{prefix} #{s['rank']}",
                             "lat": s["latitude"], "lon": s["longitude"],
                             "dist_m": s["distance_m"], "rank": s["rank"],
                             "features": feats})
    return examples, tiles


def main():
    examples, tiles = build_examples()
    feats = ranker.FEATURES

    def x_of(rows):
        return np.array([[r["features"][k] for k in feats] for r in rows], dtype=float)

    train_pos = [e for e in examples if e["kind"] == "structure"
                 and e["name"] != "Luna's Jacal"]
    luna_pos = [e for e in examples if e["kind"] == "structure"
                and e["name"] == "Luna's Jacal"]
    ambiguous = [e for e in examples if e["kind"] == "survivor"
                 and e["dist_m"] <= ranker.HIT_RADIUS_M]
    negatives = [e for e in examples if e["kind"] == "survivor"
                 and e["dist_m"] > ranker.HIT_RADIUS_M]
    train_rows = train_pos + negatives
    X = x_of(train_rows)
    y = np.array([1 if e["kind"] == "structure" else 0 for e in train_rows])
    model = make_pipeline(
        StandardScaler(),
        LogisticRegression(class_weight="balanced", max_iter=2000))
    model.fit(X, y)
    scaler = model.named_steps["standardscaler"]
    lr = model.named_steps["logisticregression"]

    # Reproduce the published evaluation so the artifact is self-checking.
    hs_surv = [e for e in examples if e["kind"] == "survivor" and e["tile"] == "hot-springs-ext"]
    luna_surv = [e for e in examples if e["kind"] == "survivor" and e["tile"] == "luna-jacal"]
    luna_amb = [e for e in ambiguous if e["tile"] == "luna-jacal"]
    p_hs = model.predict_proba(x_of(hs_surv))[:, 1]
    order = np.argsort(-p_hs)
    top20 = [hs_surv[i] for i in order[:20]]
    hs_hits = sum(1 for e in top20 if e["dist_m"] <= ranker.HIT_RADIUS_M)
    hs_nearest = min(e["dist_m"] for e in top20)
    p_luna = model.predict_proba(x_of(luna_surv))[:, 1]
    lorder = np.argsort(-p_luna)
    luna_top20 = [luna_surv[i] for i in lorder[:20]]
    luna_hits = sum(1 for e in luna_top20 if e["dist_m"] <= ranker.HIT_RADIUS_M)
    luna_rank = None
    if luna_amb:
        luna_rank = int(np.where(lorder == luna_surv.index(luna_amb[0]))[0][0]) + 1

    artifact = {
        "version": "v4-ranker",
        "features": feats,
        "scalerMean": [float(v) for v in scaler.mean_],
        "scalerScale": [float(v) for v in scaler.scale_],
        "coef": [float(v) for v in lr.coef_[0]],
        "intercept": float(lr.intercept_[0]),
        "training": {
            "positives": len(train_pos),
            "positiveNames": [e["name"] for e in train_pos],
            "negatives": len(negatives),
            "ambiguousExcluded": len(ambiguous),
            "holdOut": "Luna's Jacal (never in training)",
        },
        "eval": {
            "hotSpringsTop20Hits": hs_hits,
            "hotSpringsNearestM": float(hs_nearest),
            "lunaTop20Hits": luna_hits,
            "lunaNearestSurvivorRank": luna_rank,
        },
        "source": "ranker.py (v4 baseline, Nov 22 2026); trained by poller/train_model.py",
    }
    with open(OUT_PATH, "w") as f:
        json.dump(artifact, f, indent=2)
    print(f"Wrote {OUT_PATH}")
    print(f"Eval reproduced: HS top-20 {hs_hits}/20 (nearest {hs_nearest:.1f} m); "
          f"Luna top-20 {luna_hits}/20 (nearest rank {luna_rank})")


if __name__ == "__main__":
    main()
