// Global Public Transport Sandbox Editor — step 1: network viewer.
// Starter cities load from prepared files in data/ (built by GitHub Actions);
// any other area loads live from OpenStreetMap via the Overpass API.
{
  'use strict';

  const { OVERPASS, MODES, M, STATUS, buildQuery, processData } = window.GPTSNet;
  const CACHE_VERSION = 2;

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

  mapReady.then(() => {
    map.addSource('net', { type: 'geojson', data: empty });
    map.addSource('st', { type: 'geojson', data: empty });
    map.addSource('st-link', { type: 'geojson', data: empty });
    map.addSource('st-area', { type: 'geojson', data: empty });
    map.addSource('st-walk', { type: 'geojson', data: empty });
    map.addSource('st-lab', { type: 'geojson', data: empty });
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
    // thin walking links between the parts of a big station (e.g. Praterstern's U2 and tram)
    map.addLayer({ id: 'st-walk-case', type: 'line', source: 'st-walk', minzoom: 10.5,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#14201d', 'line-opacity': ['case', planned, 0.5, 1], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 16, 7] } });
    map.addLayer({ id: 'st-walk', type: 'line', source: 'st-walk', minzoom: 10.5,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.4, 16, 3.5] } });
    // interchanges: one white shape with a dark edge over all their lines
    const R = (z11, z16, big11, big16) => ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'big'], 1], big11, z11], 16, ['case', ['==', ['get', 'big'], 1], big16, z16]];
    map.addLayer({ id: 'st-shape-case', type: 'line', source: 'st-link', minzoom: 10.5,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#14201d', 'line-opacity': ['case', planned, 0.55, 1], 'line-offset': offset, 'line-width': R(6.4, 15, 8.4, 19) } });
    map.addLayer({ id: 'st-area', type: 'fill', source: 'st-area', minzoom: 10.5,
      paint: { 'fill-color': ['case', planned, '#e9ecea', '#fff'] } });
    map.addLayer({ id: 'st-shape', type: 'line', source: 'st-link', minzoom: 10.5,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['case', planned, '#e9ecea', '#fff'], 'line-offset': offset, 'line-width': R(4, 10, 6, 14) } });
    // a stop on one line: a dot in the line's colour
    map.addLayer({ id: 'st', type: 'circle', source: 'st', minzoom: 10.5,
      paint: { 'circle-color': ['case', planned, '#e9ecea', '#fff'], 'circle-stroke-color': ['get', 'color'], 'circle-stroke-opacity': ['case', planned, 0.75, 1],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'big'], 1], 3, 2], 16, ['case', ['==', ['get', 'big'], 1], 7, 5]],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 1.2, 16, 2.5] } });
    map.addLayer({ id: 'st-label', type: 'symbol', source: 'st-lab', minzoom: 13,
      layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
      paint: { 'text-color': '#14201d', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

    for (const id of ['lines', 'lines-plan', 'lines-hl', 'st', 'st-shape', 'st-area']) {
      map.on('mouseenter', id, () => { if (!(editor() && editor().drawing)) map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', id, () => { if (!(editor() && editor().drawing)) map.getCanvas().style.cursor = ''; });
    }
    map.on('click', e => {
      if (editor() && editor().onMapClick(e)) return;
      const pad = 6;
      const box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
      const st = map.queryRenderedFeatures(box, { layers: ['st', 'st-shape', 'st-area'] })[0];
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
    map.setFilter('st', ['all', modes, ['!=', ['coalesce', ['get', 'g'], 0], 1]]);
    // connectors are rebuilt for the line types shown; a name shows when any of its station's lines does
    if (map.getSource('st-link')) { const sh = stationShapes(); map.getSource('st-link').setData(sh.lines); map.getSource('st-area').setData(sh.areas); map.getSource('st-walk').setData(sh.walks); }
    map.setFilter('st-label', ['any', ...[...state.on].map(m => ['in', m, ['get', 'modes']]), false]);
    map.setFilter('lines-hl', ['==', ['get', 'key'], state.sel || '']);
    map.setPaintProperty('lines', 'line-opacity', state.sel ? 0.2 : 0.95);
    map.setPaintProperty('lines-plan', 'line-opacity', state.sel ? 0.2 : 0.95);
  }

  // ---------- stations on their lines ----------
  // A station in the data is one point: the middle of its platforms, which is
  // often off the tracks (e.g. between U1 and U3 at Stephansplatz). Here every
  // station gets a dot on each line it serves, at the point of that line's track
  // nearest to it, and the dots of one station are joined by a connector.
  const SNAP_M = { tram: 80, metro: 150, lightrail: 150, sbahn: 250, regional: 250 };
  function connectStations(d) {
    const pts = [], labels = [];
    const feats = d.net.features;
    if (!d.st.features.length) return { pts: d.st, groups: [], labels: d.st };
    const lat0 = d.st.features[0].geometry.coordinates[1];
    const kx = Math.cos(lat0 * Math.PI / 180) * 111320, ky = 110540;
    // track pieces, indexed in ~300 m cells
    const C = 0.003, cells = new Map();
    const cell = (x, y) => Math.floor(x / C) + ',' + Math.floor(y / C);
    feats.forEach((f, fi) => {
      for (const part of f.geometry.coordinates) {
        for (let i = 1; i < part.length; i++) {
          const a = part[i - 1], b = part[i];
          for (let x = Math.floor(Math.min(a[0], b[0]) / C); x <= Math.floor(Math.max(a[0], b[0]) / C); x++)
            for (let y = Math.floor(Math.min(a[1], b[1]) / C); y <= Math.floor(Math.max(a[1], b[1]) / C); y++) {
              const k = x + ',' + y; if (!cells.has(k)) cells.set(k, []); cells.get(k).push([a, b, fi]);
            }
        }
      }
    });
    // nearest point on a piece of track, and its distance in metres
    const nearest = (p, a, b) => {
      const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
      return [Math.hypot(ax + t * dx, ay + t * dy), [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]];
    };
    const isPlanned = st => st === 'construction' || st === 'proposed';
    // One place often has several station entries with different names, e.g.
    // "Praterstern" (U-Bahn, tram) and "Wien Praterstern" (S-Bahn). Entries that
    // are very close, or close with one name inside the other, are one station.
    const norm = n => String(n).toLowerCase().replace(/\b(wien|bahnhof|bf|station|gare de|gare d'|métro)\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const list = d.st.features, parent = list.map((_, i) => i);
    const root = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    {
      const grid = new Map();
      list.forEach((f, i) => { const k = cell(...f.geometry.coordinates); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
      list.forEach((f, i) => {
        const [x0, y0] = f.geometry.coordinates, ni = norm(f.properties.name), gx = Math.floor(x0 / C), gy = Math.floor(y0 / C);
        for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) for (const j of grid.get(x + ',' + y) || []) {
          if (j <= i || isPlanned(f.properties.status) !== isPlanned(list[j].properties.status)) continue;
          const [x1, y1] = list[j].geometry.coordinates, nj = norm(list[j].properties.name);
          const dist = Math.hypot((x1 - x0) * kx, (y1 - y0) * ky);
          const related = ni && nj && (ni === nj || ni.includes(nj) || nj.includes(ni));
          if (dist < 60 || (related && dist < 300)) parent[root(i)] = root(j);
        }
      });
    }
    const groups = new Map();
    list.forEach((f, i) => { const r = root(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(f); });
    const groups2 = []; // interchanges and stops on lines side by side (drawn by stationShapes)

    for (const members of groups.values()) {
      const modesAll = new Set(members.flatMap(f => String(f.properties.modes).split(',')));
      const ms = [...modesAll].filter(m => M[m]).sort((u, v) => M[v].sort - M[u].sort);
      const main = members.slice().sort((u, v) => String(u.properties.name).length - String(v.properties.name).length)[0];
      const props = { ...main.properties, modes: ms.join(','), mode: ms[0] || main.properties.mode, big: members.some(f => f.properties.big) ? 1 : 0 };
      const planned = isPlanned(props.status);
      // the nearest point of every line serving this station (from any of its entries)
      const best = new Map(); // line key -> { dist, at, f }
      for (const m of members) {
        const p = m.geometry.coordinates, modes = new Set(String(m.properties.modes).split(','));
        const cx = Math.floor(p[0] / C), cy = Math.floor(p[1] / C);
        for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
          for (const [a, b, fi] of cells.get(x + ',' + y) || []) {
            const f = feats[fi], fp = f.properties;
            if (!modes.has(fp.mode) || isPlanned(fp.status) !== planned) continue;
            const [dist, at] = nearest(p, a, b);
            if (dist > (SNAP_M[fp.mode] || 150)) continue;
            const cur = best.get(fp.key);
            if (!cur || dist < cur.dist) best.set(fp.key, { dist, at, f, dir: [b[0] - a[0], b[1] - a[1]] });
          }
        }
      }
      const p = main.geometry.coordinates;
      // lines on the same track get one dot, wide enough for all of them
      const dots = [];
      for (const { at, f, dir } of [...best.values()].sort((u, v) => M[v.f.properties.mode].sort - M[u.f.properties.mode].sort)) {
        // (and one line's two tracks, a few metres apart, also get one dot)
        const gap = o => Math.hypot((o.at[0] - at[0]) * kx, (o.at[1] - at[1]) * ky);
        const same = dots.find(o => gap(o) < 12 || (o.color === f.properties.color && gap(o) < 30));
        const off = Math.abs(f.properties.off || 0);
        if (same) { same.span = Math.max(same.span, off); continue; }
        // a step of 0.3 m along the track (for drawing a bar across lines side by side)
        const mx = dir[0] * kx, my = dir[1] * ky, ml = Math.hypot(mx, my) || 1;
        const step = [mx / ml * 0.3 / kx, my / ml * 0.3 / ky];
        dots.push({ at, span: off, mode: f.properties.mode, color: f.properties.color, step });
      }
      if (!dots.length) dots.push({ at: p, span: 0, mode: props.mode, color: props.color, step: [0.3 / kx, 0] }); // no line found: keep it where it is
      // an interchange (several dots) or a stop on lines side by side gets one
      // white shape over all its lines (drawn by stationShapes); others a dot
      const shaped = dots.length > 1 || dots.some(o => o.span > 0);
      for (const o of dots) {
        pts.push({ type: 'Feature', properties: { ...props, mode: o.mode, color: o.color, span: o.span, g: shaped ? 1 : 0 }, geometry: { type: 'Point', coordinates: o.at } });
      }
      if (shaped) groups2.push({ dots, props, kx, ky });
      // the name goes below the station's lowest dot (names are written underneath), so it covers none of them
      const low = dots.reduce((m, o) => (o.at[1] < m.at[1] ? o : m), dots[0]);
      labels.push({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: low.at } });
    }
    return {
      pts: { type: 'FeatureCollection', features: pts },
      groups: groups2,
      labels: { type: 'FeatureCollection', features: labels }
    };
  }

  // Interchanges and stops on lines side by side are one white shape with a
  // dark edge over all their lines (like on printed metro maps and in the grid
  // designer): a bar across each group of lines side by side (drawn with the
  // same sideways offsets as the lines, so it fits at every zoom), and wide
  // links joining the station's dots. Only line types switched on count.
  let stationGroups = [];
  const SAME_PLACE_M = 45; // dots this close (one platform area) share one white shape
  function stationShapes() {
    const features = [], areas = [], walks = [];
    for (const { dots, props, kx, ky } of stationGroups) {
      const vis = dots.filter(o => state.on.has(o.mode));
      if (!vis.length) continue;
      const p = { name: props.name, modes: props.modes, status: props.status, big: props.big };
      const dist = (u, w) => Math.hypot((u.at[0] - w.at[0]) * kx, (u.at[1] - w.at[1]) * ky);
      for (const o of vis) {
        // short pieces along the track, shifted sideways across all its lines
        for (let off = -o.span; off <= o.span + 1e-6; off += 0.5) {
          features.push({ type: 'Feature', properties: { ...p, off }, geometry: { type: 'LineString', coordinates: [o.at, [o.at[0] + o.step[0], o.at[1] + o.step[1]]] } });
        }
      }
      // dots close together form one shape; shapes further apart get a thin walking link
      const cl = vis.map((_, i) => i);
      const top = i => { while (cl[i] !== i) i = cl[i] = cl[cl[i]]; return i; };
      for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) if (dist(vis[i], vis[j]) < SAME_PLACE_M) cl[top(i)] = top(j);
      const parts = new Map();
      vis.forEach((o, i) => { const r = top(i); if (!parts.has(r)) parts.set(r, []); parts.get(r).push(o); });
      for (const part of parts.values()) {
        if (part.length === 2) {
          features.push({ type: 'Feature', properties: { ...p, off: 0 }, geometry: { type: 'LineString', coordinates: [part[0].at, part[1].at] } });
        } else if (part.length > 2) {
          const hull = convexHull(part.map(o => o.at));
          if (hull.length > 2) areas.push({ type: 'Feature', properties: p, geometry: { type: 'Polygon', coordinates: [[...hull, hull[0]]] } });
          features.push({ type: 'Feature', properties: { ...p, off: 0 }, geometry: { type: 'LineString', coordinates: hull.length > 2 ? [...hull, hull[0]] : hull } });
        }
      }
      // walking links: the shortest ones that join all the shapes of the station
      const reps = [...parts.values()];
      const done = [reps[0]], left = reps.slice(1);
      while (left.length) {
        let best = null;
        for (const u of done) for (const w of left) for (const a of u) for (const b of w) {
          const dd = dist(a, b);
          if (!best || dd < best[0]) best = [dd, a, b, w];
        }
        walks.push({ type: 'Feature', properties: { ...p }, geometry: { type: 'LineString', coordinates: [best[1].at, best[2].at] } });
        done.push(best[3]); left.splice(left.indexOf(best[3]), 1);
      }
    }
    return { lines: { type: 'FeatureCollection', features }, areas: { type: 'FeatureCollection', features: areas }, walks: { type: 'FeatureCollection', features: walks } };
  }
  // smallest convex outline around some points (monotone chain)
  function convexHull(points) {
    const ps = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (ps.length < 3) return ps;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of ps) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
    for (const p of ps.slice().reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
  }

  async function show(d) {
    // Normalise colours (named CSS colours -> hex) so badges get readable text.
    for (const l of d.lines) l.color = validColor(l.color, M[l.mode].color);
    for (const f of d.net.features) f.properties.color = validColor(f.properties.color, M[f.properties.mode].color);
    state.data = d; state.sel = null; state.loaded = state.loading;
    await mapReady;
    map.getSource('net').setData(d.net);
    const c = connectStations(d);
    map.getSource('st').setData(c.pts);
    stationGroups = c.groups;
    { const sh = stationShapes(); map.getSource('st-link').setData(sh.lines); map.getSource('st-area').setData(sh.areas); map.getSource('st-walk').setData(sh.walks); }
    map.getSource('st-lab').setData(c.labels);
    renderModes(); renderList(); applyFilter();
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
