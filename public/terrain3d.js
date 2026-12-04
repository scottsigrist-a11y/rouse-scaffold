// Rouse 3D terrain — a rotatable 3D view of a project, built in the browser.
//   Elevation: free Terrarium tiles (Mapzen, S3, no key, CORS open) at
//   zoom 15 (~4 m per pixel), downsampled to at most MAX_SAMPLES across,
//   giving ~4 m cells on a typical ~3 km project (Dec 4: raised from 480
//   to 960 so the water shorelines stop stepping at 8 m; Node probe:
//   sim step 17.5 ms at 5x, 66.5 ms at 20x on a 768 grid, overlay 58 ms,
//   all well inside the 1 s tick). The mesh shows the shape of the land
//   — hills, valleys, the river break — not the ~1 m flags themselves;
//   the flags are numbered badges floating above their points on a thin
//   leader line down to a dot on the exact spot, so the badge never
//   covers the ground it marks. The property boundary is a thin navy
//   line with corner GPS + elevation labels and a length on each side.
//   Imagery: the Esri satellite photo, draped over the mesh via the
//   app's own /api/image proxy (same origin, so no CORS trouble).
//   No backend changes, no keys, works for any project, run or not.
//   The poller's own 1 m DEMs could replace Terrarium later for surveyed
//   tiles, for finer detail.
//
// Usage: RouseTerrain3D.load(containerEl, opts) -> Promise<handle>.
//   opts: { bbox {minLat,maxLat,minLon,maxLon}, boundary (GeoJSON Polygon),
//           anomalies [{rank,lat,lon}], visibleRanks [rank...] or null,
//           imageUrl, exaggeration (default 4),
//           statusEl, onSelectAnomaly(rank) }
//   handle: { element, setExaggeration(x), resetView(), resize(),
//             setVisibleSpots([rank...]), dispose() }
//   RouseTerrain3D.sampleElevations([{lat,lon}...]) -> Promise<[metres...]>
//   (same Terrarium tiles, for the 2D map's corner labels).

(function () {
  'use strict';

  var ZOOM = 15;
  var MAX_TILES = 25;       // if the bbox needs more, drop a zoom level
  var MAX_SAMPLES = 960;    // longest side of the mesh grid, in samples
  var METERS_PER_DEG_LAT = 111000;

  function lonLatToTile(lon, lat, z) {
    var n = Math.pow(2, z);
    var x = Math.floor(((lon + 180) / 360) * n);
    var latR = (lat * Math.PI) / 180;
    var y = Math.floor(
      ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n
    );
    return { x: x, y: y };
  }

  function tileBounds(tx, ty, z) {
    var n = Math.pow(2, z);
    var minLon = (tx / n) * 360 - 180;
    var maxLon = ((tx + 1) / n) * 360 - 180;
    var latFromY = function (y) {
      var t = Math.PI * (1 - (2 * y) / n);
      return (180 / Math.PI) * Math.atan(Math.sinh(t));
    };
    return { minLon: minLon, maxLon: maxLon, maxLat: latFromY(ty), minLat: latFromY(ty + 1) };
  }

  // Decode one Terrarium tile into a 256x256 Float32Array of elevations
  // (metres). Terrarium encodes elevation as (R*256 + G + B/256) - 32768.
  function decodeTile(img) {
    var canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    var data = ctx.getImageData(0, 0, 256, 256).data;
    var out = new Float32Array(256 * 256);
    for (var i = 0; i < 256 * 256; i++) {
      var r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      out[i] = r * 256 + g + b / 256 - 32768;
    }
    return out;
  }

  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('could not load ' + url)); };
      img.src = url;
    });
  }

  // Fetch the Terrarium tiles covering a lon/lat bbox and stitch them
  // into one elevation grid. Returns { grid, width, height, bounds }.
  // A tile that fails to load is filled with the grid mean afterwards.
  async function fetchGrid(bbox) {
    var zoom = ZOOM;
    var tl = lonLatToTile(bbox.minLon, bbox.maxLat, zoom);
    var br = lonLatToTile(bbox.maxLon, bbox.minLat, zoom);
    var tilesX = br.x - tl.x + 1;
    var tilesY = br.y - tl.y + 1;
    if (tilesX * tilesY > MAX_TILES) {
      zoom = ZOOM - 1;
      tl = lonLatToTile(bbox.minLon, bbox.maxLat, zoom);
      br = lonLatToTile(bbox.maxLon, bbox.minLat, zoom);
      tilesX = br.x - tl.x + 1;
      tilesY = br.y - tl.y + 1;
    }
    var width = tilesX * 256;
    var height = tilesY * 256;
    var grid = new Float32Array(width * height);
    var filled = new Uint8Array(width * height);
    var minLon = tileBounds(tl.x, tl.y, zoom).minLon;
    var maxLon = tileBounds(br.x, br.y, zoom).maxLon;
    var maxLat = tileBounds(tl.x, tl.y, zoom).maxLat;
    var minLat = tileBounds(br.x, br.y, zoom).minLat;
    var jobs = [];
    for (var ty = tl.y; ty <= br.y; ty++) {
      for (var tx = tl.x; tx <= br.x; tx++) {
        (function (tx, ty) {
          var url = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' +
            zoom + '/' + tx + '/' + ty + '.png';
          jobs.push(
            loadImage(url)
              .then(function (img) {
                var tile = decodeTile(img);
                var ox = (tx - tl.x) * 256;
                var oy = (ty - tl.y) * 256;
                for (var y = 0; y < 256; y++) {
                  for (var x = 0; x < 256; x++) {
                    var gi = (oy + y) * width + (ox + x);
                    grid[gi] = tile[y * 256 + x];
                    filled[gi] = 1;
                  }
                }
              })
              .catch(function () { /* filled with the mean below */ })
          );
        })(tx, ty);
      }
    }
    await Promise.all(jobs);
    var sum = 0, count = 0, min = Infinity, max = -Infinity;
    for (var i = 0; i < grid.length; i++) {
      if (filled[i]) {
        sum += grid[i];
        count++;
        if (grid[i] < min) min = grid[i];
        if (grid[i] > max) max = grid[i];
      }
    }
    if (!count) throw new Error('elevation data could not be loaded');
    var mean = sum / count;
    for (var j = 0; j < grid.length; j++) {
      if (!filled[j]) grid[j] = mean;
    }
    return {
      grid: grid, width: width, height: height,
      bounds: { minLon: minLon, maxLon: maxLon, minLat: minLat, maxLat: maxLat },
      min: min, max: max, mean: mean,
    };
  }

  // Box-average downsample so the longest side has at most MAX_SAMPLES.
  function downsample(g) {
    var step = Math.max(1, Math.ceil(Math.max(g.width, g.height) / MAX_SAMPLES));
    if (step === 1) return g;
    var w = Math.ceil(g.width / step);
    var h = Math.ceil(g.height / step);
    var out = new Float32Array(w * h);
    var min = Infinity, max = -Infinity;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var sum = 0, n = 0;
        for (var dy = 0; dy < step; dy++) {
          for (var dx = 0; dx < step; dx++) {
            var sx = x * step + dx, sy = y * step + dy;
            if (sx < g.width && sy < g.height) {
              sum += g.grid[sy * g.width + sx];
              n++;
            }
          }
        }
        var v = n ? sum / n : g.mean;
        out[y * w + x] = v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return { grid: out, width: w, height: h, bounds: g.bounds, min: min, max: max, mean: g.mean };
  }

  // Bilinear elevation sample at a lon/lat point.
  function sampleElev(g, lon, lat) {
    var b = g.bounds;
    var fx = ((lon - b.minLon) / (b.maxLon - b.minLon)) * (g.width - 1);
    var fy = ((b.maxLat - lat) / (b.maxLat - b.minLat)) * (g.height - 1);
    var x0 = Math.max(0, Math.min(g.width - 1, Math.floor(fx)));
    var y0 = Math.max(0, Math.min(g.height - 1, Math.floor(fy)));
    var x1 = Math.min(g.width - 1, x0 + 1);
    var y1 = Math.min(g.height - 1, y0 + 1);
    var tx = fx - x0, ty = fy - y0;
    var a = g.grid[y0 * g.width + x0], b1 = g.grid[y0 * g.width + x1];
    var c = g.grid[y1 * g.width + x0], d = g.grid[y1 * g.width + x1];
    return a * (1 - tx) * (1 - ty) + b1 * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
  }

  function setStatus(opts, msg) {
    if (opts.statusEl) opts.statusEl.textContent = msg;
  }

  // Sample ground elevations (metres) at lon/lat points, from the same
  // free Terrarium tiles the 3D view uses. The 2D map calls this for its
  // boundary corner labels; a failed tile leaves that point's elevation
  // out rather than failing the whole call.
  async function sampleElevations(points) {
    if (!points || !points.length) return [];
    var bbox = { minLat: Infinity, maxLat: -Infinity, minLon: Infinity, maxLon: -Infinity };
    points.forEach(function (p) {
      if (p.lat < bbox.minLat) bbox.minLat = p.lat;
      if (p.lat > bbox.maxLat) bbox.maxLat = p.lat;
      if (p.lon < bbox.minLon) bbox.minLon = p.lon;
      if (p.lon > bbox.maxLon) bbox.maxLon = p.lon;
    });
    var g = await fetchGrid(bbox);
    return points.map(function (p) { return sampleElev(g, p.lon, p.lat); });
  }

  // Expand a project bbox for context, with a minimum span so small
  // projects still show the surrounding land. The 3D view and the water
  // layer share this expansion, so their grids line up exactly.
  function expandBbox(b) {
    var latC = (b.minLat + b.maxLat) / 2;
    var lonC = (b.minLon + b.maxLon) / 2;
    var kx = METERS_PER_DEG_LAT * Math.cos((latC * Math.PI) / 180);
    var ky = METERS_PER_DEG_LAT;
    var spanLatM = Math.max((b.maxLat - b.minLat) * ky, 2500);
    var spanLonM = Math.max((b.maxLon - b.minLon) * kx, 2500);
    var padLat = (spanLatM * 0.3) / ky;
    var padLon = (spanLonM * 0.3) / kx;
    return {
      minLat: b.minLat - padLat, maxLat: b.maxLat + padLat,
      minLon: b.minLon - padLon, maxLon: b.maxLon + padLon,
    };
  }

  // One elevation grid per project bbox, fetched once and shared by the
  // 3D view and the water layer. The grid is row 0 = north.
  var gridCache = null;
  async function ensureGrid(bbox) {
    var eb = expandBbox(bbox);
    var key = [eb.minLon, eb.minLat, eb.maxLon, eb.maxLat].join(',');
    if (gridCache && gridCache.key === key) return gridCache;
    var g = downsample(await fetchGrid(eb));
    gridCache = { key: key, grid: g, eb: eb };
    return gridCache;
  }

  // The elevation grid in the water layer's contract
  // ({elev, width, height, cellSizeM, minLon, maxLon, minLat, maxLat,
  // min, max, mean}, row 0 = north). The elevations are SHARED with the
  // 3D view's grid (not a copy), so the brush reshapes the ground both
  // the water model and the 3D view see — the 3D view re-reads it via
  // refreshElevations. (computeFlow and the sim only read elev; the
  // brush is the only writer.) cellSizeM is the mean of the east-west
  // and north-south cell sizes (the cells are square in degrees, not in
  // metres, at this latitude).
  //
  // The bounds are the grid's TRUE bounds (g.bounds, the tile extent
  // the data was stitched from), NOT the requested expanded bbox eb.
  // fetchGrid returns data covering the whole tiles it fetched, which
  // extend past eb on every side — so a cell's data is the elevation at
  // the lon/lat the tile extent says, not the lon/lat eb says. Reporting
  // eb as the bounds shifted every source, flow path and overlay by
  // hundreds of metres from the real topography (the flat map's water
  // did not follow the topo contours, and the 3D water sat on the wrong
  // ground). The water layer therefore covers the tile extent, which is
  // a little larger than the requested bbox.
  async function getWaterGrid(bbox) {
    var eg = await ensureGrid(bbox);
    var g = eg.grid, gb = g.bounds;
    var latC = (gb.minLat + gb.maxLat) / 2;
    var kx = METERS_PER_DEG_LAT * Math.cos((latC * Math.PI) / 180);
    var cellXM = ((gb.maxLon - gb.minLon) * kx) / g.width;
    var cellYM = ((gb.maxLat - gb.minLat) * METERS_PER_DEG_LAT) / g.height;
    return {
      elev: g.grid, width: g.width, height: g.height,
      cellSizeM: (cellXM + cellYM) / 2,
      minLon: gb.minLon, maxLon: gb.maxLon, minLat: gb.minLat, maxLat: gb.maxLat,
      min: g.min, max: g.max, mean: g.mean,
    };
  }

  async function load(container, opts) {
    if (!window.THREE || !window.THREE.OrbitControls) {
      throw new Error('the 3D library failed to load — check your connection and try again');
    }
    var THREE = window.THREE;
    var ex = opts.exaggeration || 4;
    var waterMesh = null; // translucent water sheet (see below)
    var lastDepths = null; // latest water depths, re-applied on exaggeration change

    setStatus(opts, 'Loading elevation data…');
    var eg = await ensureGrid(opts.bbox);
    var g = eg.grid, eb = eg.eb;
    var gridLatC = (eb.minLat + eb.maxLat) / 2;
    var gridLonC = (eb.minLon + eb.maxLon) / 2;
    var gkx = METERS_PER_DEG_LAT * Math.cos((gridLatC * Math.PI) / 180);
    var gky = METERS_PER_DEG_LAT;
    var widthM = (eb.maxLon - eb.minLon) * gkx;
    var heightM = (eb.maxLat - eb.minLat) * gky;
    var spanM = Math.max(widthM, heightM);

    // Scene, camera, lights.
    var renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0xfdf6e3, 1);
    container.appendChild(renderer.domElement);
    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(55, 1, 1, spanM * 20);
    var midY = (g.mean - g.min) * ex * 0.5;
    var homePos = new THREE.Vector3(spanM * 0.4, spanM * 0.55, spanM * 0.8);
    var homeTarget = new THREE.Vector3(0, midY, 0);
    camera.position.copy(homePos);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a5a, 0.85));
    var sun = new THREE.DirectionalLight(0xfff2d0, 0.9);
    sun.position.set(spanM, spanM * 1.2, spanM * 0.6);
    scene.add(sun);
    var controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.target.copy(homeTarget);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = spanM * 0.12;
    controls.maxDistance = spanM * 4;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();

    // Terrain mesh: a plane displaced by elevation. After rotateX(-90),
    // north is -z and up is +y, so x = (lon-lonC)*kx, z = -(lat-latC)*ky.
    var geo = new THREE.PlaneGeometry(widthM, heightM, g.width - 1, g.height - 1);
    geo.rotateX(-Math.PI / 2);
    var pos = geo.attributes.position;
    var baseElev = new Float32Array(pos.count);
    function lonLatOfVertex(i) {
      var x = pos.getX(i), z = pos.getZ(i);
      return { lon: gridLonC + x / gkx, lat: gridLatC - z / gky };
    }
    for (var i = 0; i < pos.count; i++) {
      var ll = lonLatOfVertex(i);
      baseElev[i] = sampleElev(g, ll.lon, ll.lat);
    }
    function applyExaggeration() {
      for (var j = 0; j < pos.count; j++) {
        pos.setY(j, (baseElev[j] - g.min) * ex);
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      repositionOverlays();
      if (lastDepths) setWaterDepths(lastDepths);
    }

    // Overlays glued to the terrain: dots, badges, labels, boundary line.
    // Each record knows its lon/lat and height above the ground, so the
    // height-exaggeration slider re-seats them instead of leaving them
    // floating or buried when the mesh moves.
    var overlays = [];
    var disposables = [];
    function overlayY(lon, lat, yOff) {
      return (sampleElev(g, lon, lat) - g.min) * ex + yOff;
    }
    function overlayPoint(obj, lon, lat, yOff) {
      overlays.push({ kind: 'point', obj: obj, lon: lon, lat: lat, yOff: yOff });
      obj.position.set((lon - gridLonC) * gkx, overlayY(lon, lat, yOff), -(lat - gridLatC) * gky);
    }
    function repositionLine(line, points) {
      var arr = line.geometry.attributes.position.array;
      points.forEach(function (p, i) {
        arr[i * 3] = (p.lon - gridLonC) * gkx;
        arr[i * 3 + 1] = overlayY(p.lon, p.lat, p.yOff);
        arr[i * 3 + 2] = -(p.lat - gridLatC) * gky;
      });
      line.geometry.attributes.position.needsUpdate = true;
    }
    function overlayLine(line, points) {
      overlays.push({ kind: 'line', obj: line, points: points });
      repositionLine(line, points);
    }
    function repositionOverlays() {
      overlays.forEach(function (o) {
        if (o.kind === 'point') {
          o.obj.position.set((o.lon - gridLonC) * gkx, overlayY(o.lon, o.lat, o.yOff), -(o.lat - gridLatC) * gky);
        } else {
          repositionLine(o.obj, o.points);
        }
      });
    }
    // A small white card with navy text, facing the camera — for corner
    // coordinates and side lengths. Returns { sprite, texture }.
    function textSprite(lines, widthM) {
      var pad = 14, lineH = 30;
      var c = document.createElement('canvas');
      var m = c.getContext('2d');
      m.font = '24px ui-monospace, monospace';
      var w = Math.max.apply(null, lines.map(function (t) { return m.measureText(t).width; })) + pad * 2;
      var h = lines.length * lineH + pad * 2;
      c.width = Math.ceil(w);
      c.height = Math.ceil(h);
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.strokeStyle = '#16233f';
      ctx.lineWidth = 3;
      ctx.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);
      ctx.fillStyle = '#16233f';
      ctx.font = '24px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      lines.forEach(function (t, i) { ctx.fillText(t, c.width / 2, pad + lineH * (i + 0.5)); });
      var tex = new THREE.CanvasTexture(c);
      var sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: true }));
      sp.scale.set(widthM, widthM * (c.height / c.width), 1);
      disposables.push(tex, sp.material);
      return sp;
    }
    applyExaggeration();
    var material = new THREE.MeshStandardMaterial({ color: 0x9a8a68, roughness: 1, metalness: 0 });
    var mesh = new THREE.Mesh(geo, material);
    scene.add(mesh);
    // Vertex colours for the raised-ground highlight: white by default,
    // so the satellite drape shows unchanged. setRaisedHighlight tints
    // vertices orange where the brush or a wall raised the ground and
    // purple where it cut it — the satellite texture multiplies with
    // these, so reshaped ground stands out in 3D. (The water mesh clones
    // this geometry but its material does not use vertex colours, so the
    // attribute is ignored there.)
    var vertColors = new Float32Array(pos.count * 3);
    for (var ci = 0; ci < pos.count; ci++) { vertColors[ci * 3] = 1; vertColors[ci * 3 + 1] = 1; vertColors[ci * 3 + 2] = 1; }
    geo.setAttribute('color', new THREE.BufferAttribute(vertColors, 3));
    material.vertexColors = true;

    // Water surface: a translucent blue sheet that follows the terrain
    // wherever the water model says there is depth, and hides below the
    // ground elsewhere — so the watershed flow and the water level show
    // on the 3D view in real time. Brush strokes show as reshaped ground
    // (see refreshElevations, which re-reads the grid).
    var waterGeo = geo.clone();
    var waterPos = waterGeo.attributes.position;
    // Solid, opaque water: it sits on the terrain like real water, not a
    // see-through fog. Opaque (not transparent) so the ground does not
    // show through it, and depthWrite on so it occludes correctly.
    var waterMat = new THREE.MeshBasicMaterial({ color: 0x1e40af, transparent: false, opacity: 1, side: THREE.DoubleSide, depthWrite: true });
    waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.visible = false;
    scene.add(waterMesh);
    disposables.push(waterGeo, waterMat);
    // Vertex lon/lat, fixed for the life of the scene (only heights move).
    var vLon = new Float32Array(waterPos.count);
    var vLat = new Float32Array(waterPos.count);
    for (var vi = 0; vi < waterPos.count; vi++) {
      var vll = lonLatOfVertex(vi);
      vLon[vi] = vll.lon; vLat[vi] = vll.lat;
    }
    // Bilinear sample of a depth array (same layout as the grid's elev:
    // row 0 = north, col 0 = west; cell centres at (i+0.5)/width) at a
    // lon/lat. The bounds are the grid's TRUE bounds (g.bounds, the tile
    // extent the data covers) — the water grid reports those, not the
    // requested expanded bbox eb, which is smaller than the data.
    var gb = g.bounds;
    function sampleDepth(depths, lon, lat) {
      var fx = ((lon - gb.minLon) / (gb.maxLon - gb.minLon)) * g.width - 0.5;
      var fy = ((gb.maxLat - lat) / (gb.maxLat - gb.minLat)) * g.height - 0.5;
      var x0 = Math.floor(fx), y0 = Math.floor(fy);
      var tx = fx - x0, ty = fy - y0;
      function at(ix, iy) {
        if (ix < 0) ix = 0; else if (ix >= g.width) ix = g.width - 1;
        if (iy < 0) iy = 0; else if (iy >= g.height) iy = g.height - 1;
        return depths[iy * g.width + ix];
      }
      var a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), e = at(x0 + 1, y0 + 1);
      return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
    }
    var waterWetCount = 0; // 3D vertices above 1 mm in the last setWaterDepths
    var waterMaxDepth = 0; // deepest sampled depth (m) in the last setWaterDepths
    function setWaterDepths(depths) {
      lastDepths = depths || null;
      if (!waterMesh) return;
      if (!depths) { waterMesh.visible = false; waterWetCount = 0; waterMaxDepth = 0; return; }
      waterMesh.visible = true;
      waterWetCount = 0; waterMaxDepth = 0;
      for (var i = 0; i < waterPos.count; i++) {
        var d = sampleDepth(depths, vLon[i], vLat[i]);
        if (d > 0.001) { waterWetCount++; if (d > waterMaxDepth) waterMaxDepth = d; waterPos.setY(i, (baseElev[i] + d - g.min) * ex); }
        else waterPos.setY(i, (baseElev[i] - g.min) * ex - 5);
      }
      waterPos.needsUpdate = true;
    }
    // Re-read the ground from the (possibly brush-reshaped) grid and
    // re-seat the terrain, overlays and water on it.
    function refreshElevations() {
      for (var i = 0; i < pos.count; i++) {
        var ll = lonLatOfVertex(i);
        baseElev[i] = sampleElev(g, ll.lon, ll.lat);
      }
      applyExaggeration();
    }
    // Tint the terrain where the brush or a wall reshaped the ground:
    // orange where it was raised, purple where it was cut, white
    // elsewhere. `raised` is the grid's raised array (metres per cell,
    // same layout as elev); a null/empty array clears the tint. The
    // tint is sampled at each vertex's lon/lat, the same way water
    // depths are, so it lines up with the reshaped ground.
    function setRaisedHighlight(raised) {
      var attr = geo.attributes.color;
      if (!attr) return;
      for (var i = 0; i < pos.count; i++) {
        var ll = lonLatOfVertex(i);
        var r = 0;
        if (raised) {
          // Bilinear sample of the raised array at this vertex.
          var fx = ((ll.lon - gb.minLon) / (gb.maxLon - gb.minLon)) * g.width - 0.5;
          var fy = ((gb.maxLat - ll.lat) / (gb.maxLat - gb.minLat)) * g.height - 0.5;
          var x0 = Math.floor(fx), y0 = Math.floor(fy);
          var tx = fx - x0, ty = fy - y0;
          var ix0 = Math.max(0, Math.min(g.width - 1, x0)), ix1 = Math.max(0, Math.min(g.width - 1, x0 + 1));
          var iy0 = Math.max(0, Math.min(g.height - 1, y0)), iy1 = Math.max(0, Math.min(g.height - 1, y0 + 1));
          var a = raised[iy0 * g.width + ix0], b = raised[iy0 * g.width + ix1];
          var c = raised[iy1 * g.width + ix0], e = raised[iy1 * g.width + ix1];
          r = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
        }
        var o = i * 3;
        if (r > 0.05) { attr.array[o] = 1; attr.array[o + 1] = 0.55; attr.array[o + 2] = 0.12; }
        else if (r < -0.05) { attr.array[o] = 0.58; attr.array[o + 1] = 0.2; attr.array[o + 2] = 0.92; }
        else { attr.array[o] = 1; attr.array[o + 1] = 1; attr.array[o + 2] = 1; }
      }
      attr.needsUpdate = true;
    }

    // Satellite drape, when it loads. Without it the mesh keeps its
    // plain earth colour — still usable.
    if (opts.imageUrl) {
      new THREE.TextureLoader().load(opts.imageUrl, function (tex) {
        material.map = tex;
        material.color.set(0xffffff);
        material.needsUpdate = true;
      });
    }

    // Property boundary: a thin navy line on the terrain, with a dot and a
    // GPS + elevation label at each corner and a length label on each side.
    // No wide band, no gold — the line is the boundary, the labels are the
    // science. Everything is tracked as an overlay, so it re-seats when
    // the height exaggeration changes.
    if (opts.boundary && opts.boundary.coordinates && opts.boundary.coordinates[0]) {
      var ring = opts.boundary.coordinates[0];
      var ringPts = ring.map(function (p) { return { lon: p[0], lat: p[1] }; });
      if (ringPts.length > 1 && ringPts[0].lon === ringPts[ringPts.length - 1].lon && ringPts[0].lat === ringPts[ringPts.length - 1].lat) ringPts.pop();
      var rn = ringPts.length;
      if (rn >= 3) {
        var linePts = ringPts.concat([ringPts[0]]).map(function (p) {
          return { lon: p.lon, lat: p.lat, yOff: 3 };
        });
        var lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Array(linePts.length * 3).fill(0), 3));
        var boundaryLine = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0x16233f }));
        disposables.push(lineGeo, boundaryLine.material);
        scene.add(boundaryLine);
        overlayLine(boundaryLine, linePts);
        var dotR = Math.max(4, spanM * 0.002);
        ringPts.forEach(function (p) {
          var elevM = sampleElev(g, p.lon, p.lat);
          var dot = new THREE.Mesh(
            new THREE.SphereGeometry(dotR, 12, 12),
            new THREE.MeshBasicMaterial({ color: 0x16233f })
          );
          disposables.push(dot.geometry, dot.material);
          scene.add(dot);
          overlayPoint(dot, p.lon, p.lat, 3);
          var label = textSprite(
            [p.lat.toFixed(5) + ', ' + p.lon.toFixed(5), Math.round(elevM) + ' m'],
            spanM * 0.06
          );
          scene.add(label);
          overlayPoint(label, p.lon, p.lat, 12);
        });
        for (var k = 0; k < rn; k++) {
          var p1 = ringPts[k], p2 = ringPts[(k + 1) % rn];
          var midLat = (p1.lat + p2.lat) / 2, midLon = (p1.lon + p2.lon) / 2;
          var dx = (p2.lon - p1.lon) * gkx;
          var dy = (p2.lat - p1.lat) * gky;
          var lenM = Math.hypot(dx, dy);
          var sideLabel = textSprite(
            [Math.round(lenM) + ' m · ' + Math.round(lenM * 3.28084).toLocaleString() + ' ft'],
            spanM * 0.045
          );
          scene.add(sideLabel);
          overlayPoint(sideLabel, midLon, midLat, 12);
        }
      }
    }

    // Numbered flag markers, matching the 2D map. Each one is a dot on the
    // exact spot, a thin leader line up, and the numbered badge floating
    // above — the badge never covers the ground it marks. Markers are
    // tracked by rank so the app can choose which spots show.
    var sprites = [];
    var markerObjs = {};
    var visibleRanks = opts.visibleRanks || null; // null = show all
    if (opts.anomalies && opts.anomalies.length) {
      // Badge layout: start each badge offset from its dot, then relax
      // any pair closer than 150 m apart (the badge circle is ~131 m
      // wide) until they clear, capping how far a badge may wander
      // from its dot. (The old mean-of-neighbours spread failed when a
      // pair shared a neighbour on one side — #7/#10 both moved west,
      // because #19 pulled both means east.)
      var badgePos = {};
      (function () {
        var bp = opts.anomalies.map(function (a) {
          return {
            rank: a.rank, lon: a.lon, lat: a.lat,
            bx: a.lon + (((a.rank % 3) - 1) * 60) / (111000 * Math.cos((a.lat * Math.PI) / 180)),
            by: a.lat,
          };
        });
        var MIN_D = 150, CAP = 200;
        for (var pass = 0; pass < 5; pass++) {
          for (var i = 0; i < bp.length; i++) {
            for (var j = i + 1; j < bp.length; j++) {
              var A = bp[i], B = bp[j];
              var dxM = (B.bx - A.bx) * 111000 * Math.cos((A.by * Math.PI) / 180);
              var dyM = (B.by - A.by) * 111000;
              var dist = Math.hypot(dxM, dyM);
              if (dist < MIN_D && dist > 0) {
                var ux = dxM / dist, uy = dyM / dist;
                var push = (MIN_D - dist) / 2;
                [[A, -1], [B, 1]].forEach(function (pair) {
                  var P = pair[0], s = pair[1];
                  var nbx = P.bx + (s * ux * push) / (111000 * Math.cos((P.by * Math.PI) / 180));
                  var nby = P.by + (s * uy * push) / 111000;
                  var oxM = (nbx - P.lon) * 111000 * Math.cos((P.lat * Math.PI) / 180);
                  var oyM = (nby - P.lat) * 111000;
                  var od = Math.hypot(oxM, oyM);
                  if (od > CAP) {
                    nbx = P.lon + (oxM / od * CAP) / (111000 * Math.cos((P.lat * Math.PI) / 180));
                    nby = P.lat + (oyM / od * CAP) / 111000;
                  }
                  P.bx = nbx; P.by = nby;
                });
              }
            }
          }
        }
        bp.forEach(function (p) { badgePos[p.rank] = { lon: p.bx, lat: p.by }; });
      })();
      opts.anomalies.forEach(function (a) {
        var dot = new THREE.Mesh(
          new THREE.SphereGeometry(6, 12, 12),
          new THREE.MeshBasicMaterial({ color: 0x16233f })
        );
        disposables.push(dot.geometry, dot.material);
        scene.add(dot);
        overlayPoint(dot, a.lon, a.lat, 3);
        var leaderGeo = new THREE.BufferGeometry();
        leaderGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Array(6).fill(0), 3));
        var leader = new THREE.Line(leaderGeo, new THREE.LineBasicMaterial({ color: 0x16233f }));
        disposables.push(leaderGeo, leader.material);
        scene.add(leader);
        // Badge heights stagger by rank (60/75/90/105 m). The sideways
        // spread is neighbour-aware: a badge is pushed AWAY from any
        // other spot within 150 m, so two spots at nearly the same
        // ground position cannot sit exactly behind one another. (The
        // old rank%3 spread grouped coincident pairs together — #20/#5,
        // #3/#6 and #10/#7 all shared a value, so they still overlapped.)
        var badgeY = 60 + (a.rank % 4) * 15;
        var badgeLon = (badgePos[a.rank] || { lon: a.lon }).lon;
        var badgeLat = (badgePos[a.rank] || { lat: a.lat }).lat;
        overlayLine(leader, [
          { lon: a.lon, lat: a.lat, yOff: 3 },
          { lon: badgeLon, lat: badgeLat, yOff: badgeY },
        ]);
        var c = document.createElement('canvas');
        c.width = 96;
        c.height = 96;
        var ctx = c.getContext('2d');
        ctx.beginPath();
        ctx.arc(48, 48, 42, 0, Math.PI * 2);
        ctx.fillStyle = '#16233f';
        ctx.fill();
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#c0a062';
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 44px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(a.rank), 48, 50);
        var tex = new THREE.CanvasTexture(c);
        var sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: true }));
        disposables.push(tex, sprite.material);
        overlayPoint(sprite, badgeLon, badgeLat, badgeY);
        sprite.scale.set(150, 150, 1);
        sprite.userData.rank = a.rank;
        scene.add(sprite);
        sprites.push(sprite);
        var show = !visibleRanks || visibleRanks.indexOf(a.rank) !== -1;
        sprite.visible = leader.visible = dot.visible = show;
        markerObjs[a.rank] = { sprite: sprite, line: leader, dot: dot };
      });
    }

    // Click (not drag) on a marker selects that anomaly.
    var raycaster = new THREE.Raycaster();
    var pointer = new THREE.Vector2();
    var downAt = null;
    function pick(clientX, clientY) {
      var rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      // A numbered badge wins the click (selects that anomaly). Otherwise
      // a click on the ground itself goes to the water layer — placing a
      // source in Watershed mode, reshaping it with the brush — so the
      // 3D view works the way the flat map does.
      var hits = raycaster.intersectObjects(sprites, false).filter(function (h) { return h.object.visible; });
      if (hits.length) {
        if (opts.onSelectAnomaly) opts.onSelectAnomaly(hits[0].object.userData.rank);
        return;
      }
      if (opts.onTerrainClick) {
        var ground = raycaster.intersectObject(mesh, false);
        if (ground.length) {
          var pt = ground[0].point;
          opts.onTerrainClick(gridLatC - pt.z / gky, gridLonC + pt.x / gkx);
        }
      }
    }
    renderer.domElement.addEventListener('pointerdown', function (e) {
      downAt = { x: e.clientX, y: e.clientY };
    });
    renderer.domElement.addEventListener('pointerup', function (e) {
      if (!downAt) return;
      var moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
      downAt = null;
      if (moved < 6) pick(e.clientX, e.clientY);
    });

    // Resize + render loop.
    function resize() {
      var w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    var resizeObs = new ResizeObserver(resize);
    resizeObs.observe(container);
    resize();
    var raf = 0, disposed = false;
    function animate() {
      if (disposed) return;
      raf = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    }
    animate();

    setStatus(opts, 'Drag to spin · scroll to zoom · right-drag to pan · click a marker to see it · click the ground to place water or reshape it.');
    return {
      element: container,
      setExaggeration: function (x) {
        ex = x;
        applyExaggeration();
      },
      resetView: function () {
        resize();
        camera.position.copy(homePos);
        controls.target.copy(homeTarget);
        controls.update();
      },
      resize: resize,
      setWaterDepths: setWaterDepths,
      getWaterDebug: function () { return { wetVerts: waterWetCount, maxDepthM: waterMaxDepth }; },
      refreshElevations: refreshElevations,
      setRaisedHighlight: setRaisedHighlight,
      setVisibleSpots: function (ranks) {
        var list = ranks || null; // null = show all
        Object.keys(markerObjs).forEach(function (rank) {
          var show = !list || list.indexOf(parseInt(rank, 10)) !== -1;
          var o = markerObjs[rank];
          o.sprite.visible = show;
          o.line.visible = show;
          o.dot.visible = show;
        });
      },
      dispose: function () {
        disposed = true;
        cancelAnimationFrame(raf);
        resizeObs.disconnect();
        controls.dispose();
        geo.dispose();
        material.dispose();
        disposables.forEach(function (d) { if (d && d.dispose) d.dispose(); });
        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      },
    };
  }

  window.RouseTerrain3D = { load: load, sampleElevations: sampleElevations, getWaterGrid: getWaterGrid };
})();
