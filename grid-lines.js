// Global Public Transport Sandbox Editor — grid designer: lines (issue #8).
// Connect stations with lines that only run horizontally, vertically or at 45°
// (classic metro-map style). Each line has a name, label, colour and type.
// Lines that share a stretch between two stations are drawn side by side.
{
  'use strict';

  const Grid = window.GPTSGrid;
  const { G } = Grid;
  const { MODES, M, badge } = window.GPTSApp;
  const $ = id => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const LW = 8;                    // line width, in px at 100 % zoom
  const PALETTE = ['#e4002b', '#0072bc', '#00a650', '#f7a600', '#8e44ad', '#ff6f59', '#00a3a6', '#a05a2c', '#e5007d', '#4d4d4d'];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let drawingId = null;            // the line new stations are added to
  let hover = null;                // grid point under the mouse while drawing
  let placed = null;               // station placed by this line's first click

  const clone = () => JSON.parse(Grid.snapshot());
  const lineSel = () => (Grid.sel && Grid.sel.kind === 'line' ? Grid.sel.id : null);
  const lineById = (doc, id) => (doc.lines || []).find(l => l.id === id) || null;

  // ---------- route between two stations: straight, then 45° ----------
  // Returns grid points [[x, y], …]. A segment that is neither straight nor
  // exactly diagonal gets one bend; "flip" puts the diagonal part first.
  function route(a, b, flip) {
    const dx = b[0] - a[0], dy = b[1] - a[1], ax = Math.abs(dx), ay = Math.abs(dy);
    if (!dx || !dy || ax === ay) return [a, b];
    const sx = Math.sign(dx), sy = Math.sign(dy), d = Math.min(ax, ay);
    const mid = flip
      ? [a[0] + sx * d, a[1] + sy * d]
      : (ax > ay ? [a[0] + sx * (ax - d), a[1]] : [a[0], a[1] + sy * (ay - d)]);
    return [a, mid, b];
  }

  // Move a polyline sideways by o px (positive = to the left of its direction).
  function offset(pts, o) {
    if (!o) return pts;
    const n = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1], len = Math.hypot(dx, dy) || 1;
      n.push([dy / len, -dx / len]);
    }
    return pts.map((p, i) => {
      if (i === 0) return [p[0] + n[0][0] * o, p[1] + n[0][1] * o];
      if (i === pts.length - 1) return [p[0] + n[i - 1][0] * o, p[1] + n[i - 1][1] * o];
      // corner: meet where both shifted edges cross (mitre)
      const mx = n[i - 1][0] + n[i][0], my = n[i - 1][1] + n[i][1], ml = Math.hypot(mx, my) || 1;
      const ux = mx / ml, uy = my / ml, k = o / (ux * n[i][0] + uy * n[i][1]);
      return [p[0] + ux * k, p[1] + uy * k];
    });
  }

  // Every stretch between two stations, with the lines on it in a fixed order.
  // A stretch is always routed from the station whose id sorts first, so lines
  // going either way share exactly the same path and sit neatly side by side.
  function segments(doc) {
    const shared = new Map();
    for (const l of doc.lines || []) {
      for (let i = 0; i < l.stops.length - 1; i++) {
        const a = l.stops[i], b = l.stops[i + 1];
        if (!doc.stations[a] || !doc.stations[b] || a === b) continue;
        const key = a < b ? a + '|' + b : b + '|' + a;
        if (!shared.has(key)) shared.set(key, { lines: [], flip: false });
        const s = shared.get(key);
        if (!s.lines.includes(l.id)) s.lines.push(l.id);
        if (l.bends && l.bends[key]) s.flip = true;
      }
    }
    return shared;
  }

  function segmentPath(doc, shared, l, a, b) {
    const key = a < b ? a + '|' + b : b + '|' + a;
    const s = shared.get(key);
    const [p, q] = a < b ? [a, b] : [b, a];
    const sp = doc.stations[p], sq = doc.stations[q];
    let pts = route([sp.gx * G, sp.gy * G], [sq.gx * G, sq.gy * G], s.flip);
    const slot = s.lines.indexOf(l.id) - (s.lines.length - 1) / 2;
    pts = offset(pts, slot * LW);
    if (a > b) pts = pts.slice().reverse();
    return { key, pts, bend: pts.length > 2 };
  }

  Grid.route = route;

  // All drawn stretches as world-px polylines (used to keep station names off lines).
  Grid.lineGeometry = doc => {
    const shared = segments(doc), out = [];
    for (const l of doc.lines || []) {
      for (let i = 0; i < l.stops.length - 1; i++) {
        const a = l.stops[i], b = l.stops[i + 1];
        if (doc.stations[a] && doc.stations[b] && a !== b) out.push(segmentPath(doc, shared, l, a, b).pts);
      }
    }
    return out;
  };

  const d = pts => 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L');

  // ---------- drawing ----------
  const layer = document.createElementNS(SVGNS, 'g');
  layer.setAttribute('class', 'g-lines');

  Grid.onRender((world, doc) => {
    // lines sit underneath the stations
    if (layer.parentNode !== world) world.insertBefore(layer, world.querySelector('.g-stations'));
    if (drawingId && !lineById(doc, drawingId)) drawingId = null;
    if (Grid.tool !== 'line') drawingId = null;
    const act = lineSel() || drawingId;
    const shared = segments(doc);
    let html = '';
    const lines = (doc.lines || []).slice().sort((a, b) => (a.id === act) - (b.id === act));
    for (const l of lines) {
      const dim = act && l.id !== act ? ' dim' : '';
      for (let i = 0; i < l.stops.length - 1; i++) {
        const a = l.stops[i], b = l.stops[i + 1];
        if (!doc.stations[a] || !doc.stations[b] || a === b) continue;
        const sg = segmentPath(doc, shared, l, a, b);
        html += `<path class="g-ln${dim}" d="${d(sg.pts)}" style="stroke:${esc(l.color)}" stroke-width="${LW}"/>` +
          `<path class="g-ln-hit" data-ln="${esc(l.id)}" data-seg="${esc(sg.key)}"${sg.bend ? ' data-bend="1"' : ''} d="${d(sg.pts)}"/>`;
      }
    }
    // dashed preview from the last station to the mouse while drawing
    const dl = drawingId && lineById(doc, drawingId);
    const last = dl && doc.stations[dl.stops[dl.stops.length - 1]];
    if (dl && last && hover && (hover.gx !== last.gx || hover.gy !== last.gy)) {
      const pts = route([last.gx * G, last.gy * G], [hover.gx * G, hover.gy * G], false);
      html += `<path class="g-ln-draft" d="${d(pts)}" style="stroke:${esc(dl.color)}" stroke-width="${LW}"/>`;
    }
    layer.innerHTML = html;
    renderPanel(doc);
  });

  // ---------- side panel ----------
  function renderPanel(doc) {
    const act = lineSel() || drawingId;
    const lines = doc.lines || [];
    $('gLines').innerHTML = lines.length
      ? '<ul>' + lines.map(l => `<li><button type="button" class="ln${l.id === act ? ' on' : ''}" data-gl="${esc(l.id)}">${badge(l.color, l.ref || '•')}<span class="nm">${esc(l.name)}<small class="stat">${M[l.mode] ? esc(M[l.mode].label) : ''} · ${l.stops.length} station${l.stops.length === 1 ? '' : 's'}</small></span></button></li>`).join('') + '</ul>'
      : '<p class="empty">No lines yet. Pick "Draw lines" and click your stations one after another.</p>';

    const card = $('gLineCard');
    const l = act && lineById(doc, act);
    if (!l) { card.hidden = true; card.innerHTML = ''; card.dataset.for = ''; return; }
    card.hidden = false;
    if (card.dataset.for === l.id && card.contains(document.activeElement)) return;
    card.dataset.for = l.id;
    const drawing = drawingId === l.id;
    card.innerHTML = `
      <div class="grid">
        <label class="wide">Name<input id="glName" type="text" maxlength="60" value="${esc(l.name)}"></label>
        <label>Label<input id="glRef" type="text" maxlength="6" value="${esc(l.ref)}"></label>
        <label>Colour<input id="glColor" type="color" value="${esc(l.color)}"></label>
        <label class="wide">Type<select id="glMode">${MODES.map(m => `<option value="${m.id}"${m.id === l.mode ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label>
      </div>
      <p class="ustats">${l.stops.length} station${l.stops.length === 1 ? '' : 's'}</p>
      <p class="gnote">${drawing ? 'Click stations or grid points to add them. Click the last station again, or press Enter, to finish.' : 'To bend a stretch the other way, click that stretch of the selected line.'}</p>
      <div class="btns">
        <button type="button" id="glDraw" class="primary">${drawing ? 'Done adding stations' : 'Add stations'}</button>
        <button type="button" id="glRev"${l.stops.length > 1 ? '' : ' disabled'} title="Turn the line around, so new stations go on the other end">Reverse</button>
        <button type="button" id="glDel" class="danger">Delete line</button>
      </div>`;

    // text and colour: live preview while typing, one undo step at the end
    const live = (el, ev, apply) => {
      let before = null;
      el.addEventListener('focus', () => { before = Grid.snapshot(); });
      el.addEventListener(ev, () => { const x = lineById(Grid.doc, l.id); if (x) { apply(x, el.value); Grid.preview(); } });
      const finish = () => { if (before) { const b = before; before = null; Grid.commit(Grid.doc, b); } };
      el.addEventListener('change', finish);
      el.addEventListener('blur', finish);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' && el.tagName === 'INPUT') el.blur(); e.stopPropagation(); });
    };
    live($('glName'), 'input', (x, v) => { x.name = v || 'Line'; });
    live($('glRef'), 'input', (x, v) => { x.ref = v.trim(); });
    live($('glColor'), 'input', (x, v) => { x.color = v; });
    $('glMode').addEventListener('change', e => { const c = clone(); lineById(c, l.id).mode = e.target.value; Grid.commit(c); });
    $('glDraw').addEventListener('click', () => {
      if (drawing) finishDrawing();
      else { Grid.setTool('line'); drawingId = l.id; Grid.select('line', l.id); }
    });
    $('glRev').addEventListener('click', () => { const c = clone(); lineById(c, l.id).stops.reverse(); Grid.commit(c); });
    armed($('glDel'), 'Click again to delete', () => {
      const c = clone(); c.lines = c.lines.filter(x => x.id !== l.id);
      if (drawingId === l.id) drawingId = null;
      Grid.commit(c);
    });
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

  // ---------- actions ----------
  function newLine(c) {
    c.lines = c.lines || [];
    c.next = c.next || 1;
    const n = c.lines.length + 1;
    const l = { id: 'l' + (c.next++).toString(36), name: 'Line ' + n, ref: String(n), mode: 'metro', color: PALETTE[(n - 1) % PALETTE.length], stops: [], bends: {} };
    c.lines.push(l);
    return l;
  }

  function startNewLine() {
    const c = clone(); const l = newLine(c);
    Grid.commit(c);
    Grid.setTool('line');
    drawingId = l.id;
    Grid.select('line', l.id);
  }

  function finishDrawing() {
    const id = drawingId;
    drawingId = null;
    if (id) {
      // a line with fewer than two stations isn't a line yet: drop it
      const l = lineById(Grid.doc, id);
      if (l && l.stops.length < 2) {
        const c = clone(); c.lines = c.lines.filter(x => x.id !== id);
        // and the station its first click placed on an empty grid point, if nothing else uses it
        if (placed && l.stops[0] === placed && !c.lines.some(x => x.stops.includes(placed))) delete c.stations[placed];
        placed = null;
        Grid.commit(c);
        Grid.select(null);
        return;
      }
    }
    Grid.select(id ? 'line' : null, id);
  }

  // Click on a station or grid point while drawing: add it to the line.
  function addStop(c) {
    const doc = clone();
    let l = drawingId && lineById(doc, drawingId);
    if (!l) { l = newLine(doc); drawingId = l.id; }
    const g = c.target.closest && c.target.closest('[data-st]');
    let id = g ? g.dataset.st : Grid.stations.stationAt(doc, c.gx, c.gy);
    let fresh = false;
    if (!id) { id = Grid.stations.addStationTo(doc, c.gx, c.gy); fresh = true; }
    if (l.stops[l.stops.length - 1] === id) { finishDrawing(); return; } // clicking the last station again = done
    if (!l.stops.length) placed = fresh ? id : null;
    l.stops.push(id);
    Grid.commit(doc);
    Grid.select('line', l.id);
  }

  // Click on a stretch of the selected line: bend it the other way.
  function flipBend(lineId, key) {
    const c = clone(); const l = lineById(c, lineId); if (!l) return;
    l.bends = l.bends || {};
    // all lines on this stretch share the bend
    const on = !segments(c).get(key).flip;
    for (const x of c.lines) { x.bends = x.bends || {}; if (on) x.bends[key] = 1; else delete x.bends[key]; }
    Grid.commit(c);
  }

  // ---------- canvas interaction ----------
  Grid.addTool({
    click(c) {
      if (Grid.tool === 'line') { addStop(c); return true; }
      const hit = c.target.closest && c.target.closest('[data-ln]');
      if (Grid.tool === 'select' && hit) {
        const id = hit.dataset.ln;
        if (lineSel() === id && hit.dataset.bend) flipBend(id, hit.dataset.seg);
        else Grid.select('line', id);
        return true;
      }
      return false;
    },
    hover(c) {
      if (Grid.tool !== 'line') { if (hover) { hover = null; Grid.preview(); } return; }
      if (hover && hover.gx === c.gx && hover.gy === c.gy) return;
      hover = { gx: c.gx, gy: c.gy };
      Grid.preview();
    },
    key(e) {
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (k === 'l') { Grid.setTool('line'); return true; }
      if (Grid.tool !== 'line') return false;
      if (k === 'enter' || k === 'escape') {
        if (drawingId) finishDrawing(); else Grid.setTool('select');
        return true;
      }
      if (k === 'backspace' && drawingId) { Grid.undo(); return true; }
      return false;
    }
  }, true);

  $('gNewLine').addEventListener('click', startNewLine);
  $('gLines').addEventListener('click', e => {
    const b = e.target.closest('[data-gl]'); if (!b) return;
    const id = b.dataset.gl;
    if (drawingId && drawingId !== id) finishDrawing();
    Grid.select(lineSel() === id ? null : 'line', id);
  });

  Grid.onPlace(() => { drawingId = null; hover = null; placed = null; });
}
