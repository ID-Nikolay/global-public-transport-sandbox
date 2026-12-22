// Global Public Transport Sandbox Editor — step 2: the editor.
// Draw your own lines on top of the real network, extend existing lines,
// add, move and rename stations. Your plan is saved in this browser (one per
// city) and can be shared as a link.
{
  'use strict';

  const A = window.GPTSApp;
  const { map, mapReady, M, MODES, esc, badge } = A;
  const $ = id => document.getElementById(id);
  const PALETTE = ['#e4002b', '#0072bc', '#00a650', '#f7a600', '#8e44ad', '#ff6f59', '#00a3a6', '#a05a2c', '#e5007d', '#4d4d4d'];
  const SNAP_PX = 12;
  const sim = () => window.GPTSSim;

  const emptyPlan = () => ({ v: 1, stations: {}, lines: [], next: 1 });
  let place = null;        // city id, or null for "current map view"
  let plan = emptyPlan();
  let shared = false;      // looking at a shared plan that isn't saved yet
  let pendingCode = null;  // plan from a share link, decoded when its city opens
  let active = null;       // selected line id
  let drawing = false;
  let mouse = null;        // [lon, lat] while drawing
  let drag = null;         // station id being moved
  let drawAt = 'end';      // which end of the line new stations go on: 'end' or 'start'
  let session = null;      // the plan before this round of drawing (for Cancel)
  let ghost = null;        // { i, lon, lat }: where a click on the selected line inserts a station
  let target = null;       // while drawing: the station a click would connect to
  let helpCursor = false;
  // Undo / redo: snapshots of the whole plan (it is small).
  const hist = { undo: [], redo: [], last: null, soft: 0 };

  const uid = p => p + (plan.next++).toString(36);
  const cur = () => plan.lines.find(l => l.id === active) || null;

  // ---------- storage ----------
  const storeKey = () => 'gpts-plan:' + (place || 'view');
  function loadPlan() {
    try {
      const p = JSON.parse(localStorage.getItem(storeKey()) || 'null');
      if (p && p.v === 1 && Array.isArray(p.lines)) return p;
    } catch { /* storage unavailable */ }
    return emptyPlan();
  }
  function save() {
    if (shared) return;
    try { localStorage.setItem(storeKey(), JSON.stringify(plan)); } catch { /* storage unavailable */ }
  }

  // ---------- share links ----------
  const toB64 = buf => { let s = ''; for (const b of buf) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const fromB64 = t => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  async function encode(p) {
    const s = new Blob([JSON.stringify(p)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return toB64(new Uint8Array(await new Response(s).arrayBuffer()));
  }
  async function decode(code) {
    const s = new Blob([fromB64(code)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const p = JSON.parse(await new Response(s).text());
    if (!p || p.v !== 1 || !Array.isArray(p.lines) || typeof p.stations !== 'object') throw new Error('not a plan');
    return p;
  }

  // ---------- geometry ----------
  function km(l) {
    let d = 0, prev = null;
    for (const id of l.stops) {
      const s = plan.stations[id]; if (!s) continue;
      if (prev) {
        const r = Math.PI / 180, dLat = (s.lat - prev.lat) * r, dLon = (s.lon - prev.lon) * r;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(prev.lat * r) * Math.cos(s.lat * r) * Math.sin(dLon / 2) ** 2;
        d += 12742 * Math.asin(Math.sqrt(a));
      }
      prev = s;
    }
    return d;
  }
  const fmtKm = d => d < 10 ? d.toFixed(1) : Math.round(d).toString();
  function gc() {
    const used = new Set(plan.lines.flatMap(l => l.stops));
    for (const id of Object.keys(plan.stations)) if (!used.has(id)) delete plan.stations[id];
  }

  // ---------- map ----------
  const empty = { type: 'FeatureCollection', features: [] };
  const widthExpr = (i, extra) => ['+', ['match', ['get', 'mode'], ...MODES.flatMap(m => [m.id, m.w[i]]), 2], ['*', ['get', 'active'], 1.5], extra];
  // Toolbar on the map while drawing.
  const bar = document.createElement('div');
  bar.className = 'drawbar'; bar.hidden = true;
  bar.innerHTML = `<div class="dtop"><span class="sw"></span><b class="dname"></b></div><div class="dmsg"></div>
    <div class="dbtns"><button type="button" data-a="undo" title="Undo (Ctrl+Z)">Undo</button><button type="button" data-a="redo" title="Redo (Shift+Ctrl+Z)">Redo</button><button type="button" data-a="cancel" title="Throw away the stations added since you started">Cancel</button><button type="button" data-a="done" class="primary" title="Enter">Done</button></div>`;
  bar.addEventListener('click', e => {
    const a = e.target.closest('[data-a]'); if (!a) return;
    ({ undo, redo, cancel: cancelDrawing, done: () => setDrawing(false) })[a.dataset.a]();
  });
  // Small label next to the mouse: what a click will do.
  const tip = document.createElement('div');
  tip.className = 'maptip'; tip.hidden = true;
  function showTip(text, point) {
    tip.hidden = !text;
    if (!text) return;
    tip.textContent = text;
    tip.style.left = (point.x + 16) + 'px'; tip.style.top = (point.y + 14) + 'px';
  }

  mapReady.then(() => {
    map.getContainer().appendChild(bar);
    map.getContainer().appendChild(tip);
    map.addSource('u-line', { type: 'geojson', data: empty });
    map.addSource('u-st', { type: 'geojson', data: empty });
    map.addSource('u-draft', { type: 'geojson', data: empty });
    map.addSource('u-help', { type: 'geojson', data: empty });
    map.addLayer({ id: 'u-case', type: 'line', source: 'u-line', layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, widthExpr(0, 3), 15, widthExpr(1, 5)] } });
    map.addLayer({ id: 'u-line', type: 'line', source: 'u-line', layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, widthExpr(0, 0.6), 15, widthExpr(1, 1)] } });
    map.addLayer({ id: 'u-draft', type: 'line', source: 'u-draft',
      paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-dasharray': [1.5, 1.5], 'line-opacity': 0.8 } });
    map.addLayer({ id: 'u-st', type: 'circle', source: 'u-st',
      paint: { 'circle-color': '#fff', 'circle-stroke-color': ['get', 'color'],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 3, 16, ['case', ['==', ['get', 'active'], 1], 8, 7]],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 16, 3] } });
    map.addLayer({ id: 'u-st-label', type: 'symbol', source: 'u-st', minzoom: 11,
      layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 12.5, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-optional': true },
      paint: { 'text-color': '#14201d', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    // Helpers: "+" handles at the line ends, the insert point, the station a click connects to.
    const kind = k => ['==', ['get', 'kind'], k];
    map.addLayer({ id: 'u-help', type: 'circle', source: 'u-help',
      paint: { 'circle-color': ['case', kind('snap'), 'rgba(0,0,0,0)', kind('end'), ['get', 'color'], '#fff'],
        'circle-radius': ['case', kind('snap'), 14, kind('end'), 10, 7],
        'circle-stroke-color': ['case', kind('end'), '#fff', ['get', 'color']],
        'circle-stroke-width': ['case', kind('snap'), 3.5, 2.5] } });
    map.addLayer({ id: 'u-help-plus', type: 'symbol', source: 'u-help', filter: ['in', ['get', 'kind'], ['literal', ['end', 'add']]],
      layout: { 'text-field': '+', 'text-font': ['Noto Sans Bold'], 'text-size': ['case', kind('end'), 18, 14], 'text-allow-overlap': true, 'text-ignore-placement': true, 'text-offset': [0, -0.05] },
      paint: { 'text-color': ['case', kind('end'), '#fff', ['get', 'color']] } });

    map.on('mouseenter', 'u-st', () => { if (!drawing) map.getCanvas().style.cursor = 'grab'; });
    map.on('mouseleave', 'u-st', () => { if (!drawing && !drag) map.getCanvas().style.cursor = ''; });
    map.on('mouseenter', 'u-line', () => { if (!drawing) map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'u-line', () => { if (!drawing) map.getCanvas().style.cursor = ''; });
    map.on('mousemove', e => {
      if (drag) return;
      if (drawing) {
        map.getCanvas().style.cursor = 'crosshair';
        mouse = [e.lngLat.lng, e.lngLat.lat];
        target = snapTarget(e);
        const l = cur();
        showTip(target ? target.label : l && l.stops.length ? 'New station' : 'First station', e.point);
        drawDraft(); drawHelp();
        return;
      }
      // Not drawing: the "+" handles at the ends, or the insert point on the selected line.
      const box = [[e.point.x - 3, e.point.y - 3], [e.point.x + 3, e.point.y + 3]];
      const end = map.queryRenderedFeatures(box, { layers: ['u-help'] }).find(f => f.properties.kind === 'end');
      const g = end ? null : insertPoint(e.point);
      const was = ghost;
      ghost = g;
      if (end || g) { map.getCanvas().style.cursor = 'pointer'; helpCursor = true; }
      else if (helpCursor) { map.getCanvas().style.cursor = ''; helpCursor = false; }
      showTip(end ? 'Add stations at this end' : g ? 'Click to add a station here, or drag to place it' : '', e.point);
      if (was || g) drawHelp();
    });
    map.on('mouseout', () => {
      showTip('');
      if (drawing) { mouse = null; target = null; drawDraft(); drawHelp(); }
      else if (ghost) { ghost = null; drawHelp(); }
    });
    map.on('zoom', drawHelp);
    map.on('rotate', drawHelp);

    // Move a station by dragging it.
    const startDrag = e => {
      if (drawing || (e.points && e.points.length !== 1)) return;
      const f = e.features[0];
      if (!f || !plan.stations[f.properties.id] || plan.stations[f.properties.id].ex) return;
      e.preventDefault();
      beginDrag(f.properties.id);
    };
    function beginDrag(id) {
      drag = id; ghost = null; showTip('');
      map.getCanvas().style.cursor = 'grabbing';
      const move = ev => {
        const s = plan.stations[drag]; if (!s) return;
        s.lon = +ev.lngLat.lng.toFixed(5); s.lat = +ev.lngLat.lat.toFixed(5);
        drawMap();
      };
      const end = () => {
        map.off('mousemove', move); map.off('touchmove', move);
        map.getCanvas().style.cursor = '';
        drag = null; changed(true);
      };
      map.on('mousemove', move); map.on('touchmove', move);
      map.once('mouseup', end); map.once('touchend', end);
    }
    map.on('mousedown', 'u-st', startDrag);
    map.on('touchstart', 'u-st', startDrag);
    // Click or drag on the selected line: a new station between two others.
    map.on('mousedown', e => {
      if (drawing || drag || !ghost || e.originalEvent.button !== 0) return;
      const l = cur(); if (!l) return;
      e.preventDefault();
      const id = uid('s');
      plan.stations[id] = { name: newName(), lon: +ghost.lon.toFixed(5), lat: +ghost.lat.toFixed(5) };
      l.stops.splice(ghost.i + 1, 0, id);
      ghost = null;
      drawMap();
      beginDrag(id);
    });
    drawMap();
  });

  function drawMap() {
    if (!map.getSource('u-line')) return;
    const lines = [], pts = [], used = new Map();
    for (const l of plan.lines) {
      const c = l.stops.map(id => plan.stations[id]).filter(Boolean).map(s => [s.lon, s.lat]);
      if (c.length > 1) lines.push({ type: 'Feature', properties: { id: l.id, color: l.color, mode: l.mode, active: l.id === active ? 1 : 0 }, geometry: { type: 'LineString', coordinates: c } });
      for (const id of l.stops) { if (!used.has(id)) used.set(id, []); used.get(id).push(l); }
    }
    // the selected line's stations are drawn last (on top)
    lines.sort((a, b) => a.properties.active - b.properties.active);
    for (const [id, ls] of used) {
      const s = plan.stations[id]; if (!s) continue;
      const act = ls.find(l => l.id === active);
      pts.push({ type: 'Feature', properties: { id, name: s.name, color: (act || ls[0]).color, active: act ? 1 : 0, ex: s.ex ? 1 : 0 }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });
    }
    pts.sort((a, b) => a.properties.active - b.properties.active);
    map.getSource('u-line').setData({ type: 'FeatureCollection', features: lines });
    map.getSource('u-st').setData({ type: 'FeatureCollection', features: pts });
    drawDraft(); drawHelp();
  }

  const endId = l => drawAt === 'start' ? l.stops[0] : l.stops[l.stops.length - 1];
  const otherEndId = l => drawAt === 'start' ? l.stops[l.stops.length - 1] : l.stops[0];
  function newName() { return 'New station ' + (Object.values(plan.stations).filter(s => !s.ex).length + 1); }

  function drawDraft() {
    const src = map.getSource('u-draft'); if (!src) return;
    const l = cur(), from = l && plan.stations[endId(l)];
    const to = target ? [target.lon, target.lat] : mouse;
    src.setData(drawing && l && from && to
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { color: l.color }, geometry: { type: 'LineString', coordinates: [[from.lon, from.lat], to] } }] }
      : empty);
  }

  // "+" handles just beyond both ends of the selected line, the insert point and the snap ring.
  function drawHelp() {
    const src = map.getSource('u-help'); if (!src) return;
    const l = cur(), fs = [];
    const pt = (kind, lon, lat, extra) => fs.push({ type: 'Feature', properties: { kind, color: l.color, ...extra }, geometry: { type: 'Point', coordinates: [lon, lat] } });
    if (l && drawing && target) pt('snap', target.lon, target.lat);
    if (l && !drawing && !drag) {
      const ss = l.stops.map(id => plan.stations[id]).filter(Boolean);
      const loop = ss.length > 2 && l.stops[0] === l.stops[l.stops.length - 1];
      const handle = (s, nb, at) => {
        const p = map.project([s.lon, s.lat]);
        let dx = 1, dy = 0;
        if (nb) { const q = map.project([nb.lon, nb.lat]); dx = p.x - q.x; dy = p.y - q.y; const n = Math.hypot(dx, dy) || 1; dx /= n; dy /= n; }
        const ll = map.unproject([p.x + dx * 30, p.y + dy * 30]);
        pt('end', ll.lng, ll.lat, { at });
      };
      if (ss.length === 1) handle(ss[0], null, 'end');
      else if (ss.length > 1 && !loop) { handle(ss[ss.length - 1], ss[ss.length - 2], 'end'); handle(ss[0], ss[1], 'start'); }
      if (ghost) pt('add', ghost.lon, ghost.lat);
    }
    src.setData({ type: 'FeatureCollection', features: fs });
  }

  // Point on the selected line under the mouse (not too close to a station).
  function insertPoint(p) {
    const l = cur(); if (!l || l.stops.length < 2) return null;
    const px = l.stops.map(id => plan.stations[id]).map(s => s && map.project([s.lon, s.lat]));
    let best = null;
    for (let i = 1; i < px.length; i++) {
      const a = px[i - 1], b = px[i]; if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy; if (!len2) continue;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
      const x = a.x + t * dx, y = a.y + t * dy, d = Math.hypot(p.x - x, p.y - y);
      if (d < 8 && (!best || d < best.d)) best = { d, i, x, y };
    }
    if (!best || px.some(q => q && Math.hypot(q.x - best.x, q.y - best.y) < 14)) return null;
    const ll = map.unproject([best.x, best.y]);
    return { i: best.i - 1, lon: ll.lng, lat: ll.lat };
  }

  // While drawing: which station a click would connect to, and what that does.
  function snapTarget(e) {
    const sn = snap(e); if (!sn) return null;
    const s = sn.id ? plan.stations[sn.id] : sn.add; if (!s) return null;
    const l = cur(); if (!l) return null;
    let label = 'Connect to ' + s.name;
    if (!l.stops.length) label = 'Start at ' + s.name;
    else if (sn.id && sn.id === endId(l)) label = 'Finish the line here';
    else if (sn.id && sn.id === otherEndId(l) && l.stops.length > 2) label = 'Close the loop at ' + s.name;
    return { lon: s.lon, lat: s.lat, label };
  }

  // A click near a station connects to it instead of making a new one.
  function snap(e) {
    const p = e.point, box = [[p.x - SNAP_PX, p.y - SNAP_PX], [p.x + SNAP_PX, p.y + SNAP_PX]];
    const u = map.queryRenderedFeatures(box, { layers: ['u-st'] })[0];
    if (u) return { id: u.properties.id };
    const s = map.getLayer('st') ? map.queryRenderedFeatures(box, { layers: ['st-pill', 'st'].filter(id => map.getLayer(id)) })[0] : null;
    if (s) {
      const [lon, lat] = s.geometry.coordinates.map(v => +v.toFixed(5));
      const hit = Object.entries(plan.stations).find(([, x]) => x.ex && x.name === s.properties.name && Math.abs(x.lon - lon) < 2e-4 && Math.abs(x.lat - lat) < 2e-4);
      return hit ? { id: hit[0] } : { add: { name: s.properties.name, lon, lat, ex: 1 } };
    }
    return null;
  }

  function addStop(e) {
    const l = cur(); if (!l) return;
    const sn = snap(e);
    let id;
    if (sn && sn.id) id = sn.id;
    else {
      id = uid('s');
      if (sn && sn.add) plan.stations[id] = sn.add;
      else {
        plan.stations[id] = { name: newName(), lon: +e.lngLat.lng.toFixed(5), lat: +e.lngLat.lat.toFixed(5) };
      }
    }
    if (l.stops.length && endId(l) === id) { setDrawing(false); return; } // clicking the end station again = done
    if (drawAt === 'start') l.stops.unshift(id); else l.stops.push(id);
    target = null;
    changed(true);
  }

  // Called by app.js for every map click; returns true if the editor used it.
  function onMapClick(e) {
    if (drawing) { addStop(e); return true; }
    if (!map.getLayer('u-st')) return false;
    const p = e.point, box = [[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]];
    const end = map.queryRenderedFeatures([[p.x - 3, p.y - 3], [p.x + 3, p.y + 3]], { layers: ['u-help'] }).find(f => f.properties.kind === 'end');
    if (end) { showTip(''); setDrawing(true, end.properties.at); return true; }
    const st = map.queryRenderedFeatures(box, { layers: ['u-st'] })[0];
    if (st) { stationPopup(st.properties.id, e.lngLat); return true; }
    const ln = map.queryRenderedFeatures(box, { layers: ['u-line'] })[0];
    if (ln) { select(ln.properties.id); return true; }
    return false;
  }

  let popup = null;
  function stationPopup(id, lngLat) {
    const s = plan.stations[id]; if (!s) return;
    const ls = plan.lines.filter(l => l.stops.includes(id));
    if (popup) popup.remove();
    const html = `<div class="pop upop">
      <label>Station name<input type="text" value="${esc(s.name)}" maxlength="60"${s.ex ? ' readonly title="Existing station"' : ''}></label>
      <div class="badges">${ls.map(l => badge(l.color, l.ref || '•')).join(' ')}</div>
      ${sim() ? sim().stationHtml(id) : ''}
      <small>${s.ex ? 'Existing station. ' : 'Drag the station to move it. '}</small>
      <button type="button" class="danger">Remove from your plan</button></div>`;
    popup = new maplibregl.Popup({ maxWidth: '280px' }).setLngLat(lngLat).setHTML(html).addTo(map);
    const el = popup.getElement();
    const input = el.querySelector('input');
    input.addEventListener('input', () => { if (!s.ex) { s.name = input.value || 'Station'; changed(false); } });
    input.addEventListener('keydown', ev => { if (ev.key === 'Enter') popup.remove(); });
    el.querySelector('.danger').addEventListener('click', () => {
      for (const l of plan.lines) l.stops = l.stops.filter(x => x !== id).filter((x, i, a) => i === 0 || a[i - 1] !== x);
      gc(); popup.remove(); changed(true);
    });
    if (!s.ex) { input.focus(); input.select(); }
  }

  // ---------- panel ----------
  function setDrawing(on, at) {
    const was = drawing;
    drawing = !!on && !!cur();
    if (drawing && !was && !session) session = JSON.stringify(plan);
    if (!drawing) session = null;
    if (drawing) drawAt = at || (was ? drawAt : 'end');
    mouse = null; target = null; ghost = null;
    showTip('');
    updateHint();
    map.getCanvas().style.cursor = drawing ? 'crosshair' : '';
    drawDraft(); drawHelp(); renderCard();
  }

  function cancelDrawing() {
    const before = session;
    setDrawing(false);
    if (before && before !== hist.last) { hist.undo.push(hist.last); hist.redo = []; restore(before); }
  }

  function updateHint() {
    const l = cur();
    bar.hidden = !drawing || !l;
    if (bar.hidden) return;
    bar.querySelector('.sw').style.background = l.color;
    bar.querySelector('.dname').textContent = l.name + (l.stops.length > 1 ? ' · ' + (drawAt === 'start' ? 'adding at the start' : 'adding at the end') : '');
    bar.querySelector('.dmsg').innerHTML = l.stops.length
      ? 'Click to add a station. Click an existing station to connect to it. Click the end station or press <b>Enter</b> when done.'
      : (l.ext ? 'Click the station where the extension starts.' : 'Click the map to place the first station, or click an existing station to start there.');
    updateTools();
  }

  function updateTools() {
    for (const [a, list] of [['undo', hist.undo], ['redo', hist.redo]]) {
      const b = bar.querySelector(`[data-a="${a}"]`); if (b) b.disabled = !list.length;
      const p = $(a === 'undo' ? 'pUndo' : 'pRedo'); if (p) p.disabled = !list.length;
    }
  }

  // ---------- undo / redo ----------
  function record(structural) {
    const now = JSON.stringify(plan);
    if (hist.last === null) { hist.last = now; return; }
    if (now === hist.last) return;
    const t = Date.now();
    // typing a name or picking a colour: one undo step, not one per key
    if (!structural && hist.soft && t - hist.soft < 1500) { hist.last = now; hist.soft = t; return; }
    hist.undo.push(hist.last);
    if (hist.undo.length > 100) hist.undo.shift();
    hist.redo = []; hist.last = now; hist.soft = structural ? 0 : t;
  }
  function resetHistory() { hist.undo = []; hist.redo = []; hist.last = JSON.stringify(plan); hist.soft = 0; updateTools(); }
  function restore(json) {
    plan = JSON.parse(json); hist.last = json; hist.soft = 0;
    if (popup) popup.remove();
    if (!cur()) { active = null; drawing = false; session = null; }
    target = null; ghost = null;
    save(); drawMap(); renderList(); renderCard(); updateHint(); updateTools();
    if (sim()) sim().update();
  }
  function undo() { if (!hist.undo.length) return; hist.redo.push(hist.last); restore(hist.undo.pop()); }
  function redo() { if (!hist.redo.length) return; hist.undo.push(hist.last); restore(hist.redo.pop()); }

  function select(id) {
    if (active !== id) setDrawing(false);
    active = id; ghost = null; drawMap(); renderList(); renderCard();
  }

  function newLine(base) {
    if (drawing) setDrawing(false);
    session = JSON.stringify(plan); // Cancel removes the new line again
    const n = plan.lines.length + 1;
    const l = base
      ? { id: uid('l'), name: (base.ref || base.name || 'Line') + ' extension', ref: base.ref || '', mode: base.mode, color: base.color, stops: [], ext: 1 }
      : { id: uid('l'), name: 'New line ' + n, ref: 'N' + n, mode: 'metro', color: PALETTE[(n - 1) % PALETTE.length], stops: [] };
    plan.lines.push(l);
    active = l.id;
    changed(true);
    setDrawing(true, 'end');
  }

  // true: structure changed (redraw panel); false: only a name/colour changed
  function changed(structural) {
    record(structural);
    save(); drawMap(); renderList(); updateHint(); updateTools();
    if (structural) renderCard(); else updateStats();
    if (sim()) sim().update();
  }

  function renderList() {
    $('ulist').innerHTML = plan.lines.length
      ? '<ul>' + plan.lines.map(l => `<li><button type="button" class="ln${l.id === active ? ' on' : ''}" data-u="${esc(l.id)}">${badge(l.color, l.ref || '•')}<span class="nm">${esc(l.name)}<small class="stat">${l.stops.length} stations · ${fmtKm(km(l))} km${sim() ? sim().listStats(l) : ''}</small></span></button></li>`).join('') + '</ul>'
      : '<p class="empty">No lines yet. Start a new line, or pick a line below and extend it.</p>';
    $('planTools').hidden = !plan.lines.length;
    $('sharedBar').hidden = !shared;
  }

  function updateStats() {
    const l = cur(), el = $('ustats');
    if (l && el) el.textContent = `${l.stops.length} stations · ${fmtKm(km(l))} km`;
    const sx = $('usim');
    if (l && sx) sx.innerHTML = sim() ? sim().lineDetail(l) : '';
  }

  function renderCard() {
    const l = cur(), card = $('ucard');
    if (!l) { card.hidden = true; card.innerHTML = ''; return; }
    card.hidden = false;
    card.innerHTML = `
      <div class="grid">
        <label class="wide">Name<input id="uName" type="text" maxlength="60" value="${esc(l.name)}"></label>
        <label>Label<input id="uRef" type="text" maxlength="6" value="${esc(l.ref)}"></label>
        <label>Colour<input id="uColor" type="color" value="${esc(l.color)}"></label>
        <label class="wide">Type<select id="uMode">${MODES.map(m => `<option value="${m.id}"${m.id === l.mode ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label>
        ${sim() ? `<label class="wide">Built as<select id="uBuild">${sim().buildOptions(l)}</select></label>` : ''}
      </div>
      <p id="ustats" class="ustats"></p>
      <p id="usim" class="usim"></p>
      ${l.stops.length > 1 && !drawing ? '<p class="uhelp">On the map: <b>+</b> at either end adds stations there · click the line to add a station in between · drag a station to move it</p>' : ''}
      <div class="btns">
        <button type="button" id="uDraw" class="primary">${drawing ? 'Done adding stations' : 'Add stations'}</button>
        <button type="button" id="uRev"${l.stops.length > 1 ? '' : ' disabled'} title="Turn the line around, so new stations go on the other end">Reverse</button>
        <button type="button" id="uDel" class="danger">Delete line</button>
      </div>`;
    updateStats();
    $('uName').addEventListener('input', e => { l.name = e.target.value || 'Line'; changed(false); });
    $('uRef').addEventListener('input', e => { l.ref = e.target.value.trim(); changed(false); });
    $('uColor').addEventListener('input', e => { l.color = e.target.value; changed(false); });
    $('uMode').addEventListener('change', e => { l.mode = e.target.value; changed(true); });
    if ($('uBuild')) $('uBuild').addEventListener('change', e => { if (e.target.value) l.build = e.target.value; else delete l.build; changed(false); });
    $('uDraw').addEventListener('click', () => setDrawing(!drawing, 'end'));
    $('uRev').addEventListener('click', () => { l.stops.reverse(); changed(true); });
    armed($('uDel'), 'Click again to delete', () => {
      plan.lines = plan.lines.filter(x => x !== l); gc(); active = null; setDrawing(false); changed(true);
    });
  }

  // Tip under the card: the ways to change the selected line on the map.

  // Two-click confirmation for destructive buttons (no browser dialogs).
  function armed(btn, label, action) {
    const orig = btn.textContent; let timer = null;
    btn.addEventListener('click', () => {
      if (btn.dataset.armed) { clearTimeout(timer); action(); return; }
      btn.dataset.armed = '1'; btn.textContent = label;
      timer = setTimeout(() => { delete btn.dataset.armed; btn.textContent = orig; }, 3000);
    });
  }

  function setNote(text) { $('planNote').textContent = text || ''; }

  // ---------- places (city or current view) ----------
  async function setPlace(id) {
    setDrawing(false);
    if (popup) popup.remove();
    place = id; active = null; shared = false;
    plan = loadPlan();
    if (pendingCode) {
      const code = pendingCode; pendingCode = null;
      try {
        plan = await decode(code); shared = true;
        if (!place) fitPlan();
      } catch { setNote('That share link is broken.'); }
      history.replaceState(null, '', location.pathname + (place ? '#' + place : ''));
    }
    resetHistory();
    drawMap(); renderList(); renderCard();
    if (sim()) sim().setPlace(place);
  }

  function fitPlan() {
    const pts = Object.values(plan.stations);
    if (!pts.length) return;
    const b = new maplibregl.LngLatBounds();
    for (const s of pts) b.extend([s.lon, s.lat]);
    mapReady.then(() => map.fitBounds(b, { padding: 60, maxZoom: 14, duration: 0 }));
  }

  // ---------- events ----------
  $('newLine').addEventListener('click', () => newLine());
  $('ulist').addEventListener('click', e => {
    const b = e.target.closest('[data-u]'); if (!b) return;
    select(active === b.dataset.u ? null : b.dataset.u);
    const l = cur();
    if (l && l.stops.length) {
      const b2 = new maplibregl.LngLatBounds();
      for (const id of l.stops) { const s = plan.stations[id]; if (s) b2.extend([s.lon, s.lat]); }
      map.fitBounds(b2, { padding: 80, maxZoom: 14, duration: 600 });
    }
  });

  document.addEventListener('keydown', e => {
    if (document.body.dataset.view === 'grid' || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (!drawing) return;
    if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); setDrawing(false); }
    else if (e.key === 'Backspace') { e.preventDefault(); undo(); }
  });
  $('pUndo').addEventListener('click', undo);
  $('pRedo').addEventListener('click', redo);

  $('share').addEventListener('click', async () => {
    try {
      const code = await encode(plan);
      const url = location.origin + location.pathname + '#' + (place || 'view') + '/plan=' + code;
      $('shareUrl').value = url; $('shareBox').hidden = false;
      try { await navigator.clipboard.writeText(url); setNote('Link copied.'); } catch { setNote('Copy the link below.'); }
      $('shareUrl').select();
    } catch { setNote('Sharing isn’t supported in this browser.'); }
  });

  $('download').addEventListener('click', () => {
    const features = [];
    for (const l of plan.lines) {
      const ss = l.stops.map(id => plan.stations[id]).filter(Boolean);
      const r = sim() && sim().lineResult(l.id);
      const extra = r ? { built_as: r.build, cost_eur_million: Math.round(r.cost), people_reached: Math.round(r.pop), people_newly_reached: Math.round(r.popNew), riders_per_day: Math.round(r.riders) } : {};
      if (ss.length > 1) features.push({ type: 'Feature', properties: { kind: 'line', name: l.name, ref: l.ref, mode: l.mode, colour: l.color, km: +km(l).toFixed(2), stations: ss.map(s => s.name), ...extra }, geometry: { type: 'LineString', coordinates: ss.map(s => [s.lon, s.lat]) } });
    }
    for (const [id, s] of Object.entries(plan.stations)) {
      const r = sim() && sim().stationResult(id);
      const extra = r ? { people_within_walking_distance: Math.round(r.pop), people_newly_reached: Math.round(r.popNew), riders_per_day: Math.round(r.riders) } : {};
      features.push({ type: 'Feature', properties: { kind: 'station', name: s.name, existing: !!s.ex, ...extra }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });
    }
    const blob = new Blob([JSON.stringify({ type: 'FeatureCollection', features }, null, 1)], { type: 'application/geo+json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'plan-' + (place || 'map') + '.geojson';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  armed($('clearPlan'), 'Click again to clear', () => {
    setDrawing(false); plan = emptyPlan(); active = null; shared = false; setNote('');
    changed(true); setNote('Plan cleared. Undo brings it back.');
  });

  $('keepShared').addEventListener('click', () => { shared = false; save(); renderList(); setNote('Saved as your plan.'); });
  $('dropShared').addEventListener('click', () => { setDrawing(false); shared = false; plan = loadPlan(); active = null; resetHistory(); drawMap(); renderList(); renderCard(); if (sim()) sim().update(); });

  window.GPTSEditor = {
    onMapClick,
    setPlace,
    openShared(code) { pendingCode = code; },
    extendLine(base) { newLine(base); },
    get drawing() { return drawing; },
    // used by sim.js
    get plan() { return plan; },
    changed() { changed(true); },
    refreshStats() { renderList(); updateStats(); },
    showLine(id) {
      select(id);
      const l = cur();
      if (l && l.stops.length) {
        const b = new maplibregl.LngLatBounds();
        for (const sid of l.stops) { const s = plan.stations[sid]; if (s) b.extend([s.lon, s.lat]); }
        map.fitBounds(b, { padding: 80, maxZoom: 14, duration: 600 });
      }
    }
  };
  renderList(); resetHistory();
}
