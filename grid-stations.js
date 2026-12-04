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
    const shapes = stationShapes(doc);
    const labels = placeLabels(doc, used, shapes);
    let html = '';
    // the selected station is drawn last, so it's on top
    const ids = Object.keys(doc.stations).sort((a, b) => (a === sel) - (b === sel));
    for (const id of ids) {
      const s = doc.stations[id];
      const t = T[s.type] || T.single;
      const lb = labels[id];
      html += `<g class="g-st${id === sel ? ' sel' : ''}" data-st="${esc(id)}" transform="translate(${s.gx * G} ${s.gy * G})">` +
        drawShape(shapes.get(id), t, id === sel, t.id === 'single' && served[id] && served[id].length === 1 ? served[id][0] : null) +
        `<text class="g-st-name${id === sel ? ' sel' : ''}${lb.inside ? ' in' : ''}" data-lb="1" text-anchor="${lb.a}"${lb.rot ? ` transform="rotate(-45 ${lb.x} ${lb.ys[0]})"` : ''}>` +
        lb.lines.map((l, i) => `<tspan x="${lb.x.toFixed(1)}" y="${lb.ys[i].toFixed(1)}">${esc(l)}</tspan>`).join('') + '</text></g>';
    }
    layer.innerHTML = html;
    renderPanel(doc);
  });

  // ---------- station shapes ----------
  // A station on one line is a circle on that line. Where several lines stop
  // side by side, the station is a rounded bar across all of them (like on
  // printed metro maps), turned to the direction most lines run in.
  function stationShapes(doc) {
    const ports = Grid.stationPorts ? Grid.stationPorts(doc) : new Map();
    const out = new Map();
    for (const id of Object.keys(doc.stations)) {
      const s = doc.stations[id], t = T[s.type] || T.single;
      const cx = s.gx * G, cy = s.gy * G;
      const ps = (ports.get(id) || []).map(p => ({ ...p, x: p.x - cx, y: p.y - cy }));
      // distinct points where lines meet the station
      const pts = [];
      for (const p of ps) if (!pts.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 1)) pts.push(p);
      if (pts.length < 2) {
        const p = pts[0] || { x: 0, y: 0 };
        out.set(id, { kind: 'circle', x: p.x, y: p.y, r: t.r, ext: t.r + Math.hypot(p.x, p.y) });
        continue;
      }
      // the direction most lines run in (ignoring which way)
      const votes = new Map();
      for (const p of ps) {
        let a = Math.round(Math.atan2(p.uy, p.ux) / (Math.PI / 4)); a = ((a % 4) + 4) % 4;
        votes.set(a, (votes.get(a) || 0) + 1);
      }
      // lines all one way: a bar across them, turned with them. Lines meeting
      // from different directions: an upright box (unless all are diagonal)
      // a bundle turning by 45° at the station: a bar halfway between both directions
      const axes = [...votes.keys()].sort();
      const half = axes.length === 2 && ((axes[1] - axes[0]) === 1 || (axes[0] === 0 && axes[1] === 3));
      const main = axes.length === 1 ? axes[0] * 45
        : half ? (axes[0] === 0 && axes[1] === 3 ? 157.5 : (axes[0] + axes[1]) * 22.5)
        : axes.every(a => a % 2) ? 45 : 0;
      const ux = Math.cos(main * Math.PI / 180), uy = Math.sin(main * Math.PI / 180);
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const p of pts) {
        const a = p.x * ux + p.y * uy, b = -p.x * uy + p.y * ux;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
      }
      const r = s.type === 'interchange' ? 8 : 6.5, w = s.type === 'interchange' ? 4 : 3;
      out.set(id, {
        kind: 'bar', angle: main, r, w,
        x: a0 - r, y: b0 - r, wd: a1 - a0 + 2 * r, ht: b1 - b0 + 2 * r,
        ext: r + Math.max(Math.abs(a0), Math.abs(a1), Math.abs(b0), Math.abs(b1))
      });
    }
    return out;
  }

  function drawShape(sh, t, selected, colour) {
    if (!sh || sh.kind === 'circle') {
      const x = sh ? sh.x : 0, y = sh ? sh.y : 0;
      return (selected ? `<circle class="g-st-ring" cx="${x}" cy="${y}" r="${t.r + 6}"/>` : '') +
        `<circle class="g-st-hit" cx="${x}" cy="${y}" r="${Math.max(t.r + 6, 14)}"/>` +
        `<circle class="g-st-dot" cx="${x}" cy="${y}" r="${t.r}" stroke-width="${t.w}"${colour ? ` style="stroke:${esc(colour)}"` : ''}/>`;
    }
    const rot = `transform="rotate(${sh.angle})"`;
    return `<g ${rot}>` +
      (selected ? `<rect class="g-st-ring" x="${sh.x - 6}" y="${sh.y - 6}" width="${sh.wd + 12}" height="${sh.ht + 12}" rx="${sh.r + 6}"/>` : '') +
      `<rect class="g-st-hit" x="${sh.x - 6}" y="${sh.y - 6}" width="${sh.wd + 12}" height="${sh.ht + 12}" rx="${sh.r + 6}"/>` +
      `<rect class="g-st-dot" x="${sh.x}" y="${sh.y}" width="${sh.wd}" height="${sh.ht}" rx="${sh.r}" stroke-width="${sh.w}"/></g>`;
  }

  // ---------- station names (labels) ----------
  // A name can go on 8 sides of its station, on two lines (long names with a
  // space or hyphen), or inside the station when its box is big enough. It's
  // either placed by hand (station.label = { side, rot }) or automatically.
  const SIDES = [
    { id: 'E', name: 'Right', v: [1, 0] },
    { id: 'N', name: 'Above', v: [0, -1] },
    { id: 'S', name: 'Below', v: [0, 1] },
    { id: 'W', name: 'Left', v: [-1, 0] },
    { id: 'NE', name: 'Above right', v: [1, -1] },
    { id: 'SE', name: 'Below right', v: [1, 1] },
    { id: 'NW', name: 'Above left', v: [-1, -1] },
    { id: 'SW', name: 'Below left', v: [-1, 1] }
  ];
  const INSIDE = { id: 'C', name: 'Inside the station', v: [0, 0] };
  const SIDE = Object.fromEntries([...SIDES, INSIDE].map(s => [s.id, s]));
  const CHAR_W = 7.4, LH = 15, GAP = 4; // rough size of 13 px semi-bold text
  const IN_SCALE = 11 / 13;             // names inside a station are a bit smaller

  // "Theobald-Ziegler-Straße" -> ["Theobald-Ziegler-", "Straße"]: split at the
  // space or hyphen closest to the middle.
  function twoLines(name) {
    if (name.length < 13) return null;
    let best = -1;
    for (let i = 1; i < name.length - 1; i++) {
      if (name[i] === ' ' || name[i] === '-' || name[i] === '/') {
        if (best < 0 || Math.abs(i - name.length / 2) < Math.abs(best - name.length / 2)) best = i;
      }
    }
    if (best < 0) return null;
    const cut = name[best] === ' ' ? best : best + 1;
    return [name.slice(0, cut).trim(), name.slice(cut).trim()];
  }

  // The station's shape as a box around its grid point: [x0, y0, x1, y1].
  function shapeBox(sh, t) {
    if (!sh || sh.kind === 'circle') {
      const x = sh ? sh.x : 0, y = sh ? sh.y : 0, r = t.r + t.w / 2;
      return [x - r, y - r, x + r, y + r];
    }
    const c = Math.cos(sh.angle * Math.PI / 180), s = Math.sin(sh.angle * Math.PI / 180), h = sh.w / 2;
    const xs = [], ys = [];
    for (const [x, y] of [[sh.x - h, sh.y - h], [sh.x + sh.wd + h, sh.y - h], [sh.x - h, sh.y + sh.ht + h], [sh.x + sh.wd + h, sh.y + sh.ht + h]]) {
      xs.push(x * c - y * s); ys.push(x * s + y * c);
    }
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  // One way to write a station's name: where the text goes (relative to the
  // grid point) and the box it covers.
  function candidate(sh, t, side, lines) {
    const bb = shapeBox(sh, t);
    const inside = side.id === 'C';
    const k = inside ? IN_SCALE : 1;
    const w = Math.max(...lines.map(l => l.length)) * CHAR_W * k, h = lines.length * LH * k;
    const [vx, vy] = side.v;
    const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    let left = vx > 0 ? bb[2] + GAP : vx < 0 ? bb[0] - GAP - w : cx - w / 2;
    let top = vy > 0 ? bb[3] + GAP - 2 : vy < 0 ? bb[1] - GAP + 2 - h : cy - h / 2;
    if (vx && vy) { left += vx > 0 ? -GAP : GAP; top += vy > 0 ? -GAP / 2 : GAP / 2; } // corners sit snugly
    if (inside) { left = cx - w / 2; top = cy - h / 2; }
    const a = inside || !vx ? 'middle' : vx > 0 ? 'start' : 'end';
    const x = a === 'start' ? left : a === 'end' ? left + w : left + w / 2;
    return { side: side.id, lines, a, x, ys: lines.map((_, i) => top + (i * LH + 11) * k), box: [left, top, left + w, top + h], inside };
  }

  // Inside fits when the station is an upright box or bar wide and tall enough.
  function fitsInside(sh, lines) {
    if (!sh || sh.kind !== 'bar' || sh.angle % 90) return false;
    const upright = sh.angle % 180 === 0;
    const W = upright ? sh.wd : sh.ht, H = upright ? sh.ht : sh.wd;
    return W >= Math.max(...lines.map(l => l.length)) * CHAR_W * IN_SCALE + 6 && H >= lines.length * LH * IN_SCALE;
  }

  // A name turned 45° (by hand) reads upwards to the right: on the upper/right
  // sides it starts at the station, on the lower/left sides it ends there.
  function turned(sh, t, side, name) {
    const bb = shapeBox(sh, t), r = Math.max(-bb[0], bb[2], -bb[1], bb[3]);
    const [vx, vy] = side.v;
    const a = vx - vy > 0 || side.id === 'SE' ? 'start' : 'end';
    const x = vx ? vx * (r + 3) : (side.id === 'N' ? 2 : -2), y = vy ? vy * (r + 3) + (vy > 0 ? 8 : 0) : 5;
    const d = name.length * CHAR_W * Math.SQRT1_2, sx = a === 'end' ? -1 : 1;
    return { side: side.id, lines: [name], a, x, ys: [y], rot: true,
      box: [Math.min(x, x + sx * d) - 6, Math.min(y, y - sx * d) - 8, Math.max(x, x + sx * d) + 6, Math.max(y, y - sx * d) + 4] };
  }
  const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

  // Hand-placed names first, then the busiest stations, each taking the way of
  // writing that collides least with lines, stations and names already placed.
  // A second round lets every name move again now that all the others are known.
  function placeLabels(doc, used, shapes) {
    const out = {};
    const ids = Object.keys(doc.stations);
    const tOf = id => T[doc.stations[id].type] || T.single;
    const at = (id, b) => [b[0] + doc.stations[id].gx * G, b[1] + doc.stations[id].gy * G, b[2] + doc.stations[id].gx * G, b[3] + doc.stations[id].gy * G];
    // points along every line, every 6 px, indexed in 64 px cells
    const PC = 64, pts = new Map();
    const pkey = (x, y) => Math.floor(x / PC) + ',' + Math.floor(y / PC);
    for (const pl of (Grid.lineGeometry ? Grid.lineGeometry(doc) : [])) {
      for (let i = 0; i < pl.length - 1; i++) {
        const [x1, y1] = pl[i], [x2, y2] = pl[i + 1], n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 6));
        for (let k = 0; k <= n; k++) {
          const x = x1 + (x2 - x1) * k / n, y = y1 + (y2 - y1) * k / n, key = pkey(x, y);
          if (!pts.has(key)) pts.set(key, []);
          pts.get(key).push(x, y);
        }
      }
    }
    // boxes of stations and placed names, indexed the same way: [box, cost per px², owner]
    const boxes = new Map();
    const cellsOf = b => { const out = []; for (let x = Math.floor(b[0] / PC); x <= Math.floor(b[2] / PC); x++) for (let y = Math.floor(b[1] / PC); y <= Math.floor(b[3] / PC); y++) out.push(x + ',' + y); return out; };
    const addBox = (b, w, owner) => { const e = [b, w, owner]; for (const k of cellsOf(b)) { if (!boxes.has(k)) boxes.set(k, []); boxes.get(k).push(e); } return e; };
    const removeBox = e => { for (const k of cellsOf(e[0])) { const l = boxes.get(k); if (l) boxes.set(k, l.filter(x => x !== e)); } };
    for (const id of ids) addBox(at(id, shapeBox(shapes.get(id), tOf(id))), 0.5, null);
    const cost = (b, inside) => {
      let c = 0;
      const seen = new Set();
      for (const key of cellsOf(b)) {
        const p = pts.get(key);
        if (p && !inside) for (let i = 0; i < p.length; i += 2) if (p[i] > b[0] - 1 && p[i] < b[2] + 1 && p[i + 1] > b[1] - 1 && p[i + 1] < b[3] + 1) c += 3;
        for (const o of boxes.get(key) || []) {
          if (seen.has(o)) continue; seen.add(o);
          if (inside && o[2] === null && overlap(b, o[0]) >= (b[2] - b[0]) * (b[3] - b[1]) * 0.99) continue; // its own station
          c += overlap(b, o[0]) * o[1];
        }
      }
      return c;
    };
    // every way to write this station's name, with a small preference cost
    const options = id => {
      const s = doc.stations[id], sh = shapes.get(id), t = tOf(id);
      if (s.label && s.label.rot) return SIDES.map((sd, i) => [turned(sh, t, sd, s.name), i * 0.05]);
      const out = [];
      const split = twoLines(s.name);
      for (const lines of split ? [[s.name], split] : [[s.name]]) {
        const extra = lines.length > 1 ? 6 : 0;
        if (fitsInside(sh, lines)) out.push([candidate(sh, t, INSIDE, lines), extra - 4]);
        SIDES.forEach((sd, i) => out.push([candidate(sh, t, sd, lines), extra + i * 0.05 + (sd.v[0] && sd.v[1] ? 1 : 0)]));
      }
      return out;
    };
    const entries = {};
    const choose = id => {
      let best = null, bestScore = Infinity;
      for (const [c, pref] of options(id)) {
        let score = pref + cost(at(id, c.box), c.inside);
        // own lines leaving on this side (or 45° next to it)
        if (!c.inside && !c.rot) {
          const sd = SIDE[c.side];
          for (const [dx, dy] of used[id] || []) {
            const ang = Math.abs(Math.atan2(dy, dx) - Math.atan2(sd.v[1], sd.v[0]));
            if (Math.min(ang, 2 * Math.PI - ang) < 0.5) score += 25;
          }
        }
        if (score < bestScore) { bestScore = score; best = c; }
      }
      return best;
    };
    const put = (id, c) => { out[id] = c; entries[id] = addBox(at(id, c.box), 1, id); };
    // by hand
    const manual = id => { const l = doc.stations[id].label; return l && SIDE[l.side] ? l : null; };
    for (const id of ids) {
      const m = manual(id); if (!m) continue;
      const s = doc.stations[id], sh = shapes.get(id), t = tOf(id);
      if (m.rot) put(id, turned(sh, t, SIDE[m.side] === INSIDE ? SIDES[0] : SIDE[m.side], s.name));
      else if (m.side === 'C') put(id, fitsInside(sh, [s.name]) ? candidate(sh, t, INSIDE, [s.name]) : choose(id));
      else put(id, candidate(sh, t, SIDE[m.side], [s.name]));
    }
    // automatic: busiest stations first (bigger shapes, then interchanges)
    const served = {};
    for (const l of doc.lines || []) for (const st of new Set(l.stops)) served[st] = (served[st] || 0) + 1;
    const auto = ids.filter(id => !manual(id)).sort((a, b) => (served[b] || 0) - (served[a] || 0));
    for (const id of auto) put(id, choose(id));
    for (let round = 0; round < (Grid.quick ? 0 : 2); round++) {
      for (const id of auto) { removeBox(entries[id]); put(id, choose(id)); }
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
        <label>Name position<select id="gSide"><option value="auto">Automatic</option>${[...SIDES, INSIDE].map(x => `<option value="${x.id}"${s.label && s.label.side === x.id ? ' selected' : ''}>${x.name}</option>`).join('')}</select></label>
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
