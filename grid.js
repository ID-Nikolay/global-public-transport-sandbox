// Global Public Transport Sandbox Editor — grid designer (schematic map).
// Step 1 (issue #6): the canvas. A snap-to-grid drawing area with zoom, pan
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
  const pointers = new Map();
  let pinch = null;
  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    svg.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svg.classList.add('panning');
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) };
    }
  });
  svg.addEventListener('pointermove', e => {
    const r = size();
    const prev = pointers.get(e.pointerId);
    if (!prev) {
      hover = snap(e.clientX - r.left, e.clientY - r.top); showPos();
      return;
    }
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);
    if (pointers.size === 1) {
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
    pointers.delete(e.pointerId);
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
    const pts = Object.values(doc.stations);
    if (!pts.length) { view = centre(); applyView(); saveSoon(); return; }
    const xs = pts.map(s => s.gx), ys = pts.map(s => s.gy);
    const r = size(), pad = 80;
    const w = (Math.max(...xs) - Math.min(...xs)) * G || G, h = (Math.max(...ys) - Math.min(...ys)) * G || G;
    const k = Math.min(MAX_K, Math.max(MIN_K, Math.min((r.width - pad * 2) / w, (r.height - pad * 2) / h)));
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2 * G, cy = (Math.max(...ys) + Math.min(...ys)) / 2 * G;
    view = { x: r.width / 2 - cx * k, y: r.height / 2 - cy * k, k };
    applyView(); saveSoon();
  }

  // ---------- undo / redo ----------
  // Every change to the drawing goes through commit(), so it can be undone.
  function commit(next) {
    past.push(JSON.stringify(doc));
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
  function updateHistoryButtons() {
    $('gUndo').disabled = !past.length;
    $('gRedo').disabled = !future.length;
  }
  $('gUndo').addEventListener('click', undo);
  $('gRedo').addEventListener('click', redo);

  function render() {
    for (const fn of renderers) fn(world, doc, view);
    updateHistoryButtons();
  }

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
    render();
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
  window.GPTSGrid = {
    G,
    setPlace,
    snap, toScreen,
    get doc() { return doc; },
    get view() { return view; },
    commit, undo, redo,
    onRender(fn) { renderers.push(fn); fn(world, doc, view); },
    get active() { return active; }
  };

  // start in the view used last time
  let startGrid = false;
  try { startGrid = localStorage.getItem('gpts-view') === 'grid'; } catch { /* storage unavailable */ }
  window.addEventListener('DOMContentLoaded', () => show(startGrid));
}
