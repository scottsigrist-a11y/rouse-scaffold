"""Score survivors with a saved ranker model artifact (model-v4.json).

The model file holds a StandardScaler (mean/scale) + logistic regression
coefficients trained by poller/train_model.py from the exact v4 baseline
in ~/workspace/big-bend-poc/ranker.py. Scoring a NEW project's survivors
recomputes the same 13 features per survivor: the window block from the
tile's derivative grids (ranker.window_features) plus the blob block
from the detector's own survivor fields (ranker.blob_at_point for
structure points; the detector's blob stats for survivors).
"""
import json
import math
import os
import sys

import numpy as np

POC_DIR = os.path.expanduser("~/workspace/big-bend-poc")
sys.path.insert(0, POC_DIR)
import ranker  # noqa: E402


def load_model(path):
    with open(path) as f:
        m = json.load(f)
    return m


def score_features(model, features):
    x = np.array([(features[k] - mu) / sc
                  for k, mu, sc in zip(model["features"], model["scalerMean"], model["scalerScale"])],
                 dtype=float)
    z = float(np.dot(model["coef"], x) + model["intercept"])
    return 1.0 / (1.0 + math.exp(-z))


def score_survivors(tile, survivors, model):
    """survivors: detector survivor dicts (with latitude/longitude and the
    blob fields). Returns the same list with a 'probability' field added,
    sorted best-first. Window features are recomputed from the tile grids
    exactly as the v4 ranker does."""
    scored = []
    for s in survivors:
        r, c = ranker.grid_rc(tile, s["latitude"], s["longitude"])
        feats = ranker.window_features(tile, r, c)
        feats.update({"pixel_count": s["pixel_count"], "fill_ratio": s["fill_ratio"],
                      "mean_relief": s["mean_relief"],
                      "mean_abs_relief": s["mean_abs_relief"],
                      "mean_svf": s["mean_svf"]})
        p = score_features(model, feats)
        out = dict(s)
        out["probability"] = round(p, 4)
        scored.append(out)
    scored.sort(key=lambda e: -e["probability"])
    return scored
