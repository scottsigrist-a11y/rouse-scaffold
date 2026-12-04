# Rouse water layer — delegated build spec (Option B)

## Context

Rouse is a land-analysis web app (single-page, no framework). Its project page
has a 3D terrain view (`public/terrain3d.js`, Three.js) built from an elevation
grid. This spec asks for a self-contained simulation module, `public/water-sim.js`,
that the app will load alongside it. The module does the water maths only — no
DOM, no Three.js, no PDF rendering. The app (Mrs. Garrett) owns the UI, the 3D
overlay rendering, and the PDF layout.

## Grid contract

Every function takes a grid object shaped exactly like this:

```js
grid = {
  elev: Float32Array,   // length width*height, row-major, metres above sea level
  width: Number, height: Number,
  cellSizeM: Number,    // metres per square cell (cells are square)
  minLon: Number, maxLon: Number, minLat: Number, maxLat: Number,
  min: Number, max: Number, mean: Number   // elevation stats, optional
}
```

Row 0 is the northernmost row. Cell (i, j) centre:
`lon = minLon + (i + 0.5) / width * (maxLon - minLon)`,
`lat = maxLat - (j + 0.5) / height * (maxLat - minLat)`.

The bounds are the TRUE bounds of the data — the tile extent the elevation
tiles were stitched from. They are NOT the requested bbox: the tiles extend
past the requested bbox on every side, so reporting the requested bbox as
the bounds shifts every source, flow path and overlay by hundreds of metres
from the real topography (the flat map's water did not follow the topo
contours). The grid therefore covers a little more ground than was asked
for. (Corrected Dec 4.)

All internal maths is SI: metres, cubic metres, seconds. Display conversions
(gallons, acres, cubic yards, feet) happen only in the stats output.

### Resolution and rendering (Dec 4, round 15)

- Grid: `MAX_SAMPLES = 480` in `terrain3d.js`; the stitched z15 tile grid is
  ~768 px across on a typical ~3 km project, so the integer box-average step
  is 2 and the sim grid is ~384x384, ~8 m cells (was 192x192, ~16 m).
  Node probe (synthetic valley, 3x 50000 GPM): step mean 4.6 ms at 5x and
  16.2 ms at 20x on a 480x480 grid, inside the 1 s tick budget; volume
  conservation exact (0.000%). No sim change was needed — the source cell
  drains to 0 mm every step, so there is no source-pile problem.
- Flat overlay (`depthCanvas` in `app.js`): renders at 2x grid resolution by
  bilinearly interpolating the DEPTH FIELD (cell values sit at cell centres,
  so an output pixel centre at input-cell coordinate u is sampled at
  u - 0.5). The old blocky 1-cell halo is gone; alpha ramps smoothly from 0
  at depth <= 0 to 0.35 at 1 mm, 0.75 at ~5 mm, then `min(0.95,
  0.75 + (d - 0.005) * 0.2)` for deep water. Solid royal blue (30,64,175).
  Shared by the sim and level mode — it works for any depth array over the
  grid. CORRECTIONS (Dec 4, live check + Node tests): the 2x upsampling
  ALONE did not smooth the shoreline — on the steep river bank the depth
  jumps from 0 to metres in one cell, so the visible d~1 mm contour hugged
  the dry cell centres and still read as 6-9 m stair-steps (Node: that
  contour jogs 0.50 cells row to row). Blurring the DEPTH field was tried
  and REJECTED the same day: one pass barely reduced the jog (0.50 -> 0.48
  cells) while pushing the shoreline ~2 cells outward. What shipped instead
  is a 0/1 wet MASK, bilinearly sampled alongside the depths: the mask's
  mid levels straddle the true boundary whatever the depth, so its m=0.35
  contour jogs only 0.11 cells and sits 0.23 cells out. Final alpha = depth
  ramp x smoothstep(m, 0.15, 0.55): a ~3 m soft fade centred on the true
  shoreline, and a 1-cell puddle still renders as a soft blob (mask 1 at
  its centre). Blurring the MASK was tried the same day and REJECTED:
  it barely reduced a ragged edge (Node jog 1.99 -> 1.47 cells) while
  killing 1-cell puddles (alpha 0.95 -> 0.03), so it was reverted before
  pushing. Live check Dec 4 (after the mask fix): the south end is a
  genuinely smooth curve, but the upper stretch still shows ~5 softened
  5-6 m jogs — the wet cells themselves follow the ragged 8 m bank there,
  and no rendering trick removes those without lying about where the
  water is. Scott chose the 4 m grid (Dec 4): MAX_SAMPLES 480 -> 960 in
  `terrain3d.js`, so the grid is ~768x768 / ~4 m cells on a typical ~3 km
  project. Node probe Dec 4: create 742 ms one-time, sim step 17.5 ms at
  5x / 66.5 ms at 20x, overlay 2x pass 58 ms, heap 96 MB — all well inside
  the 1 s tick. Watch in the live check: the 3D mesh is now ~590k
  vertices x2 (terrain + water), which the probe did not measure.
- 3D: no mesh change. The terrain and water meshes adopt the finer grid
  automatically (one vertex per cell), and `setWaterDepths` already
  bilinear-samples depths, so the 3D shoreline is finer with no extra
  geometry. A 2x subdivision would be ~590k+ vertices and is not done.

## Section 1 — Flow routing (THE HARD PART — probe this first)

### D8 directions

`computeFlow(grid)` returns `{ dir: Int8Array, filled: Float32Array }`.

- Neighbours in this exact order, codes 0–7:
  `0=E, 1=SE, 2=S, 3=SW, 4=W, 5=NW, 6=N, 7=NE`
  (i is the column, east is +i; j is the row, south is +j.)
- `dir[k]` is the code of the neighbour with the steepest descent from cell k
  (the lowest neighbour elevation; ties go to the first code in the order
  above). If no neighbour is strictly lower:
  - cell on the grid edge → `dir = -2` (outlet: water leaves the grid here)
  - interior cell → `dir = -1` (sink)
- `filled` is the elevation grid after depression filling (see below).
  It must be a NEW Float32Array, never a mutation of `grid.elev`.

### Depression filling — Priority-Flood

Fill every interior depression up to its pour point, so water can flow out:

- Use the Priority-Flood algorithm (Barnes et al.): seed a priority queue with
  all edge cells at their elevation, then pop the lowest cell, and for each
  unvisited neighbour set `filled = max(elev, popped elevation)` and push it.
- `filled[k] >= grid.elev[k]` for every cell. Edge cells are unchanged.
- After filling, recompute `dir` on the FILLED elevations.

### Flat resolution

After filling, filled flats have no strictly lower neighbour. Resolve them by
BFS from every cell that already has a direction (dir >= 0 or dir == -2):
repeatedly give an undirected flat neighbour the direction toward the cell
it was reached from (i.e. the flat cell's dir points at the cell that resolved
it). After this step there must be NO cell with dir == -1. Every interior cell
must have dir 0–7; only edge outlets keep -2.

### Required behaviour (the probe tests)

Slope grid, 5x5, every row `[5, 4, 3, 2, 1]` (metres):
- `filled` equals the input elevations exactly (no depressions).
- Every cell points east (`dir = 0`) except the last column, which is `-2`.

Bowl grid, 5x5 (metres):
```
5 5 5 5 5
5 4 4 4 5
5 4 1 4 5
5 4 4 4 5
5 5 5 5 5
```
- The rim of this bowl is the edge at 5 m, so the whole interior fills to 5:
  the centre cell's `filled` elevation is exactly 5, and every ring cell's
  `filled` elevation is exactly 5. (The pour point is the lowest path to the
  edge, and every path out crosses the 5 m edge.)
- After flat resolution, NO cell has `dir == -1`.
- The centre cell's direction points outward toward the ring (any of the
  eight codes is acceptable, as long as it is 0–7).

Bowl with an outlet, 5x5 (metres) — the east edge has a 4 m gap in the rim:
```
5 5 5 5 5
5 4 4 4 5
5 4 1 4 4
5 4 4 4 5
5 5 5 5 5
```
- The centre cell's `filled` elevation is exactly 4 (the pour point is the
  4 m gap), and the ring cells on the path to the gap stay at 4.
- After flat resolution, NO cell has `dir == -1`.

## Section 2 — Watershed simulation

`createSimulation(grid, opts)` returns a sim object. `opts`:
`{ infiltrationMmHr: 5, evaporationMmHr: 3 }` — planning defaults; the sim
must record the values actually used so the app can print them as assumptions.

State per cell: water volume in cubic metres (`Float32Array`, start all zero).

- `addSource(lat, lon, gpm)` → id. The source sits on the nearest cell.
  `gpm` is US gallons per minute. `removeSource(id)`, `listSources()`.
- `setTimeScale(x)` — x is one of 1, 2, 5, 10, 20. Time base: at 1x, one real
  second advances one simulated minute. (So at 20x, one real second is 20
  simulated minutes.)
- `step(dtRealSeconds)` — advance the simulation:
  1. Inject each source: volume = gpm * 3.78541 litres/gal / 1000 * simMinutes.
     Add it to the source cell.
  2. Losses, once per cell per step, on the water resident in that cell:
     subtract infiltration + evaporation for this step as a depth over the
     cell (mm/hr * simHours, capped at the water present). Losses are a rate
     per unit time, so a drop pays them once for the time it spends in the
     step — NOT once per cell it crosses. (Charging them inside the routing
     loop drains a drop completely on a multi-cell path.)
  3. Route as a kinematic wave: water moves at a finite velocity, so it
     advances a limited number of cells per step and stays visible along
     the path instead of teleporting to the outlet. Each cell passes a
     fraction f of its flowable water to its D8 downslope neighbour.
     SNAPSHOT routing: every cell's outflow is computed from its volume
     at the START of a routing pass, and all moves are applied at once.
     (Processing cells in descending FILLED-elevation order with live
     volumes lets a cell pass on water it just received in the same step,
     so the flow cascades down its whole path and out of the grid in one
     step — on sloping ground nothing ever visibly ponded or flowed.
     Corrected Dec 3.) MULTI-HOP: the wave travels
     hops = 0.1 m/s * dtSimSeconds / cellSizeM cells per step, which is
     more than one cell when the time scale is high. A single one-cell hop
     per step moves the water far slower than the wave speed, so at high
     inflow the water piles up near the source into absurd depths (80 m
     seen on Albany at 50000 GPM x3, 20x) instead of spreading and
     draining. So the routing pass is repeated: floor(hops) passes moving
     all the excess one cell each, then one pass moving the fractional
     remainder. At 1x hops < 1, so this is exactly one pass with
     f = hops — the original behaviour. (Corrected Dec 4.)
     If the neighbour is an outlet (-2), the passing fraction leaves the
     grid and is counted as outflow. Water is never created or destroyed
     except by the stated losses and outflow — the step must conserve
     volume apart from those.
  4. Depression storage: a cell can hold water up to its spill level
     before anything flows on. Its storage capacity is
     (filled - elev) * cellSizeM^2. Only the volume ABOVE that capacity is
     flowable in step 3; the rest stays ponded. Within a depression the
     lowest cell fills first, then the excess cascades outward, so the whole
     depression fills to its pour point before any water leaves it. Cells
     outside depressions have filled == elev and capacity 0. The sim
     computes capacities at creation; if the grid is edited, the caller
     must create a new simulation.
  5. A cell's water depth for rendering is `volume / (cellSizeM^2)` metres.
- `depthGrid()` → a Float32Array of water depth per cell, in metres.
- `stats()` → an object with exactly these fields (all numbers):
  `{ totalVolumeM3, totalVolumeGal, wetAreaM2, wetAreaAcres, maxDepthM,
     outflowM3, outflowGal, simMinutes, sources: [{ id, gpm, totalGal }] }`
  `wetArea` counts cells with depth > 0.001 m. `simMinutes` is total simulated
  minutes elapsed. `totalGal` per source is the gallons that source has delivered.
- `reset()` — zero all water, outflow and elapsed time, keep sources.

Required behaviour:
- On the slope grid, a source at the top (west) edge produces outflow at the
  east edge and a continuous wet path between them; depth is > 0 along it.
- On the bowl grid, a source in the centre accumulates: total volume grows,
  outflow stays 0, max depth rises.
- On a flat grid, water stays ponded at the source cell and its neighbours
  and spreads slowly; over a short run on a grid large enough that the front
  cannot reach the edge, outflow stays 0. (On a flat grid the flow directions
  point toward the nearest edge, so a long run does eventually drain.)

## Section 3 — Water level mode

`levelStats(grid, altitudeM)` → an object with exactly these fields:
`{ altitudeM, altitudeFt, floodedCells, floodedAreaM2, floodedAreaAcres,
   volumeM3, volumeGal, maxDepthM }`
- A cell is flooded when `elev < altitudeM`. Its water depth is
  `altitudeM - elev`. `volumeM3 = sum(depth) * cellSizeM^2`.
- `altitudeFt = altitudeM * 3.28084`.
- `levelMask(grid, altitudeM)` → a Uint8Array, 1 where flooded, 0 elsewhere.

Required behaviour: on a known grid the volume must equal
`sum(altitudeM - elev over flooded cells) * cellSizeM^2` exactly (to floating
point tolerance). This is pure arithmetic — no routing, no losses.

## Section 4 — Land modification

The app keeps a copy of the original elevations. The module works on the live
grid in place.

- `applyBrush(grid, lat, lon, radiusM, deltaM)` — raise (deltaM > 0) or lower
  (deltaM < 0) the ground in a circle of radius `radiusM` around the point.
  Falloff is a cosine taper: full `deltaM` at the centre, 0 at the radius
  edge, smooth in between. Returns `{ cutM3, fillM3 }` for this stroke only:
  `fillM3` is the volume added (deltaM > 0 part), `cutM3` the volume removed.
  Volumes are `sum(|delta applied|) * cellSizeM^2` over affected cells.
  Both applyBrush and applyWall record the reshaping in `grid.raised`
  (a Float32Array, created lazily, metres per cell, accumulated across
  strokes) so the UI can highlight reshaped ground.
- `applyWall(grid, lat1, lon1, lat2, lon2, widthM, heightM)` — raise a
  straight wall (a strip) along the segment. The strip is widthM wide
  (centred on the segment) and heightM tall at its centreline, tapering
  to zero at the strip edges with the same cosine falloff. The strip is
  at least one grid cell wide (effective width = max(widthM, cellSizeM))
  so it is continuous on a coarse grid. Returns `{ fillM3, lengthM,
  areaM2, effWidthM, cells }`: lengthM is the segment length in metres,
  areaM2 = lengthM * effWidthM (the wall's actual footprint). A
  zero-length segment raises a single circular patch of radius widthM/2.
- `setSourceGpm(id, gpm)` (a method on the simulation) — update an
  existing source's flow rate in place, keeping its delivered total, so
  a per-source multiplier slider does not need a fresh simulation.
  Returns true if the id was found, false if not.
- `terrainDelta(originalElev, grid)` → `{ cutM3, cutYd3, fillM3, fillYd3,
  netM3 }` comparing the live grid with the original elevations.
  `1 m³ = 1.30795 yd³`.
- After any brush stroke the caller re-runs `computeFlow` on the grid; the
  module does not cache routing between calls.

Required behaviour: on a flat 10x10 grid (cellSizeM 10), a brush of radius
10 m and delta +0.5 m at the centre cell changes only cells whose centres are
within 10 m, and `fillM3` equals the tapered sum (compute it from the taper,
do not guess). A second stroke of -0.5 m at the same place returns
`terrainDelta` to ~0 (within 1%).

## Section 5 — Projections and report data

`buildReport(grid, originalElev, simOrNull, levelAltitudeMOrNull, opts)` →
a plain JSON-able object with these sections (omit a section when it does not
apply, e.g. no watershed section when there are no sources):

- `assumptions`: the loss rates actually used, the time base (1x = 1 sim-minute
  per real second), the grid resolution (cellSizeM), and the sentence
  "Planning-grade estimates: flow follows steepest descent on the elevation
  grid; results are only as accurate as the grid."
- `coverage`: from `sim.stats()` and/or `levelStats` — wet/flooded area in
  acres and m², volume in m³ and gallons, max depth in metres and feet.
- `flow`: per-source gpm, gallons delivered so far, total outflow.
- `terrain`: cut/fill volumes (m³ and yd³), plus truckloads at 10 yd³ per
  truck (round up, whole trucks).
- `projections`: for years [1, 3, 5, 10], assuming every source runs
  continuously at its set gpm and the loss rates stay as set:
  `{ years, cumulativeGal, equilibriumNote }` where `cumulativeGal` is the
  total gallons the sources will have delivered, and `equilibriumNote` is a
  one-sentence plain-language statement of whether the water reaches a steady
  state (inflow balanced by infiltration, evaporation and outflow) or keeps
  accumulating, based on the current wet area and loss rates. Do not invent
  precision: round cumulative gallons to 3 significant figures.

## Hard constraints

- One file, classic script (no modules, no imports), no dependencies.
  It must run in a browser AND in Node (guard any `window` use).
- Expose exactly one global: `window.RouseWater` in a browser, or
  `module.exports` in Node. All functions above must be on it.
- No invented data, no invented product names, no external requests.
- Every number in a stats object must be a finite number (never NaN).
- All functions must be pure and deterministic except the sim's own state.
- Do not include any UI, DOM, Three.js or PDF code.

## Output format

Return ONLY the complete file contents in a single JavaScript code block —
the whole `water-sim.js`, nothing else. No prose before or after the block,
no explanation, no summary. The file must be complete and runnable as-is.
