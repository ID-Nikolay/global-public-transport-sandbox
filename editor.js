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
  const hint = document.createElement('div');
  hint.className = 'hint'; hint.hidden = true;

  mapReady.then(() => {
    map.getContainer().appendChild(hint);
    map.addSource('u-line', { type: 'geojson', data: empty });
    map.addSource('u-st', { type: 'geojson', data: empty });
    map.addSource('u-draft', { type: 'geojson', data: empty });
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

    map.on('mouseenter', 'u-st', () => { if (!drawing) map.getCanvas().style.cursor = 'grab'; });
    map.on('mouseleave', 'u-st', () => { if (!drawing && !drag) map.getCanvas().style.cursor = ''; });
    map.on('mouseenter', 'u-line', () => { if (!drawing) map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'u-line', () => { if (!drawing) map.getCanvas().style.cursor = ''; });
    map.on('mousemove', e => {
      if (!drawing) return;
      map.getCanvas().style.cursor = 'crosshair';
      mouse = [e.lngLat.lng, e.lngLat.lat];
      drawDraft();
    });
    map.on('mouseout', () => { if (drawing) { mouse = null; drawDraft(); } });

    // Move a station by dragging it.
    const startDrag = e => {
      if (drawing || (e.points && e.points.length !== 1)) return;
      const f = e.features[0];
      if (!f || !plan.stations[f.properties.id] || plan.stations[f.properties.id].ex) return;
      e.preventDefault();
      drag = f.properties.id;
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
    };
    map.on('mousedown', 'u-st', startDrag);
    map.on('touchstart', 'u-st', startDrag);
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
    drawDraft();
  }

  function drawDraft() {
    const src = map.getSource('u-draft'); if (!src) return;
    const l = cur(), last = l && plan.stations[l.stops[l.stops.length - 1]];
    src.setData(drawing && l && last && mouse
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { color: l.color }, geometry: { type: 'LineString', coordinates: [[last.lon, last.lat], mouse] } }] }
      : empty);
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
        const n = Object.values(plan.stations).filter(s => !s.ex).length + 1;
        plan.stations[id] = { name: 'New station ' + n, lon: +e.lngLat.lng.toFixed(5), lat: +e.lngLat.lat.toFixed(5) };
      }
    }
    if (l.stops[l.stops.length - 1] === id) { setDrawing(false); return; } // clicking the last station again = done
    l.stops.push(id);
    changed(true);
  }

  // Called by app.js for every map click; returns true if the editor used it.
  function onMapClick(e) {
    if (drawing) { addStop(e); return true; }
    if (!map.getLayer('u-st')) return false;
    const p = e.point, box = [[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]];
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
  function setDrawing(on) {
    drawing = !!on && !!cur();
    mouse = null;
    const l = cur();
    updateHint();
    map.getCanvas().style.cursor = drawing ? 'crosshair' : '';
    drawDraft(); renderCard();
  }

  function updateHint() {
    const l = cur();
    hint.hidden = !drawing;
    if (!drawing || !l) return;
    hint.innerHTML = l.stops.length
      ? 'Click to add stations. Click near a station to connect to it. <b>Enter</b> or click the last station: done · <b>Backspace</b>: undo'
      : (l.ext ? 'Click the station where the extension starts.' : 'Click the map to place the first station. Click near an existing station to start there.');
  }

  function select(id) {
    if (active !== id) setDrawing(false);
    active = id; drawMap(); renderList(); renderCard();
  }

  function newLine(base) {
    const n = plan.lines.length + 1;
    const l = base
      ? { id: uid('l'), name: (base.ref || base.name || 'Line') + ' extension', ref: base.ref || '', mode: base.mode, color: base.color, stops: [], ext: 1 }
      : { id: uid('l'), name: 'New line ' + n, ref: 'N' + n, mode: 'metro', color: PALETTE[(n - 1) % PALETTE.length], stops: [] };
    plan.lines.push(l);
    active = l.id;
    changed(true);
    setDrawing(true);
  }

  // true: structure changed (redraw panel); false: only a name/colour changed
  function changed(structural) {
    save(); drawMap(); renderList(); updateHint();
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
      <div class="btns">
        <button type="button" id="uDraw" class="primary">${drawing ? 'Done adding stations' : 'Add stations'}</button>
        <button type="button" id="uUndo"${l.stops.length ? '' : ' disabled'}>Undo last</button>
        <button type="button" id="uRev"${l.stops.length > 1 ? '' : ' disabled'} title="Turn the line around, so new stations go on the other end">Reverse</button>
        <button type="button" id="uDel" class="danger">Delete line</button>
      </div>`;
    updateStats();
    $('uName').addEventListener('input', e => { l.name = e.target.value || 'Line'; changed(false); });
    $('uRef').addEventListener('input', e => { l.ref = e.target.value.trim(); changed(false); });
    $('uColor').addEventListener('input', e => { l.color = e.target.value; changed(false); });
    $('uMode').addEventListener('change', e => { l.mode = e.target.value; changed(true); });
    if ($('uBuild')) $('uBuild').addEventListener('change', e => { if (e.target.value) l.build = e.target.value; else delete l.build; changed(false); });
    $('uDraw').addEventListener('click', () => setDrawing(!drawing));
    $('uUndo').addEventListener('click', undo);
    $('uRev').addEventListener('click', () => { l.stops.reverse(); changed(true); });
    armed($('uDel'), 'Click again to delete', () => {
      plan.lines = plan.lines.filter(x => x !== l); gc(); active = null; setDrawing(false); changed(true);
    });
  }

  function undo() {
    const l = cur(); if (!l || !l.stops.length) return;
    l.stops.pop(); gc(); changed(true);
    if (drawing) setDrawing(true);
  }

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
    if (!drawing || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); setDrawing(false); }
    else if (e.key === 'Backspace' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); undo(); }
  });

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
    plan = emptyPlan(); active = null; setDrawing(false); shared = false; save(); drawMap(); renderList(); renderCard(); setNote('');
    if (sim()) sim().update();
  });

  $('keepShared').addEventListener('click', () => { shared = false; save(); renderList(); setNote('Saved as your plan.'); });
  $('dropShared').addEventListener('click', () => { shared = false; plan = loadPlan(); active = null; setDrawing(false); drawMap(); renderList(); renderCard(); if (sim()) sim().update(); });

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
  renderList();
}
