// Rouse water layer — planning-grade watershed + water-level simulation.
//   Part A (flow routing: D8 + Priority-Flood + flat resolution, and the
//   watershed simulation) was built by Gemini (Delegate) and validated by
//   Mrs. Garrett against hand-computed test grids; the step() model was
//   corrected by hand after validation (time base, volume conservation,
//   depression storage, kinematic wave). Part B (water-level mode, land
//   modification, report data) was built by Gemini and validated the same
//   way; the projections shape was corrected to one entry per year.
//   Classic script, no dependencies. Exposes window.RouseWater in a
//   browser, module.exports in Node. All maths SI internally; display
//   conversions happen only in the stats output.
(function (root) {
  'use strict';

  // D8 neighbour offsets: 0=E, 1=SE, 2=S, 3=SW, 4=W, 5=NW, 6=N, 7=NE
  const DX = [1, 1, 0, -1, -1, -1, 0, 1];
  const DY = [0, 1, 1, 1, 0, -1, -1, -1];

  // MinHeap implementation for Priority-Flood
  class MinHeap {
    constructor() {
      this.heap = [];
    }

    push(node) {
      this.heap.push(node);
      this.up(this.heap.length - 1);
    }

    pop() {
      if (this.heap.length === 0) return null;
      const top = this.heap[0];
      const bottom = this.heap.pop();
      if (this.heap.length > 0) {
        this.heap[0] = bottom;
        this.down(0);
      }
      return top;
    }

    size() {
      return this.heap.length;
    }

    up(i) {
      while (i > 0) {
        let p = (i - 1) >> 1;
        if (this.heap[i].z < this.heap[p].z) {
          let tmp = this.heap[i];
          this.heap[i] = this.heap[p];
          this.heap[p] = tmp;
          i = p;
        } else {
          break;
        }
      }
    }

    down(i) {
      const len = this.heap.length;
      while ((i << 1) + 1 < len) {
        let left = (i << 1) + 1;
        let right = left + 1;
        let smallest = i;

        if (this.heap[left].z < this.heap[smallest].z) {
          smallest = left;
        }
        if (right < len && this.heap[right].z < this.heap[smallest].z) {
          smallest = right;
        }
        if (smallest !== i) {
          let tmp = this.heap[i];
          this.heap[i] = this.heap[smallest];
          this.heap[smallest] = tmp;
          i = smallest;
        } else {
          break;
        }
      }
    }
  }

  function computeFlow(grid) {
    const { width, height, elev } = grid;
    const nCells = width * height;
    const filled = new Float32Array(nCells);
    const dir = new Int8Array(nCells);
    const visited = new Uint8Array(nCells);

    for (let i = 0; i < nCells; i++) {
      filled[i] = elev[i];
      dir[i] = -1;
    }

    const pq = new MinHeap();

    // Seed Priority-Flood with all edge cells
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
          const idx = y * width + x;
          visited[idx] = 1;
          pq.push({ x, y, z: filled[idx] });
        }
      }
    }

    while (pq.size() > 0) {
      const curr = pq.pop();
      const cx = curr.x;
      const cy = curr.y;
      const cz = curr.z;

      for (let d = 0; d < 8; d++) {
        const nx = cx + DX[d];
        const ny = cy + DY[d];

        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const nidx = ny * width + nx;
          if (!visited[nidx]) {
            visited[nidx] = 1;
            if (filled[nidx] < cz) {
              filled[nidx] = cz;
            }
            pq.push({ x: nx, y: ny, z: filled[nidx] });
          }
        }
      }
    }

    // Compute steepest descent directions on filled elevations
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const isEdge = (x === 0 || x === width - 1 || y === 0 || y === height - 1);
        
        let minZ = filled[idx];
        let bestDir = -1;

        for (let d = 0; d < 8; d++) {
          const nx = x + DX[d];
          const ny = y + DY[d];
          if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
            const nidx = ny * width + nx;
            const nz = filled[nidx];
            if (nz < minZ) {
              minZ = nz;
              bestDir = d;
            }
          }
        }

        if (bestDir !== -1) {
          dir[idx] = bestDir;
        } else if (isEdge) {
          dir[idx] = -2;
        } else {
          dir[idx] = -1; // flat or sink initially
        }
      }
    }

    // Flat resolution via BFS from cells with assigned directions (dir >= 0 or dir == -2)
    const queue = [];
    for (let i = 0; i < nCells; i++) {
      if (dir[i] >= 0 || dir[i] === -2) {
        queue.push(i);
      }
    }

    let qHead = 0;
    while (qHead < queue.length) {
      const currIdx = queue[qHead++];
      const cx = currIdx % width;
      const cy = (currIdx / width) | 0;

      for (let d = 0; d < 8; d++) {
        const nx = cx + DX[d];
        const ny = cy + DY[d];
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const nidx = ny * width + nx;
          if (dir[nidx] === -1 && filled[nidx] === filled[currIdx]) {
            // Point neighbour back to the cell it was reached from (opposite of d)
            const backDir = (d + 4) % 8;
            dir[nidx] = backDir;
            queue.push(nidx);
          }
        }
      }
    }

    // Fallback safety for any remaining -1
    for (let i = 0; i < nCells; i++) {
      if (dir[i] === -1) {
        const x = i % width;
        const y = (i / width) | 0;
        if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
          dir[i] = -2;
        } else {
          dir[i] = 0;
        }
      }
    }

    return { dir, filled };
  }

  function createSimulation(grid, opts) {
    const { width, height, cellSizeM, minLon, maxLon, minLat, maxLat, elev } = grid;
    const nCells = width * height;

    const infiltrationMmHr = (opts && typeof opts.infiltrationMmHr === 'number') ? opts.infiltrationMmHr : 5;
    const evaporationMmHr = (opts && typeof opts.evaporationMmHr === 'number') ? opts.evaporationMmHr : 3;

    const flowResult = computeFlow(grid);
    const dir = flowResult.dir;
    const filled = flowResult.filled;

    // Depression storage: the volume a cell can hold before it spills.
    // filled - elev is how deep the depression is at that cell, so the
    // capacity is that depth times the cell area. Cells outside depressions
    // have filled == elev and capacity 0. Water ponds in a depression up
    // to its spill level (lowest cell first, then cascading outward) and
    // only the excess flows on. Recompute if the grid is edited.
    const capacity = new Float32Array(nCells);
    const cellArea0 = cellSizeM * cellSizeM;
    for (let i = 0; i < nCells; i++) {
      capacity[i] = Math.max(0, filled[i] - elev[i]) * cellArea0;
    }

    // Topological sort of cells in descending filled elevation order
    const cellIndices = new Int32Array(nCells);
    for (let i = 0; i < nCells; i++) cellIndices[i] = i;
    
    // Sort descending by filled elevation
    // Stable sort using typed arrays by leveraging object array or sorting indices
    const indexedElevs = new Array(nCells);
    for (let i = 0; i < nCells; i++) {
      indexedElevs[i] = { idx: i, z: filled[i] };
    }
    indexedElevs.sort((a, b) => b.z - a.z);
    for (let i = 0; i < nCells; i++) {
      cellIndices[i] = indexedElevs[i].idx;
    }

    const waterVolume = new Float32Array(nCells);
    const routeDelta = new Float32Array(nCells); // routing scratch, reused per step
    let outflowVolumeM3 = 0;
    let simMinutes = 0;
    let timeScale = 1;

    let nextSourceId = 1;
    const sources = []; // { id, lat, lon, gpm, x, y, totalGal }

    function latLonToCell(lat, lon) {
      // lon = minLon + (i + 0.5) / width * (maxLon - minLon)
      // lat = maxLat - (j + 0.5) / height * (maxLat - minLat)
      let i = Math.round(((lon - minLon) / (maxLon - minLon)) * width - 0.5);
      let j = Math.round(((maxLat - lat) / (maxLat - minLat)) * height - 0.5);
      if (i < 0) i = 0; else if (i >= width) i = width - 1;
      if (j < 0) j = 0; else if (j >= height) j = height - 1;
      return { x: i, y: j };
    }

    function addSource(lat, lon, gpm) {
      const cell = latLonToCell(lat, lon);
      const id = nextSourceId++;
      const source = { id, lat, lon, gpm, x: cell.x, y: cell.y, totalGal: 0 };
      sources.push(source);
      return id;
    }

    function removeSource(id) {
      const idx = sources.findIndex(s => s.id === id);
      if (idx !== -1) {
        sources.splice(idx, 1);
      }
    }

    // Update an existing source's flow rate in place, without recreating
    // the sim and without resetting its delivered total. The caller uses
    // this when a source's multiplier slider changes.
    function setSourceGpm(id, gpm) {
      for (let i = 0; i < sources.length; i++) {
        if (sources[i].id === id) {
          sources[i].gpm = gpm;
          return true;
        }
      }
      return false;
    }

    function listSources() {
      return sources.map(s => ({ ...s }));
    }

    function setTimeScale(x) {
      timeScale = x;
    }

    function reset() {
      waterVolume.fill(0);
      outflowVolumeM3 = 0;
      simMinutes = 0;
      for (let i = 0; i < sources.length; i++) {
        sources[i].totalGal = 0;
      }
    }

    function step(dtRealSeconds) {
      const dtSimMinutes = dtRealSeconds * timeScale;
      if (dtSimMinutes <= 0) return;
      simMinutes += dtSimMinutes;
      const simHours = dtSimMinutes / 60.0;
      const dtSimSeconds = dtSimMinutes * 60.0;

      // 1. Inject sources
      for (let i = 0; i < sources.length; i++) {
        const s = sources[i];
        const galAdded = s.gpm * dtSimMinutes;
        s.totalGal += galAdded;
        const m3Added = (galAdded * 3.78541) / 1000.0;
        const cellIdx = s.y * width + s.x;
        waterVolume[cellIdx] += m3Added;
      }

      // 2. Losses, once per cell per step, on the water resident in that
      // cell. Losses are a rate per unit time, so a drop pays them once for
      // the time it spends in the step — not once per cell it crosses.
      // (Applying them inside the routing loop below would charge a drop
      // once for every cell on its path in a single step, which drains it.)
      const cellArea = cellSizeM * cellSizeM;
      const maxLossVol = (infiltrationMmHr + evaporationMmHr) / 1000.0 * simHours * cellArea;
      if (maxLossVol > 0) {
        for (let i = 0; i < nCells; i++) {
          if (waterVolume[i] > 0) {
            waterVolume[i] = Math.max(0, waterVolume[i] - maxLossVol);
          }
        }
      }

      // 3. Route as a kinematic wave: water moves at a finite velocity, so
      // it advances a limited number of cells per step and stays visible
      // along the path instead of teleporting to the outlet. Each cell
      // passes a fraction f of its water to its D8 downslope neighbour.
      //
      // Snapshot routing: every cell's outflow is computed from its
      // volume at the START of a pass, and all moves are applied at
      // once. (The old code processed cells in descending elevation
      // order with live volumes, so a cell passed on water it had just
      // received in the same step — the flow cascaded down its whole
      // path and out of the grid in a single step. On sloping ground
      // nothing ever visibly ponded or flowed; only depressions held
      // water. This is the fix for that.)
      //
      // Multi-hop: the wave travels velocity*dtSim metres per step, which
      // is hops = velocity*dtSim/cellSize cells — more than one cell when
      // the time scale is high. A single one-cell hop per step would move
      // the water far slower than the wave speed, so at high inflow the
      // water piles up near the source into absurd depths (80 m seen on
      // Albany at 50000 GPM x3, 20x) instead of spreading and draining.
      // So the routing pass is repeated: fullHops passes moving all the
      // excess one cell each, then one pass moving the fractional
      // remainder. At 1x hops < 1, so this is exactly one pass with
      // f = hops — the original behaviour.
      const velocityMs = 0.1; // nominal overland-flow velocity, m/s
      const hops = (velocityMs * dtSimSeconds) / cellSizeM;
      const fullHops = Math.floor(hops);
      const fracRem = hops - fullHops;
      const passes = fullHops + (fracRem > 0 ? 1 : 0);
      for (let pass = 0; pass < passes; pass++) {
        const frac = pass < fullHops ? 1 : fracRem;
        if (frac <= 0) continue;
        routeDelta.fill(0);
        for (let k = 0; k < nCells; k++) {
          const idx = cellIndices[k];
          const vol = waterVolume[idx];
          if (vol <= 0) continue;
          // Only the volume above this cell's depression storage can
          // flow on; the rest stays ponded until the depression fills.
          const excess = Math.max(0, vol - capacity[idx]);
          if (excess <= 0) continue;
          const d = dir[idx];
          const out = excess * frac;
          if (out <= 0) continue;
          if (d === -2) {
            // Outlet: the passing fraction leaves the grid.
            outflowVolumeM3 += out;
            routeDelta[idx] -= out;
          } else if (d >= 0 && d <= 7) {
            const nx = (idx % width) + DX[d];
            const ny = ((idx / width) | 0) + DY[d];
            const nidx = ny * width + nx;
            routeDelta[idx] -= out;
            routeDelta[nidx] += out;
          }
          // dir -1 cannot occur after flat resolution; if it ever did,
          // the water simply stays (ponded).
        }
        for (let i = 0; i < nCells; i++) waterVolume[i] += routeDelta[i];
      }
    }

    function depthGrid() {
      const depths = new Float32Array(nCells);
      const cellArea = cellSizeM * cellSizeM;
      for (let i = 0; i < nCells; i++) {
        depths[i] = waterVolume[i] / cellArea;
      }
      return depths;
    }

    function stats() {
      let totalVolumeM3 = 0;
      let wetAreaM2 = 0;
      let maxDepthM = 0;
      const cellArea = cellSizeM * cellSizeM;

      for (let i = 0; i < nCells; i++) {
        const vol = waterVolume[i];
        totalVolumeM3 += vol;
        const depth = vol / cellArea;
        if (depth > maxDepthM) {
          maxDepthM = depth;
        }
        if (depth > 0.001) {
          wetAreaM2 += cellArea;
        }
      }

      const totalVolumeGal = totalVolumeM3 * 1000.0 / 3.78541;
      const wetAreaAcres = wetAreaM2 / 4046.8564224;
      const outflowGal = outflowVolumeM3 * 1000.0 / 3.78541;

      return {
        totalVolumeM3: Number(totalVolumeM3),
        totalVolumeGal: Number(totalVolumeGal),
        wetAreaM2: Number(wetAreaM2),
        wetAreaAcres: Number(wetAreaAcres),
        maxDepthM: Number(maxDepthM),
        outflowM3: Number(outflowVolumeM3),
        outflowGal: Number(outflowGal),
        simMinutes: Number(simMinutes),
        sources: sources.map(s => ({
          id: s.id,
          gpm: s.gpm,
          totalGal: Number(s.totalGal)
        }))
      };
    }

    return {
      addSource,
      removeSource,
      setSourceGpm,
      listSources,
      setTimeScale,
      step,
      depthGrid,
      stats,
      reset
    };
  }

  // Useful constants
  const GAL_PER_LITER = 0.264172; // 1 / 3.78541
  const LITERS_PER_GAL = 3.78541;
  const SQ_FT_PER_ACRE = 43560;
  const M_PER_FT = 0.3048;
  const FT_PER_M = 3.28084;
  const SQ_M_PER_ACRE = 4046.8564224;
  const CUBIC_YD_PER_CUBIC_M = 1.30795;

  function cellLatLon(grid, i, j) {
      const lon = grid.minLon + (i + 0.5) / grid.width * (grid.maxLon - grid.minLon);
      const lat = grid.maxLat - (j + 0.5) / grid.height * (grid.maxLat - grid.minLat);
      return { lat, lon };
  }

  // Haversine distance in metres between two lat/lon points
  function haversineM(lat1, lon1, lat2, lon2) {
      const R = 6371000; // Earth radius in metres
      const dLat = (lat2 - lat1) * Math.PI / 180;
      const dLon = (lon2 - lon1) * Math.PI / 180;
      const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                Math.sin(dLon / 2) * Math.sin(dLon / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      return R * c;
  }

  function levelStats(grid, altitudeM) {
      const width = grid.width;
      const height = grid.height;
      const cellSizeM = grid.cellSizeM;
      const elev = grid.elev;

      let floodedCells = 0;
      let sumDepth = 0;
      let maxDepthM = 0;

      for (let idx = 0; idx < elev.length; idx++) {
          const e = elev[idx];
          if (e < altitudeM) {
              floodedCells++;
              const depth = altitudeM - e;
              sumDepth += depth;
              if (depth > maxDepthM) {
                  maxDepthM = depth;
              }
          }
      }

      const cellAreaM2 = cellSizeM * cellSizeM;
      const floodedAreaM2 = floodedCells * cellAreaM2;
      const floodedAreaAcres = floodedAreaM2 / SQ_M_PER_ACRE;
      const volumeM3 = sumDepth * cellAreaM2;
      const volumeGal = volumeM3 * 1000 * GAL_PER_LITER;

      return {
          altitudeM: Number(altitudeM),
          altitudeFt: Number(altitudeM * FT_PER_M),
          floodedCells: Number(floodedCells),
          floodedAreaM2: Number(floodedAreaM2),
          floodedAreaAcres: Number(floodedAreaAcres),
          volumeM3: Number(volumeM3),
          volumeGal: Number(volumeGal),
          maxDepthM: Number(maxDepthM)
      };
  }

  function levelMask(grid, altitudeM) {
      const elev = grid.elev;
      const mask = new Uint8Array(elev.length);
      for (let i = 0; i < elev.length; i++) {
          if (elev[i] < altitudeM) {
              mask[i] = 1;
          }
      }
      return mask;
  }

  function applyBrush(grid, lat, lon, radiusM, deltaM) {
      const width = grid.width;
      const height = grid.height;
      const cellSizeM = grid.cellSizeM;
      const elev = grid.elev;
      // Raised-cell tracking: grid.raised accumulates the total raise
      // (positive) or cut (negative) in metres per cell across all brush
      // and wall strokes, so the UI can highlight reshaped ground. It is
      // created lazily and lives as long as the grid object does.
      if (!grid.raised) grid.raised = new Float32Array(width * height);

      let cutM3 = 0;
      let fillM3 = 0;
      const cellAreaM2 = cellSizeM * cellSizeM;

      // Determine bounding box in grid coordinates to optimize iteration
      // Approximate degrees per metre for bounding box calculation
      const latPerM = 1 / 111111;
      const lonPerM = 1 / (111111 * Math.cos(lat * Math.PI / 180));

      const minLatBox = lat - radiusM * latPerM;
      const maxLatBox = lat + radiusM * latPerM;
      const minLonBox = lon - radiusM * lonPerM;
      const maxLonBox = lon + radiusM * lonPerM;

      // Convert bounding box to grid indices
      const jStart = Math.max(0, Math.floor((grid.maxLat - maxLatBox) / (grid.maxLat - grid.minLat) * height));
      const jEnd = Math.min(height - 1, Math.ceil((grid.maxLat - minLatBox) / (grid.maxLat - grid.minLat) * height));
      const iStart = Math.max(0, Math.floor((minLonBox - grid.minLon) / (grid.maxLon - grid.minLon) * width));
      const iEnd = Math.min(width - 1, Math.ceil((maxLonBox - grid.minLon) / (grid.maxLon - grid.minLon) * width));

      for (let j = jStart; j <= jEnd; j++) {
          for (let i = iStart; i <= iEnd; i++) {
              const center = cellLatLon(grid, i, j);
              const d = haversineM(lat, lon, center.lat, center.lon);

              if (d < radiusM) {
                  const factor = 0.5 + 0.5 * Math.cos(Math.PI * d / radiusM);
                  const appliedDelta = deltaM * factor;
                  const idx = j * width + i;
                  
                  elev[idx] += appliedDelta;
                  if (appliedDelta !== 0) grid.raised[idx] += appliedDelta;

                  const vol = Math.abs(appliedDelta) * cellAreaM2;
                  if (appliedDelta > 0) {
                      fillM3 += vol;
                  } else if (appliedDelta < 0) {
                      cutM3 += vol;
                  }
              }
          }
      }

      return {
          cutM3: Number(cutM3),
          fillM3: Number(fillM3)
      };
  }

  // Raise a straight WALL (a raised strip) along the segment from
  // (lat1, lon1) to (lat2, lon2). The strip is widthM wide (centred on
  // the segment) and heightM tall at its centreline, tapering to zero at
  // the strip edges with the same cosine falloff as applyBrush. The
  // strip is at least one grid cell wide (effective width =
  // max(widthM, cellSizeM)) — a narrower wall would fall between cell
  // centres and come out patchy or invisible on a coarse grid. Returns
  // {fillM3, lengthM, areaM2, effWidthM, cells}: lengthM is the segment
  // length in metres, areaM2 = lengthM * effWidthM (the wall's actual
  // footprint), cells is the number of cells raised, fillM3 the volume
  // added. Raised cells are recorded in grid.raised (see applyBrush) so
  // the UI can highlight the wall. A zero-length segment raises a
  // single circular patch of radius widthM/2 at that point.
  function applyWall(grid, lat1, lon1, lat2, lon2, widthM, heightM) {
      const width = grid.width;
      const height = grid.height;
      const cellSizeM = grid.cellSizeM;
      const elev = grid.elev;
      if (!grid.raised) grid.raised = new Float32Array(width * height);
      const cellAreaM2 = cellSizeM * cellSizeM;
      const effWidthM = Math.max(widthM, cellSizeM);
      const halfWidth = effWidthM / 2;
      const lengthM = haversineM(lat1, lon1, lat2, lon2);

      if (lengthM === 0) {
          const r = applyBrush(grid, lat1, lon1, halfWidth, heightM);
          return { fillM3: Number(r.fillM3), lengthM: 0, areaM2: 0, effWidthM: Number(effWidthM), cells: 0 };
      }

      // Local flat-earth projection centred on the segment start:
      // metres per degree, so the perpendicular distance to the segment
      // is a plain 2D distance in metre space.
      const cosLat = Math.cos(lat1 * Math.PI / 180);
      const mPerDegLat = 111111;
      const mPerDegLon = 111111 * cosLat;
      const segDx = (lon2 - lon1) * mPerDegLon;
      const segDy = (lat2 - lat1) * mPerDegLat;
      const segLenSq = segDx * segDx + segDy * segDy;

      // Bounding box around the segment, expanded by halfWidth plus a
      // margin, converted to grid indices the same way applyBrush does.
      const marginM = halfWidth + cellSizeM * 2;
      const latPerM = 1 / 111111;
      const lonPerM = 1 / (111111 * cosLat);
      const minLatBox = Math.min(lat1, lat2) - marginM * latPerM;
      const maxLatBox = Math.max(lat1, lat2) + marginM * latPerM;
      const minLonBox = Math.min(lon1, lon2) - marginM * lonPerM;
      const maxLonBox = Math.max(lon1, lon2) + marginM * lonPerM;
      const jStart = Math.max(0, Math.floor((grid.maxLat - maxLatBox) / (grid.maxLat - grid.minLat) * height));
      const jEnd = Math.min(height - 1, Math.ceil((grid.maxLat - minLatBox) / (grid.maxLat - grid.minLat) * height));
      const iStart = Math.max(0, Math.floor((minLonBox - grid.minLon) / (grid.maxLon - grid.minLon) * width));
      const iEnd = Math.min(width - 1, Math.ceil((maxLonBox - grid.minLon) / (grid.maxLon - grid.minLon) * width));

      let fillM3 = 0;
      let cells = 0;
      for (let j = jStart; j <= jEnd; j++) {
          for (let i = iStart; i <= iEnd; i++) {
              const center = cellLatLon(grid, i, j);
              const cellDx = (center.lon - lon1) * mPerDegLon;
              const cellDy = (center.lat - lat1) * mPerDegLat;
              // Project the cell onto the segment, clamped to [0, 1],
              // and take the perpendicular distance to the closest point.
              let t = (cellDx * segDx + cellDy * segDy) / segLenSq;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
              const distX = cellDx - t * segDx;
              const distY = cellDy - t * segDy;
              const d = Math.sqrt(distX * distX + distY * distY);
              if (d < halfWidth) {
                  const factor = 0.5 + 0.5 * Math.cos(Math.PI * d / halfWidth);
                  const appliedDelta = heightM * factor;
                  const idx = j * width + i;
                  elev[idx] += appliedDelta;
                  if (appliedDelta !== 0) grid.raised[idx] += appliedDelta;
                  fillM3 += appliedDelta * cellAreaM2;
                  cells++;
              }
          }
      }

      return {
          fillM3: Number(fillM3),
          lengthM: Number(lengthM),
          areaM2: Number(lengthM * effWidthM),
          effWidthM: Number(effWidthM),
          cells: Number(cells)
      };
  }

  function terrainDelta(originalElev, grid) {
      const elev = grid.elev;
      const cellSizeM = grid.cellSizeM;
      const cellAreaM2 = cellSizeM * cellSizeM;

      let cutM3 = 0;
      let fillM3 = 0;

      for (let i = 0; i < elev.length; i++) {
          const diff = elev[i] - originalElev[i];
          const vol = Math.abs(diff) * cellAreaM2;
          if (diff > 0) {
              fillM3 += vol;
          } else if (diff < 0) {
              cutM3 += vol;
          }
      }

      const netM3 = fillM3 - cutM3;

      return {
          cutM3: Number(cutM3),
          cutYd3: Number(cutM3 * CUBIC_YD_PER_CUBIC_M),
          fillM3: Number(fillM3),
          fillYd3: Number(fillM3 * CUBIC_YD_PER_CUBIC_M),
          netM3: Number(netM3)
      };
  }

  function buildReport(grid, originalElev, simOrNull, levelAltitudeMOrNull, opts) {
      opts = opts || {};
      const cellSizeM = opts.cellSizeM !== undefined ? opts.cellSizeM : grid.cellSizeM;
      const infiltrationMmHr = opts.infiltrationMmHr !== undefined ? opts.infiltrationMmHr : 0;
      const evaporationMmHr = opts.evaporationMmHr !== undefined ? opts.evaporationMmHr : 0;

      const report = {};

      // Assumptions section
      report.assumptions = {
          infiltrationMmHr: Number(infiltrationMmHr),
          evaporationMmHr: Number(evaporationMmHr),
          timeBase: "1x (1 sim-minute per real second)",
          cellSizeM: Number(cellSizeM),
          statement: "Planning-grade estimates: flow follows steepest descent on the elevation grid; results are only as accurate as the grid."
      };

      // Coverage section
      let wetAreaM2 = 0;
      let wetAreaAcres = 0;
      let volumeM3 = 0;
      let volumeGal = 0;
      let maxDepthM = 0;

      if (simOrNull && typeof simOrNull.stats === 'function') {
          const sStats = simOrNull.stats();
          wetAreaM2 = sStats.wetAreaM2;
          wetAreaAcres = sStats.wetAreaAcres;
          volumeM3 = sStats.totalVolumeM3;
          volumeGal = sStats.totalVolumeGal;
          maxDepthM = sStats.maxDepthM;
      } else if (levelAltitudeMOrNull !== null && levelAltitudeMOrNull !== undefined) {
          const lStats = levelStats(grid, levelAltitudeMOrNull);
          wetAreaM2 = lStats.floodedAreaM2;
          wetAreaAcres = lStats.floodedAreaAcres;
          volumeM3 = lStats.volumeM3;
          volumeGal = lStats.volumeGal;
          maxDepthM = lStats.maxDepthM;
      }

      report.coverage = {
          wetAreaM2: Number(wetAreaM2),
          wetAreaAcres: Number(wetAreaAcres),
          volumeM3: Number(volumeM3),
          volumeGal: Number(volumeGal),
          maxDepthM: Number(maxDepthM),
          maxDepthFt: Number(maxDepthM * FT_PER_M)
      };

      // Flow section
      if (simOrNull && typeof simOrNull.stats === 'function') {
          const sStats = simOrNull.stats();
          report.flow = {
              sources: sStats.sources || [],
              outflowM3: Number(sStats.outflowM3),
              outflowGal: Number(sStats.outflowGal)
          };
      }

      // Terrain section
      if (originalElev) {
          const tDelta = terrainDelta(originalElev, grid);
          const totalTruckYd3 = tDelta.fillYd3 > 0 ? tDelta.fillYd3 : tDelta.cutYd3;
          const truckloads = Math.ceil(totalTruckYd3 / 10);
          report.terrain = {
              cutM3: tDelta.cutM3,
              cutYd3: tDelta.cutYd3,
              fillM3: tDelta.fillM3,
              fillYd3: tDelta.fillYd3,
              netM3: tDelta.netM3,
              truckloadsAt10Yd3: Number(truckloads)
          };
      }

      // Projections section
      if (simOrNull && typeof simOrNull.stats === 'function') {
          const sStats = simOrNull.stats();
          const sources = sStats.sources || [];
          let totalGpm = 0;
          for (let s = 0; s < sources.length; s++) {
              totalGpm += sources[s].gpm || 0;
          }

          // Calculate total gallons per year: gpm * 60 min * 24 hours * 365 days
          const galPerYear = totalGpm * 60 * 24 * 365;
          const yearsList = [1, 3, 5, 10];

          function sigFig3(num) {
              if (num === 0) return 0;
              return Number(num.toPrecision(3));
          }

          // Equilibrium note calculation
          // Inflow rate in m3/hr vs loss capacity in m3/hr over wetAreaM2
          const totalGph = totalGpm * 60 * (3.78541 / 1000); // m3 per hour
          const totalInflowM3Hr = totalGph;
          
          // Loss rates: mm/hr = liters / m2 / hr = mm depth per hour
          // 1 mm over 1 m2 = 1 liter = 0.001 m3
          const lossMmHr = infiltrationMmHr + evaporationMmHr;
          const lossM3Hr = wetAreaM2 * (lossMmHr / 1000);

          let equilibriumNote = "";
          if (wetAreaM2 === 0 || totalGpm === 0) {
              equilibriumNote = "Water does not accumulate as there are no active sources or wet areas.";
          } else if (lossM3Hr >= totalInflowM3Hr) {
              equilibriumNote = "Water reaches a steady state as continuous inflows are fully balanced by infiltration and evaporation losses across the wet area.";
          } else {
              equilibriumNote = "Water keeps accumulating because the continuous inflow rate exceeds the combined infiltration and evaporation loss capacity of the wet area.";
          }

          // One entry per year, each with the total gallons the sources
          // will have delivered by then (3 significant figures) and a
          // plain-language note on whether the water reaches a steady
          // state or keeps accumulating under the current setup.
          report.projections = yearsList.map(function (yr) {
              return {
                  years: yr,
                  cumulativeGal: sigFig3(galPerYear * yr),
                  equilibriumNote: equilibriumNote
              };
          });
      }

      return report;
  }

  var RouseWater = {
    computeFlow: computeFlow,
    createSimulation: createSimulation,
    levelStats: levelStats,
    levelMask: levelMask,
    applyBrush: applyBrush,
    applyWall: applyWall,
    terrainDelta: terrainDelta,
    buildReport: buildReport
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RouseWater;
  } else {
    root.RouseWater = RouseWater;
  }
})(typeof window !== 'undefined' ? window : global);
