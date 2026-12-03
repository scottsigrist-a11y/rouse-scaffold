# Capacity — acres per hour/day/week, and when staging is needed

Scott's question: a project can be a piece of land up to 1,000 acres — will
we need to stage based on Kaggle usage allowances, or how many acres are
realistic per hour/day/week?

Short answer: **no staging is needed at 1,000 acres.** A 1,000-acre project is
1–4 DEM tiles and a few minutes of compute on either engine. Staging
(queueing, chunking, multi-session runs) only matters above ~20 tiles
(~20,000 acres). The 1,000-acre cap is an accuracy decision, not a compute
limit.

## Measured numbers (this VM, Dec 3, 2026)

| Step | Measured |
|---|---|
| Detector, one 2×2 km tile (DEMs on disk) | **28.7 s** wall (standalone run, Luna tile) |
| Ranker feature computation (load_tile) | **15.9 s** per tile |
| Scoring ~700 survivors | ~14 s per tile (window features dominate) |
| Full pipeline per tile, DEMs cached | **24–29 s** wall (three local-mode runs: 24.1, 24.2, 24.9 s) |
| DEM fetch, one tile (~300 MB) | **not yet measured** — estimate 60–120 s at typical broadband; the poller records the real time on the first uncached run and folds it into version estimates |

Per-tile budget used for estimates: ~150 s (90 s fetch + 29 s detect +
30 s score), refined by real measurements as jobs run. The estimate shown
before a run comes from these measured runtimes, and the live ETA blends
the measured rate with the actual time the finished tiles took.

## Acres per tile

One 2×2 km tile covers 4 km² = **988 acres**. A project is tiled from its
polygon's bounding box:

| Project | Tiles | Wall time (fetch + compute) |
|---|---|---|
| 1,000 acres (current cap) | 1–4 | ~2.5–10 min |
| 500 acres, compact shape | 1 | ~2–2.5 min |
| 500 acres, long/thin shape | 2–3 | ~4–7 min |
| 5,000 acres | ~6 | ~15 min |
| 20,000 acres (a ranch) | ~20 | ~50 min |
| 234,952 acres (largest private parcel in Brewster, Lykes Bros) | ~238 | ~10 h |
| 550,417 acres (the NPS polygon — the whole park) | ~557 | ~23 h — never run as one selection |

## Throughput

| Engine | Realistic throughput |
|---|---|
| VM poller (sequential, one job at a time) | ~25 tiles/hour → **~24,000 acres/hour** → ~580,000 acres/day if run continuously |
| Kaggle CPU session (12 h cap) | ~290 tiles/session → **~285,000 acres per 12 h session** |
| Kaggle weekly quota | The 30 GPU-hours/week quota does **not** apply — this is a CPU job and uses no GPU. CPU sessions are capped at 12 h each; there is no published weekly CPU-hours quota, but sessions must be started explicitly (or scheduled with Save & Run All). |
| Kaggle disk (20 GB saved in /kaggle/working) | One DEM tile is ~300 MB, so ~60 tiles fit if cached. The runner streams one tile at a time and deletes it after scoring, so disk is not the limit. |

## Conclusion

- **Up to 1,000 acres: no staging.** A project is one short queued job.
  The user clicks Run, sees a ~2–10 minute estimate, and the results land
  in the project.
- **~20 tiles (~20,000 acres) and up: stage it.** The queue already
  handles this — jobs run one at a time in the background, with live
  progress and ETA. Nothing in the app needs to change; the runner just
  takes longer. Above ~100 tiles, split the project into sub-areas
  (the UI already supports drawing a sub-area rectangle inside a large
  parcel).
- **The binding constraint is accuracy, not compute.** The detector's
  top-20 hit rate on verified ground is 1 in 20. The 1,000-acre cap exists
  so early projects stay small while the detector is unproven. It was
  raised from 100 to 1,000 on Dec 3, 2026 — one value in `config.json`,
  no code change.
- **The real bottleneck for a new ranch is data, not compute:** whether
  1 m DEM coverage exists for that land, and the download. The poller
  reports uncovered tiles explicitly and never substitutes coarser data.
