# Rouse — Land Analysis Scaffold

Admin app for the Rouse land-analysis product (a real division of Snooze
Licensing — not parody, not satire; serious, professional tone throughout).
Scott creates projects (title, validated land address, owner name, property
boundary), runs the detector on them, and sees the results here — the
prioritised anomalies, satellite photos, why each is an anomaly, how to find
it on the ground, a live clickable map, and a downloadable PDF field report.

**Privacy (non-negotiable):** site locations are private under ARPA and the
Texas Antiquities Code. Nothing with a location is ever published. The app
is the private admin tool; coordinates never appear in URLs or shared links;
results live only inside a project. The GitHub repo for this code must be
**private**.

## Stack (all free, no new accounts)

- Static single-page app (`public/`) — vanilla JS + Leaflet, Esri World
  Imagery tiles (free, no key).
- Vercel serverless functions (`api/`) — Node, no npm dependencies.
- Vercel KV — the project store, version registry, and job queue.
- VM poller (`poller/`) — the live job runner. Polls the KV queue, runs the
  v4 detector/ranker code from `~/workspace/big-bend-poc/`, writes results
  back. The planned Kaggle runner implements the same interface
  (`docs/runner-interface.md`); it is not built yet.

## Detector versions

The version dropdown on every project/run is seeded with:

| Version | Status | What it is |
|---|---|---|
| `v3-detector` | active | Original v3 detector, raw scoring. Hot Springs top-20: 0/20. |
| `v4-ranker` | active, **default** | Current best. Logistic ranker, 7 positives, Luna's Jacal held out. Hot Springs top-20: 1/20 (3.4 m flag). Luna hold-out: 1/20 (44.5 m survivor, rank 20 of 722). Still 19/20 false positives — every flag is a candidate to check in person, not a confirmed site. |
| `cnn-probe-v1` | **failed** | Small CNN probe, Dec 2, 2026. FAILED its pass bar (Hot Springs top-20: 2, Luna nearest rank 101, synthetic control AUC 0.602). Selectable for comparison only — it cannot run new analyses. |

**New version:** the "New version" button creates the next entry (v5, v6,
…) when the analysis is adjusted, copies the previous default's measured
runtimes as its initial estimate, and makes it the default. Every run and
every result is tagged with its version. A new version runs the current
best pipeline until its own code/model is registered in
`poller/pipeline.py` (`register_version()`).

## Size limits

One config value caps project size: `maxAcres` in `config.json` (currently
**100 acres**; planned maximum **500 acres**). The UI offers size selection
up to the current cap and says the cap opens wider as testing accuracy
improves. The cap is an accuracy/product decision, not a compute limit —
see `docs/capacity.md`. A 500-acre project is ~2 km², 1–2 DEM tiles.

## File map

```
config.json            single source of truth: project name, caps, map tiles
public/                SPA: index.html, app.js, styles.css
api/
  lib/kv.js            Vercel KV REST helper
  lib/geo.js           tile grid, acreage, bearing, Esri image URLs
  lib/store.js         projects / versions / runs / queue + time estimates
  projects.js          project CRUD (address must be validated; cap enforced)
  geocode.js           address validation via Nominatim/OSM
  parcels.js           parcel lookup (TxGIO REST — best-effort, see below)
  versions.js          version registry + "new version" action
  runs.js              start a run (estimate shown BEFORE it starts), list runs
  jobs.js              the runner interface (claim/progress/complete/fail)
  config.js            serves config.json
  image.js             satellite-image proxy (for the PDF generator)
poller/
  poller.py            VM poller (KV loop + local-file test mode)
  pipeline.py          tile -> DEM -> detect -> rank -> results
  dem.py               1 m DEM resolution (local cache, then USGS TNM API)
  train_model.py       trains the v4 ranker once -> model-v4.json
  score.py             scores survivors with a saved model
  parcel_lookup.py     authoritative parcel lookup (local TxGIO shapefile)
  model-v4.json        the trained v4 ranker (scaler + coefficients)
  run-poller.sh        loop wrapper; rouse-poller.service (systemd unit)
docs/
  capacity.md          acres per hour/day/week; when staging is needed
  runner-interface.md  the job contract; how to swap in the Kaggle runner
```

## Parcel lookup — two paths, one honest

- **Web UI (`api/parcels.js`):** tries the TxGIO StratMap ArcGIS REST
  service. Verified Dec 3, 2026: the service answers metadata but its
  query endpoint returns "operation not supported" — it is a map viewer,
  not a query API. So the web lookup is best-effort; when it returns
  nothing the UI says so plainly and offers the draw-a-rectangle fallback.
- **Poller (`poller/parcel_lookup.py`):** authoritative lookup against
  the free Brewster County StratMap shapefile on disk (CC0, public
  domain; dedupe by PROP_ID, GIS_AREA never LEGAL_AREA). Verified Dec 3:
  Luna's Jacal → PROP_ID 22626 (NPS, 550,269 ac); Study Butte → PROP_ID
  27624 (2.9 ac, GLASSCOCK LONNIE IV); a road tap returns nothing, as
  expected. For counties beyond Brewster, download that county's
  StratMap file the same way and point the poller at it.

## Deploy (Scott's steps — the GitHub App cannot create repos)

1. **Create the repo yourself** (private): github.com/new — name it
   `rouse-scaffold` or similar. **Do not use "Rouse" in the repo name if
   you want the name to stay unbranded** — the working name lives only in
   `config.json` and can be swapped in one place later.
2. **Push these files** to the repo (web UI upload, or `git` from this VM
   — ask Mrs. Garrett and she will walk you through it).
3. **Import the repo in the Vercel dashboard** (Add New → Project →
   Import). No build step, no framework — Vercel detects the static files
   and the `api/` functions automatically.
4. **Create a Vercel KV store:** Vercel dashboard → Storage → Create →
   KV. Link it to this project — `KV_REST_API_URL` and
   `KV_REST_API_TOKEN` are added to the project's env vars automatically.
5. **Set `ROUSE_POLLER_TOKEN`** in the Vercel project env vars: a random
   secret (generate with `openssl rand -hex 24`). The poller needs the
   same value.
6. **Deploy.** Open the app URL and confirm the project list loads
   (empty state: "No projects yet").
7. **Start the poller on the VM** (Mrs. Garrett's side):
   - `cp poller/.env.example poller/.env` and fill in `ROUSE_API_URL`
     (the deployed app origin), the KV credentials, and
     `ROUSE_POLLER_TOKEN`.
   - Train the model once (already done — `poller/model-v4.json` is in
     the repo; re-run `train_model.py` only if the training set changes).
   - Run `./run-poller.sh` (loops forever), or install
     `rouse-poller.service` as a systemd user service.
8. **First project:** create one in the app, pick the parcel or draw the
   boundary, choose the version (v4-ranker is the default), click "Run
   analysis", read the estimate, confirm, and watch the results land in
   the project — not in chat.

## First-run checklist (what to confirm)

- [ ] App loads; empty project list shows.
- [ ] Address validation resolves a real ranch address.
- [ ] Parcel tap outlines the property (or the rectangle fallback works).
- [ ] A run shows its estimate before starting, then progress + live ETA.
- [ ] Results appear in the project: prioritised list, satellite photos
      at three magnifications, why/how text, clickable map, PDF download.
- [ ] The poller log shows the job claimed and completed.

## Verified (Dec 3, 2026 — this VM)

- All 12 API files + the SPA pass `node --check` (`npm run check`).
- API end-to-end test (`/tmp/rouse-test/test-api.mjs`): **30/30 pass** —
  version seeding + new-version creation, project create under/over the
  100-acre cap, unvalidated-address rejection, run preview estimate,
  failed-version run rejection, job claim auth (401 without/wrong token),
  progress + ETA, completion with results, delete.
- Poller end-to-end in local mode on the real Luna's Jacal tile:
  **the v4 run reproduces the published baseline exactly** — 722
  survivors, the 44.5 m survivor at rank 20, top-20 identical with and
  without ground truth. The no-ground-truth path works (placeholder
  structure at the tile centre; distance fields nulled; nothing leaks
  into results).
- Parcel lookup verified against the published test points (above).
- Esri export, Leaflet CDN, jsPDF CDN, Nominatim all return 200. (Note:
  the Esri export 500s on a 100 m-wide frame — the close-up is 200 m,
  verified working.)
- **UI verified by screenshot in a real browser** (Dec 3): project list,
  new-project form (title/owner/address + validate, parcel tap /
  draw-rectangle map), project detail (version dropdown, estimate, run
  history), results cards with real satellite photos at 200 m / 300 m /
  1,000 m, why/how-to-find text with private-coordinates labelling, and
  the clickable map with the gold property outline and numbered anomaly
  markers. Run flow clicked through: pre-start estimate ("~2 min 30 sec
  — 1 tile (988 acres of coverage) using v4-ranker"), queued/running
  progress with live countdown ETA. PDF button generates a real
  41 KB `application/pdf` blob. Two UI defects found and fixed in this
  pass: the 100 m close-up (Esri 500 → changed to 200 m) and a doubled
  status word in the progress line ("Queued queued" → "queued").
- Measured per-tile wall time with DEMs cached locally: **24–29 s**
  (detector + ranker scoring). See `docs/capacity.md`.

## Not verified / known limits

- **No live Vercel deployment exists yet** — Scott creates the repo and
  the Vercel project. The API was tested against an in-memory KV mock,
  not real Vercel KV. The KV REST calls follow Upstash's documented
  endpoints; the first real deploy should be smoke-tested with one
  project before any real work.
- **TxGIO REST parcel lookup does not work** (service limitation, not a
  bug in this code) — the manual-rectangle fallback and the poller's
  local lookup cover it.
- **DEM fetch for a new area is untested end-to-end** (the TNM download
  path is written but no new tile has been fetched through it yet; the
  Big Bend tiles were already on disk). The first project outside the
  cached tiles will exercise it — the poller records the real fetch time.
- **Kaggle runner is not built** — the interface is specified and the VM
  poller is the live runner. Kaggle is blocked on the 7-file dataset
  upload (Scott's step).
- **No authentication on the app itself.** The app is private by
  obscurity of its URL. Before sharing the URL with anyone, enable
  Vercel's deployment protection (password) on the project — and never
  share the URL publicly.
- The detector is the v3 pipeline; its accuracy on verified ground is
  1/20 in the top 20. The scaffold is built to accept new detector
  versions as they are developed — that is the point of the version
  dropdown.
