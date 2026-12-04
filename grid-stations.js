// Global Public Transport Sandbox Editor — grid designer: stations (issue #7).
// Place single and interchange stations on grid points, move them by dragging,
// rename them, change their type or delete them. Every change can be undone.
{
  'use strict';

  const Grid = window.GPTSGrid;
  const { G } = Grid;
  const $ = id => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const TYPES = [
    { id: 'single', label: 'Station', r: 7, w: 3 },
    { id: 'interchange', label: 'Interchange', r: 11, w: 4.5 }
  ];
  const T = Object.fromEntries(TYPES.map(t => [t.id, t]));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // the selected station id (selection is shared with lines through Grid.sel)
  const selId = () => (Grid.sel && Grid.sel.kind === 'station' ? Grid.sel.id : null);

  const clone = () => JSON.parse(Grid.snapshot());
  const stationAt = (doc, gx, gy) => Object.keys(doc.stations).find(id => doc.stations[id].gx === gx && doc.stations[id].gy === gy) || null;

  // ---------- drawing ----------
  const layer = document.createElementNS(SVGNS, 'g');
  layer.setAttribute('class', 'g-stations');

  Grid.onRender((world, doc) => {
    if (layer.parentNode !== world) world.appendChild(layer);
    const sel = selId();
    // a station served by exactly one line takes that line's colour
    const served = {};
    for (const l of doc.lines || []) for (const id of new Set(l.stops || [])) (served[id] = served[id] || []).push(l.color);
    // which directions lines leave each station in, so names can go somewhere free
    const used = {};
    const sgn = Math.sign;
    // A stretch is routed from the station whose id sorts first: straight part
    // first, or the 45° part first if its bend is flipped (see grid-lines.js).
    const leave = (fromId, toId, flip) => {
      const a = doc.stations[fromId], b = doc.stations[toId];
      const dx = b.gx - a.gx, dy = b.gy - a.gy, ax = Math.abs(dx), ay = Math.abs(dy);
      if (!dx || !dy || ax === ay) return [sgn(dx), sgn(dy)];
      const straightFirst = (fromId < toId) !== !!flip;
      if (!straightFirst) return [sgn(dx), sgn(dy)];
      return ax > ay ? [sgn(dx), 0] : [0, sgn(dy)];
    };
    for (const l of doc.lines || []) {
      const st = (l.stops || []).filter(id => doc.stations[id]);
      for (let i = 0; i < st.length; i++) {
        for (const j of [i - 1, i + 1]) {
          if (j < 0 || j >= st.length || st[j] === st[i]) continue;
          const key = st[i] < st[j] ? st[i] + '|' + st[j] : st[j] + '|' + st[i];
          const flip = (doc.lines || []).some(x => x.bends && x.bends[key]);
          (used[st[i]] = used[st[i]] || []).push(leave(st[i], st[j], flip));
        }
      }
    }
    const labels = placeLabels(doc, used);
    let html = '';
    // the selected station is drawn last, so it's on top
    const ids = Object.keys(doc.stations).sort((a, b) => (a === sel) - (b === sel));
    for (const id of ids) {
      const s = doc.stations[id];
      const t = T[s.type] || T.single;
      const lb = labels[id];
      html += `<g class="g-st${id === sel ? ' sel' : ''}" data-st="${esc(id)}" transform="translate(${s.gx * G} ${s.gy * G})">` +
        (id === sel ? `<circle class="g-st-ring" r="${t.r + 6}"/>` : '') +
        `<circle class="g-st-hit" r="${Math.max(t.r + 6, 14)}"/>` +
        `<circle class="g-st-dot" r="${t.r}" stroke-width="${t.w}"${t.id === 'single' && served[id] && served[id].length === 1 ? ` style="stroke:${esc(served[id][0])}"` : ''}/>` +
        `<text class="g-st-name${id === sel ? ' sel' : ''}" data-lb="1" x="${lb.x}" y="${lb.y}" text-anchor="${lb.a}"${lb.rot ? ` transform="rotate(-45 ${lb.x} ${lb.y})"` : ''}>${esc(s.name)}</text></g>`;
    }
    layer.innerHTML = html;
    renderPanel(doc);
  });

  // ---------- station names (labels) ----------
  // Eight sides around a station. A label is either placed by hand
  // (station.label = { side, rot }) or automatically ("auto", the default).
  const SIDES = [
    { id: 'E', name: 'Right', v: [1, 0], at: r => ({ x: r + 7, y: 5, a: 'start' }) },
    { id: 'N', name: 'Above', v: [0, -1], at: r => ({ x: 0, y: -(r + 8), a: 'middle' }) },
    { id: 'S', name: 'Below', v: [0, 1], at: r => ({ x: 0, y: r + 18, a: 'middle' }) },
    { id: 'W', name: 'Left', v: [-1, 0], at: r => ({ x: -(r + 7), y: 5, a: 'end' }) },
    { id: 'NE', name: 'Above right', v: [1, -1], at: r => ({ x: r + 3, y: -(r + 3), a: 'start' }) },
    { id: 'SE', name: 'Below right', v: [1, 1], at: r => ({ x: r + 3, y: r + 13, a: 'start' }) },
    { id: 'NW', name: 'Above left', v: [-1, -1], at: r => ({ x: -(r + 3), y: -(r + 3), a: 'end' }) },
    { id: 'SW', name: 'Below left', v: [-1, 1], at: r => ({ x: -(r + 3), y: r + 13, a: 'end' }) }
  ];
  const SIDE = Object.fromEntries(SIDES.map(s => [s.id, s]));
  const CHAR_W = 7.4, TEXT_H = 15; // rough size of 13 px semi-bold text

  // Rough box of a label, in world px: [x1, y1, x2, y2].
  function box(s, r, side, rot, name) {
    const p = pos(side, r, rot), w = Math.max(1, name.length) * CHAR_W;
    const ox = s.gx * G, oy = s.gy * G;
    if (rot) {
      // turned 45° upwards: the text runs diagonally from its anchor
      const d = w * Math.SQRT1_2, sx = p.a === 'end' ? -1 : 1;
      const x1 = ox + p.x, y1 = oy + p.y;
      return [Math.min(x1, x1 + sx * d) - 6, Math.min(y1, y1 - sx * d) - 8, Math.max(x1, x1 + sx * d) + 6, Math.max(y1, y1 - sx * d) + 4];
    }
    const x1 = p.a === 'start' ? p.x : p.a === 'end' ? p.x - w : p.x - w / 2;
    return [ox + x1, oy + p.y - 11, ox + x1 + w, oy + p.y + TEXT_H - 11];
  }
  // Where the text starts. A name turned 45° reads upwards to the right, so on the
  // upper/right sides it starts at the station, on the lower/left sides it ends there.
  function pos(side, r, rot) {
    const p = side.at(r);
    if (!rot) return p;
    const lean = side.v[0] - side.v[1];
    const a = lean > 0 || side.id === 'SE' ? 'start' : 'end';
    const x = side.id === 'N' ? 2 : side.id === 'S' ? -2 : p.x;
    return { x, y: side.id === 'S' ? r + 10 : p.y, a };
  }
  const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

  // Hand-placed labels first, then each automatic label takes the side that
  // collides least with its own lines, other lines, stations and labels.
  function placeLabels(doc, used) {
    const out = {}, placed = [];
    const ids = Object.keys(doc.stations);
    const R = id => (T[doc.stations[id].type] || T.single).r;
    // points along every line, every 8 px, indexed in 64 px cells
    const PC = 64, pts = new Map();
    const pkey = (x, y) => Math.floor(x / PC) + ',' + Math.floor(y / PC);
    for (const pl of (Grid.lineGeometry ? Grid.lineGeometry(doc) : [])) {
      for (let i = 0; i < pl.length - 1; i++) {
        const [x1, y1] = pl[i], [x2, y2] = pl[i + 1], n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 8));
        for (let k = 0; k <= n; k++) {
          const x = x1 + (x2 - x1) * k / n, y = y1 + (y2 - y1) * k / n, key = pkey(x, y);
          if (!pts.has(key)) pts.set(key, []);
          pts.get(key).push(x, y);
        }
      }
    }
    // boxes of stations and placed labels, indexed the same way
    const boxes = new Map();
    const addBox = (b, w) => {
      for (let x = Math.floor(b[0] / PC); x <= Math.floor(b[2] / PC); x++) for (let y = Math.floor(b[1] / PC); y <= Math.floor(b[3] / PC); y++) {
        const key = x + ',' + y; if (!boxes.has(key)) boxes.set(key, []); boxes.get(key).push([b, w]);
      }
    };
    for (const id of ids) { const s = doc.stations[id], r = R(id) + 2; addBox([s.gx * G - r, s.gy * G - r, s.gx * G + r, s.gy * G + r], 10); }
    const cost = b => {
      let c = 0;
      const seen = new Set();
      for (let x = Math.floor(b[0] / PC); x <= Math.floor(b[2] / PC); x++) for (let y = Math.floor(b[1] / PC); y <= Math.floor(b[3] / PC); y++) {
        const key = x + ',' + y, p = pts.get(key);
        if (p) for (let i = 0; i < p.length; i += 2) if (p[i] > b[0] && p[i] < b[2] && p[i + 1] > b[1] && p[i + 1] < b[3]) c += 4;
        for (const o of boxes.get(key) || []) { if (seen.has(o)) continue; seen.add(o); c += overlap(b, o[0]) / o[1]; }
      }
      return c;
    };
    const set = (id, side, rot) => {
      const s = doc.stations[id];
      const p = pos(side, R(id), rot);
      out[id] = { ...p, rot, side: side.id };
      addBox(box(s, R(id), side, rot, s.name), 20);
    };
    const manual = id => { const l = doc.stations[id].label; return l && SIDE[l.side] ? l : null; };
    for (const id of ids) { const m = manual(id); if (m) set(id, SIDE[m.side], !!m.rot); }
    for (const id of ids) {
      if (manual(id)) continue;
      const s = doc.stations[id], r = R(id), rot = !!(s.label && s.label.rot);
      let best = null, bestScore = Infinity;
      for (const [i, side] of SIDES.entries()) {
        const b = box(s, r, side, rot, s.name);
        let score = i * 0.01; // small preference for the order above
        // own lines leaving on this side (or 45° next to it)
        for (const [dx, dy] of used[id] || []) {
          const ang = Math.abs(Math.atan2(dy, dx) - Math.atan2(side.v[1], side.v[0]));
          if (Math.min(ang, 2 * Math.PI - ang) < 0.8) score += 100;
        }
        score += cost(b);
        if (score < bestScore) { bestScore = score; best = side; }
      }
      set(id, best, rot);
    }
    return out;
  }

  // ---------- side panel ----------
  function renderPanel(doc) {
    const n = Object.keys(doc.stations).length;
    $('gCount').textContent = n ? `${n} station${n === 1 ? '' : 's'} on this grid.` : '';
    const sel = selId();
    const card = $('gCard');
    const s = sel && doc.stations[sel];
    if (!s) { card.hidden = true; card.innerHTML = ''; card.dataset.for = ''; return; }
    card.hidden = false;
    // don't rebuild the card while someone is typing in it
    if (card.dataset.for === sel && card.contains(document.activeElement)) return;
    card.dataset.for = sel;
    card.innerHTML = `
      <div class="grid">
        <label class="wide">Station name<input id="gName" type="text" maxlength="60" value="${esc(s.name)}"></label>
        <label class="wide">Type<select id="gType">${TYPES.map(t => `<option value="${t.id}"${t.id === (s.type || 'single') ? ' selected' : ''}>${t.label}</option>`).join('')}</select></label>
        <label>Name position<select id="gSide"><option value="auto">Automatic</option>${SIDES.map(x => `<option value="${x.id}"${s.label && s.label.side === x.id ? ' selected' : ''}>${x.name}</option>`).join('')}</select></label>
        <label>Name angle<select id="gRot"><option value="0">Level</option><option value="45"${s.label && s.label.rot ? ' selected' : ''}>Turned 45°</option></select></label>
      </div>
      <p class="gnote">Tip: drag a station's name to put it on another side.</p>
      <p class="ustats">Grid ${s.gx}, ${s.gy}</p>
      <div class="btns"><button type="button" id="gDel" class="danger">Delete station</button></div>`;

    const input = $('gName');
    let before = null;
    input.addEventListener('focus', () => { before = Grid.snapshot(); });
    input.addEventListener('input', () => {
      const st = Grid.doc.stations[selId()]; if (!st) return;
      st.name = input.value || 'Station';
      Grid.preview();
    });
    const finish = () => { if (before) { const b = before; before = null; Grid.commit(Grid.doc, b); } };
    input.addEventListener('change', finish);
    input.addEventListener('blur', finish);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); e.stopPropagation(); });
    $('gType').addEventListener('change', e => {
      const d = clone(); d.stations[selId()].type = e.target.value; Grid.commit(d);
    });
    $('gDel').addEventListener('click', removeSelected);
    $('gSide').addEventListener('change', e => setLabel(selId(), { side: e.target.value === 'auto' ? undefined : e.target.value }));
    $('gRot').addEventListener('change', e => setLabel(selId(), { rot: e.target.value === '45' ? 1 : 0 }));
  }

  // ---------- actions ----------
  // Change a station's label settings; a label that is automatic and level needs no settings.
  function setLabel(id, change, d = clone()) {
    const s = d.stations[id]; if (!s) return d;
    const l = { ...(s.label || {}), ...change };
    if (!l.side) delete l.side;
    if (!l.rot) delete l.rot;
    if (Object.keys(l).length) s.label = l; else delete s.label;
    Grid.commit(d);
    return d;
  }

  const select = id => Grid.select(id ? 'station' : null, id);

  function addStation(gx, gy) {
    const d = clone();
    d.next = d.next || 1;
    const id = 's' + (d.next++).toString(36);
    const n = Object.keys(d.stations).length + 1;
    d.stations[id] = { gx, gy, name: 'Station ' + n, type: 'single' };
    Grid.commit(d);
    select(id);
    return id;
  }

  function removeSelected() {
    const sel = selId(); if (!sel) return;
    const d = clone();
    delete d.stations[sel];
    // lines lose this stop too (and two stops in a row that are now the same become one)
    for (const l of d.lines || []) if (Array.isArray(l.stops)) l.stops = l.stops.filter(x => x !== sel).filter((x, i, a) => i === 0 || a[i - 1] !== x);
    Grid.commit(d);
  }
  const setTool = t => Grid.setTool(t);

  // ---------- canvas interaction ----------
  Grid.addTool({
    // Pressing on a station selects it; dragging moves it from grid point to grid point.
    down(c) {
      if (Grid.tool !== 'select' && Grid.tool !== 'station') return null; // other tools use clicks on stations while drawing
      const g = c.target.closest && c.target.closest('[data-st]');
      if (!g) return null;
      const id = g.dataset.st;
      const before = Grid.snapshot();
      // dragging a name moves it to the side of the station the pointer is on
      if (c.target.closest('[data-lb]')) {
        if (selId() !== id) select(id);
        return {
          move(c2) {
            const s = Grid.doc.stations[id], v = Grid.view; if (!s || !v) return;
            const wx = (c2.sx - v.x) / v.k - s.gx * G, wy = (c2.sy - v.y) / v.k - s.gy * G;
            if (Math.hypot(wx, wy) < 6) return;
            const ang = Math.atan2(wy, wx);
            let side = SIDES[0], best = Infinity;
            for (const x of SIDES) { const a = Math.abs(ang - Math.atan2(x.v[1], x.v[0])); const dd = Math.min(a, 2 * Math.PI - a); if (dd < best) { best = dd; side = x; } }
            if (s.label && s.label.side === side.id) return;
            s.label = { ...(s.label || {}), side: side.id };
            Grid.preview();
          },
          up() { Grid.commit(Grid.doc, before); },
          cancel() { Grid.commit(Grid.doc, before); }
        };
      }
      if (selId() !== id) select(id);
      return {
        move(c2) {
          const s = Grid.doc.stations[id]; if (!s) return;
          if (s.gx === c2.gx && s.gy === c2.gy) return;
          if (stationAt(Grid.doc, c2.gx, c2.gy)) return; // one station per grid point
          s.gx = c2.gx; s.gy = c2.gy;
          Grid.preview();
        },
        up() { Grid.commit(Grid.doc, before); },
        cancel() { Grid.commit(Grid.doc, before); }
      };
    },
    click(c) {
      if (Grid.tool === 'station') {
        const hit = stationAt(Grid.doc, c.gx, c.gy);
        if (hit) select(hit); else addStation(c.gx, c.gy);
        return true;
      }
      // clicking empty space clears the selection
      if (Grid.tool === 'select' && Grid.sel) { Grid.select(null); return true; }
      return false;
    },
    key(e) {
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (k === 's') { setTool('station'); return true; }
      if (k === 'v') { setTool('select'); return true; }
      if (k === 'escape') { if (Grid.sel) Grid.select(null); else setTool('select'); return true; }
      if ((k === 'delete' || k === 'backspace') && selId()) { removeSelected(); return true; }
      return false;
    }
  });

  // Used by lines: find the station on a grid point, or place a new one there.
  Grid.stations = { stationAt, addStationTo(d, gx, gy) {
    d.next = d.next || 1;
    const id = 's' + (d.next++).toString(36);
    d.stations[id] = { gx, gy, name: 'Station ' + (Object.keys(d.stations).length + 1), type: 'single' };
    return id;
  } };
}
