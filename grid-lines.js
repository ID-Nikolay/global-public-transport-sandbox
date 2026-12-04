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

  // Every stretch between two stations, with the lines on it in order from right
  // to left (looking from the station whose id sorts first). A stretch is always
  // routed from that station, so lines going either way share exactly the same
  // path and sit neatly side by side.
  //
  // The order keeps lines from crossing: two lines on a stretch are compared by
  // following them onwards until they part. The one that turns off further to
  // the right goes on the right. If they never part ahead, the same is done
  // looking back. Lines that share their whole route keep a fixed order.
  function stretches(doc) {
    const shared = new Map();
    const lines = doc.lines || [];
    const index = new Map(lines.map((l, i) => [l.id, i]));
    for (const l of lines) {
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
    const byId = new Map(lines.map(l => [l.id, l]));
    const P = id => doc.stations[id];
    // the stop after v on line l, travelling from u to v
    const next = (l, u, v) => {
      for (let i = 0; i < l.stops.length; i++) {
        if (l.stops[i] !== v) continue;
        if (l.stops[i - 1] === u && l.stops[i + 1] !== undefined) return l.stops[i + 1];
        if (l.stops[i + 1] === u && l.stops[i - 1] !== undefined) return l.stops[i - 1];
      }
      return undefined;
    };
    // how far to the right of the way u -> v the stop w lies (-1 left … 1 right)
    const right = (u, v, w) => {
      if (w === undefined || !P(w)) return 0;
      const dx = P(v).gx - P(u).gx, dy = P(v).gy - P(u).gy, wx = P(w).gx - P(v).gx, wy = P(w).gy - P(v).gy;
      const l = Math.hypot(dx, dy) * Math.hypot(wx, wy);
      return l ? (dx * wy - dy * wx) / l : 0;
    };
    // which way a line runs along p -> q
    const forward = (l, p, q) => l.stops.some((x, i) => x === p && l.stops[i + 1] === q);
    const compare = (A, B, p, q) => {
      // look ahead (towards q), then back (towards p)
      for (const [u0, v0, sign] of [[p, q, 1], [q, p, -1]]) {
        let u = u0, v = v0;
        for (let step = 0; step < 80; step++) {
          const na = next(A, u, v), nb = next(B, u, v);
          if (na === undefined && nb === undefined) break;
          if (na !== nb) {
            const ra = right(u, v, na), rb = right(u, v, nb);
            if (Math.abs(ra - rb) > 1e-6) return sign * (rb - ra);
            break;
          }
          u = v; v = na;
        }
      }
      // same route: a fixed order, kept the same way round along the route
      const ia = index.get(A.id), ib = index.get(B.id);
      const ref = ia < ib ? A : B;
      return (forward(ref, p, q) ? 1 : -1) * (ia - ib);
    };
    for (const [key, s] of shared) {
      if (s.lines.length < 2) continue;
      const [p, q] = key.split('|');
      s.lines.sort((x, y) => compare(byId.get(x), byId.get(y), p, q));
    }
    return shared;
  }

  // The same doc is drawn several times per change (lines, stations, names):
  // remember the last result while nothing that matters has changed.
  let memo = { sig: null, data: null };
  function segments(doc) {
    const sig = JSON.stringify([(doc.lines || []).map(l => [l.id, l.stops, l.bends]), Object.entries(doc.stations).map(([k, v]) => [k, v.gx, v.gy])]);
    if (memo.sig !== sig) memo = { sig, data: stretches(doc) };
    return memo.data;
  }

  // One stretch of line l from a to b: its points (in travel direction) and its
  // sideways offset (px, positive = left of the travel direction).
  function segmentPath(doc, shared, l, a, b) {
    const key = a < b ? a + '|' + b : b + '|' + a;
    const s = shared.get(key);
    const [p, q] = a < b ? [a, b] : [b, a];
    const sp = doc.stations[p], sq = doc.stations[q];
    let pts = route([sp.gx * G, sp.gy * G], [sq.gx * G, sq.gy * G], s.flip);
    // slot 0 = rightmost; offset() shifts to the left of p -> q for positive values
    const o = (s.lines.indexOf(l.id) - (s.lines.length - 1) / 2) * LW;
    pts = offset(pts, o);
    if (a > b) pts = pts.slice().reverse();
    return { key, pts, bend: pts.length > 2, o: a < b ? o : -o, n: s.lines.length };
  }

  // A whole line as one path, with rounded corners at bends and stations.
  // Corners of lines side by side share a centre, so the curves nest
  // (inner lines turn tighter, outer lines wider) and never overlap.
  function linePath(doc, shared, l, R, Rs) {
    const v = []; // [x, y, offset, at a station?]
    for (let i = 0; i < l.stops.length - 1; i++) {
      const a = l.stops[i], b = l.stops[i + 1];
      if (!doc.stations[a] || !doc.stations[b] || a === b) continue;
      const sg = segmentPath(doc, shared, l, a, b);
      for (const [j, pt] of sg.pts.entries()) {
        const last = v[v.length - 1];
        if (j === 0 && last && Math.hypot(last[0] - pt[0], last[1] - pt[1]) < 0.5) { last[2] = (last[2] + sg.o) / 2; continue; }
        v.push([pt[0], pt[1], sg.o, j === 0 || j === sg.pts.length - 1]);
      }
    }
    if (v.length < 2) return '';
    let out = 'M' + v[0][0].toFixed(1) + ' ' + v[0][1].toFixed(1);
    for (let i = 1; i < v.length - 1; i++) {
      const [ax, ay] = v[i - 1], [bx, by, o, atStation] = v[i], [cx, cy] = v[i + 1];
      const l1 = Math.hypot(bx - ax, by - ay), l2 = Math.hypot(cx - bx, cy - by);
      if (l1 < 0.01 || l2 < 0.01) { out += 'L' + bx.toFixed(1) + ' ' + by.toFixed(1); continue; }
      const u1 = [(bx - ax) / l1, (by - ay) / l1], u2 = [(cx - bx) / l2, (cy - by) / l2];
      const cross = u1[0] * u2[1] - u1[1] * u2[0], dot = Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]));
      const turn = Math.acos(dot);
      if (turn < 0.05) { out += 'L' + bx.toFixed(1) + ' ' + by.toFixed(1); continue; }
      // the inside of a right turn is the right side (negative offset)
      // at a station the line must pass through it: a tight turn, hidden under the station's bar
      const radius = atStation ? Rs : Math.max(4, R + o * Math.sign(cross));
      const t = Math.min(radius * Math.tan(turn / 2), l1 / 2, l2 / 2);
      out += 'L' + (bx - u1[0] * t).toFixed(1) + ' ' + (by - u1[1] * t).toFixed(1) +
        'Q' + bx.toFixed(1) + ' ' + by.toFixed(1) + ' ' + (bx + u2[0] * t).toFixed(1) + ' ' + (by + u2[1] * t).toFixed(1);
    }
    const e = v[v.length - 1];
    return out + 'L' + e[0].toFixed(1) + ' ' + e[1].toFixed(1);
  }
  // corner radius for bends between stations (wide enough for the widest
  // bundle to curve in nested arcs) and at stations (tight)
  function cornerRadius(shared) {
    let n = 1;
    for (const s of shared.values()) n = Math.max(n, s.lines.length);
    return [Math.max(G * 0.9, (n / 2) * LW + 14), LW * 0.75];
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

  // Where lines meet each station: the shifted end points of every stretch,
  // with the direction of the stretch there (used to draw wide stations).
  Grid.stationPorts = doc => {
    const shared = segments(doc), ports = new Map();
    const add = (id, p, q) => {
      const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1;
      if (!ports.has(id)) ports.set(id, []);
      ports.get(id).push({ x: p[0], y: p[1], ux: dx / len, uy: dy / len });
    };
    for (const l of doc.lines || []) {
      for (let i = 0; i < l.stops.length - 1; i++) {
        const a = l.stops[i], b = l.stops[i + 1];
        if (!doc.stations[a] || !doc.stations[b] || a === b) continue;
        const pts = segmentPath(doc, shared, l, a, b).pts;
        add(a, pts[0], pts[1]);
        add(b, pts[pts.length - 1], pts[pts.length - 2]);
      }
    }
    return ports;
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
    const [R, Rs] = cornerRadius(shared);
    let html = '', hits = '';
    const lines = (doc.lines || []).slice().sort((a, b) => (a.id === act) - (b.id === act));
    for (const l of lines) {
      const dim = act && l.id !== act ? ' dim' : '';
      const path = linePath(doc, shared, l, R, Rs);
      if (path) html += `<path class="g-ln${dim}" d="${path}" style="stroke:${esc(l.color)}" stroke-width="${LW}"/>`;
      // click areas stay per stretch, so a stretch's bend can be flipped
      for (let i = 0; i < l.stops.length - 1; i++) {
        const a = l.stops[i], b = l.stops[i + 1];
        if (!doc.stations[a] || !doc.stations[b] || a === b) continue;
        const sg = segmentPath(doc, shared, l, a, b);
        hits += `<path class="g-ln-hit" data-ln="${esc(l.id)}" data-seg="${esc(sg.key)}"${sg.bend ? ' data-bend="1"' : ''} d="${d(sg.pts)}"/>`;
      }
    }
    html += hits;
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
