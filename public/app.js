// Rouse — Land Analysis admin app (single-page, no framework).
// Views: project list, new project, project detail (runs + results).
// Coordinates are shown inside the app only, and never appear in URLs —
// routes carry project and run ids only.

const state = {
  config: null,
  projects: [],
  versions: [],
  project: null,      // current project detail
  runs: [],
  run: null,          // run whose results are on screen
  pollTimer: null,
  map: null,
  terrainHandle: null, // live 3D terrain view, if loaded
  water: null, // water layer state (see the Water section), or null
  mapLayers: {},
  drawMode: false,
  drawStart: null,
  drawRect: null,
  rectSize: null,       // fixed-size rectangle acres armed for placement, or null
  queueTimer: null,
  pickedPolygon: null,  // { polygon, source, parcel, acres }
  validated: null,      // { displayName, lat, lon }
  selectedAnomaly: null,
  visibleSpots: null,   // Set of anomaly ranks shown on both maps (null = all)
  visibleSpotsRun: null, // run id the visibleSpots set belongs to
};

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

// --- FAQ: what the finds mean, and what to look for on the ground --------
// The detector only ever produces two kinds of flag — a low mound or a
// shallow depression. It finds shapes, not history: it cannot tell a
// collapsed cabin from a natural rise. That is what eyes on the ground
// are for. The same content is printed at the end of the PDF field
// report, so it travels with the flags into the field.
const FAQ = [
  {
    title: 'Low mound — what is it?',
    body: 'What the machine saw: a compact rise in the ground, usually around 1 metre high and about 10 square metres across, standing out from the flatter land around it. ' +
      'What it might be: a collapsed stone or adobe building, where fallen walls have settled into a low heap; a foundation buried under rubble; a midden, an old rubbish heap, often rich in broken pottery and glass; a burial mound; or something natural — a natural rise, an old anthill, a burrow mound, a patch of hard caliche. ' +
      'What to look for on the ground: stones lying in a line or a right angle; pale hard lumps of melted adobe; fragments of glass, pottery or metal; soil that is darker or softer than the ground around it; a shape too regular to be natural. A real structure usually shows more than one of these at once.',
  },
  {
    title: 'Shallow depression — what is it?',
    body: 'What the machine saw: a compact dip in the ground, usually around 1 metre deep and about 10 square metres across. ' +
      'What it might be: a cistern or well, often lined with stone; a cellar or dugout; a pit house; a borrow pit, where earth was dug out to make adobe bricks; or something natural — a swale, a sinkhole, an animal wallow, a patch of erosion. ' +
      'What to look for on the ground: a regular round or rectangular shape; a rim of stone, or a raised lip of dug earth around the edge; ground that holds water after rain; broken pottery or glass around the rim rather than in the middle.',
  },
  {
    title: 'Why are most flags natural?',
    body: 'The machine finds shapes, not history. On ground where we know the answers, only 1 in 20 of the top flags turned out to be a real structure — the other 19 were natural rises and dips. That is normal for this kind of search, and it is why every flag is a candidate to check in person, not a find. The list is ranked so the most promising ground gets visited first — work down from the top.',
  },
  {
    title: 'What should I do when something looks real?',
    body: 'Stop and record it before you touch anything. Photograph it with something for scale — a boot, a notebook, a tape measure. Note the GPS point. Do not dig, and do not take anything without the landowner\'s say-so — on public land, digging or collecting is illegal, and on private land it is the landowner\'s call. Tell the landowner what you found. And keep the location private — never publish it or share it outside the project.',
  },
  {
    title: 'What can the machine not see?',
    body: 'Anything buried with no bump or dip on the surface — the machine only reads the shape of the ground. A jacal hut, built of wooden poles plastered with mud, leaves almost no mound once the poles rot. Thick brush hides everything. So look around between the flags too: a line of stones, a right angle, a scatter of glass or pottery are all worth stopping for even when the machine said nothing.',
  },
  {
    title: 'How do I work through a flag list in the field?',
    body: 'Visit the highest-ranked flags first — that is the order the report gives you. At each one, walk the ground slowly in a widening circle and look for the signs above. Mark each flag as you go: nothing there, natural, or worth a second look — and write down what you saw. If a flag turns out to be a real structure, note exactly what kind of remains they are and where, and keep it in the project, not in a public post.',
  },
  {
    title: 'Why are locations kept private?',
    body: 'Because a published location is a looted location. Archaeological sites are protected by law on public land, and on private land they are the landowner\u2019s heritage. Rouse never puts coordinates in shared links or public pages — they live only inside the project, and the PDF report says so on its first page.',
  },
];

// --- API -----------------------------------------------------------------
async function api(path, { method = 'GET', body = undefined } = {}) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function fmtDuration(sec) {
  if (sec === null || sec === undefined) return '—';
  const s = Math.round(sec);
  if (s < 60) return `~${s} seconds`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `~${m} min ${s % 60} sec` : `~${m} min`;
  return `~${Math.floor(m / 60)} h ${m % 60} min`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

function statusBadge(status) {
  return `<span class="badge ${esc(status)}">${esc(status)}</span>`;
}

// --- Esri satellite image URLs (no key) ----------------------------------
function esriUrl(lat, lon, widthM, size = 400) {
  const dlat = widthM / 2 / 111000;
  const dlon = widthM / 2 / (111000 * Math.cos((lat * Math.PI) / 180));
  const bbox = [lon - dlon, lat - dlat, lon + dlon, lat + dlat]
    .map((v) => v.toFixed(6)).join(',');
  return 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export' +
    `?bbox=${bbox}&bboxSR=4326&size=${size},${size}&format=jpg&f=image`;
}

// --- Router ---------------------------------------------------------------
function route() {
  const hash = location.hash || '#/';
  const [, view, id] = hash.split('/');
  if (view === 'project' && id) return showProject(id);
  if (view === 'new') return showNew();
  if (view === 'faq') return showFaq();
  return showList();
}
window.addEventListener('hashchange', route);

async function boot() {
  try {
    state.config = await api('/api/config');
    document.getElementById('app-name').textContent = state.config.projectName;
    document.getElementById('app-tagline').textContent = state.config.tagline || 'land analysis';
    document.getElementById('foot-note').textContent =
      `${state.config.projectName} — a division of Snooze Licensing. Site locations are private ` +
      `and never published. Projects are currently limited to ${state.config.maxAcres} acres.`;
    state.versions = (await api('/api/versions')).versions;
    $('#nav-projects').onclick = () => { location.hash = '#/'; };
    $('#nav-new').onclick = () => { location.hash = '#/new'; };
    $('#nav-faq').onclick = () => { location.hash = '#/faq'; };
    route();
  } catch (err) {
    $('#view').innerHTML = `<div class="error"><strong>Could not load the app.</strong><br>${esc(err.message)}</div>`;
  }
}

function destroyMap() {
  if (state.map) {
    try { state.map.remove(); } catch { /* already gone */ }
    state.map = null;
    state.mapLayers = {};
  }
  state.drawMode = false;
  state.drawStart = null;
  state.drawRect = null;
}

// --- Project list ---------------------------------------------------------
async function showList() {
  stopPolling();
  destroyWater();
  destroyMap();
  destroyTerrain();
  const view = $('#view');
  view.innerHTML = '<div class="loading">Loading projects…</div>';
  try {
    state.projects = (await api('/api/projects')).projects;
  } catch (err) {
    view.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    return;
  }
  if (state.projects.length === 0) {
    view.innerHTML = `
      <div class="card">
        <h2>No projects yet</h2>
        <p>Create your first project: a title, the landowner's name, a validated
        land address, and the property boundary from the county parcel map
        (or draw it). Analysis runs on the current best detector version
        (${esc(defaultVersionLabel())}).</p>
        <button class="btn gold" onclick="location.hash='#/new'">+ New project</button>
      </div>`;
    return;
  }
  view.innerHTML = `
    <h2>Projects (${state.projects.length})</h2>
    <div class="card">
      <h3>Queue</h3>
      <div id="queue-out"><p class="hint">Loading queue…</p></div>
    </div>
    <div class="grid">${state.projects.map((p) => `
      <div class="card">
        <h3>${esc(p.title)}</h3>
        <p>${esc(p.ownerName)} — ${esc(p.address)}<br>
        ${p.areaAcres} acres
        ${p.parcel ? ` · Parcel ${esc(p.parcel.propId)}` : ''}</p>
        ${lastRunHtml(p)}
        <p><button class="btn" onclick="location.hash='#/project/${esc(p.id)}'">Open</button></p>
      </div>`).join('')}
    </div>`;
  renderQueue();
  state.queueTimer = setInterval(renderQueue, 15000);
}

// High-level results for a project card: the last successful run plus
// counts. A project with runs but no completed run says so plainly.
function lastRunHtml(p) {
  const c = p.runCounts || {};
  if (p.lastRun) {
    const lr = p.lastRun;
    const extra = c.total > 1
      ? `<br><span class="hint">${c.total} runs total${c.failed ? ` · ${c.failed} failed` : ''}${c.active ? ` · ${c.active} in queue` : ''}</span>`
      : '';
    return `<p><strong>Last run:</strong> ${esc(lr.versionLabel)} · ${fmtDate(lr.finishedAt)}<br>` +
      `${lr.survivorsTotal} candidates, ${lr.anomalies} prioritised · took ${fmtDuration(lr.elapsedSec)}${extra}</p>`;
  }
  if (c.total) {
    return `<p class="hint">${c.total} run${c.total === 1 ? '' : 's'} so far — none completed yet` +
      `${c.failed ? ` · ${c.failed} failed` : ''}${c.active ? ` · ${c.active} in queue` : ''}.</p>`;
  }
  return '<p class="hint">No runs yet.</p>';
}

// The queue list: running jobs first, then queued jobs in line order,
// each with its queued time and waiting/running time. Refreshes while
// the project list is on screen.
async function renderQueue() {
  const el = $('#queue-out');
  if (!el) return;
  try {
    const q = await api('/api/jobs?action=queue');
    if (!q.items || q.items.length === 0) {
      el.innerHTML = '<p class="hint">Queue is empty — nothing waiting or running.</p>';
      return;
    }
    el.innerHTML = q.items.map((it) => {
      const waitingSec = Math.max(0, Math.round((Date.now() - new Date(it.createdAt).getTime()) / 1000));
      const when = it.status === 'running'
        ? `Running — ${it.tilesDone} of ${it.tilesTotal} tiles · elapsed ${fmtDuration(it.elapsedSec)} · ETA ${it.etaSec !== null && it.etaSec !== undefined ? fmtDuration(it.etaSec) : '—'}`
        : `Queued — #${it.position} in line · waiting ${fmtDuration(waitingSec)} · estimated ${fmtDuration(it.estimateSec)}`;
      return `<div class="run-row">
        <div>
          <strong>${esc(it.projectTitle)}</strong> ${statusBadge(it.status)}
          <span class="hint"> · ${esc(it.versionLabel)} · queued ${fmtDate(it.createdAt)}</span><br>
          ${when}
        </div>
        <div><button class="btn small" onclick="location.hash='#/project/${esc(it.projectId)}'">Open</button></div>
      </div>`;
    }).join('');
  } catch (err) {
    el.innerHTML = `<p class="hint">Queue could not be loaded: ${esc(err.message)}</p>`;
  }
}

function defaultVersionLabel() {
  const d = state.versions.find((v) => v.isDefault);
  return d ? d.label : '—';
}

// --- FAQ ------------------------------------------------------------------
function showFaq() {
  stopPolling();
  destroyWater();
  destroyMap();
  destroyTerrain();
  const view = $('#view');
  view.innerHTML = `
    <h2>Field guide — what the finds mean</h2>
    <p>The detector only ever produces two kinds of flag: a low mound or a
    shallow depression. It finds shapes, not history — it cannot tell a
    collapsed cabin from a natural rise. That is what eyes on the ground
    are for. The same guide is printed at the end of every PDF field
    report, so it travels with the flags into the field.</p>
    ${FAQ.map((f) => `
      <div class="card">
        <h3>${esc(f.title)}</h3>
        <p>${esc(f.body)}</p>
      </div>`).join('')}
    <p><a href="#/">← All projects</a></p>`;
}

// --- New project ----------------------------------------------------------
function showNew() {
  stopPolling();
  destroyWater();
  destroyMap();
  destroyTerrain();
  state.pickedPolygon = null;
  state.validated = null;
  $('#view').innerHTML = `
    <h2>New project</h2>
    <div class="grid two">
      <div class="card">
        <label for="f-title">Project title</label>
        <input id="f-title" placeholder="e.g. North pasture — winter survey">
        <label for="f-owner">Landowner name</label>
        <input id="f-owner" placeholder="Owner's full name">
        <label for="f-address">Land address</label>
        <input id="f-address" placeholder="Street address, or place name and county">
        <div class="toolbar">
          <button class="btn" id="btn-validate">Validate address</button>
          <button class="btn" id="btn-use-centre">Use map centre</button>
          <span class="hint">The address must resolve before the project can be saved — or pan the map to the property and use the map centre instead. Works anywhere, including Colorado.</span>
        </div>
        <div id="validate-out"></div>
        <div id="save-out"></div>
        <div class="toolbar">
          <button class="btn gold" id="btn-save" disabled>Save project</button>
          <button class="btn ghost" onclick="location.hash='#/'">Cancel</button>
        </div>
      </div>
      <div class="card">
        <h3>Property boundary</h3>
        <p class="hint">Click the map to select the county parcel at that point —
        the parcel service covers Texas only, and it is unreliable even there.
        Anywhere else (including Colorado), or if no parcel is found, draw the
        boundary as a rectangle or place a fixed-size rectangle below — that
        works anywhere in the US.
        Current limit: <strong>${state.config.maxAcres} acres</strong>.</p>
        <p class="hint">Or place a fixed-size rectangle: pick a size, then click the map to drop a square of that area, centred on the click.</p>
        <div class="toolbar" id="size-row">
          ${[10, 25, 50, 100, 500].map((a) => `<button class="btn small size-btn" data-acres="${a}">${a} acres</button>`).join('')}
        </div>
        <div class="map-note hint" id="size-out"></div>
        <div id="new-map" class="map"></div>
        <div class="map-note" id="boundary-out">No boundary selected yet.</div>
        <div class="toolbar">
          <button class="btn small" id="btn-draw">Draw rectangle</button>
          <button class="btn small ghost" id="btn-clear-boundary">Clear boundary</button>
        </div>
      </div>
    </div>`;
  initNewMap();
  $('#btn-validate').onclick = validateAddress;
  $('#btn-use-centre').onclick = useMapCentre;
  $('#btn-draw').onclick = () => setDrawMode(true);
  $('#btn-clear-boundary').onclick = clearBoundary;
  $('#btn-save').onclick = saveNewProject;
  document.querySelectorAll('.size-btn').forEach((b) => {
    b.onclick = () => armRectSize(parseInt(b.dataset.acres, 10));
  });
}

// Arm (or disarm) fixed-size rectangle placement. While a size is armed,
// the next map click drops a square of that area centred on the click
// instead of looking up a parcel.
function armRectSize(acres) {
  const out = $('#size-out');
  if (state.rectSize === acres) {
    state.rectSize = null;
    document.querySelectorAll('.size-btn').forEach((b) => b.classList.remove('active'));
    if (out) out.textContent = '';
    if (state.map) state.map.getContainer().style.cursor = '';
    return;
  }
  setDrawMode(false);
  state.rectSize = acres;
  document.querySelectorAll('.size-btn').forEach((b) => {
    b.classList.toggle('active', parseInt(b.dataset.acres, 10) === acres);
  });
  const sideM = Math.round(Math.sqrt(acres * 4046.8564224));
  if (out) out.textContent = `Placing a ${acres}-acre square (about ${sideM} m per side). Click the map to drop it — click the size again to cancel.`;
  if (state.map) state.map.getContainer().style.cursor = 'crosshair';
}

function placeFixedRect(lat, lon, acres) {
  const sideM = Math.sqrt(acres * 4046.8564224);
  const dlat = (sideM / 2) / 111000;
  const dlon = (sideM / 2) / (111000 * Math.cos((lat * Math.PI) / 180));
  const polygon = {
    type: 'Polygon',
    coordinates: [[
      [lon - dlon, lat - dlat], [lon + dlon, lat - dlat],
      [lon + dlon, lat + dlat], [lon - dlon, lat + dlat],
      [lon - dlon, lat - dlat],
    ]],
  };
  state.rectSize = null;
  document.querySelectorAll('.size-btn').forEach((b) => b.classList.remove('active'));
  const out = $('#size-out');
  if (out) out.textContent = '';
  if (state.map) state.map.getContainer().style.cursor = '';
  setBoundary({
    polygon, source: `fixed-rectangle:${acres}`, parcel: null,
    acres: polygonAcresClient(polygon.coordinates[0]),
  });
}

async function validateAddress() {
  const out = $('#validate-out');
  const address = $('#f-address').value.trim();
  if (!address) { out.innerHTML = '<div class="error">Enter an address first.</div>'; return; }
  out.innerHTML = '<p class="hint">Looking up the address…</p>';
  try {
    const { candidates } = await api('/api/geocode', { method: 'POST', body: { address } });
    state.validated = null;
    out.innerHTML = `
      <p><strong>Pick the match:</strong></p>
      ${candidates.map((c, i) => `
        <label style="font-weight:normal">
          <input type="radio" name="geo-cand" value="${i}" style="width:auto">
          ${esc(c.displayName)}
        </label>`).join('')}
      <p class="hint">If none of these is right, refine the address and validate again.</p>`;
    out.querySelectorAll('input[name="geo-cand"]').forEach((r) => {
      r.onchange = () => {
        const c = candidates[parseInt(r.value, 10)];
        state.validated = { displayName: c.displayName, lat: c.lat, lon: c.lon };
        $('#save-out').innerHTML =
          `<div class="ok-note">Address validated: ${esc(c.displayName)}</div>`;
        if (state.map) state.map.setView([c.lat, c.lon], 14);
        updateSaveButton();
      };
    });
  } catch (err) {
    out.innerHTML = `<div class="error">${esc(err.message)}</div>`;
  }
}

function useMapCentre() {
  const map = state.map;
  if (!map) return;
  const c = map.getCenter();
  const typed = $('#f-address').value.trim();
  state.validated = {
    displayName: typed || `Map pin ${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`,
    lat: c.lat,
    lon: c.lng,
  };
  $('#save-out').innerHTML =
    `<div class="ok-note">Location set from the map centre: ${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}${typed ? ` — saved as “${esc(typed)}”` : ''}.</div>`;
  updateSaveButton();
}

function updateSaveButton() {
  const btn = $('#btn-save');
  if (!btn) return;
  btn.disabled = !(state.validated && state.pickedPolygon);
}

function initNewMap() {
  const map = L.map('new-map').setView([29.3, -103.4], 10);
  L.tileLayer(state.config.mapTileUrl, {
    attribution: state.config.mapAttribution, maxZoom: 19,
  }).addTo(map);
  state.map = map;
  state.mapLayers = {};
  map.on('click', async (e) => {
    if (state.drawMode) return;
    if (state.rectSize) {
      placeFixedRect(e.latlng.lat, e.latlng.lng, state.rectSize);
      return;
    }
    await pickParcel(e.latlng.lat, e.latlng.lng);
  });
  enableDraw(map);
}

async function pickParcel(lat, lon) {
  const out = $('#boundary-out');
  out.innerHTML = '<p class="hint">Looking up the parcel…</p>';
  try {
    const data = await api(`/api/parcels?lat=${lat}&lon=${lon}`);
    if (!data.found) {
      out.innerHTML = `<div class="notice">${esc(data.reason)}</div>`;
      return;
    }
    const p = data.parcel;
    setBoundary({
      polygon: p.geometry,
      source: `parcel:${p.propId}`,
      parcel: { propId: p.propId, owner: p.owner, gisAcres: p.gisAcres, situsAddress: p.situsAddress },
      acres: p.gisAcres,
    });
  } catch (err) {
    out.innerHTML = `<div class="error">${esc(err.message)}</div>`;
  }
}

function polygonAcresClient(ring) {
  const lat0 = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const kx = 111000 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 111000;
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    a += ring[i][0] * kx * ring[i + 1][1] * ky - ring[i + 1][0] * kx * ring[i][1] * ky;
  }
  return Math.abs(a / 2) / 4046.8564224;
}

function setBoundary(picked) {
  state.pickedPolygon = picked;
  const out = $('#boundary-out');
  const over = picked.acres > state.config.maxAcres;
  if (state.mapLayers.boundary) state.map.removeLayer(state.mapLayers.boundary);
  state.mapLayers.boundary = L.geoJSON(picked.polygon, {
    style: { color: '#16233f', weight: 2, fillOpacity: 0.02 },
  }).addTo(state.map);
  state.map.fitBounds(state.mapLayers.boundary.getBounds().pad(0.2));
  let html = '';
  if (picked.parcel) {
    html += `<p><strong>Parcel ${esc(picked.parcel.propId)}</strong>` +
      (picked.parcel.owner ? ` — ${esc(picked.parcel.owner)}` : '') +
      `<br>${Math.round(picked.acres)} acres (county GIS area)</p>`;
  } else {
    html += `<p><strong>Drawn boundary</strong> — ${Math.round(picked.acres)} acres</p>`;
  }
  if (over) {
    html += `<div class="notice">This is ${Math.round(picked.acres)} acres — over the current ` +
      `${state.config.maxAcres}-acre limit. Draw a smaller sub-area rectangle inside the ` +
      `property.</div>`;
    state.pickedPolygon = null;
    if (state.mapLayers.boundary) state.map.removeLayer(state.mapLayers.boundary);
  }
  out.innerHTML = html;
  updateSaveButton();
}

function clearBoundary() {
  state.pickedPolygon = null;
  state.rectSize = null;
  document.querySelectorAll('.size-btn').forEach((b) => b.classList.remove('active'));
  const out = $('#size-out');
  if (out) out.textContent = '';
  if (state.mapLayers.boundary) { state.map.removeLayer(state.mapLayers.boundary); state.mapLayers.boundary = null; }
  $('#boundary-out').textContent = 'No boundary selected yet.';
  updateSaveButton();
}

function setDrawMode(on) {
  state.drawMode = on;
  if (on) {
    state.rectSize = null;
    document.querySelectorAll('.size-btn').forEach((b) => b.classList.remove('active'));
    const out = $('#size-out');
    if (out) out.textContent = '';
  }
  const btn = $('#btn-draw');
  if (btn) btn.textContent = on ? 'Drawing… click and drag on the map' : 'Draw rectangle';
  if (state.map) state.map.getContainer().style.cursor = on ? 'crosshair' : '';
}

function enableDraw(map) {
  map.on('mousedown', (e) => {
    if (!state.drawMode) return;
    map.dragging.disable();
    state.drawStart = e.latlng;
    if (state.drawRect) map.removeLayer(state.drawRect);
    state.drawRect = L.rectangle([e.latlng, e.latlng], {
      color: '#16233f', weight: 2, fillOpacity: 0.06,
    }).addTo(map);
  });
  map.on('mousemove', (e) => {
    if (!state.drawMode || !state.drawStart || !state.drawRect) return;
    state.drawRect.setBounds([state.drawStart, e.latlng]);
  });
  map.on('mouseup', (e) => {
    if (!state.drawMode || !state.drawStart) return;
    map.dragging.enable();
    const a = state.drawStart;
    const b = e.latlng;
    state.drawStart = null;
    setDrawMode(false);
    if (Math.abs(a.lat - b.lat) < 0.0005 || Math.abs(a.lng - b.lng) < 0.0005) {
      if (state.drawRect) map.removeLayer(state.drawRect);
      return;
    }
    const minLat = Math.min(a.lat, b.lat), maxLat = Math.max(a.lat, b.lat);
    const minLon = Math.min(a.lng, b.lng), maxLon = Math.max(a.lng, b.lng);
    const polygon = {
      type: 'Polygon',
      coordinates: [[
        [minLon, minLat], [maxLon, minLat], [maxLon, maxLat], [minLon, maxLat], [minLon, minLat],
      ]],
    };
    if (state.drawRect) map.removeLayer(state.drawRect);
    setBoundary({ polygon, source: 'manual-rectangle', parcel: null, acres: polygonAcresClient(polygon.coordinates[0]) });
  });
}

async function saveNewProject() {
  const out = $('#save-out');
  const body = {
    title: $('#f-title').value.trim(),
    ownerName: $('#f-owner').value.trim(),
    address: $('#f-address').value.trim(),
    addressValidated: state.validated,
    polygon: state.pickedPolygon.polygon,
    polygonSource: state.pickedPolygon.source,
    parcel: state.pickedPolygon.parcel,
  };
  try {
    const { project } = await api('/api/projects', { method: 'POST', body });
    location.hash = `#/project/${project.id}`;
  } catch (err) {
    out.innerHTML = `<div class="error">${esc(err.message)}</div>`;
  }
}

// --- Project detail -------------------------------------------------------
async function showProject(id) {
  stopPolling();
  const view = $('#view');
  view.innerHTML = '<div class="loading">Loading project…</div>';
  try {
    state.project = (await api(`/api/projects?id=${id}`)).project;
    state.runs = (await api(`/api/runs?projectId=${id}`)).runs;
    state.versions = (await api('/api/versions')).versions;
  } catch (err) {
    view.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    return;
  }
  state.run = state.runs.find((r) => r.status === 'completed' && r.results)
    || state.runs.find((r) => r.status === 'running' || r.status === 'queued')
    || state.runs[0] || null;
  renderProject();
  if (state.run && (state.run.status === 'queued' || state.run.status === 'running')) {
    startPolling();
  }
}

function versionOptions(selectedId) {
  return state.versions.map((v) => {
    const tags = [
      v.isDefault ? 'default' : '',
      v.status === 'failed' ? 'FAILED pass bar' : '',
      v.status === 'deprecated' ? 'deprecated' : '',
    ].filter(Boolean).join(' · ');
    return `<option value="${esc(v.id)}" ${v.id === selectedId ? 'selected' : ''}>` +
      `${esc(v.label)}${tags ? ` (${esc(tags)})` : ''}</option>`;
  }).join('');
}

function renderProject() {
  destroyWater();
  destroyMap();
  // The project page uses the full screen width (the list/new/FAQ
  // pages stay in the narrow centred column).
  document.querySelector('main')?.classList.add('wide');
  const p = state.project;
  const def = state.versions.find((v) => v.isDefault);
  const view = $('#view');
  view.innerHTML = `
    <p><a href="#/">← All projects</a></p>
    <div class="card">
      <h2>${esc(p.title)}</h2>
      <p><strong>Owner:</strong> ${esc(p.ownerName)}<br>
      <strong>Address:</strong> ${esc(p.addressValidated?.displayName || p.address)}<br>
      <strong>Area:</strong> ${p.areaAcres} acres
      ${p.parcel ? ` · Parcel ${esc(p.parcel.propId)}${p.parcel.owner ? ` — ${esc(p.parcel.owner)}` : ''}` : ''}
      <br><strong>Boundary:</strong> ${esc(p.polygonSource)}</p>
      <div class="toolbar">
        <button class="btn small ghost" id="btn-edit-project">Edit details</button>
        <button class="btn small danger" id="btn-delete-project">Delete project</button>
      </div>
      <div id="edit-out"></div>
    </div>

    <div class="grid maprow">
    <div class="card water-compact">
      <h3>Water</h3>
      <p class="hint">A planning-grade water layer on the same elevation data as the
      3D terrain. <strong>Watershed</strong> runs water from sources you place
      on the map and watches it follow the ground; <strong>Water level</strong>
      raises a flat water plane over everything below it. The brush reshapes
      the ground — the water model and the 3D terrain both show the new
      shape, and the water on the 3D terrain updates live as it flows.
      Flow follows steepest descent on the elevation grid, so results are
      only as accurate as the grid.
      <a href="#" onclick="scrollToMap(); return false;">↑ Back to property map</a></p>
      <div class="toolbar">
        <button class="btn small" id="btn-water-off">Off</button>
        <button class="btn small" id="btn-water-shed">Watershed</button>
        <button class="btn small" id="btn-water-level">Water level</button>
        <span id="water-status" class="hint"></span>
      </div>
      <div id="water-watershed" style="display:none">
        <div class="toolbar">
          <label for="water-gpm" style="margin:0">Flow per source (GPM)</label>
          <input type="number" id="water-gpm" value="50000" min="0" step="1" style="width:80px">
          <label style="margin:0">Time scale</label>
          <button class="btn small" data-ts="2">2×</button>
          <button class="btn small" data-ts="5">5×</button>
          <button class="btn small" data-ts="10">10×</button>
          <button class="btn small" data-ts="20">20×</button>
          <button class="btn small gold" id="btn-water-run">Run</button>
          <button class="btn small ghost" id="btn-water-reset">Reset water</button>
        </div>
        <div class="toolbar">
          <label for="water-inf" style="margin:0">Infiltration (mm/hr)</label>
          <input type="number" id="water-inf" value="0" min="0" step="0.5" style="width:70px">
          <label for="water-evap" style="margin:0">Evaporation (mm/hr)</label>
          <input type="number" id="water-evap" value="0" min="0" step="0.5" style="width:70px">
        </div>
        <p class="hint">Click the property map (right) to add a water source at that spot.
        1× means one simulated minute per real second. Each source has its
        own multiplier slider below (1×–50×) — the flow is the Flow per
        source times the multiplier.</p>
        <div id="water-sources"></div>
      </div>
      <div id="water-level-panel" style="display:none">
        <div class="toolbar">
          <label for="water-level-range" style="margin:0">Water level</label>
          <input type="range" id="water-level-range" step="0.5" style="width:220px">
          <span id="water-level-val"></span>
        </div>
        <p class="hint">Everything below the level floods. The slider runs from the
        lowest to the highest ground on the property.</p>
      </div>
      <div class="toolbar">
        <label style="margin:0">Brush</label>
        <label for="water-brush-r" style="margin:0">Radius (m)</label>
        <input type="number" id="water-brush-r" value="15" min="1" step="1" style="width:70px">
        <label style="margin:0">Raise / lower</label>
        <button class="btn small" data-brush-d="1">1 m</button>
        <button class="btn small" data-brush-d="5">5 m</button>
        <button class="btn small" data-brush-d="10">10 m</button>
        <button class="btn small" id="btn-brush-up">Raise ground</button>
        <button class="btn small" id="btn-brush-down">Lower ground</button>
        <button class="btn small" id="btn-wall">Wall</button>
        <span id="water-brush-status" class="hint"></span>
      </div>
      <p class="hint">Click the map with the brush armed to reshape the ground there.
      Raised ground is highlighted orange on the map and in 3D; lowered
      ground is purple. <strong>Wall:</strong> click once to set the start,
      click again for the end, and a raised wall is built between them.
      After any brush stroke or wall the watershed simulation restarts —
      it is built on the ground as it was when it started.</p>
      <div id="water-walls"></div>
      <div id="water-stats" class="hint"></div>
      <div id="water-terrain" class="hint"></div>
    </div>

    <div class="card">
      <h3>Property map</h3>
      <div class="toolbar">
        <button class="btn small" id="btn-view-toggle">Show 3D</button>
        <button class="btn small" id="btn-load-3d">Load 3D terrain</button>
        <label for="exag-range" style="margin:0">Height exaggeration</label>
        <input type="range" id="exag-range" min="1" max="10" step="1" value="6" style="width:140px">
        <span id="exag-val">6×</span>
        <button class="btn small ghost" id="btn-reset-3d">Reset view</button>
      </div>
      <div id="map-stage" class="map-stage view-flat">
        <div id="detail-map" class="map"></div>
        <div id="terrain3d" class="map" style="display:none"></div>
      </div>
      <div id="terrain3d-status" class="map-note hint"></div>
      <p class="map-note hint">The property outline is a thin navy line, drawn in a layer
      above the map so no tile or label can clip or cover it. The corner labels
      give GPS coordinates and ground elevation; the labels along each side give
      its length; the scale bar is bottom left. Numbered badges sit off the point,
      with a thin line down to the exact spot — the badge never covers the ground
      it marks. Click a badge to see it, or a flag in the list below to jump back
      here. Switch to <strong>Topo map</strong> (top right) to see named features
      — cemeteries, churches, schools, old roads — that can explain a flag.
      The 3D view is a rotatable model of the land with the satellite photo
      draped over it; drag to spin, scroll to zoom, right-drag to pan, click
      a marker to see it, click the ground to place water or reshape it.
      Locations are private — they never appear in shared links.</p>
      <div id="spot-selector" class="toolbar"></div>
    </div>

    </div>

    <div class="card">
      <h3>Property statistics</h3>
      <div id="stats-out"></div>
    </div>

    <div class="card">
      <h3>Results</h3>
      <div id="results-out"></div>
    </div>

    <div class="card">
      <h3>Analysis</h3>
      <div class="toolbar">
        <label for="version-select" style="margin:0">Detector version</label>
        <select id="version-select">${versionOptions(def?.id)}</select>
        <button class="btn small" id="btn-new-version">New version</button>
      </div>
      <div id="version-note"></div>
      <div class="toolbar">
        <button class="btn gold" id="btn-run">Run analysis</button>
        <span class="hint">The estimate is shown before the run starts.</span>
      </div>
      <div id="run-out"></div>
      <div id="run-progress"></div>
    </div>

    <div class="card">
      <h3>Run history</h3>
      <div id="history-out"></div>
    </div>`;
  renderVersionNote();
  renderResults();
  renderStats();
  renderHistory();
  initDetailMap();
  wireTerrain3D();
  wireWater();
  $('#version-select').onchange = renderVersionNote;
  $('#btn-new-version').onclick = createNewVersion;
  $('#btn-run').onclick = previewRun;
  $('#btn-edit-project').onclick = toggleEditProject;
  $('#btn-delete-project').onclick = deleteProject;
}

function renderVersionNote() {
  const sel = $('#version-select');
  const v = state.versions.find((x) => x.id === sel.value);
  const el = $('#version-note');
  if (!v) { el.innerHTML = ''; return; }
  const m = v.measured || {};
  const perTile = (m.demFetchSecPerTile || 0) + (m.detectSecPerTile || 0) + (m.scoreSecPerTile || 0);
  el.innerHTML = `
    <p>${esc(v.notes || '')}</p>
    <p class="hint">Status: ${esc(v.status)}${v.isDefault ? ' · default' : ''} ·
    Measured time: ${perTile ? fmtDuration(perTile) + ' per 2×2 km tile' : 'not measured'} ·
    Runs recorded: ${m.runs || 0}</p>
    ${v.eval ? `<p class="hint">Evaluation on verified ground — Hot Springs top-20: ` +
      `${v.eval.hotSpringsTop20Hits ?? '—'} hits (nearest ${v.eval.hotSpringsNearestM ?? '—'} m) · ` +
      `Luna hold-out top-20: ${v.eval.lunaTop20Hits ?? '—'} hits (nearest rank ${v.eval.lunaNearestRank ?? '—'})` +
      `${v.eval.syntheticAuc !== undefined ? ` · synthetic control AUC ${v.eval.syntheticAuc}` : ''}</p>` : ''}`;
}

async function createNewVersion() {
  const out = $('#run-out');
  try {
    const { version } = await api('/api/versions', {
      method: 'POST', body: { action: 'new' },
    });
    state.versions = (await api('/api/versions')).versions;
    renderProject();
    $('#run-out').innerHTML =
      `<div class="ok-note">${esc(version.label)} created and set as the default. ` +
      `Adjust the analysis, then run to measure it.</div>`;
  } catch (err) {
    out.innerHTML = `<div class="error">${esc(err.message)}</div>`;
  }
}

async function previewRun() {
  const out = $('#run-out');
  const versionId = $('#version-select').value;
  out.innerHTML = '<p class="hint">Estimating…</p>';
  try {
    const prev = await api('/api/runs', {
      method: 'POST', body: { projectId: state.project.id, versionId, preview: true },
    });
    out.innerHTML = `
      <div class="notice">
        <strong>Estimated time: ${esc(prev.estimate)}</strong> — ${prev.tiles} tile${prev.tiles === 1 ? '' : 's'} ` +
        `(${prev.tiles * 988} acres of coverage) using ${esc(prev.versionLabel)}. ` +
        `The estimate comes from measured runtimes for this version.<br><br>
        <button class="btn gold" id="btn-confirm-run">Start run</button>
        <button class="btn ghost" id="btn-cancel-run">Cancel</button>
      </div>`;
    $('#btn-cancel-run').onclick = () => { out.innerHTML = ''; };
    $('#btn-confirm-run').onclick = () => startRun(versionId);
  } catch (err) {
    out.innerHTML = `<div class="error">${esc(err.message)}</div>`;
  }
}

async function startRun(versionId) {
  const out = $('#run-out');
  try {
    const { run } = await api('/api/runs', {
      method: 'POST', body: { projectId: state.project.id, versionId },
    });
    state.run = run;
    state.runs = (await api(`/api/runs?projectId=${state.project.id}`)).runs;
    out.innerHTML = `<div class="ok-note">Run queued. Estimated time: ${fmtDuration(run.estimateSec)}.</div>`;
    renderHistory();
    startPolling();
  } catch (err) {
    out.innerHTML = `<div class="error">${esc(err.message)}</div>`;
  }
}

function startPolling() {
  stopPolling();
  state.pollTimer = setInterval(pollRun, 5000);
  pollRun();
}

function stopPolling() {
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  if (state.queueTimer) { clearInterval(state.queueTimer); state.queueTimer = null; }
}

async function pollRun() {
  if (!state.run) { stopPolling(); return; }
  try {
    const { run } = await api(`/api/runs?id=${state.run.id}`);
    state.run = run;
    renderProgress();
    if (run.status === 'completed' || run.status === 'failed') {
      stopPolling();
      state.runs = (await api(`/api/runs?projectId=${state.project.id}`)).runs;
      renderResults();
      renderHistory();
      renderDetailMarkers();
    }
  } catch (err) {
    // Keep polling through transient errors.
  }
}

function renderProgress() {
  const el = $('#run-progress');
  const run = state.run;
  if (!el || !run) return;
  if (run.status === 'queued' || run.status === 'running') {
    const pct = run.tilesTotal ? Math.round((run.tilesDone / run.tilesTotal) * 100) : 0;
    el.innerHTML = `
      <p>${statusBadge(run.status)} — ${esc(run.progressMessage || '')}</p>
      <div class="progress"><div style="width:${pct}%"></div></div>
      <p class="hint">Tiles: ${run.tilesDone} of ${run.tilesTotal} ·
      Elapsed: ${fmtDuration(run.elapsedSec || 0)} ·
      Estimated time remaining: ${run.etaSec !== null ? fmtDuration(run.etaSec) : '—'} ·
      Original estimate: ${fmtDuration(run.estimateSec)} · Version: ${esc(run.versionLabel)}</p>`;
  } else if (run.status === 'failed') {
    el.innerHTML = `<div class="error"><strong>Run failed.</strong> ${esc(run.error || '')}</div>`;
  } else {
    el.innerHTML = '';
  }
}

function renderResults() {
  const el = $('#results-out');
  const run = state.run;
  if (!el) return;
  if (!run) {
    el.innerHTML = '<p class="hint">No runs yet. Choose a detector version and run the analysis.</p>';
    return;
  }
  if (!run.results) {
    el.innerHTML = `<p>Latest run (${esc(run.versionLabel)}, ${fmtDate(run.createdAt)}) is ` +
      `${esc(run.status)} — results will appear here when it completes.</p>`;
    renderProgress();
    return;
  }
  const r = run.results;
  el.innerHTML = `
    <p><a href="#" onclick="scrollToMap(); return false;">↑ Back to property map</a></p>
    <p>Run ${esc(run.versionLabel)} · ${fmtDate(run.finishedAt || run.createdAt)} ·
    ${r.survivorsTotal} candidates found across ${run.tilesTotal} tile${run.tilesTotal === 1 ? '' : 's'} ·
    analysis took ${fmtDuration(run.elapsedSec)} (estimated ${fmtDuration(run.estimateSec)}).</p>
    <p class="hint">Every flag below is a <strong>candidate to check in person</strong>, not a confirmed site.
    On verified ground the current detector's top-20 hit rate is 1 in 20 — most flags are natural terrain.
    The list is prioritised so the most promising ground is visited first.
    Not sure what a flag means, or what to look for at one? See the
    <a href="#/faq">field guide</a> — it is also printed at the end of the PDF report.</p>
    <div class="toolbar">
      <button class="btn" id="btn-pdf">Download PDF report</button>
    </div>
    ${r.anomalies.map((a) => anomalyCard(a)).join('')}`;
  $('#btn-pdf').onclick = downloadPdf;
}

function anomalyCard(a) {
  return `
  <article class="anomaly" id="anomaly-${a.rank}" onclick="selectAnomaly(${a.rank})">
    <div>
      <figure class="thumbs" style="grid-template-columns:1fr">
        <div>
          <img src="${esc(a.images.medium)}" alt="Satellite view of anomaly ${a.rank}" loading="lazy">
          <figcaption>Satellite view — 300 m across</figcaption>
        </div>
      </figure>
      <figure class="thumbs">
        <div><img src="${esc(a.images.close)}" alt="Close view" loading="lazy"><figcaption>200 m</figcaption></div>
        <div><img src="${esc(a.images.wide)}" alt="Wide view" loading="lazy"><figcaption>1,000 m</figcaption></div>
        <div><img src="${esc(a.images.medium)}" alt="Medium view" loading="lazy"><figcaption>300 m</figcaption></div>
      </figure>
    </div>
    <div>
      <h3>#${a.rank} — ${esc(a.reason)}</h3>
      <dl>
        <dt>Score</dt><dd>${a.probability !== null ? a.probability.toFixed(3) : a.score.toFixed(2)} (${esc(a.versionLabel)})</dd>
        <dt>Size</dt><dd>${a.pixelCount} m² · ${esc(a.bboxM)}</dd>
        <dt>Relief</dt><dd>${a.meanReliefM > 0 ? '+' : ''}${a.meanReliefM.toFixed(2)} m mean · fill ratio ${a.fillRatio.toFixed(2)} · sky-view ${a.meanSvf.toFixed(3)}</dd>
        <dt>Position</dt><dd>${esc(a.howToFind)}</dd>
      </dl>
      <p><strong>Why this is an anomaly:</strong> ${esc(a.why)}</p>
      <p><strong>How to find it:</strong> ${esc(a.howToFindDetail)}</p>
      <p class="hint">Coordinates (in-app only): ${a.lat.toFixed(5)}, ${a.lon.toFixed(5)} ·
      <a href="#" onclick="event.stopPropagation(); selectAnomaly(${a.rank}, {scrollToMap:true}); return false;">Show on map ↑</a></p>
    </div>
  </article>`;
}

function selectAnomaly(rank, opts = {}) {
  state.selectedAnomaly = rank;
  document.querySelectorAll('.anomaly').forEach((el) => el.classList.remove('selected'));
  const card = $(`#anomaly-${rank}`);
  if (card) card.classList.add('selected');
  const marker = state.mapLayers.markers?.[rank];
  if (marker && state.map) {
    state.map.setView(marker.getLatLng(), Math.max(state.map.getZoom(), 16));
    marker.openPopup();
  }
  if (opts.scrollToMap) $('#detail-map')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (opts.scrollToCard) card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
window.selectAnomaly = selectAnomaly;

function scrollToMap() {
  $('#detail-map')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
window.scrollToMap = scrollToMap;

// --- Property statistics --------------------------------------------------
function renderStats() {
  const el = $('#stats-out');
  if (!el) return;
  const p = state.project;
  const run = state.run;
  const anomalies = run?.results?.anomalies || [];
  const mounds = anomalies.filter((a) => /mound/i.test(a.reason)).length;
  const depressions = anomalies.filter((a) => /depression/i.test(a.reason)).length;
  const lat = p.addressValidated?.lat;
  const lon = p.addressValidated?.lon;
  const countyMatch = (p.addressValidated?.displayName || p.address || '')
    .match(/([A-Z][a-z]+(?: [A-Z][a-z]+)?) County/);
  const county = countyMatch ? countyMatch[1] : null;
  const countySlug = county ? county.toLowerCase().replace(/ /g, '-') : null;
  // The Handbook is a Texas publication — only link it for Texas ground.
  const inTexas = /Texas/i.test(p.addressValidated?.displayName || p.address || '');
  const topoLink = (lat != null && lon != null)
    ? `https://ngmdb.usgs.gov/topoview/viewer/#15/${lat.toFixed(5)}/${lon.toFixed(5)}`
    : null;
  el.innerHTML = `
    <dl>
      <dt>Area</dt><dd>${p.areaAcres} acres · boundary from ${esc(p.polygonSource)}</dd>
      ${p.parcel ? `<dt>Parcel</dt><dd>${esc(p.parcel.propId)}${p.parcel.owner ? ` — ${esc(p.parcel.owner)}` : ''}</dd>` : ''}
      <dt>Address</dt><dd>${esc(p.addressValidated?.displayName || p.address)}</dd>
      ${run ? `<dt>Latest run</dt><dd>${esc(run.versionLabel)} · ${fmtDate(run.finishedAt || run.createdAt)} · ${run.results ? `${run.results.survivorsTotal} candidates, ${anomalies.length} prioritised` : esc(run.status)}</dd>` : '<dt>Latest run</dt><dd>None yet</dd>'}
      ${anomalies.length ? `<dt>Flags by type</dt><dd>${mounds} low mound${mounds === 1 ? '' : 's'} · ${depressions} shallow depression${depressions === 1 ? '' : 's'}</dd>` : ''}
    </dl>
    <h4>Historical notes for this ground</h4>
    <p class="hint">No automated historical lookup is wired in yet — the sources below
    are the ones to check for this ground, because an old school, church,
    cemetery or homestead is often what a flag turns out to be. The
    <strong>Topo map</strong> layer on the property map shows the named features
    around the property.</p>
    <ul>
      ${topoLink ? `<li><a href="${topoLink}" target="_blank" rel="noopener">USGS historical topographic maps for this spot (topoView)</a> — old editions show buildings, roads and place names that are gone today.</li>` : ''}
      <li><a href="https://edits.nationalmap.gov/apps/gaz-domestic/public/search/names" target="_blank" rel="noopener">USGS Geographic Names (GNIS) search</a> — named cemeteries, churches, schools and settlements near the property.</li>
      ${countySlug && inTexas ? `<li><a href="https://www.tshaonline.org/handbook/entries/${countySlug}-county" target="_blank" rel="noopener">Handbook of Texas — ${esc(county)} County</a> — settlement history for the county.</li>` : ''}
    </ul>`;
}

function renderHistory() {
  const el = $('#history-out');
  if (!el) return;
  if (!state.runs.length) { el.innerHTML = '<p class="hint">No runs yet.</p>'; return; }
  el.innerHTML = state.runs.map((r) => `
    <div class="run-row">
      <div>
        <strong>${esc(r.versionLabel)}</strong> ${statusBadge(r.status)}
        <span class="hint">· ${fmtDate(r.createdAt)} · ${r.tilesTotal} tile${r.tilesTotal === 1 ? '' : 's'} ·
        estimated ${fmtDuration(r.estimateSec)}${r.elapsedSec ? ` · took ${fmtDuration(r.elapsedSec)}` : ''}</span>
        ${r.error ? `<br><span style="color:var(--bad)">${esc(r.error)}</span>` : ''}
      </div>
      <div>
        ${r.results ? `<button class="btn small" onclick="viewRun('${esc(r.id)}')">View results</button>` : ''}
      </div>
    </div>`).join('');
}
window.viewRun = async function (runId) {
  const { run } = await api(`/api/runs?id=${runId}`);
  state.run = run;
  renderResults();
  renderDetailMarkers();
  renderProgress();
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

// --- 3D terrain -----------------------------------------------------------
function bboxOfPolygon(polygon) {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const ring of polygon.coordinates) {
    for (const [lon, lat] of ring) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
  }
  return { minLat, maxLat, minLon, maxLon };
}

// Wire the 3D card. If a terrain view is already live (the project view
// re-renders when a run finishes), re-attach its container instead of
// asking for another load.
function wireTerrain3D() {
  const btn = $('#btn-load-3d');
  const range = $('#exag-range');
  const val = $('#exag-val');
  range.oninput = () => {
    val.textContent = `${range.value}×`;
    state.terrainHandle?.setExaggeration(parseInt(range.value, 10));
  };
  $('#btn-reset-3d').onclick = () => state.terrainHandle?.resetView();
  if (state.terrainHandle) {
    const slot = $('#terrain3d');
    slot.replaceWith(state.terrainHandle.element);
    state.terrainHandle.element.style.display = 'block';
    btn.disabled = true;
    btn.textContent = '3D terrain loaded';
    $('#terrain3d-status').textContent =
      'Drag to spin · scroll to zoom · right-drag to pan · click a marker to see it · click the ground to place water or reshape it.';
    state.terrainHandle.resize();
    return;
  }
  btn.onclick = loadTerrain3D;
}

async function loadTerrain3D() {
  const btn = $('#btn-load-3d');
  const status = $('#terrain3d-status');
  const container = $('#terrain3d');
  if (!window.RouseTerrain3D) {
    status.textContent = '3D terrain is unavailable — the 3D library failed to load. Check your connection and reload the page.';
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Loading…';
  container.style.display = 'block';
  const p = state.project;
  const bbox = bboxOfPolygon(p.polygon);
  const latC = (bbox.minLat + bbox.maxLat) / 2;
  const lonC = (bbox.minLon + bbox.maxLon) / 2;
  const spanM = Math.max(
    (bbox.maxLon - bbox.minLon) * 111000 * Math.cos((latC * Math.PI) / 180),
    (bbox.maxLat - bbox.minLat) * 111000
  );
  try {
    state.terrainHandle = await window.RouseTerrain3D.load(container, {
      bbox,
      boundary: p.polygon,
      anomalies: state.run?.results?.anomalies || null,
      visibleRanks: state.visibleSpots ? [...state.visibleSpots] : null,
      imageUrl: `/api/image?lat=${latC}&lon=${lonC}&width=${Math.ceil(spanM * 1.6)}&size=1024`,
      exaggeration: parseInt($('#exag-range').value, 10),
      statusEl: status,
      onSelectAnomaly: (rank) => selectAnomaly(rank),
      onTerrainClick: (lat, lon) => waterMapClick({ lat, lng: lon }),
    });
    btn.textContent = '3D terrain loaded';
    // If water is already running (or a level set), show it on the 3D
    // view as soon as it loads.
    pushWaterTo3D();
  } catch (err) {
    state.terrainHandle = null;
    btn.disabled = false;
    btn.textContent = 'Load 3D terrain';
    status.textContent = `Could not load the 3D terrain: ${err.message}`;
  }
}

function destroyTerrain() {
  state.terrainHandle?.dispose();
  state.terrainHandle = null;
  // Leaving the project page: back to the narrow centred layout.
  document.querySelector('main')?.classList.remove('wide');
}

// --- Water layer ----------------------------------------------------------
// Planning-grade watershed + water-level simulation on the same elevation
// grid as the 3D terrain (window.RouseWater, public/water-sim.js). The
// water is drawn on the 2D map as a blue image overlay, re-rendered from
// the simulation's depth grid (Watershed) or the level plane (Water
// level). The brush reshapes the water model's copy of the ground; the
// 3D view keeps rendering the original land.
function ensureWater() {
  if (!state.water) {
    state.water = {
      mode: 'off', grid: null, originalElev: null, sim: null,
      running: false, timer: null, gpm: 50000, timeScale: 5,
      levelM: null, levelTouched: false,
      brushRadius: 15, brushDelta: 1, brushArm: 0, // 0 off, +1 raise, -1 lower
      wallArm: false, wallStart: null, // wall tool: first click sets wallStart
      sources: [], // {lat, lon, baseGpm, mult, gpm, simId}
      walls: [], // {lat1, lon1, lat2, lon2, lengthM, areaM2, effWidthM, heightM}
      overlay: null, overlayCanvas: null, sourceMarkers: [],
      raisedOverlay: null, raisedCanvas: null, wallLines: [],
    };
  }
  return state.water;
}

function destroyWater() {
  const w = state.water;
  if (!w) return;
  if (w.timer) clearInterval(w.timer);
  if (w.overlay && state.map) { try { state.map.removeLayer(w.overlay); } catch { /* map going away */ } }
  if (w.raisedOverlay && state.map) { try { state.map.removeLayer(w.raisedOverlay); } catch { /* map going away */ } }
  if (w.sourceMarkers) w.sourceMarkers.forEach((m) => { if (state.map) { try { state.map.removeLayer(m); } catch { /* map going away */ } } });
  if (w.wallLines) w.wallLines.forEach((l) => { if (state.map) { try { state.map.removeLayer(l); } catch { /* map going away */ } } });
  state.terrainHandle?.setWaterDepths?.(null);
  state.water = null;
}

async function ensureWaterGrid() {
  const w = ensureWater();
  if (w.grid) return w.grid;
  if (!window.RouseTerrain3D?.getWaterGrid) throw new Error('the elevation loader failed to load — reload the page');
  if (!window.RouseWater) throw new Error('the water engine failed to load — reload the page');
  const status = $('#water-status');
  if (status) status.textContent = 'Loading elevation data…';
  w.grid = await window.RouseTerrain3D.getWaterGrid(bboxOfPolygon(state.project.polygon));
  w.originalElev = Float32Array.from(w.grid.elev);
  const range = $('#water-level-range');
  if (range) {
    range.min = Math.floor(w.grid.min);
    range.max = Math.ceil(w.grid.max);
    range.value = (Math.round(w.grid.mean * 2) / 2).toFixed(1);
    w.levelM = parseFloat(range.value);
    const val = $('#water-level-val');
    if (val) val.textContent = `${w.levelM.toFixed(1)} m · ${(w.levelM * 3.28084).toFixed(0)} ft`;
  }
  if (status) status.textContent = '';
  return w.grid;
}

function waterLossRates() {
  return {
    infiltrationMmHr: parseFloat($('#water-inf')?.value) || 0,
    evaporationMmHr: parseFloat($('#water-evap')?.value) || 0,
  };
}

// (Re)build the simulation on the ground as it is now. The flow
// directions and depression storage are computed at creation, so a
// brush stroke that reshapes the ground needs a fresh simulation —
// the sources survive, the water on the ground does not. The sim's
// source ids are stored back on each source so the multiplier slider
// can update a source's flow in place (setSourceGpm).
function recreateSim() {
  const w = state.water;
  if (!w || !w.grid || !window.RouseWater) return;
  const rates = waterLossRates();
  w.sim = window.RouseWater.createSimulation(w.grid, rates);
  w.sim.setTimeScale(w.timeScale);
  for (const s of w.sources) s.simId = w.sim.addSource(s.lat, s.lon, s.gpm);
}

function setWaterMode(mode) {
  const w = ensureWater();
  if (w.timer) { clearInterval(w.timer); w.timer = null; }
  w.running = false;
  const runBtn = $('#btn-water-run');
  if (runBtn) runBtn.textContent = 'Run';
  w.mode = mode;
  // Switching modes disarms the brush and the wall — otherwise the next
  // map click does another brush stroke or wall point when the user
  // meant to add a source.
  if (w.brushArm !== 0) {
    w.brushArm = 0;
    const up = $('#btn-brush-up'), down = $('#btn-brush-down');
    if (up) up.className = 'btn small';
    if (down) down.className = 'btn small';
    const bs = $('#water-brush-status');
    if (bs) bs.textContent = '';
  }
  if (w.wallArm) {
    w.wallArm = false;
    w.wallStart = null;
    const wallBtn = $('#btn-wall');
    if (wallBtn) wallBtn.className = 'btn small';
  }
  const setBtn = (el, on) => { if (el) el.className = 'btn small' + (on ? ' gold' : ''); };
  setBtn($('#btn-water-off'), mode === 'off');
  setBtn($('#btn-water-shed'), mode === 'watershed');
  setBtn($('#btn-water-level'), mode === 'level');
  $('#water-watershed').style.display = mode === 'watershed' ? 'block' : 'none';
  $('#water-level-panel').style.display = mode === 'level' ? 'block' : 'none';
  if (mode === 'off') {
    clearWaterOverlay();
    updateWaterStats();
    return;
  }
  ensureWaterGrid().then(() => {
    if (mode === 'level') renderLevelOverlay();
    else if (mode === 'watershed' && w.sim) renderWaterOverlay();
    updateWaterStats();
  }).catch((err) => {
    const status = $('#water-status');
    if (status) status.textContent = `Could not load the water layer: ${err.message}`;
  });
}

function waterMapClick(latlng) {
  const w = state.water;
  if (!w || w.mode === 'off' || !window.RouseWater) return;
  if (!w.grid) {
    // The grid is still loading (a few seconds the first time). Say so
    // and start the load, instead of dropping the click silently.
    const bs = $('#water-brush-status');
    if (bs) bs.textContent = 'Still loading the elevation data — click again in a moment.';
    ensureWaterGrid().catch(() => {});
    return;
  }
  // Wall tool: first click sets the start, second click builds the wall.
  if (w.wallArm) {
    if (!w.wallStart) {
      w.wallStart = { lat: latlng.lat, lon: latlng.lng };
      const bs = $('#water-brush-status');
      if (bs) bs.textContent = 'Wall start set — click the end point.';
      return;
    }
    const start = w.wallStart;
    w.wallStart = null;
    const heightM = w.brushDelta; // the selected raise (1 / 5 / 10 m)
    const res = window.RouseWater.applyWall(w.grid, start.lat, start.lon, latlng.lat, latlng.lng, 5, heightM);
    const wall = {
      lat1: start.lat, lon1: start.lon, lat2: latlng.lat, lon2: latlng.lng,
      lengthM: res.lengthM, areaM2: res.areaM2, effWidthM: res.effWidthM, heightM,
    };
    w.walls.push(wall);
    // Draw the wall as a thick orange line on the map so it stands out.
    if (state.map) {
      const line = L.polyline([[wall.lat1, wall.lon1], [wall.lat2, wall.lon2]], { color: '#ea580c', weight: 5, opacity: 0.95 }).addTo(state.map);
      line.bindPopup(`Wall — ${wall.lengthM.toFixed(0)} m long · ${wall.areaM2.toFixed(0)} m² · ${wall.heightM} m high`);
      w.wallLines.push(line);
    }
    const bs = $('#water-brush-status');
    if (bs) bs.textContent = `Wall built — ${wall.lengthM.toFixed(0)} m long, ${wall.areaM2.toFixed(0)} m², ${wall.heightM} m high.`;
    renderWallList();
    refreshRaisedHighlight();
    state.terrainHandle?.refreshElevations?.();
    if (w.sim) recreateSim();
    if (w.mode === 'level') renderLevelOverlay();
    else if (w.sim) renderWaterOverlay();
    updateWaterStats();
    updateTerrainReadout();
    return;
  }
  if (w.brushArm !== 0) {
    const res = window.RouseWater.applyBrush(w.grid, latlng.lat, latlng.lng, w.brushRadius, w.brushArm * w.brushDelta);
    const bs = $('#water-brush-status');
    if (res.cutM3 === 0 && res.fillM3 === 0) {
      if (bs) bs.textContent = 'Brush missed the grid — try nearer the property.';
      return;
    }
    if (bs) bs.textContent = `Brush: +${res.fillM3.toFixed(1)} m³ raised, ${res.cutM3.toFixed(1)} m³ cut.`;
    // The brush reshaped the shared elevation grid — re-seat the 3D
    // terrain on it so the stroke shows there too, and highlight the
    // reshaped ground on both views.
    refreshRaisedHighlight();
    state.terrainHandle?.refreshElevations?.();
    if (w.sim) recreateSim();
    if (w.mode === 'level') renderLevelOverlay();
    else if (w.sim) renderWaterOverlay();
    updateWaterStats();
    updateTerrainReadout();
    return;
  }
  if (w.mode === 'watershed') {
    const baseGpm = parseFloat($('#water-gpm')?.value) || 50000;
    const s = { lat: latlng.lat, lon: latlng.lng, baseGpm, mult: 1, gpm: baseGpm, simId: null };
    w.sources.push(s);
    if (!w.sim) recreateSim();
    else s.simId = w.sim.addSource(s.lat, s.lon, s.gpm);
    addSourceMarker(s);
    renderSourceList();
    if (w.sim) renderWaterOverlay();
    updateWaterStats();
  }
}

// Re-draw the raised-ground highlight on both views from grid.raised
// (orange where the ground was raised, purple where it was cut).
function refreshRaisedHighlight() {
  const w = state.water;
  if (!w || !w.grid) return;
  renderRaisedOverlay();
  state.terrainHandle?.setRaisedHighlight?.(w.grid.raised);
}

function addSourceMarker(s) {
  const w = state.water;
  if (!state.map) return;
  const m = L.circleMarker([s.lat, s.lon], { radius: 6, color: '#1d4ed8', weight: 2, fillColor: '#3b82f6', fillOpacity: 0.9 }).addTo(state.map);
  m.bindPopup(`Water source — ${s.gpm.toLocaleString()} GPM`);
  s.marker = m;
  w.sourceMarkers.push(m);
}

function renderSourceList() {
  const w = state.water;
  const el = $('#water-sources');
  if (!el || !w) return;
  if (!w.sources.length) { el.innerHTML = '<p class="hint">No sources yet — click the map to add one.</p>'; return; }
  el.innerHTML = w.sources.map((s, i) =>
    `<p class="hint">#${i + 1} — ${s.lat.toFixed(5)}, ${s.lon.toFixed(5)} · ` +
    `<span data-gpm="${i}">${s.gpm.toLocaleString()} GPM</span><br>` +
    `<label style="margin:0">Boost</label> ` +
    `<input type="range" min="1" max="50" step="1" value="${s.mult}" data-mult="${i}" style="width:140px"> ` +
    `<span data-mult-val="${i}">${s.mult}×</span> ` +
    `<button class="btn small ghost" data-src="${i}">Remove</button></p>`).join('') +
    ` <button class="btn small ghost" id="btn-water-clear-src">Clear sources</button>`;
  el.querySelectorAll('[data-src]').forEach((b) => {
    b.onclick = () => removeWaterSource(parseInt(b.dataset.src, 10));
  });
  // Each source's multiplier slider: flow = base GPM × multiplier.
  // It updates the sim's source in place (setSourceGpm), so the run
  // keeps going and the source keeps its delivered total.
  el.querySelectorAll('[data-mult]').forEach((slider) => {
    slider.oninput = () => {
      const i = parseInt(slider.dataset.mult, 10);
      const s = w.sources[i];
      if (!s) return;
      s.mult = parseInt(slider.value, 10);
      s.gpm = s.baseGpm * s.mult;
      const val = el.querySelector(`[data-mult-val="${i}"]`);
      if (val) val.textContent = `${s.mult}×`;
      const gpmEl = el.querySelector(`[data-gpm="${i}"]`);
      if (gpmEl) gpmEl.textContent = `${s.gpm.toLocaleString()} GPM`;
      if (w.sim && s.simId != null) w.sim.setSourceGpm(s.simId, s.gpm);
      if (s.marker) s.marker.setPopupContent(`Water source — ${s.gpm.toLocaleString()} GPM`);
    };
  });
  const clr = $('#btn-water-clear-src');
  if (clr) clr.onclick = () => {
    w.sources = [];
    if (w.sim) recreateSim();
    w.sourceMarkers.forEach((m) => { try { state.map.removeLayer(m); } catch { /* map going away */ } });
    w.sourceMarkers = [];
    renderSourceList();
    clearWaterOverlay();
    updateWaterStats();
  };
}

// The wall list: each wall shows its length, footprint area and height.
function renderWallList() {
  const w = state.water;
  const el = $('#water-walls');
  if (!el || !w) return;
  if (!w.walls.length) { el.innerHTML = ''; return; }
  el.innerHTML = w.walls.map((wall, i) =>
    `<p class="hint">Wall #${i + 1} — ${wall.lengthM.toFixed(0)} m long · ` +
    `${wall.areaM2.toFixed(0)} m² (${(wall.areaM2 / 4046.8564224).toFixed(2)} ac) · ` +
    `${wall.heightM} m high · ${wall.effWidthM.toFixed(0)} m wide ` +
    `<button class="btn small ghost" data-wall="${i}">Remove</button></p>`).join('');
  el.querySelectorAll('[data-wall]').forEach((b) => {
    b.onclick = () => removeWall(parseInt(b.dataset.wall, 10));
  });
}

// Removing a wall only removes it from the list and the map line — the
// ground it raised stays raised (the sim has no "un-raise"), so the
// button is honest about that in the status line.
function removeWall(i) {
  const w = state.water;
  if (!w || !w.walls[i]) return;
  w.walls.splice(i, 1);
  const line = w.wallLines.splice(i, 1)[0];
  if (line && state.map) { try { state.map.removeLayer(line); } catch { /* map going away */ } }
  renderWallList();
  const bs = $('#water-brush-status');
  if (bs) bs.textContent = 'Wall removed from the list — the raised ground stays (use the brush to lower it).';
}

function removeWaterSource(i) {
  const w = state.water;
  w.sources.splice(i, 1);
  if (w.sim) recreateSim();
  const m = w.sourceMarkers.splice(i, 1)[0];
  if (m && state.map) { try { state.map.removeLayer(m); } catch { /* map going away */ } }
  renderSourceList();
  if (w.sim) renderWaterOverlay();
  updateWaterStats();
}

function depthCanvas(depths) {
  const w = state.water;
  const g = w.grid;
  const canvas = w.overlayCanvas || (w.overlayCanvas = document.createElement('canvas'));
  // Render at 2x grid resolution, bilinearly interpolating the DEPTH FIELD
  // itself (not just the colours). A cell's depth value sits at the cell
  // centre, so an output pixel centre at input-cell coordinate u is sampled
  // at fx = u - 0.5; with u = (px + 0.5) / 2 that is px / 2 - 0.25.
  // (Sampling at px / 2 instead would shift the water ~2 m east/south.)
  // The shoreline is NOT drawn from the depth field: at a steep channel
  // bank the depth jumps from 0 to metres in one cell, so the visible
  // d~1 mm contour hugs the dry cell centres and still reads as a
  // staircase (live check Dec 4: 6-9 m steps after the 2x upsampling
  // alone; Node test: that contour jogs 0.5 cells row to row). Instead the
  // edge comes from a 0/1 wet MASK, bilinearly sampled the same way: the
  // mask's mid levels straddle the true boundary whatever the depth, so
  // its m=0.35 contour jogs only 0.11 cells and sits 0.23 cells out
  // (Node test, Dec 4). Alpha = depth ramp x smoothstep(m, 0.15, 0.55):
  // a ~3 m soft fade centred on the true shoreline, and a 1-cell puddle
  // still renders as a soft blob (mask 1 at its centre). Blurring the
  // DEPTH field was tried first and rejected: one pass barely reduced the
  // jog (0.50 -> 0.48 cells) while pushing the shoreline ~2 cells out.
  const outW = g.width * 2;
  const outH = g.height * 2;
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(outW, outH);
  const data = img.data;
  const W = g.width, H = g.height;
  const n = W * H;
  const mask = w.wetMask && w.wetMask.length === n ? w.wetMask : (w.wetMask = new Float32Array(n));
  for (let k = 0; k < n; k++) mask[k] = depths[k] > 0.001 ? 1 : 0;
  for (let py = 0; py < outH; py++) {
    let fy = py / 2 - 0.25;
    if (fy < 0) fy = 0; else if (fy > H - 1) fy = H - 1;
    const y0 = Math.floor(fy), y1 = Math.min(y0 + 1, H - 1), ty = fy - y0;
    const row0 = y0 * W, row1 = y1 * W;
    const outRow = py * outW;
    for (let px = 0; px < outW; px++) {
      let fx = px / 2 - 0.25;
      if (fx < 0) fx = 0; else if (fx > W - 1) fx = W - 1;
      const x0 = Math.floor(fx), x1 = Math.min(x0 + 1, W - 1), tx = fx - x0;
      const d00 = depths[row0 + x0], d10 = depths[row0 + x1];
      const d01 = depths[row1 + x0], d11 = depths[row1 + x1];
      const d = (d00 * (1 - tx) + d10 * tx) * (1 - ty) + (d01 * (1 - tx) + d11 * tx) * ty;
      const m00 = mask[row0 + x0], m10 = mask[row0 + x1];
      const m01 = mask[row1 + x0], m11 = mask[row1 + x1];
      const m = (m00 * (1 - tx) + m10 * tx) * (1 - ty) + (m01 * (1 - tx) + m11 * tx) * ty;
      const o = (outRow + px) * 4;
      if (d > 0.0001 && m > 0.15) {
        // Depth ramp: faint fringe below 1 mm, up to 0.75 at ~5 mm, then
        // the usual rule to 0.95 for deep water. Solid royal blue.
        let a;
        if (d <= 0.001) a = (d / 0.001) * 0.35;
        else if (d < 0.005) a = 0.35 + ((d - 0.001) / 0.004) * 0.40;
        else a = Math.min(0.95, 0.75 + (d - 0.005) * 0.2);
        // Edge fade from the mask: 0 below m=0.15, 1 above m=0.55.
        const t = Math.min(1, Math.max(0, (m - 0.15) / 0.4));
        a *= t * t * (3 - 2 * t);
        data[o] = 30; data[o + 1] = 64; data[o + 2] = 175;
        data[o + 3] = Math.round(a * 255);
      } else {
        data[o + 3] = 0;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function showWaterOverlay(depths) {
  const w = state.water;
  if (!w || !w.grid || !state.map) return;
  const canvas = depthCanvas(depths);
  const bounds = [[w.grid.minLat, w.grid.minLon], [w.grid.maxLat, w.grid.maxLon]];
  if (!w.overlay) {
    w.overlay = L.imageOverlay(canvas.toDataURL(), bounds, { opacity: 1, interactive: false }).addTo(state.map);
  } else {
    w.overlay.setUrl(canvas.toDataURL());
    w.overlay.setBounds(bounds);
  }
}

function clearWaterOverlay() {
  const w = state.water;
  if (!w) return;
  if (w.overlay && state.map) { try { state.map.removeLayer(w.overlay); } catch { /* map going away */ } }
  w.overlay = null;
  state.terrainHandle?.setWaterDepths?.(null);
}

function renderWaterOverlay() {
  const w = state.water;
  if (!w || !w.sim) return;
  const depths = w.sim.depthGrid();
  showWaterOverlay(depths);
  state.terrainHandle?.setWaterDepths?.(depths);
}

// Raised-ground overlay for the flat map: paints every cell the brush
// or a wall reshaped, orange where the ground was raised and purple
// where it was cut, so reshaped ground stands out. Reads grid.raised,
// which applyBrush/applyWall accumulate (metres per cell).
function renderRaisedOverlay() {
  const w = state.water;
  if (!w || !w.grid || !state.map) return;
  const g = w.grid;
  const raised = g.raised;
  if (!raised) return;
  const canvas = w.raisedCanvas || (w.raisedCanvas = document.createElement('canvas'));
  canvas.width = g.width;
  canvas.height = g.height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(g.width, g.height);
  let any = false;
  for (let i = 0; i < raised.length; i++) {
    const r = raised[i];
    const o = i * 4;
    if (r > 0.05) {
      any = true;
      img.data[o] = 234; img.data[o + 1] = 88; img.data[o + 2] = 12; // orange
      img.data[o + 3] = Math.round(Math.min(0.9, 0.45 + r * 0.1) * 255);
    } else if (r < -0.05) {
      any = true;
      img.data[o] = 147; img.data[o + 1] = 51; img.data[o + 2] = 234; // purple
      img.data[o + 3] = Math.round(Math.min(0.9, 0.45 + (-r) * 0.1) * 255);
    } else {
      img.data[o + 3] = 0;
    }
  }
  if (!any) {
    if (w.raisedOverlay && state.map) { try { state.map.removeLayer(w.raisedOverlay); } catch { /* map going away */ } }
    w.raisedOverlay = null;
    return;
  }
  ctx.putImageData(img, 0, 0);
  const bounds = [[g.minLat, g.minLon], [g.maxLat, g.maxLon]];
  if (!w.raisedOverlay) {
    w.raisedOverlay = L.imageOverlay(canvas.toDataURL(), bounds, { opacity: 1, interactive: false }).addTo(state.map);
  } else {
    w.raisedOverlay.setUrl(canvas.toDataURL());
    w.raisedOverlay.setBounds(bounds);
  }
}

// Push whatever water is currently set (watershed depths or the level
// plane) onto the 3D view — used when the 3D terrain first loads.
function pushWaterTo3D() {
  const w = state.water;
  if (!w || w.mode === 'off' || !w.grid) return;
  if (w.mode === 'watershed' && w.sim) {
    state.terrainHandle?.setWaterDepths?.(w.sim.depthGrid());
  } else if (w.mode === 'level' && w.levelM !== null && w.levelM !== undefined) {
    const depths = new Float32Array(w.grid.elev.length);
    for (let i = 0; i < depths.length; i++) depths[i] = Math.max(0, w.levelM - w.grid.elev[i]);
    state.terrainHandle?.setWaterDepths?.(depths);
  }
}

function renderLevelOverlay() {
  const w = state.water;
  if (!w || !w.grid || w.levelM === null || w.levelM === undefined) return;
  const depths = new Float32Array(w.grid.elev.length);
  for (let i = 0; i < depths.length; i++) {
    depths[i] = Math.max(0, w.levelM - w.grid.elev[i]);
  }
  showWaterOverlay(depths);
  state.terrainHandle?.setWaterDepths?.(depths);
}

function waterTick() {
  const w = state.water;
  if (!w || !w.sim) return;
  w.sim.step(1); // 1 real second = timeScale simulated minutes
  renderWaterOverlay();
  updateWaterStats();
}

function updateWaterStats() {
  const w = state.water;
  const el = $('#water-stats');
  if (!el) return;
  if (!w || w.mode === 'off' || !w.grid) { el.textContent = ''; return; }
  if (w.mode === 'level') {
    const ls = window.RouseWater.levelStats(w.grid, w.levelM);
    el.textContent = `Water level ${w.levelM.toFixed(1)} m (${(w.levelM * 3.28084).toFixed(0)} ft) — ` +
      `flooded ${ls.floodedAreaAcres.toFixed(1)} acres on the mapped area (the property itself is ${state.project?.areaAcres ?? '?'} acres), ` +
      `${ls.volumeM3.toFixed(0)} m³ (${Math.round(ls.volumeGal).toLocaleString()} gal), ` +
      `max depth ${ls.maxDepthM.toFixed(2)} m.`;
    return;
  }
  if (!w.sim) { el.textContent = w.sources.length ? '' : 'No sources yet — click the map to add one, then Run.'; return; }
  const s = w.sim.stats();
  const dbg = state.terrainHandle?.getWaterDebug?.();
  const dbgTxt = dbg ? ` 3D water: ${dbg.wetVerts} vertices wet, deepest ${(dbg.maxDepthM * 1000).toFixed(0)} mm.` : '';
  el.textContent = `Sim time ${Math.round(s.simMinutes)} min · wet ${s.wetAreaAcres.toFixed(2)} acres · ` +
    `on the ground ${s.totalVolumeM3.toFixed(1)} m³ (${Math.round(s.totalVolumeGal).toLocaleString()} gal) · ` +
    `outflow ${s.outflowM3.toFixed(1)} m³ · max depth ${(s.maxDepthM * 1000).toFixed(0)} mm.${dbgTxt}`;
}

function updateTerrainReadout() {
  const w = state.water;
  const el = $('#water-terrain');
  if (!el) return;
  if (!w || !w.grid || !w.originalElev) { el.textContent = ''; return; }
  const d = window.RouseWater.terrainDelta(w.originalElev, w.grid);
  if (d.cutM3 === 0 && d.fillM3 === 0) { el.textContent = ''; return; }
  el.textContent = `Ground reshaped — cut ${d.cutM3.toFixed(1)} m³ (${d.cutYd3.toFixed(1)} yd³), ` +
    `fill ${d.fillM3.toFixed(1)} m³ (${d.fillYd3.toFixed(1)} yd³), net ${d.netM3.toFixed(1)} m³.`;
}

function armBrush(dir) {
  const w = ensureWater();
  // Arming the brush disarms the wall (one tool at a time).
  if (w.wallArm) { w.wallArm = false; w.wallStart = null; const wb = $('#btn-wall'); if (wb) wb.className = 'btn small'; }
  w.brushArm = w.brushArm === dir ? 0 : dir;
  // Arming the brush from a cold start: the brush needs the elevation
  // grid, which only loads once a water mode is on. Switching to
  // Watershed here is what makes the first click do something — with
  // mode 'off' and no grid, waterMapClick returned silently and the
  // brush looked dead.
  if (w.brushArm !== 0 && w.mode === 'off') setWaterMode('watershed');
  const up = $('#btn-brush-up'), down = $('#btn-brush-down');
  if (up) up.className = 'btn small' + (w.brushArm === 1 ? ' gold' : '');
  if (down) down.className = 'btn small' + (w.brushArm === -1 ? ' gold' : '');
  const bs = $('#water-brush-status');
  if (bs) bs.textContent = w.brushArm === 0 ? '' : (w.brushArm === 1 ? 'Raise armed — click the map.' : 'Lower armed — click the map.');
}

// The brush raise/lower amount is a preset: 1 m, 5 m or 10 m.
function setBrushDelta(m) {
  const w = ensureWater();
  w.brushDelta = m;
  document.querySelectorAll('[data-brush-d]').forEach((b) => {
    b.className = 'btn small' + (parseFloat(b.dataset.brushD) === m ? ' gold' : '');
  });
}

// The wall tool: click once to set the start, click again for the end.
function armWall() {
  const w = ensureWater();
  // Arming the wall disarms the brush (one tool at a time).
  if (w.brushArm !== 0) {
    w.brushArm = 0;
    const up = $('#btn-brush-up'), down = $('#btn-brush-down');
    if (up) up.className = 'btn small';
    if (down) down.className = 'btn small';
  }
  w.wallArm = !w.wallArm;
  w.wallStart = null;
  if (w.wallArm && w.mode === 'off') setWaterMode('watershed');
  const wb = $('#btn-wall');
  if (wb) wb.className = 'btn small' + (w.wallArm ? ' gold' : '');
  const bs = $('#water-brush-status');
  if (bs) bs.textContent = w.wallArm ? 'Wall armed — click the start point.' : '';
}

// Swap the property map stage between flat-satellite main (3D thumbnail)
// and 3D main (flat-satellite thumbnail). Both views stay live; the
// resize calls re-seat each renderer at its new size.
function setViewMode(mode) {
  const stage = $('#map-stage');
  if (!stage) return;
  const btn = $('#btn-view-toggle');
  if (mode === '3d') {
    stage.classList.remove('view-flat');
    stage.classList.add('view-3d');
    if (btn) btn.textContent = 'Show flat map';
    // The 3D view must be loaded before it can be the main view.
    if (!state.terrainHandle) loadTerrain3D();
  } else {
    stage.classList.remove('view-3d');
    stage.classList.add('view-flat');
    if (btn) btn.textContent = 'Show 3D';
  }
  // Let the CSS swap land, then re-seat both renderers at their new size.
  requestAnimationFrame(() => {
    state.map?.invalidateSize();
    state.terrainHandle?.resize();
  });
}

function wireWater() {
  ensureWater();
  $('#btn-water-off').onclick = () => setWaterMode('off');
  $('#btn-water-shed').onclick = () => setWaterMode('watershed');
  $('#btn-water-level').onclick = () => setWaterMode('level');
  document.querySelectorAll('#water-watershed [data-ts]').forEach((b) => {
    b.onclick = () => {
      const w = ensureWater();
      w.timeScale = parseInt(b.dataset.ts, 10);
      if (w.sim) w.sim.setTimeScale(w.timeScale);
      document.querySelectorAll('#water-watershed [data-ts]').forEach((x) => { x.className = 'btn small' + (x === b ? ' gold' : ''); });
    };
  });
  document.querySelector('#water-watershed [data-ts="5"]')?.classList.add('gold');
  $('#btn-water-run').onclick = () => {
    const w = ensureWater();
    if (!w.grid) { setWaterMode('watershed'); return; }
    if (!w.sim) recreateSim();
    if (w.running) {
      clearInterval(w.timer); w.timer = null; w.running = false;
      $('#btn-water-run').textContent = 'Run';
    } else {
      w.timer = setInterval(waterTick, 1000);
      w.running = true;
      $('#btn-water-run').textContent = 'Pause';
    }
  };
  $('#btn-water-reset').onclick = () => {
    const w = ensureWater();
    if (w.timer) { clearInterval(w.timer); w.timer = null; }
    w.running = false;
    $('#btn-water-run').textContent = 'Run';
    if (w.sim) w.sim.reset();
    clearWaterOverlay();
    updateWaterStats();
  };
  $('#water-inf').onchange = () => { if (state.water?.sim) recreateSim(); };
  $('#water-evap').onchange = () => { if (state.water?.sim) recreateSim(); };
  const range = $('#water-level-range');
  range.oninput = () => {
    const w = ensureWater();
    w.levelM = parseFloat(range.value);
    w.levelTouched = true;
    const val = $('#water-level-val');
    if (val) val.textContent = `${w.levelM.toFixed(1)} m · ${(w.levelM * 3.28084).toFixed(0)} ft`;
    renderLevelOverlay();
    updateWaterStats();
  };
  $('#btn-brush-up').onclick = () => armBrush(1);
  $('#btn-brush-down').onclick = () => armBrush(-1);
  $('#btn-wall').onclick = () => armWall();
  document.querySelectorAll('[data-brush-d]').forEach((b) => {
    b.onclick = () => setBrushDelta(parseFloat(b.dataset.brushD));
  });
  setBrushDelta(1); // default raise is 1 m
  $('#water-gpm').onchange = () => { const w = ensureWater(); w.gpm = parseFloat($('#water-gpm').value) || 50000; };
  $('#water-brush-r').onchange = () => { const w = ensureWater(); w.brushRadius = Math.max(1, parseFloat($('#water-brush-r').value) || 15); };
  $('#btn-view-toggle').onclick = () => {
    const stage = $('#map-stage');
    setViewMode(stage?.classList.contains('view-3d') ? 'flat' : '3d');
  };
  renderSourceList();
  renderWallList();
  updateWaterStats();
}

function initDetailMap() {
  const p = state.project;
  const map = L.map('detail-map', { scrollWheelZoom: false }).setView(
    [p.addressValidated.lat, p.addressValidated.lon], 13);
  const satellite = L.tileLayer(state.config.mapTileUrl, {
    attribution: state.config.mapAttribution, maxZoom: 19,
  });
  const topo = L.tileLayer(
    'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}',
    { attribution: 'USGS', maxZoom: 19 });
  satellite.addTo(map);
  L.control.layers({ 'Satellite': satellite, 'Topo map': topo }).addTo(map);
  L.control.scale({ metric: true, imperial: true, position: 'bottomleft' }).addTo(map);
  // The boundary draws in its own pane above every tile, marker and label
  // layer, so the Topo map's lines and names can never clip or cover it.
  map.createPane('boundaryPane');
  map.getPane('boundaryPane').style.zIndex = 700;
  state.map = map;
  state.mapLayers = {};
  state.mapLayers.boundary = L.geoJSON(p.polygon, {
    pane: 'boundaryPane',
    style: { color: '#16233f', weight: 2, fillOpacity: 0.02 },
  }).addTo(map);
  state.mapLayers.boundary.bringToFront();
  renderBoundaryLabels();
  map.fitBounds(state.mapLayers.boundary.getBounds().pad(0.25));
  renderDetailMarkers();
  // The map lives in the square stage; let the layout settle, then
  // re-seat the tiles at the stage's actual size.
  requestAnimationFrame(() => { try { map.invalidateSize(); } catch { /* map going away */ } });
  // Water layer clicks: add a source, or apply the brush, when the
  // water layer is on. Clicking a numbered badge still opens its popup —
  // markers do not bubble their clicks to the map.
  map.on('click', (e) => waterMapClick(e.latlng));
}

// Corner GPS + elevation labels and side-length labels for the boundary.
// Elevations come from the same free Terrarium tiles the 3D view uses;
// the labels start as coordinates only and gain elevations when they load.
function renderBoundaryLabels() {
  const map = state.map;
  if (!map) return;
  if (state.mapLayers.boundaryLabels) map.removeLayer(state.mapLayers.boundaryLabels);
  const group = L.layerGroup();
  const ring = state.project.polygon.coordinates[0].slice();
  if (ring.length > 1) {
    const last = ring[ring.length - 1];
    if (last[0] === ring[0][0] && last[1] === ring[0][1]) ring.pop();
  }
  // Corners sit just OUTSIDE the boundary (above the top edge, below
  // the bottom edge), on a different band from the side labels, and
  // pushed sideways away from the vertical line through the vertex — so
  // no line passes through them and they never cover a badge inside
  // the property. Sides sit just OUTSIDE their edge too, at the midpoint.
  const centroid = ring.reduce((c, [lon, lat]) => ({ lon: c.lon + lon / ring.length, lat: c.lat + lat / ring.length }), { lon: 0, lat: 0 });
  const cornerTips = [];
  ring.forEach(([lon, lat]) => {
    const tip = L.tooltip({
      permanent: true,
      direction: lat > centroid.lat ? 'top' : 'bottom',
      offset: L.point(lon < centroid.lon ? 75 : -75, lat > centroid.lat ? -50 : 50),
      className: 'boundary-label', interactive: false,
    })
      .setLatLng([lat, lon])
      .setContent(`${lat.toFixed(5)}, ${lon.toFixed(5)}`);
    tip.addTo(group);
    cornerTips.push({ tip, lat, lon });
  });
  for (let k = 0; k < ring.length; k++) {
    const [lon1, lat1] = ring[k];
    const [lon2, lat2] = ring[(k + 1) % ring.length];
    const midLat = (lat1 + lat2) / 2, midLon = (lon1 + lon2) / 2;
    const dx = (lon2 - lon1) * 111000 * Math.cos((midLat * Math.PI) / 180);
    const dy = (lat2 - lat1) * 111000;
    const lenM = Math.hypot(dx, dy);
    const lenFt = lenM * 3.28084;
    // Perpendicular pixel offset, outward from the centroid, so the
    // boundary line never passes through the label at any zoom.
    let off;
    if (Math.abs(dx) > Math.abs(dy)) off = L.point(0, midLat > centroid.lat ? -30 : 30);
    else off = L.point(midLon < centroid.lon ? -80 : 80, 0);
    L.tooltip({ permanent: true, direction: 'center', offset: off, className: 'boundary-label side', interactive: false })
      .setLatLng([midLat, midLon])
      .setContent(`${Math.round(lenM)} m · ${Math.round(lenFt).toLocaleString()} ft`)
      .addTo(group);
  }
  state.mapLayers.boundaryLabels = group.addTo(map);
  // Elevations, filled in when the tiles load. A failure leaves the
  // coordinates as they are — the labels never block the map.
  if (window.RouseTerrain3D?.sampleElevations) {
    window.RouseTerrain3D.sampleElevations(ring.map(([lon, lat]) => ({ lat, lon })))
      .then((elevs) => {
        cornerTips.forEach(({ tip, lat, lon }, i) => {
          if (Number.isFinite(elevs[i])) {
            tip.setContent(`${lat.toFixed(5)}, ${lon.toFixed(5)}<br>${Math.round(elevs[i])} m`);
          }
        });
      })
      .catch(() => {});
  }
}

function renderDetailMarkers() {
  const map = state.map;
  if (!map) return;
  if (state.mapLayers.markerGroup) map.removeLayer(state.mapLayers.markerGroup);
  state.mapLayers.markers = {};
  const group = L.layerGroup();
  const run = state.run;
  const ringLats = state.project?.polygon?.coordinates?.[0]?.map(([, lat]) => lat) || [];
  const ringLons = state.project?.polygon?.coordinates?.[0]?.map(([lon]) => lon) || [];
  const topLat = ringLats.length ? Math.max(...ringLats) : 0;
  const botLat = ringLats.length ? Math.min(...ringLats) : 0;
  const cenLon = ringLons.length ? (Math.min(...ringLons) + Math.max(...ringLons)) / 2 : 0;
  if (run?.results?.anomalies) {
    for (const a of run.results.anomalies) {
      if (state.visibleSpots && !state.visibleSpots.has(a.rank)) continue;
      // The badge sits up and to the right of the exact spot, joined to it
      // by a thin leader line, so the badge never covers the ground it
      // marks. The dot at the bottom centre of the icon IS the spot
      // (iconAnchor), and the popup still opens from it. Spots near the
      // top edge flip: their badge hangs BELOW the dot, inside the
      // property, so it cannot hide under the top side-length label — and
      // a flipped badge in the right half hangs to the LEFT of its dot,
      // away from the top-right corner label.
      const flip = a.lat > topLat - 0.15 * (topLat - botLat);
      const badgeLeft = flip && a.lon > cenLon;
      const dotY = flip ? 10 : 54;
      const badgeY = flip ? 47 : 17;
      const badgeX = badgeLeft ? 18 : 46;
      const icon = L.divIcon({
        className: '',
        html: `<div class="marker-leader${flip ? ' flip' : ''}${badgeLeft ? ' left' : ''}"><svg width="64" height="64" viewBox="0 0 64 64"><line x1="32" y1="${dotY}" x2="${badgeX}" y2="${badgeY}" stroke="#16233f" stroke-width="2"/><circle cx="32" cy="${dotY}" r="4" fill="#16233f" stroke="#fff" stroke-width="1.5"/></svg><div class="marker-num">${a.rank}</div></div>`,
        iconSize: [64, 64],
        iconAnchor: [32, dotY],
      });
      const marker = L.marker([a.lat, a.lon], { icon }).addTo(group);
      marker.bindPopup(
        `<strong>#${a.rank} — ${esc(a.reason)}</strong><br>` +
        `Score ${a.probability !== null ? a.probability.toFixed(3) : a.score.toFixed(2)} · ${a.pixelCount} m²<br>` +
        `<a href="#" onclick="selectAnomaly(${a.rank}, {scrollToCard:true}); return false;">See details</a>`);
      // A click on a marker is a map click too: when the brush is armed
      // or Watershed is on, it reshapes the ground / adds a source at
      // that spot instead of opening the popup. (Leaflet markers swallow
      // map clicks, so without this the brush looks dead on any flag.)
      marker.on('click', () => {
        const w = state.water;
        if (w && (w.brushArm !== 0 || w.mode === 'watershed')) {
          waterMapClick({ lat: a.lat, lng: a.lon });
          return;
        }
        selectAnomaly(a.rank);
      });
      state.mapLayers.markers[a.rank] = marker;
    }
  }
  state.mapLayers.markerGroup = group.addTo(map);
  renderSpotSelector();
}

// Which anomaly spots show on the two maps. The selection is per run —
// a new run's list starts with everything shown.
function renderSpotSelector() {
  const el = $('#spot-selector');
  if (!el) return;
  const anomalies = state.run?.results?.anomalies || [];
  if (!anomalies.length) { el.innerHTML = ''; return; }
  if (!state.visibleSpots || state.visibleSpotsRun !== state.run?.id) {
    state.visibleSpots = new Set(anomalies.map((a) => a.rank));
    state.visibleSpotsRun = state.run?.id;
  }
  el.innerHTML = `<span style="font-weight:bold">Show on map:</span> ` +
    anomalies.map((a) => {
      const on = state.visibleSpots.has(a.rank);
      return `<label style="white-space:nowrap"><input type="checkbox" data-spot="${a.rank}" ${on ? 'checked' : ''}> #${a.rank}</label>`;
    }).join(' ') +
    ` <button class="btn small ghost" id="btn-spots-all">All</button>` +
    ` <button class="btn small ghost" id="btn-spots-none">None</button>`;
  const apply = () => {
    renderDetailMarkers();
    state.terrainHandle?.setVisibleSpots?.([...state.visibleSpots]);
  };
  el.querySelectorAll('input[data-spot]').forEach((cb) => {
    cb.onchange = () => {
      const rank = parseInt(cb.dataset.spot, 10);
      if (cb.checked) state.visibleSpots.add(rank); else state.visibleSpots.delete(rank);
      apply();
    };
  });
  $('#btn-spots-all').onclick = () => {
    state.visibleSpots = new Set(anomalies.map((a) => a.rank));
    apply();
  };
  $('#btn-spots-none').onclick = () => {
    state.visibleSpots = new Set();
    apply();
  };
}

function toggleEditProject() {
  const out = $('#edit-out');
  const p = state.project;
  if (out.dataset.open === '1') { out.innerHTML = ''; out.dataset.open = ''; return; }
  out.dataset.open = '1';
  out.innerHTML = `
    <div class="card" style="margin-top:1em">
      <label>Project title</label>
      <input id="e-title" value="${esc(p.title)}">
      <label>Landowner name</label>
      <input id="e-owner" value="${esc(p.ownerName)}">
      <div class="toolbar">
        <button class="btn" id="btn-save-edit">Save changes</button>
        <button class="btn ghost" id="btn-cancel-edit">Cancel</button>
      </div>
      <p class="hint">To change the address or the boundary, delete this project and create a new one — the boundary and the validated address are fixed once analysis has run, so results always match the land they were measured on.</p>
    </div>`;
  $('#btn-cancel-edit').onclick = () => { out.innerHTML = ''; out.dataset.open = ''; };
  $('#btn-save-edit').onclick = async () => {
    try {
      const { project } = await api(`/api/projects?id=${p.id}`, {
        method: 'PATCH',
        body: { title: $('#e-title').value.trim(), ownerName: $('#e-owner').value.trim() },
      });
      state.project = project;
      renderProject();
    } catch (err) {
      out.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  };
}

async function deleteProject() {
  if (!confirm(`Delete project "${state.project.title}" and all of its runs? This cannot be undone.`)) return;
  try {
    await api(`/api/projects?id=${state.project.id}`, { method: 'DELETE' });
    location.hash = '#/';
  } catch (err) {
    $('#edit-out').innerHTML = `<div class="error">${esc(err.message)}</div>`;
  }
}

// --- PDF report -----------------------------------------------------------
async function imageToDataUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`image fetch failed (${res.status})`);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('could not read image'));
    reader.readAsDataURL(blob);
  });
}

async function downloadPdf() {
  const run = state.run;
  const p = state.project;
  const r = run.results;
  const btn = $('#btn-pdf');
  btn.disabled = true;
  btn.textContent = 'Generating PDF…';
  try {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'letter' });
    const W = 612, M = 48;
    let y = M;
    const line = (text, size = 11, gap = 16, bold = false) => {
      doc.setFont('times', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      const lines = doc.splitTextToSize(text, W - 2 * M);
      for (const ln of lines) {
        if (y > 742) { doc.addPage(); y = M; }
        doc.text(ln, M, y);
        y += gap;
      }
    };
    doc.setFont('times', 'bold');
    doc.setFontSize(20);
    doc.text(`${state.config.projectName} — Field Report`, M, y);
    y += 30;
    line(`Project: ${p.title}`, 13, 18, true);
    line(`Landowner: ${p.ownerName}`);
    line(`Address: ${p.addressValidated?.displayName || p.address}`);
    line(`Area: ${p.areaAcres} acres${p.parcel ? ` · Parcel ${p.parcel.propId}` : ''}`);
    line(`Detector version: ${run.versionLabel} · Run: ${fmtDate(run.finishedAt || run.createdAt)}`);
    line(`Candidates found: ${r.survivorsTotal} across ${run.tilesTotal} tile(s). Analysis took ${fmtDuration(run.elapsedSec)}.`);
    y += 6;
    line('How to use this report', 12, 16, true);
    line('Every item below is a candidate to check in person, not a confirmed site. On verified ground the current detector\'s top-20 hit rate is 1 in 20 — most flags are natural terrain. Visit the highest-ranked items first. Coordinates in this report are private: do not publish or share this report outside the project.');
    for (const a of r.anomalies) {
      doc.addPage();
      y = M;
      line(`#${a.rank} — ${a.reason}`, 14, 20, true);
      line(`Score: ${a.probability !== null ? a.probability.toFixed(3) : a.score.toFixed(2)} (${run.versionLabel}) · Size: ${a.pixelCount} m² (${a.bboxM}) · Mean relief: ${a.meanReliefM > 0 ? '+' : ''}${a.meanReliefM.toFixed(2)} m · Fill ratio: ${a.fillRatio.toFixed(2)} · Sky-view factor: ${a.meanSvf.toFixed(3)}`);
      line(`Why this is an anomaly: ${a.why}`);
      line(`How to find it: ${a.howToFindDetail}`);
      line(`Coordinates: ${a.lat.toFixed(5)}, ${a.lon.toFixed(5)} (private — do not publish)`);
      for (const [label, widthM] of [['Close view (200 m across)', 200], ['Medium view (300 m across)', 300], ['Wide view (1,000 m across)', 1000]]) {
        try {
          const dataUrl = await imageToDataUrl(`/api/image?lat=${a.lat}&lon=${a.lon}&width=${widthM}&size=400`);
          if (y > 560) { doc.addPage(); y = M; }
          doc.addImage(dataUrl, 'JPEG', M, y, 180, 180);
          doc.setFont('times', 'normal');
          doc.setFontSize(9);
          doc.text(label, M + 190, y + 90);
          y += 195;
        } catch {
          line(`[${label} image unavailable]`, 10, 14);
        }
      }
    }
    // Water — the water layer as set, with statistics and projections.
    // Only printed when the water layer was actually used on this visit.
    const w = state.water;
    if (w && w.grid && window.RouseWater) {
      const td = window.RouseWater.terrainDelta(w.originalElev, w.grid);
      const terrainTouched = td.cutM3 + td.fillM3 > 0;
      if (w.sources.length || w.levelTouched || terrainTouched) {
        const rates = {
          infiltrationMmHr: parseFloat($('#water-inf')?.value) || 0,
          evaporationMmHr: parseFloat($('#water-evap')?.value) || 0,
        };
        const rep = window.RouseWater.buildReport(w.grid, w.originalElev, w.sim || null, w.mode === 'level' ? w.levelM : null, {
          ...rates,
          cellSizeM: w.grid.cellSizeM,
        });
        doc.addPage();
        y = M;
        line('Water — as set', 14, 20, true);
        line(`Mode: ${w.mode === 'level' ? `water level ${w.levelM.toFixed(1)} m (${(w.levelM * 3.28084).toFixed(0)} ft)` : `watershed${w.sim ? `, ${w.sources.length} source(s) at ${w.sources.map((s) => `${s.gpm} GPM`).join(', ')}` : ''}`}`);
        line(`Assumptions: ${rep.assumptions.statement} Infiltration ${rep.assumptions.infiltrationMmHr} mm/hr, evaporation ${rep.assumptions.evaporationMmHr} mm/hr, cell ${rep.assumptions.cellSizeM.toFixed(1)} m. ${rep.assumptions.timeBase}.`);
        line(`Coverage: ${rep.coverage.wetAreaAcres.toFixed(2)} acres wet, ${rep.coverage.volumeM3.toFixed(1)} m³ (${Math.round(rep.coverage.volumeGal).toLocaleString()} gal), max depth ${rep.coverage.maxDepthM.toFixed(2)} m (${rep.coverage.maxDepthFt.toFixed(1)} ft).`);
        if (rep.flow) {
          line(`Flow: outflow ${rep.flow.outflowM3.toFixed(1)} m³ (${Math.round(rep.flow.outflowGal).toLocaleString()} gal). Sources: ${rep.flow.sources.map((s) => `${s.gpm} GPM, ${Math.round(s.totalGal).toLocaleString()} gal delivered`).join('; ') || 'none'}.`);
        }
        if (rep.terrain && terrainTouched) {
          line(`Ground reshaped: cut ${rep.terrain.cutM3.toFixed(1)} m³ (${rep.terrain.cutYd3.toFixed(1)} yd³), fill ${rep.terrain.fillM3.toFixed(1)} m³ (${rep.terrain.fillYd3.toFixed(1)} yd³), net ${rep.terrain.netM3.toFixed(1)} m³ — about ${rep.terrain.truckloadsAt10Yd3} truckloads at 10 yd³ each.`);
        }
        if (rep.projections) {
          line('Projections — if every source runs continuously:', 12, 16, true);
          for (const pr of rep.projections) {
            line(`${pr.years} year${pr.years > 1 ? 's' : ''}: ${Math.round(pr.cumulativeGal).toLocaleString()} gallons delivered. ${pr.equilibriumNote}`);
          }
        }
        y += 6;
      }
    }
    // Field guide — the same FAQ as the in-app page, so it travels with
    // the flags into the field where there may be no signal.
    doc.addPage();
    y = M;
    line('Field guide — what the flags mean', 14, 20, true);
    line('The detector only ever produces two kinds of flag: a low mound or a shallow depression. It finds shapes, not history — it cannot tell a collapsed cabin from a natural rise. That is what eyes on the ground are for.');
    y += 6;
    for (const f of FAQ) {
      line(f.title, 12, 16, true);
      line(f.body);
      y += 6;
    }
    doc.save(`${p.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-field-report.pdf`);
  } catch (err) {
    alert(`PDF generation failed: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Download PDF report';
  }
}

document.addEventListener('DOMContentLoaded', boot);
