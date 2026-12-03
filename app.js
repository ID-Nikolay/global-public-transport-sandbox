// Global Public Transport Sandbox Editor — step 1: network viewer.
// Loads real S-Bahn / metro / light rail / tram routes from OpenStreetMap
// (via the Overpass API), caches them in the browser, and draws them on a map.
{
  'use strict';

  const OVERPASS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ];
  const CACHE_VERSION = 1;

  // Drawing order: higher "sort" is drawn on top.
  const MODES = [
    { id: 'sbahn',     label: 'S-Bahn / commuter rail', color: '#0f8a4a', on: true,  w: [1.8, 5],   sort: 2 },
    { id: 'metro',     label: 'Metro / subway',         color: '#1f5fbf', on: true,  w: [2.2, 6],   sort: 5 },
    { id: 'lightrail', label: 'Light rail',             color: '#8a3fb3', on: true,  w: [1.6, 4.5], sort: 4 },
    { id: 'tram',      label: 'Tram',                   color: '#d63a2f', on: true,  w: [1, 3.5],   sort: 3 },
    { id: 'regional',  label: 'Other regional rail',    color: '#7a7a7a', on: false, w: [1.2, 3],   sort: 1 }
  ];
  const M = Object.fromEntries(MODES.map(m => [m.id, m]));
  const COMMUTER_RX = /S-Bahn|\bRER\b|Transilien|Overground|Elizabeth line|Thameslink|Sprinter|Long Island Rail|Metro-North|NJ Transit|МЦД|МЦК|Diameter|Aeroexpress/i;

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtMB = n => (n / 1048576).toFixed(1) + ' MB';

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

  // ---------- classification ----------
  function classify(t) {
    switch (t.route) {
      case 'subway': return 'metro';
      case 'light_rail': return 'lightrail';
      case 'tram': return 'tram';
      case 'train': {
        const txt = [t.ref, t.network, t.name, t.operator, t.brand].join(' ');
        if (/^(commuter|suburban)$/.test(t.service || '') || /^S\s?\d/i.test(t.ref || '') || COMMUTER_RX.test(txt)) return 'sbahn';
        return 'regional';
      }
    }
    return null;
  }

  // ---------- Overpass ----------
  function buildQuery(b) {
    const bb = b.join(',');
    return `[out:json][timeout:240];
(
  relation["type"="route"]["route"~"^(subway|light_rail|tram)$"](${bb});
  relation["type"="route"]["route"="train"]["service"!~"^(long_distance|high_speed|night|international|car_shuttle|tourism)$"](${bb});
)->.r;
.r out geom(${bb});
(node(r.r:"stop");node(r.r:"stop_entry_only");node(r.r:"stop_exit_only");)->.s;
node.s(${bb});
out;`;
  }

  async function fetchOverpass(query, onProgress) {
    let lastErr;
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
    throw lastErr;
  }

  // ---------- processing ----------
  function processData(json) {
    const stopModes = new Map();
    const features = [];
    const lines = new Map();
    for (const r of json.elements) {
      if (r.type !== 'relation') continue;
      const t = r.tags || {};
      const mode = classify(t);
      if (!mode) continue;
      const color = validColor(t.colour || t.color, M[mode].color);
      const parts = [];
      for (const m of r.members || []) {
        if (m.type === 'way' && m.geometry && !/platform/.test(m.role || '')) {
          let seg = [];
          for (const p of m.geometry) {
            if (p && p.lat != null) seg.push([+p.lon.toFixed(5), +p.lat.toFixed(5)]);
            else { if (seg.length > 1) parts.push(seg); seg = []; }
          }
          if (seg.length > 1) parts.push(seg);
        } else if (m.type === 'node' && /^stop/.test(m.role || '')) {
          if (!stopModes.has(m.ref)) stopModes.set(m.ref, new Set());
          stopModes.get(m.ref).add(mode);
        }
      }
      if (!parts.length) continue;
      const label = t.ref || t.name || ('#' + r.id);
      const key = mode + '|' + label + '|' + color;
      features.push({ type: 'Feature', properties: { id: r.id, mode, color, key, ref: t.ref || '', name: t.name || '', network: t.network || '', operator: t.operator || '' }, geometry: { type: 'MultiLineString', coordinates: parts } });
      let L = lines.get(key);
      if (!L) { L = { key, mode, color, ref: t.ref || '', name: t.name || '', network: t.network || '', bbox: [180, 90, -180, -90], n: 0 }; lines.set(key, L); }
      L.n++;
      for (const s of parts) for (const [x, y] of s) {
        if (x < L.bbox[0]) L.bbox[0] = x; if (y < L.bbox[1]) L.bbox[1] = y;
        if (x > L.bbox[2]) L.bbox[2] = x; if (y > L.bbox[3]) L.bbox[3] = y;
      }
    }

    // Stations: merge stop positions with the same name that lie close together.
    const byName = new Map();
    for (const n of json.elements) {
      if (n.type !== 'node' || !n.tags || !n.tags.name) continue;
      const modes = stopModes.get(n.id);
      if (!modes) continue;
      const name = n.tags.name;
      if (!byName.has(name)) byName.set(name, []);
      const list = byName.get(name);
      let c = list.find(c => Math.abs(c.y / c.k - n.lat) < 0.004 && Math.abs(c.x / c.k - n.lon) < 0.006);
      if (!c) { c = { x: 0, y: 0, k: 0, modes: new Set() }; list.push(c); }
      c.x += n.lon; c.y += n.lat; c.k++;
      modes.forEach(m => c.modes.add(m));
    }
    const stations = [];
    for (const [name, list] of byName) for (const c of list) {
      const ms = [...c.modes].sort((a, b) => M[b].sort - M[a].sort);
      stations.push({ type: 'Feature', properties: { name, mode: ms[0], color: M[ms[0]].color, modes: ms.join(','), big: ms.length > 1 || ms[0] === 'sbahn' || ms[0] === 'metro' ? 1 : 0 }, geometry: { type: 'Point', coordinates: [+(c.x / c.k).toFixed(5), +(c.y / c.k).toFixed(5)] } });
    }
    return { net: { type: 'FeatureCollection', features }, st: { type: 'FeatureCollection', features: stations }, lines: [...lines.values()] };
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
  const empty = { type: 'FeatureCollection', features: [] };
  const widthExpr = i => ['match', ['get', 'mode'], ...MODES.flatMap(m => [m.id, m.w[i]]), 2];

  mapReady.then(() => {
    map.addSource('net', { type: 'geojson', data: empty });
    map.addSource('st', { type: 'geojson', data: empty });
    map.addLayer({ id: 'lines', type: 'line', source: 'net',
      layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['match', ['get', 'mode'], ...MODES.flatMap(m => [m.id, m.sort]), 0] },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, widthExpr(0), 15, widthExpr(1)], 'line-opacity': 0.95 } });
    map.addLayer({ id: 'lines-hl', type: 'line', source: 'net', filter: ['==', ['get', 'key'], ''],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4, 15, 10] } });
    map.addLayer({ id: 'st', type: 'circle', source: 'st', minzoom: 10.5,
      paint: { 'circle-color': '#fff', 'circle-stroke-color': ['get', 'color'],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'big'], 1], 3, 2], 16, ['case', ['==', ['get', 'big'], 1], 7, 5]],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 1.2, 16, 2.5] } });
    map.addLayer({ id: 'st-label', type: 'symbol', source: 'st', minzoom: 13,
      layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
      paint: { 'text-color': '#14201d', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

    for (const id of ['lines', 'lines-hl', 'st']) {
      map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
    }
    map.on('click', e => {
      const pad = 6;
      const box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
      const st = map.queryRenderedFeatures(box, { layers: ['st'] })[0];
      let html = '';
      if (st) {
        const p = st.properties;
        html = `<div class="pop"><h4>${esc(p.name)}</h4><small>${esc(String(p.modes).split(',').map(m => M[m] ? M[m].label : m).join(' · '))}</small></div>`;
      } else {
        const seen = new Set(); const rows = [];
        for (const f of map.queryRenderedFeatures(box, { layers: ['lines-hl', 'lines'] })) {
          const p = f.properties;
          if (seen.has(p.key)) continue; seen.add(p.key);
          rows.push(`<div>${badge(p.color, p.ref || '•')}<span>${esc(p.name || p.network)}<br><small>${esc(M[p.mode].label)}${p.operator ? ' · ' + esc(p.operator) : ''}</small></span></div>`);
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
        `<li><button type="button" class="ln${state.sel === l.key ? ' on' : ''}" data-k="${esc(l.key)}">${badge(l.color, l.ref || '•')}<span class="nm">${esc(l.name || l.network)}</span></button></li>`).join('') + '</ul>';
    }
    $('list').innerHTML = html || `<p class="empty">${q ? 'No lines match your search.' : 'No lines for the selected modes.'}</p>`;
    $('clearSel').hidden = !state.sel;
  }

  function applyFilter() {
    if (!map.getLayer('lines')) return;
    const modes = ['in', ['get', 'mode'], ['literal', [...state.on]]];
    map.setFilter('lines', modes);
    map.setFilter('st', modes);
    map.setFilter('st-label', modes);
    map.setFilter('lines-hl', ['==', ['get', 'key'], state.sel || '']);
    map.setPaintProperty('lines', 'line-opacity', state.sel ? 0.2 : 0.95);
  }

  async function show(d) {
    state.data = d; state.sel = null;
    await mapReady;
    map.getSource('net').setData(d.net);
    map.getSource('st').setData(d.st);
    renderModes(); renderList(); applyFilter();
  }

  function summary(d, ts, cached) {
    const date = new Date(ts).toLocaleDateString();
    return `${esc(state.label)}: ${d.lines.length} lines, ${d.st.features.length} stations. Data from ${esc(date)}${cached ? ' (saved in your browser)' : ''}. <button type="button" id="refresh">Refresh</button>`;
  }

  async function load(cacheKey, label, bbox, force) {
    const seq = ++state.seq;
    state.label = label;
    if (cacheKey && !force) {
      const hit = await cacheGet(cacheKey);
      if (seq !== state.seq) return;
      if (hit && hit.v === CACHE_VERSION) { await show(hit.d); setStatus(summary(hit.d, hit.ts, true)); return; }
    }
    const t0 = Date.now(); let bytes = 0, retry = false;
    const tick = () => {
      if (seq !== state.seq) return;
      const s = Math.round((Date.now() - t0) / 1000);
      setStatus(`${bytes ? 'Downloading ' + esc(label) + '… ' + fmtMB(bytes) : 'Asking OpenStreetMap for ' + esc(label) + '’s network… ' + s + ' s'}${retry ? ' (first server busy, trying another)' : ''}<div class="bar"><i></i></div>`);
    };
    tick(); const timer = setInterval(tick, 1000);
    try {
      const json = await fetchOverpass(buildQuery(bbox), n => { if (n < 0) { retry = true; bytes = 0; } else bytes = n; });
      if (seq !== state.seq) return;
      setStatus('Drawing the network…');
      const d = processData(json);
      const ts = Date.now();
      if (cacheKey) cachePut(cacheKey, { v: CACHE_VERSION, ts, d });
      await show(d);
      setStatus(summary(d, ts, false));
    } catch (e) {
      if (seq === state.seq) setStatus(`Couldn’t load ${esc(label)}: ${esc(e.message || e)}. The free OpenStreetMap servers are sometimes busy. <button type="button" id="refresh">Try again</button>`, true);
    } finally { clearInterval(timer); }
  }

  let lastLoad = null;
  function selectCity(id, force) {
    const c = window.CITIES.find(c => c.id === id);
    if (!c) return;
    state.cityId = id; renderCities();
    const [s, w, n, e] = c.bbox;
    mapReady.then(() => map.fitBounds([[w, s], [e, n]], { padding: 20, duration: 900 }));
    lastLoad = () => selectCity(id, true);
    load('city:' + id, c.name, c.bbox, force);
  }

  // ---------- events ----------
  $('cities').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    if (location.hash === '#' + b.dataset.id) selectCity(b.dataset.id); else location.hash = b.dataset.id;
  });
  window.addEventListener('hashchange', () => selectCity(location.hash.slice(1)));

  $('loadView').addEventListener('click', () => {
    if (map.getZoom() < 9.5) { setStatus('Zoom in to city level first, then load the current view.', true); return; }
    const b = map.getBounds();
    const bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(x => +x.toFixed(3));
    state.cityId = null; renderCities();
    if (location.hash) history.replaceState(null, '', location.pathname);
    const key = 'view:' + bbox.join(',');
    lastLoad = () => load(key, 'this area', bbox, true);
    load(key, 'this area', bbox, false);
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

  // ---------- start ----------
  renderCities(); renderModes();
  const start = location.hash.slice(1);
  selectCity(window.CITIES.some(c => c.id === start) ? start : 'vienna');
}
