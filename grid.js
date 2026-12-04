// Global Public Transport Sandbox Editor — grid designer (schematic map).
// The canvas (issue #6): A snap-to-grid drawing area with zoom, pan
// and undo/redo, one canvas per city, saved in this browser.
// Stations (#7), lines (#8), labels (#9) and map extras (#10) are drawn on top
// of this canvas later; they register a renderer with GPTSGrid.onRender().
{
  'use strict';

  const $ = id => document.getElementById(id);
  const G = 40;                 // one grid cell, in px at 100 % zoom
  const MAJOR = 5;              // a darker line every 5 cells
  const MIN_K = 0.2, MAX_K = 4; // zoom limits
  const SVGNS = 'http://www.w3.org/2000/svg';

  const emptyDoc = () => ({ stations: {}, lines: [], next: 1 });
  let place = null;              // city id, or null for "current map view"
  let doc = emptyDoc();
  let view = null;               // { x, y, k }: screen = world * k + (x, y)
  let past = [], future = [];    // undo / redo history (JSON snapshots)
  const renderers = [];
  const placeListeners = [];
  let tool = 'select';           // 'select', 'station' or 'line'
  let sel = null;                // { kind: 'station' | 'line', id } or null
  const HELP = {
    select: 'Click a station or line to edit it. Drag a station to move it. Drag empty space to move around.',
    station: 'Click a grid point to place a station. Click a station to select it.',
    line: 'Click stations (or empty grid points) one after another to draw a line. Click the last station again, or press Enter, to finish.',
    river: 'Click grid points along the river. Click the last point again, or press Enter, to finish.',
    zone: 'Click grid points around the zone. Click the first point again, or press Enter, to close it.'
  };
  let active = false;            // is the grid view showing?

  // ---------- canvas ----------
  const host = $('grid');
  host.innerHTML = `
    <svg id="gsvg" xmlns="${SVGNS}" aria-label="Grid designer canvas" role="img">
      <defs>
        <pattern id="gMinor" width="${G}" height="${G}" patternUnits="userSpaceOnUse">
          <path d="M${G} 0H0V${G}" fill="none" class="g-minor" vector-effect="non-scaling-stroke"/>
        </pattern>
        <pattern id="gMajor" width="${G * MAJOR}" height="${G * MAJOR}" patternUnits="userSpaceOnUse">
          <path d="M${G * MAJOR} 0H0V${G * MAJOR}" fill="none" class="g-major" vector-effect="non-scaling-stroke"/>
        </pattern>
      </defs>
      <rect width="100%" height="100%" class="g-bg"/>
      <rect id="gMinorR" width="100%" height="100%" fill="url(#gMinor)"/>
      <rect width="100%" height="100%" fill="url(#gMajor)"/>
      <g id="gWorld">
        <path class="g-origin" d="M-10 0H10M0 -10V10" vector-effect="non-scaling-stroke"/>
      </g>
      <circle id="gCursor" class="g-cursor" r="5" visibility="hidden"/>
    </svg>
    <div class="gtitle" id="gTitle"></div>
    <div class="gtools" role="toolbar" aria-label="Grid tools">
      <button type="button" id="gUndo" title="Undo (Ctrl/⌘ + Z)" aria-label="Undo" disabled>↶</button>
      <button type="button" id="gRedo" title="Redo (Ctrl/⌘ + Shift + Z)" aria-label="Redo" disabled>↷</button>
      <span class="gsep"></span>
      <button type="button" id="gIn" title="Zoom in (+)" aria-label="Zoom in">+</button>
      <button type="button" id="gOut" title="Zoom out (−)" aria-label="Zoom out">−</button>
      <button type="button" id="gFit" title="Back to the middle (0)" aria-label="Back to the middle">⌖</button>
    </div>
    <div class="gpos" id="gPos" aria-live="off"></div>`;

  const svg = $('gsvg');
  const world = $('gWorld');
  const cursor = $('gCursor');
  const size = () => svg.getBoundingClientRect();

  function centre() {
    const r = size();
    return { x: Math.round(r.width / 2), y: Math.round(r.height / 2), k: 1 };
  }

  function applyView() {
    const t = `translate(${view.x} ${view.y}) scale(${view.k})`;
    world.setAttribute('transform', t);
    $('gMinor').setAttribute('patternTransform', t);
    $('gMajor').setAttribute('patternTransform', t);
    // the fine grid fades out when zoomed far out, so it doesn't turn into a grey wall
    $('gMinorR').style.opacity = view.k < 0.35 ? 0 : view.k < 0.6 ? (view.k - 0.35) / 0.25 : 1;
    $('gPos').dataset.zoom = Math.round(view.k * 100) + ' %';
    showPos();
  }

  // ---------- snap-to-grid ----------
  // Screen point -> nearest grid point (in cells).
  function snap(sx, sy) {
    return { gx: Math.round((sx - view.x) / (G * view.k)), gy: Math.round((sy - view.y) / (G * view.k)) };
  }
  // Grid point (cells) -> screen point.
  const toScreen = (gx, gy) => ({ x: gx * G * view.k + view.x, y: gy * G * view.k + view.y });

  let hover = null;
  function showPos() {
    const z = $('gPos').dataset.zoom || '';
    if (!hover) { cursor.setAttribute('visibility', 'hidden'); $('gPos').textContent = z; return; }
    const p = toScreen(hover.gx, hover.gy);
    cursor.setAttribute('cx', p.x); cursor.setAttribute('cy', p.y);
    cursor.setAttribute('visibility', 'visible');
    $('gPos').textContent = `Grid ${hover.gx}, ${hover.gy} · ${z}`;
  }

  // ---------- zoom and pan ----------
  function zoomAt(factor, sx, sy) {
    const k = Math.min(MAX_K, Math.max(MIN_K, view.k * factor));
    const f = k / view.k;
    view.x = sx - (sx - view.x) * f;
    view.y = sy - (sy - view.y) * f;
    view.k = k;
    applyView(); saveSoon();
  }
  function zoomCentre(factor) { const r = size(); zoomAt(factor, r.width / 2, r.height / 2); }
  function panBy(dx, dy) { view.x += dx; view.y += dy; applyView(); saveSoon(); }

  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const r = size();
    // trackpad pinch arrives as ctrl + wheel with small steps; a mouse wheel has big steps
    const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(Math.exp(-step * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  // Drag with one finger / the mouse to pan, pinch with two fingers to zoom.
  // Tools (stations, lines…) register with addTool(): a tool can take over a
  // drag that starts on one of its things (down) or react to a plain click.
  const tools = [];
  const pointers = new Map();
  let pinch = null;
  let press = null; // { x, y, moved, drag }: the current one-finger press
  const CLICK_PX = 4;

  function ctx(e) {
    const r = size();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    return { sx, sy, ...snap(sx, sy), target: e.target, event: e };
  }

  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    svg.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      press = { x: e.clientX, y: e.clientY, moved: false, drag: null, target: e.target };
      const c = ctx(e);
      for (const t of tools) { const d = t.down && t.down(c); if (d) { press.drag = d; break; } }
      if (!press.drag) svg.classList.add('panning');
    } else if (pointers.size === 2) {
      // a second finger turns any drag into a pinch
      if (press && press.drag && press.drag.cancel) press.drag.cancel();
      press = null;
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) };
      svg.classList.add('panning');
    }
  });
  svg.addEventListener('pointermove', e => {
    const r = size();
    const prev = pointers.get(e.pointerId);
    if (!prev) {
      hover = snap(e.clientX - r.left, e.clientY - r.top); showPos();
      for (const t of tools) if (t.hover) t.hover(ctx(e));
      return;
    }
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);
    if (pointers.size === 1 && press) {
      if (!press.moved && Math.hypot(cur.x - press.x, cur.y - press.y) > CLICK_PX) press.moved = true;
      if (!press.moved) return;
      if (press.drag) { const c = ctx(e); hover = { gx: c.gx, gy: c.gy }; showPos(); press.drag.move(c); return; }
      panBy(cur.x - prev.x, cur.y - prev.y);
    } else if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
      // pan with the moving midpoint, zoom with the finger distance
      panBy((cur.x - prev.x) / 2, (cur.y - prev.y) / 2);
      if (pinch.d > 0) zoomAt(d / pinch.d, mx, my);
      pinch.d = d;
    }
    hover = null; showPos();
  });
  const release = e => {
    const p = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (press && p && e.type === 'pointerup') {
      const c = ctx(e);
      // with pointer capture the release lands on the canvas itself, so use what was pressed
      c.target = press.target;
      if (press.drag) { if (press.drag.up) press.drag.up(c, press.moved); }
      else if (!press.moved) { for (const t of tools) if (t.click && t.click(c)) break; }
    } else if (press && press.drag && press.drag.cancel) press.drag.cancel();
    if (!pointers.size) press = null;
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) svg.classList.remove('panning');
  };
  svg.addEventListener('pointerup', release);
  svg.addEventListener('pointercancel', release);
  svg.addEventListener('pointerleave', () => { if (!pointers.size) { hover = null; showPos(); } });

  $('gIn').addEventListener('click', () => zoomCentre(1.25));
  $('gOut').addEventListener('click', () => zoomCentre(0.8));
  $('gFit').addEventListener('click', fit);

  // Show everything that's been drawn, or the middle of the canvas if it's empty.
  function fit() {
    if (!Object.keys(doc.stations).length && !(doc.extras || []).length) { view = centre(); applyView(); saveSoon(); return; }
    // size of everything drawn (lines, stations and their names), in world px
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const g of world.querySelectorAll('.g-extras, .g-lines, .g-stations')) {
      const b = g.getBBox();
      if (!b.width && !b.height) continue;
      x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.width); y2 = Math.max(y2, b.y + b.height);
    }
    if (!isFinite(x1)) {
      const xs = Object.values(doc.stations).map(s => s.gx * G), ys = Object.values(doc.stations).map(s => s.gy * G);
      x1 = Math.min(...xs); x2 = Math.max(...xs); y1 = Math.min(...ys); y2 = Math.max(...ys);
    }
    const r = size(), pad = 40;
    const w = Math.max(x2 - x1, G), h = Math.max(y2 - y1, G);
    const k = Math.min(MAX_K, Math.max(MIN_K, Math.min((r.width - pad * 2) / w, (r.height - pad * 2) / h)));
    view = { x: r.width / 2 - (x1 + x2) / 2 * k, y: r.height / 2 - (y1 + y2) / 2 * k, k };
    applyView(); saveSoon();
  }


  // ---------- undo / redo ----------
  // Every change to the drawing goes through commit(), so it can be undone.
  // before: a snapshot from snapshot(), for changes that were made step by step
  // (e.g. while dragging) and are saved as one undo step at the end.
  const snapshot = () => JSON.stringify(doc);
  function commit(next, before) {
    if (before === JSON.stringify(next)) { afterChange(); return; } // nothing changed
    past.push(before || JSON.stringify(doc));
    if (past.length > 200) past.shift();
    future = [];
    doc = next;
    afterChange();
  }
  function undo() {
    if (!past.length) return;
    future.push(JSON.stringify(doc));
    doc = JSON.parse(past.pop());
    afterChange();
  }
  function redo() {
    if (!future.length) return;
    past.push(JSON.stringify(doc));
    doc = JSON.parse(future.pop());
    afterChange();
  }
  function afterChange() { save(); render(); }
  // Redraw without making an undo step (live preview while dragging or typing).
  // (quick: while dragging or typing, slower polishing such as tidying station
  // names can be skipped; the next full render does it)
  let quick = false;
  function preview() { saveSoon(); quick = true; try { render(); } finally { quick = false; } }
  function updateHistoryButtons() {
    $('gUndo').disabled = !past.length;
    $('gRedo').disabled = !future.length;
  }
  $('gUndo').addEventListener('click', undo);
  $('gRedo').addEventListener('click', redo);

  function render() {
    // e.g. after undo
    if (sel && !(sel.kind === 'station' ? doc.stations[sel.id] : (sel.kind === 'line' ? doc.lines || [] : doc.extras || []).some(x => x.id === sel.id))) sel = null;
    svg.dataset.tool = tool;
    for (const b of document.querySelectorAll('#gTool .chip')) b.classList.toggle('on', b.dataset.t === tool);
    $('gHelp').textContent = HELP[tool];
    for (const fn of renderers) fn(world, doc, view);
    updateHistoryButtons();
  }
  function setTool(t) { if (HELP[t]) { tool = t; render(); } }
  function select(kind, id) { sel = kind && id ? { kind, id } : null; render(); }
  $('gTool').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) setTool(b.dataset.t); });

  // ---------- share links ----------
  // a city's id, or "view" for an area loaded with "Load networks in the current map view"
  const cityPart = () => (place && !place.startsWith('view:') ? place : 'view');
  // The drawing is compressed into the link: #vienna/grid=…
  let shared = false;      // looking at a shared map that isn't saved yet
  let pendingCode = null;  // map from a share link, opened when its city loads
  const toB64 = buf => { let s = ''; for (const b of buf) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const fromB64 = t => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  async function encode(d) {
    const st = new Blob([JSON.stringify(d)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return toB64(new Uint8Array(await new Response(st).arrayBuffer()));
  }
  async function decode(code) {
    const st = new Blob([fromB64(code)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const d = JSON.parse(await new Response(st).text());
    if (!d || typeof d.stations !== 'object' || !Array.isArray(d.lines)) throw new Error('not a grid map');
    return d;
  }
  function note(text) { $('gSaved').textContent = text; }
  function renderShareBar() {
    $('gSharedBar').hidden = !shared;
    if (!shared) note('Your map is saved in this browser automatically.');
  }
  async function openCode(code) {
    try {
      doc = await decode(code);
      shared = true; past = []; future = []; sel = null;
      show(true); render(); fit();
    } catch { note('That share link is broken.'); }
    history.replaceState(null, '', location.pathname + location.search + (cityPart() !== 'view' ? '#' + cityPart() : ''));
    renderShareBar();
  }
  $('gShare').addEventListener('click', async () => {
    if (!Object.keys(doc.stations).length) { note('Draw something first.'); return; }
    try {
      const url = location.origin + location.pathname + location.search + '#' + cityPart() + '/grid=' + await encode(doc);
      $('gShareUrl').value = url; $('gShareBox').hidden = false;
      try { await navigator.clipboard.writeText(url); note('Link copied. Anyone with it can open a copy of this map.'); }
      catch { note('Copy the link below. Anyone with it can open a copy of this map.'); }
      $('gShareUrl').select();
    } catch { note('Sharing isn’t supported in this browser.'); }
  });
  $('gKeep').addEventListener('click', () => { shared = false; save(); renderShareBar(); note('Saved as your map for this city.'); });
  $('gDrop').addEventListener('click', () => { shared = false; setPlace(place, $('gTitle').textContent); });

  // ---------- storage (one canvas per city) ----------
  const storeKey = () => 'gpts-grid:' + (place || 'view');
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(storeKey()) || 'null');
      if (s && s.v === 1) return s;
    } catch { /* storage unavailable */ }
    return null;
  }
  function save() {
    if (shared) return; // a shared map isn't saved until "Save as my map"
    try { localStorage.setItem(storeKey(), JSON.stringify({ v: 1, view, doc })); } catch { /* storage unavailable */ }
  }
  let saveTimer = null;
  function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 400); }

  function setPlace(id, label) {
    if (saveTimer) { clearTimeout(saveTimer); save(); }
    place = id;
    const s = load();
    doc = s && s.doc ? s.doc : emptyDoc();
    view = s && s.view && isFinite(s.view.k) ? s.view : null;
    past = []; future = [];
    $('gTitle').textContent = label || 'This area';
    if (active) { if (!view) view = centre(); applyView(); }
    sel = null; shared = false;
    $('gShareBox').hidden = true;
    for (const fn of placeListeners) fn();
    render();
    renderShareBar();
    if (pendingCode) { const code = pendingCode; pendingCode = null; openCode(code); }
  }

  // ---------- switching between real map and grid ----------
  function show(on) {
    active = !!on;
    document.body.dataset.view = active ? 'grid' : 'map';
    for (const b of document.querySelectorAll('#viewSwitch .chip')) b.classList.toggle('on', (b.dataset.v === 'grid') === active);
    try { localStorage.setItem('gpts-view', active ? 'grid' : 'map'); } catch { /* storage unavailable */ }
    if (active) {
      if (!view) view = centre();
      applyView(); render();
    } else if (window.GPTSApp) {
      window.GPTSApp.map.resize();
    }
  }
  $('viewSwitch').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (b) show(b.dataset.v === 'grid');
  });

  // ---------- keyboard ----------
  document.addEventListener('keydown', e => {
    if (!active || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    for (const t of tools) if (t.key && t.key(e)) { e.preventDefault(); return; }
    if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
    else if (mod) return;
    else if (k === '+' || k === '=') zoomCentre(1.25);
    else if (k === '-' || k === '_') zoomCentre(0.8);
    else if (k === '0') fit();
    else if (k === 'arrowleft') { e.preventDefault(); panBy(G, 0); }
    else if (k === 'arrowright') { e.preventDefault(); panBy(-G, 0); }
    else if (k === 'arrowup') { e.preventDefault(); panBy(0, G); }
    else if (k === 'arrowdown') { e.preventDefault(); panBy(0, -G); }
  });

  window.addEventListener('resize', () => { if (active && view) applyView(); });

  // Used by the next grid features (stations, lines, labels, extras).
  let startGrid = false;
  window.GPTSGrid = {
    G,
    setPlace,
    snap, toScreen,
    get doc() { return doc; },
    get view() { return view; },
    commit, undo, redo, snapshot, preview, fit,
    get quick() { return quick; },
    onRender(fn) { renderers.push(fn); fn(world, doc, view); },
    addTool(t, first) { if (first) tools.unshift(t); else tools.push(t); },
    get tool() { return tool; },
    setTool,
    get sel() { return sel; },
    select,
    onPlace(fn) { placeListeners.push(fn); },
    get active() { return active; },
    // called by app.js for a #city/grid=… link, before the city loads
    openShared(code) { pendingCode = code; startGrid = true; },
    note
  };

  // start in the view used last time
  try { if (!startGrid) startGrid = localStorage.getItem('gpts-view') === 'grid'; } catch { /* storage unavailable */ }
  window.addEventListener('DOMContentLoaded', () => show(startGrid));
}
