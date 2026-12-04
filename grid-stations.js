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
    let html = '';
    // the selected station is drawn last, so it's on top
    const ids = Object.keys(doc.stations).sort((a, b) => (a === sel) - (b === sel));
    for (const id of ids) {
      const s = doc.stations[id];
      const t = T[s.type] || T.single;
      html += `<g class="g-st${id === sel ? ' sel' : ''}" data-st="${esc(id)}" transform="translate(${s.gx * G} ${s.gy * G})">` +
        (id === sel ? `<circle class="g-st-ring" r="${t.r + 6}"/>` : '') +
        `<circle class="g-st-hit" r="${Math.max(t.r + 6, 14)}"/>` +
        `<circle class="g-st-dot" r="${t.r}" stroke-width="${t.w}"${t.id === 'single' && served[id] && served[id].length === 1 ? ` style="stroke:${esc(served[id][0])}"` : ''}/>` +
        label(s.name, t.r, used[id]) + '</g>';
    }
    layer.innerHTML = html;
    renderPanel(doc);
  });

  // Station name on the first free side: right, above, below, left, then the corners.
  // (Moving and rotating labels by hand comes with issue #9.)
  const SIDES = [
    ['1,0', r => ({ x: r + 7, y: 5, a: 'start' })],
    ['0,-1', r => ({ x: 0, y: -(r + 8), a: 'middle' })],
    ['0,1', r => ({ x: 0, y: r + 18, a: 'middle' })],
    ['-1,0', r => ({ x: -(r + 7), y: 5, a: 'end' })],
    ['1,-1', r => ({ x: r + 3, y: -(r + 3), a: 'start' })],
    ['1,1', r => ({ x: r + 3, y: r + 13, a: 'start' })],
    ['-1,-1', r => ({ x: -(r + 3), y: -(r + 3), a: 'end' })],
    ['-1,1', r => ({ x: -(r + 3), y: r + 13, a: 'end' })]
  ];
  // A side is blocked by a line leaving in the same direction, or 45° next to it.
  function label(name, r, dirs) {
    const clash = k => {
      const [sx, sy] = k.split(',').map(Number);
      return (dirs || []).filter(([dx, dy]) => Math.abs(Math.atan2(dy, dx) - Math.atan2(sy, sx)) % (2 * Math.PI) < 0.8 ||
        Math.abs(Math.abs(Math.atan2(dy, dx) - Math.atan2(sy, sx)) - 2 * Math.PI) < 0.8).length;
    };
    let side = SIDES[0], best = Infinity;
    for (const sd of SIDES) { const c = clash(sd[0]); if (c < best) { best = c; side = sd; } if (!c) break; }
    const p = side[1](r);
    return `<text class="g-st-name" x="${p.x}" y="${p.y}" text-anchor="${p.a}">${esc(name)}</text>`;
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
      </div>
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
  }

  // ---------- actions ----------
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
      if (Grid.tool === 'line') return null; // lines use station clicks while drawing
      const g = c.target.closest && c.target.closest('[data-st]');
      if (!g) return null;
      const id = g.dataset.st;
      const before = Grid.snapshot();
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
