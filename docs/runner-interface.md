# Runner interface — the seam between the web app and the compute engine

The web app never runs analysis itself. It writes jobs to a queue in
Vercel KV, and a runner claims them, does the work, and writes results
back. The live runner is the VM poller (`poller/poller.py`). The planned
Kaggle runner implements the same contract — this document is the spec
for it.

## Endpoints (all under /api/jobs)

Auth: every POST must send header `x-rouse-poller-token` matching the
`ROUSE_POLLER_TOKEN` env var on the Vercel project. GET queue depth is
public (counts only, no locations).

### POST { action: 'claim' }

Pops the oldest queued run, marks it `running`, returns the job:

```json
{
  "job": {
    "runId": "run_...",
    "projectId": "proj_...",
    "versionId": "v4-ranker",
    "versionLabel": "v4-ranker",
    "tiles": [{ "lat": 29.2155, "lon": -103.5349, "status": "pending", "seconds": null }],
    "project": {
      "id": "proj_...",
      "title": "...",
      "ownerName": "...",
      "address": "...",
      "centre": { "lat": 29.2155, "lon": -103.5349 },
      "polygon": { "type": "Polygon", "coordinates": [...] },
      "parcel": { "propId": "...", "owner": "...", "gisAcres": 550269.3 },
      "verifiedStructures": []
    }
  }
}
```

`job` is `null` when the queue is empty. Tiles are 2×2 km centres
covering the project polygon's bounding box. The project snapshot is
embedded so the runner needs no second fetch.

### POST { action: 'progress', runId, tilesDone, tileSeconds?, message? }

Updates progress. `tileSeconds` is the wall time the just-finished tile
took — the API folds it into the version's measured runtimes, so future
estimates get more accurate. The live ETA is recomputed from the
version's measured per-tile time blended with the actual rate.

### POST { action: 'complete', runId, results }

Stores the results and marks the run `completed`. `results` shape:

```json
{
  "survivorsTotal": 722,
  "tilesRun": 1,
  "tilesFailed": [],
  "detector": "v3",
  "ranker": "v4-ranker",
  "versionLabel": "v4-ranker",
  "tileSeconds": [24.1],
  "anomalies": [
    {
      "rank": 1, "lat": 29.221997, "lon": -103.541493,
      "score": 22.55, "probability": 0.0217,
      "reason": "shallow depression, 0.9 m mean relief",
      "pixelCount": 11, "bboxM": "4 x 3 m",
      "fillRatio": 0.37, "meanReliefM": -0.93, "meanSvf": 0.872,
      "versionLabel": "v4-ranker",
      "why": "A compact 11 m² shallow depression ...",
      "howToFind": "965 m NW (318°) from the project centre ...",
      "howToFindDetail": "From the project centre, walk NW ... Coordinates: ...",
      "images": {
        "close": "https://services.arcgisonline.com/.../export?bbox=...200 m...",
        "medium": "https://services.arcgisonline.com/.../export?bbox=...300 m...",
        "wide": "https://services.arcgisonline.com/.../export?bbox=...1000 m..."
      }
    }
  ]
}
```

`anomalies` is the prioritised top 20. `probability` is null for versions
without a ranker (v3-detector ranks by its own score).

### POST { action: 'fail', runId, error }

Marks the run `failed` with the error message.

## Version dispatch

The job carries `versionId`. The runner maps it to code:

- `v3-detector` → detector only, ranked by the detector's v3 score.
- `v4-ranker` → detector + the saved v4 logistic model (`model-v4.json`).
- `v5`, `v6`, … → run as `v4-ranker` until a dedicated implementation is
  registered in `poller/pipeline.py` (`register_version()`). A new
  version is a code change + a model artifact + a version record — the
  dropdown entry alone does not change the analysis, and the UI says so.

## Swapping in the Kaggle runner

The Kaggle runner is a private notebook in the private dataset that:

1. Polls `POST /api/jobs { action: 'claim' }` with the runner token.
   Kaggle cannot receive webhooks, so the notebook runs on a schedule
   (Save & Run All, daily) or is started manually — it claims whatever
   is queued, runs it, and exits. The VM poller is the continuous
   alternative; both speak the same four actions.
2. Downloads the 1 m DEMs for each tile at runtime from the public USGS
   S3 bucket (the dataset holds only the small private files: ground
   truth, model artifact, ranker code).
3. Runs the same detector + ranker code (kept in the private dataset),
   posts progress after each tile, and posts `complete` with the results
   object above.
4. Deletes DEMs after scoring (20 GB saved-disk limit).

Blocked on: the 7-file upload to the private Kaggle dataset
"Big-bend-hot-springs-1m" (Scott's step — two routes offered, no pick
yet). Do not build the Kaggle path until the dataset is populated.
