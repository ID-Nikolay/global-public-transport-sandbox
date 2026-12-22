// Global Public Transport Sandbox Editor — step 1: network viewer.
// Starter cities load from prepared files in data/ (built by GitHub Actions);
// any other area loads live from OpenStreetMap via the Overpass API.
{
  'use strict';

  const { OVERPASS, MODES, M, STATUS, buildQuery, processData } = window.GPTSNet;
  const CACHE_VERSION = 3;

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtMB = n => (n / 1048576).toFixed(1) + ' MB';
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const state = { cityId: null, label: '', data: null, on: new Set(MODES.filter(m => m.on).map(m => m.id)), sel: null, q: '', seq: 0 };

  // ---------- colours ----------
  const ctx = document.createElement('canvas').getContext('2d');
  function validColor(c, fallback) {
    if (!c) return fallback;
    c = String(c).trim();
    if (/^[0-9a-f]{6}$/i.test(c)) c = '#' + c;
    if (!CSS.supports('color', c)) return fallback;
    ctx.fillStyle = '#000'; ctx.fillStyle = c;
    return ctx.fillStyle; // normalised to #rrggbb
  }
  function textOn(hex) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) return '#fff';
    const [r, g, b] = m.slice(1).map(x => parseInt(x, 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? '#14201d' : '#fff';
  }
  const badge = (color, text) => `<span class="badge" style="background:${esc(color)};color:${textOn(color)}">${esc(text)}</span>`;

  // ---------- Overpass ----------
  async function fetchOverpass(query, onProgress) {
    let lastErr;
    for (let round = 0; round < 3; round++) {
     if (round) await sleep(8000 * round);
     for (const url of OVERPASS) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query)
        });
        if (!res.ok) throw new Error('server answered ' + res.status);
        const reader = res.body.getReader();
        const chunks = []; let n = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value); n += value.length; onProgress(n);
        }
        const json = JSON.parse(await new Blob(chunks).text());
        if (!Array.isArray(json.elements)) throw new Error('unexpected answer');
        if (json.remark && /error|timed out|out of memory/i.test(json.remark)) throw new Error(json.remark);
        return json;
      } catch (e) {
        lastErr = e;
        onProgress(-1);
      }
     }
    }
    throw lastErr;
  }

  // Prepared city file from data/ (built by the GitHub Actions pipeline).
  async function fetchCityFile(id, onProgress) {
    const res = await fetch('data/' + encodeURIComponent(id) + '.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('no prepared file (' + res.status + ')');
    const reader = res.body.getReader();
    const chunks = []; let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); n += value.length; onProgress(n);
    }
    return JSON.parse(await new Blob(chunks).text());
  }

  // ---------- browser cache (IndexedDB) ----------
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('gpts', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('c');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function cacheGet(k) {
    try {
      const db = await idb();
      return await new Promise(res => { const q = db.transaction('c').objectStore('c').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); });
    } catch { return null; }
  }
  async function cachePut(k, v) { try { const db = await idb(); db.transaction('c', 'readwrite').objectStore('c').put(v, k); } catch { /* cache is optional */ } }

  // ---------- map ----------
  const map = new maplibregl.Map({
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/positron',
    center: [10, 48], zoom: 4,
    attributionControl: { compact: true }
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl(), 'bottom-right');
  const mapReady = new Promise(res => map.on('load', res));
  // Used by editor.js
  window.GPTSApp = { map, mapReady, M, MODES, esc, badge };
  const editor = () => window.GPTSEditor;
  const grid = () => window.GPTSGrid;
  const empty = { type: 'FeatureCollection', features: [] };
  const widthExpr = i => ['match', ['get', 'mode'], ...MODES.flatMap(m => [m.id, m.w[i]]), 2];
  const width = ['interpolate', ['linear'], ['zoom'], 9, widthExpr(0), 15, widthExpr(1)];
  // Lines sharing a track sit side by side: "off" is the line's slot on that track.
  const offset = ['interpolate', ['linear'], ['zoom'], 9, ['*', ['coalesce', ['get', 'off'], 0], 2.4], 15, ['*', ['coalesce', ['get', 'off'], 0], 6.5]];
  const PLANNED = ['literal', ['construction', 'proposed']];
  const planned = ['in', ['coalesce', ['get', 'status'], ''], PLANNED];
  const statusText = s => STATUS[s] ? ' · ' + STATUS[s] : '';

  // Interchange pills (see stationPills in network.js). Drawn as images at the
  // size for zoom 15, where neighbouring lines are SLOT px apart, and scaled
  // with the zoom exactly like the line offsets above, so they keep covering
  // every line. Outlines go in one layer and fills in the next, so pills that
  // overlap (lines crossing) merge into one shape.
  // Connectors between the pills of one station are thinner than the pills,
  // like on the London Tube map: round stations joined by a short white bar
  // with a black edge, so the station reads as one clean "dumbbell".
  const SLOT = 6.5, PILL_T = 16, PILL_EDGE = 2.5, PILL_MAX = 24, LINK_T = 9;
  const pillSize = ['interpolate', ['linear'], ['zoom'], 9, 2.4 / SLOT, 15, 1];
  const pillOffset = ['match', ['get', 'c2'], ...Array.from({ length: 97 }, (_, i) => [i - 48, ['literal', [(i - 48) * SLOT / 2, 0]]]).flat(), ['literal', [0, 0]]];
  function pillImage(k, inset, color) {
    const r = 2, w = (k * SLOT + PILL_T) * r, h = PILL_T * r;
    const c = document.createElement('canvas'); c.width = Math.ceil(w); c.height = h;
    const g = c.getContext('2d');
    const i = inset * r, rad = (h - 2 * i) / 2;
    g.fillStyle = color;
    g.beginPath(); g.roundRect(i, i, w - 2 * i, h - 2 * i, rad); g.fill();
    return { image: g.getImageData(0, 0, c.width, c.height), pixelRatio: r };
  }

  mapReady.then(() => {
    map.addSource('net', { type: 'geojson', data: empty });
    map.addSource('st', { type: 'geojson', data: empty });
    map.addSource('sp', { type: 'geojson', data: empty });
    for (let k = 0; k <= PILL_MAX; k++) {
      for (const [name, inset, color] of [['stp-o-', 0, '#14201d'], ['stp-f-', PILL_EDGE, '#fff'], ['stp-g-', PILL_EDGE, '#e9ecea']]) {
        const { image, pixelRatio } = pillImage(k, inset, color);
        map.addImage(name + k, image, { pixelRatio });
      }
    }
    const sortKey = ['match', ['get', 'mode'], ...MODES.flatMap(m => [m.id, m.sort]), 0];
    // Planned and under-construction lines: striped (dashed).
    map.addLayer({ id: 'lines-plan', type: 'line', source: 'net', filter: planned,
      layout: { 'line-join': 'round', 'line-cap': 'butt', 'line-sort-key': sortKey },
      paint: { 'line-color': ['get', 'color'], 'line-width': width, 'line-offset': offset, 'line-dasharray': [2, 1.6], 'line-opacity': 0.95 } });
    // Lines in service (including ones with service suspended for works).
    map.addLayer({ id: 'lines', type: 'line', source: 'net', filter: ['!', planned],
      layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': sortKey },
      paint: { 'line-color': ['get', 'color'], 'line-width': width, 'line-offset': offset, 'line-opacity': 0.95 } });
    map.addLayer({ id: 'lines-hl', type: 'line', source: 'net', filter: ['==', ['get', 'key'], ''],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4, 15, 10], 'line-offset': offset } });
    map.addLayer({ id: 'st', type: 'circle', source: 'st', minzoom: 10.5,
      paint: { 'circle-color': ['case', planned, '#e9ecea', '#fff'], 'circle-stroke-color': ['get', 'color'], 'circle-stroke-opacity': ['case', planned, 0.75, 1],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'big'], 1], 3, 2], 16, ['case', ['==', ['get', 'big'], 1], 7, 5]],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 1.2, 16, 2.5] } });
    const pillLayout = img => ({ 'icon-image': img, 'icon-size': pillSize, 'icon-rotate': ['get', 'b'], 'icon-offset': pillOffset,
      'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true });
    const isPt = ['==', ['geometry-type'], 'Point'], isLn = ['==', ['geometry-type'], 'LineString'];
    const linkWidth = t => ['interpolate', ['linear'], ['zoom'], 9, t * 2.4 / SLOT, 15, t];
    map.addLayer({ id: 'st-link-o', type: 'line', source: 'sp', minzoom: 10.5, filter: isLn,
      layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': '#14201d', 'line-width': linkWidth(LINK_T) } });
    map.addLayer({ id: 'st-pill-o', type: 'symbol', source: 'sp', minzoom: 10.5, filter: isPt,
      layout: pillLayout(['concat', 'stp-o-', ['to-string', ['get', 'k']]]) });
    map.addLayer({ id: 'st-link', type: 'line', source: 'sp', minzoom: 10.5, filter: isLn,
      layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': ['case', planned, '#e9ecea', '#fff'], 'line-width': linkWidth(LINK_T - 2 * PILL_EDGE) } });
    map.addLayer({ id: 'st-pill', type: 'symbol', source: 'sp', minzoom: 10.5, filter: isPt,
      layout: pillLayout(['concat', ['case', planned, 'stp-g-', 'stp-f-'], ['to-string', ['get', 'k']]]) });
    map.addLayer({ id: 'st-label', type: 'symbol', source: 'st', minzoom: 13,
      layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
      paint: { 'text-color': '#14201d', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

    for (const id of ['lines', 'lines-plan', 'lines-hl', 'st', 'st-pill', 'st-link']) {
      map.on('mouseenter', id, () => { if (!(editor() && editor().drawing)) map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', id, () => { if (!(editor() && editor().drawing)) map.getCanvas().style.cursor = ''; });
    }
    map.on('click', e => {
      if (editor() && editor().onMapClick(e)) return;
      const pad = 6;
      const box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
      const st = map.queryRenderedFeatures(box, { layers: ['st-pill', 'st-link', 'st'] })[0];
      let html = '';
      if (st) {
        const p = st.properties;
        html = `<div class="pop"><h4>${esc(p.name)}</h4><small>${esc(String(p.modes).split(',').map(m => M[m] ? M[m].label : m).join(' · ') + statusText(p.status))}</small></div>`;
      } else {
        const seen = new Set(); const rows = [];
        for (const f of map.queryRenderedFeatures(box, { layers: ['lines-hl', 'lines', 'lines-plan'] })) {
          const p = f.properties;
          if (seen.has(p.key)) continue; seen.add(p.key);
          rows.push(`<div>${badge(p.color, p.ref || '•')}<span>${esc(p.name || p.network)}<br><small>${esc(M[p.mode].label)}${p.operator ? ' · ' + esc(p.operator) : ''}${esc(statusText(p.status))}</small></span></div>`);
          if (rows.length >= 6) break;
        }
        if (rows.length) html = `<div class="pop">${rows.join('')}</div>`;
      }
      if (html) new maplibregl.Popup({ maxWidth: '320px' }).setLngLat(e.lngLat).setHTML(html).addTo(map);
    });
  });

  // ---------- UI ----------
  function setStatus(html, err) { const s = $('status'); s.innerHTML = html; s.classList.toggle('err', !!err); }

  function renderCities() {
    $('cities').innerHTML = window.CITIES.map(c =>
      `<button type="button" class="chip${state.cityId === c.id ? ' on' : ''}" data-id="${esc(c.id)}" title="${esc(c.country)}">${esc(c.name)}</button>`).join('');
  }

  function renderModes() {
    const counts = {};
    for (const l of state.data ? state.data.lines : []) counts[l.mode] = (counts[l.mode] || 0) + 1;
    $('modes').innerHTML = MODES.map(m =>
      `<label class="mode"><input type="checkbox" data-mode="${m.id}"${state.on.has(m.id) ? ' checked' : ''}><span class="sw" style="background:${m.color}"></span>${esc(m.label)}<span class="n">${state.data ? (counts[m.id] || 0) : ''}</span></label>`).join('');
  }

  const natural = (a, b) => (a.ref || a.name).localeCompare(b.ref || b.name, undefined, { numeric: true, sensitivity: 'base' });
  function renderList() {
    if (!state.data) { $('list').innerHTML = ''; return; }
    const q = state.q.trim().toLowerCase();
    let html = '';
    for (const m of MODES) {
      if (!state.on.has(m.id)) continue;
      const ls = state.data.lines.filter(l => l.mode === m.id && (!q || (l.ref + ' ' + l.name + ' ' + l.network).toLowerCase().includes(q))).sort(natural);
      if (!ls.length) continue;
      html += `<h3>${esc(m.label)} · ${ls.length}</h3><ul>` + ls.slice(0, 500).map(l =>
        `<li><button type="button" class="ln${state.sel === l.key ? ' on' : ''}" data-k="${esc(l.key)}">${badge(l.color, l.ref || '•')}<span class="nm">${esc(l.name || l.network)}${STATUS[l.status] ? `<small class="stat">${esc(STATUS[l.status])}</small>` : ''}</span></button></li>`).join('') + '</ul>';
    }
    $('list').innerHTML = html || `<p class="empty">${q ? 'No lines match your search.' : 'No lines for the selected modes.'}</p>`;
    $('clearSel').hidden = !state.sel;
    $('extendSel').hidden = !state.sel;
  }

  function applyFilter() {
    if (!map.getLayer('lines')) return;
    const modes = ['in', ['get', 'mode'], ['literal', [...state.on]]];
    map.setFilter('lines', ['all', modes, ['!', planned]]);
    map.setFilter('lines-plan', ['all', modes, planned]);
    // Interchanges are drawn as pills, the others as circles.
    map.setFilter('st', ['all', modes, ['!=', ['get', 'pill'], 1]]);
    const anyMode = ['any', ...[...state.on].map(m => ['in', m, ['get', 'modes']])];
    const isPt = ['==', ['geometry-type'], 'Point'];
    for (const id of ['st-pill-o', 'st-pill']) map.setFilter(id, ['all', isPt, anyMode]);
    for (const id of ['st-link-o', 'st-link']) map.setFilter(id, ['all', ['!', isPt], anyMode]);
    map.setFilter('st-label', modes);
    map.setFilter('lines-hl', ['==', ['get', 'key'], state.sel || '']);
    map.setPaintProperty('lines', 'line-opacity', state.sel ? 0.2 : 0.95);
    map.setPaintProperty('lines-plan', 'line-opacity', state.sel ? 0.2 : 0.95);
  }

  async function show(d) {
    // Normalise colours (named CSS colours -> hex) so badges get readable text.
    for (const l of d.lines) l.color = validColor(l.color, M[l.mode].color);
    for (const f of d.net.features) f.properties.color = validColor(f.properties.color, M[f.properties.mode].color);
    state.data = d; state.sel = null; state.loaded = state.loading;
    await mapReady;
    map.getSource('net').setData(d.net);
    // Files built before interchange pills existed have none: those keep circles.
    if (!d.sp) for (const f of d.st.features) delete f.properties.pill;
    map.getSource('st').setData(d.st);
    map.getSource('sp').setData(d.sp || empty);
    renderModes(); renderList(); applyFilter();
    if (window.GPTSSim) window.GPTSSim.update();  // existing stations: who already lives near one
  }

  function summary(d, ts, note, refresh) {
    const date = new Date(ts).toLocaleDateString();
    return `${esc(state.label)}: ${d.lines.length} lines, ${d.st.features.length} stations. Data from ${esc(date)}${note ? ' ' + note : ''}.` +
      (refresh ? ' <button type="button" id="refresh">Refresh</button>' : '');
  }

  function progress(seq, label) {
    const t0 = Date.now(); const p = { bytes: 0, retry: false, live: false };
    const tick = () => {
      if (seq !== state.seq) return;
      const s = Math.round((Date.now() - t0) / 1000);
      const msg = p.bytes ? 'Downloading ' + esc(label) + '… ' + fmtMB(p.bytes)
        : p.live ? 'Asking OpenStreetMap for ' + esc(label) + '’s network… ' + s + ' s' : 'Opening ' + esc(label) + '…';
      setStatus(msg + (p.retry ? ' (servers busy, retrying)' : '') + '<div class="bar"><i></i></div>');
    };
    tick(); p.timer = setInterval(tick, 1000);
    return p;
  }

  // Live load from Overpass (any area). Cached in the browser.
  async function loadLive(seq, cacheKey, label, bbox, force, p) {
    if (!force) {
      const hit = await cacheGet(cacheKey);
      if (seq !== state.seq) return;
      if (hit && hit.v === CACHE_VERSION) { await show(hit.d); setStatus(summary(hit.d, hit.ts, '(saved in your browser)', true)); return; }
    }
    p.live = true; p.bytes = 0;
    const json = await fetchOverpass(buildQuery(bbox), n => { if (n < 0) { p.retry = true; p.bytes = 0; } else p.bytes = n; });
    if (seq !== state.seq) return;
    setStatus('Drawing the network…');
    const d = processData(json);
    const ts = Date.now();
    cachePut(cacheKey, { v: CACHE_VERSION, ts, d });
    await show(d);
    setStatus(summary(d, ts, '(live from OpenStreetMap)', true));
  }

  async function load(opts) {
    const seq = ++state.seq;
    state.label = opts.label;
    state.loading = opts.cacheKey; // the network being loaded (state.data is the old one until it arrives)
    const p = progress(seq, opts.label);
    try {
      if (opts.cityId && !opts.force) {
        try {
          const file = await fetchCityFile(opts.cityId, n => { p.bytes = n; });
          if (seq !== state.seq) return;
          await show(file);
          setStatus(summary(file, file.generated, '(updated weekly)', false));
          return;
        } catch { /* no prepared file yet: fall back to live data */ }
      }
      await loadLive(seq, opts.cacheKey, opts.label, opts.bbox, opts.force, p);
    } catch (e) {
      if (seq === state.seq) setStatus(`Couldn’t load ${esc(opts.label)}: ${esc(e.message || e)}. The free OpenStreetMap servers are busy right now. <button type="button" id="refresh">Try again</button>`, true);
    } finally { clearInterval(p.timer); }
  }

  let lastLoad = null;
  function selectCity(id) {
    const c = window.CITIES.find(c => c.id === id);
    if (!c) return;
    state.cityId = id; renderCities();
    if (editor()) editor().setPlace(id);
    if (grid()) grid().setPlace(id, c.name);
    const [s, w, n, e] = c.bbox;
    mapReady.then(() => map.fitBounds([[w, s], [e, n]], { padding: 20, duration: 900 }));
    const opts = { cityId: id, cacheKey: 'city:' + id, label: c.name, bbox: c.bbox };
    lastLoad = () => load({ ...opts, force: true });
    load(opts);
  }

  // ---------- events ----------
  $('cities').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    if (location.hash === '#' + b.dataset.id) selectCity(b.dataset.id); else location.hash = b.dataset.id;
  });
  // #vienna  or  #vienna/plan=…  (a shared plan)
  function readHash() {
    const [city, extra] = decodeURIComponent(location.hash.slice(1)).split('/');
    if (extra && extra.startsWith('plan=') && editor()) editor().openShared(extra.slice(5));
    if (extra && extra.startsWith('grid=') && grid()) grid().openShared(extra.slice(5));
    return city;
  }
  window.addEventListener('hashchange', () => {
    const city = readHash();
    if (city === 'view') { if (editor()) editor().setPlace(null); if (grid()) grid().setPlace(null); } else selectCity(city);
  });

  $('loadView').addEventListener('click', () => {
    if (map.getZoom() < 9.5) { setStatus('Zoom in to city level first, then load the current view.', true); return; }
    const b = map.getBounds();
    const bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(x => +x.toFixed(3));
    state.cityId = null; renderCities();
    if (location.hash) history.replaceState(null, '', location.pathname);
    if (editor()) editor().setPlace(null);
    const key = 'view:' + bbox.join(',');
    // each area gets its own grid map (not one shared "this area" map)
    if (grid()) grid().setPlace(key, 'This area');
    const opts = { cacheKey: key, label: 'this area', bbox };
    lastLoad = () => load({ ...opts, force: true });
    load(opts);
  });

  $('status').addEventListener('click', e => { if (e.target.id === 'refresh' && lastLoad) lastLoad(); });

  $('modes').addEventListener('change', e => {
    const m = e.target.dataset.mode; if (!m) return;
    if (e.target.checked) state.on.add(m); else state.on.delete(m);
    renderList(); applyFilter();
  });

  $('search').addEventListener('input', e => { state.q = e.target.value; renderList(); });

  $('list').addEventListener('click', e => {
    const b = e.target.closest('.ln'); if (!b) return;
    const k = b.dataset.k;
    state.sel = state.sel === k ? null : k;
    const l = state.data.lines.find(l => l.key === k);
    if (state.sel && l) map.fitBounds([[l.bbox[0], l.bbox[1]], [l.bbox[2], l.bbox[3]]], { padding: 60, duration: 700, maxZoom: 14 });
    renderList(); applyFilter();
  });

  $('clearSel').addEventListener('click', () => { state.sel = null; renderList(); applyFilter(); });
  $('extendSel').addEventListener('click', () => {
    const l = state.data && state.data.lines.find(l => l.key === state.sel);
    if (l && editor()) { editor().extendLine(l); $('editor').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });

  // Used by the grid designer to build a starting map from the loaded network.
  // (data is null while a new city's network is still loading, so nothing is built from the previous city)
  window.GPTSApp.network = () => ({ data: state.loaded === state.loading ? state.data : null, loading: state.loaded !== state.loading, cityId: state.cityId, label: state.label });

  // ---------- start ----------
  renderCities(); renderModes();
  // editor.js loads after this file, so wait for it before reading the link
  window.addEventListener('DOMContentLoaded', () => {
    const start = readHash();
    if (start === 'view') { if (editor()) editor().setPlace(null); if (grid()) grid().setPlace(null); return; }
    selectCity(window.CITIES.some(c => c.id === start) ? start : 'vienna');
  });
}
