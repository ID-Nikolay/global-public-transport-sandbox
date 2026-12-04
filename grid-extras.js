// Global Public Transport Sandbox Editor — grid designer: map extras (issue #10).
// Rivers and other water, and fare zones. They're drawn underneath lines and
// stations and follow the same grid: straight or 45° between the points you click.
{
  'use strict';

  const Grid = window.GPTSGrid;
  const { G } = Grid;
  const $ = id => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const RIVER_W = { narrow: 14, wide: 28 };
  const ZONE_COLOURS = ['#f7a600', '#00a650', '#8e44ad', '#0072bc', '#e4002b', '#7a7a7a'];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let drawingId = null;   // the river or zone new points are added to
  let hover = null;       // grid point under the mouse while drawing

  const clone = () => JSON.parse(Grid.snapshot());
  const selId = () => (Grid.sel && Grid.sel.kind === 'extra' ? Grid.sel.id : null);
  const byId = (doc, id) => (doc.extras || []).find(x => x.id === id) || null;
  const drawingKind = () => (Grid.tool === 'river' || Grid.tool === 'zone' ? Grid.tool : null);

  // The outline through the clicked points, straight or 45° (as lines are).
  function outline(x, closed) {
    const p = x.pts.map(([gx, gy]) => [gx * G, gy * G]);
    const out = [];
    const n = closed ? p.length : p.length - 1;
    for (let i = 0; i < n; i++) {
      const seg = Grid.route(p[i], p[(i + 1) % p.length], false);
      out.push(...(i ? seg.slice(1) : seg));
    }
    return out.length ? out : p;
  }
  const d = (pts, close) => pts.length ? 'M' + pts.map(q => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('L') + (close ? 'Z' : '') : '';

  // River name along its longest straight stretch (kept readable, never upside down).
  function riverName(x, pts) {
    if (!x.name || pts.length < 2) return '';
    let best = 0, bi = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      if (l > best) { best = l; bi = i; }
    }
    const [a, b] = [pts[bi], pts[bi + 1]];
    let ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
    if (ang > 90) ang -= 180; if (ang < -90) ang += 180;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    return `<text class="g-river-name" x="${mx.toFixed(1)}" y="${(my + 4).toFixed(1)}" text-anchor="middle" transform="rotate(${ang.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)})">${esc(x.name)}</text>`;
  }

  // ---------- drawing ----------
  const layer = document.createElementNS(SVGNS, 'g');
  layer.setAttribute('class', 'g-extras');

  Grid.onRender((world, doc) => {
    // underneath lines and stations
    const under = world.querySelector('.g-lines') || world.querySelector('.g-stations');
    if (layer.parentNode !== world || layer.nextSibling !== under) world.insertBefore(layer, under);
    if (!drawingKind()) drawingId = null;
    if (drawingId && !byId(doc, drawingId)) drawingId = null;
    const sel = selId() || drawingId;
    let zones = '', rivers = '', top = '';
    for (const x of doc.extras || []) {
      if (x.kind === 'zone') {
        const closed = x.pts.length > 2 && x.id !== drawingId;
        const pts = outline(x, closed);
        const c = esc(x.color || ZONE_COLOURS[0]);
        zones += `<path class="g-zone${x.id === sel ? ' sel' : ''}" d="${d(pts, closed)}" style="fill:${c};stroke:${c}"/>` +
          `<path class="g-ex-hit${closed ? ' fill' : ''}" data-ex="${esc(x.id)}" d="${d(pts, closed)}"/>`;
        if (x.name && pts.length) {
          const minX = Math.min(...pts.map(q => q[0])), minY = Math.min(...pts.map(q => q[1]));
          zones += `<text class="g-zone-name" x="${minX + 10}" y="${minY + 20}" style="fill:${c}">${esc(x.name.toUpperCase())}</text>`;
        }
      } else {
        const pts = outline(x, false);
        rivers += `<path class="g-river${x.id === sel ? ' sel' : ''}" d="${d(pts)}" stroke-width="${RIVER_W[x.width] || RIVER_W.narrow}"/>` +
          `<path class="g-ex-hit" data-ex="${esc(x.id)}" d="${d(pts)}" stroke-width="${(RIVER_W[x.width] || RIVER_W.narrow) + 8}"/>` +
          riverName(x, pts);
      }
      // corner handles on the selected (or drawn) river/zone: drag them to reshape
      if (x.id === sel) top += x.pts.map(([gx, gy], i) => `<circle class="g-vx" data-vx="${i}" data-exv="${esc(x.id)}" cx="${gx * G}" cy="${gy * G}" r="6"/>`).join('');
    }
    // dashed preview from the last point to the mouse while drawing
    const dx = drawingId && byId(doc, drawingId);
    if (dx && dx.pts.length && hover) {
      const last = dx.pts[dx.pts.length - 1];
      if (hover.gx !== last[0] || hover.gy !== last[1]) {
        const pts = Grid.route([last[0] * G, last[1] * G], [hover.gx * G, hover.gy * G], false);
        top += `<path class="g-ex-draft" d="${d(pts)}"/>`;
      }
    }
    // zones go under rivers, so water stays visible
    layer.innerHTML = zones + rivers + top;
    renderPanel(doc);
  });

  // ---------- side panel ----------
  function renderPanel(doc) {
    const card = $('gExCard');
    const id = selId() || drawingId;
    const x = id && byId(doc, id);
    if (!x) { card.hidden = true; card.innerHTML = ''; card.dataset.for = ''; return; }
    card.hidden = false;
    if (card.dataset.for === x.id + x.pts.length && card.contains(document.activeElement)) return;
    card.dataset.for = x.id + x.pts.length;
    const river = x.kind === 'river';
    const drawing = drawingId === x.id;
    card.innerHTML = `
      <div class="grid">
        <label class="wide">${river ? 'River name' : 'Zone name'}<input id="geName" type="text" maxlength="40" value="${esc(x.name || '')}" placeholder="${river ? 'e.g. Danube' : 'e.g. Zone 100'}"></label>
        ${river
          ? `<label class="wide">Width<select id="geWidth"><option value="narrow">Narrow</option><option value="wide"${x.width === 'wide' ? ' selected' : ''}>Wide</option></select></label>`
          : `<label class="wide">Colour<input id="geColor" type="color" value="${esc(x.color || ZONE_COLOURS[0])}"></label>`}
      </div>
      <p class="gnote">${drawing
        ? (river ? 'Click grid points along the river. Click the last point again, or press Enter, to finish.' : 'Click grid points around the zone. Click the first point again, or press Enter, to close it.')
        : 'Drag the round handles to reshape it.'}</p>
      <div class="btns">
        ${drawing ? '<button type="button" id="geDone" class="primary">Done</button>' : ''}
        <button type="button" id="geDel" class="danger">Delete ${river ? 'river' : 'zone'}</button>
      </div>`;

    const name = $('geName');
    let before = null;
    name.addEventListener('focus', () => { before = Grid.snapshot(); });
    name.addEventListener('input', () => { const y = byId(Grid.doc, x.id); if (y) { y.name = name.value; Grid.preview(); } });
    const finish = () => { if (before) { const b = before; before = null; Grid.commit(Grid.doc, b); } };
    name.addEventListener('change', finish);
    name.addEventListener('blur', finish);
    name.addEventListener('keydown', e => { if (e.key === 'Enter') name.blur(); e.stopPropagation(); });
    if (river) $('geWidth').addEventListener('change', e => { const c = clone(); byId(c, x.id).width = e.target.value; Grid.commit(c); });
    else {
      const col = $('geColor');
      let b2 = null;
      col.addEventListener('focus', () => { b2 = Grid.snapshot(); });
      col.addEventListener('input', () => { const y = byId(Grid.doc, x.id); if (y) { y.color = col.value; Grid.preview(); } });
      col.addEventListener('change', () => { if (b2) { const b = b2; b2 = null; Grid.commit(Grid.doc, b); } });
    }
    if ($('geDone')) $('geDone').addEventListener('click', finishDrawing);
    $('geDel').addEventListener('click', () => {
      const c = clone(); c.extras = c.extras.filter(y => y.id !== x.id);
      if (drawingId === x.id) drawingId = null;
      Grid.commit(c);
    });
  }

  // ---------- actions ----------
  function addPoint(c) {
    const kind = drawingKind();
    const doc = clone();
    doc.extras = doc.extras || [];
    doc.next = doc.next || 1;
    let x = drawingId && byId(doc, drawingId);
    if (!x || x.kind !== kind) {
      const zones = doc.extras.filter(y => y.kind === 'zone').length;
      x = kind === 'zone'
        ? { id: 'x' + (doc.next++).toString(36), kind, name: 'Zone ' + (zones + 1), color: ZONE_COLOURS[zones % ZONE_COLOURS.length], pts: [] }
        : { id: 'x' + (doc.next++).toString(36), kind, name: '', width: 'narrow', pts: [] };
      doc.extras.push(x);
      drawingId = x.id;
    }
    const last = x.pts[x.pts.length - 1], first = x.pts[0];
    if (last && last[0] === c.gx && last[1] === c.gy) { finishDrawing(); return; }             // last point again = done
    if (kind === 'zone' && first && x.pts.length > 2 && first[0] === c.gx && first[1] === c.gy) { finishDrawing(); return; } // first point = close
    x.pts.push([c.gx, c.gy]);
    Grid.commit(doc);
    Grid.select('extra', x.id);
  }

  function finishDrawing() {
    const id = drawingId;
    drawingId = null;
    const x = id && byId(Grid.doc, id);
    // too few points to be a river (2) or a zone (3): drop it
    if (x && x.pts.length < (x.kind === 'zone' ? 3 : 2)) {
      const c = clone(); c.extras = c.extras.filter(y => y.id !== id); Grid.commit(c);
      Grid.select(null);
      return;
    }
    Grid.select(x ? 'extra' : null, id);
  }

  // ---------- canvas interaction ----------
  Grid.addTool({
    // drag a corner handle of the selected river or zone
    down(c) {
      const h = c.target.closest && c.target.closest('[data-vx]');
      if (!h || drawingKind()) return null;
      const id = h.dataset.exv, i = +h.dataset.vx;
      const before = Grid.snapshot();
      return {
        move(c2) {
          const x = byId(Grid.doc, id); if (!x || !x.pts[i]) return;
          if (x.pts[i][0] === c2.gx && x.pts[i][1] === c2.gy) return;
          x.pts[i] = [c2.gx, c2.gy];
          Grid.preview();
        },
        up() { Grid.commit(Grid.doc, before); },
        cancel() { Grid.commit(Grid.doc, before); }
      };
    },
    click(c) {
      if (drawingKind()) { addPoint(c); return true; }
      const hit = c.target.closest && c.target.closest('[data-ex]');
      if (Grid.tool === 'select' && hit) { Grid.select('extra', hit.dataset.ex); return true; }
      return false;
    },
    hover(c) {
      if (!drawingKind()) { if (hover) { hover = null; Grid.preview(); } return; }
      if (hover && hover.gx === c.gx && hover.gy === c.gy) return;
      hover = { gx: c.gx, gy: c.gy };
      if (drawingId) Grid.preview();
    },
    key(e) {
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (k === 'r') { Grid.setTool('river'); return true; }
      if (k === 'z') { Grid.setTool('zone'); return true; }
      if (!drawingKind()) {
        if ((k === 'delete' || k === 'backspace') && selId()) {
          const c = clone(); c.extras = c.extras.filter(y => y.id !== selId()); Grid.commit(c);
          return true;
        }
        return false;
      }
      if (k === 'enter' || k === 'escape') {
        if (drawingId) finishDrawing(); else Grid.setTool('select');
        return true;
      }
      if (k === 'backspace' && drawingId) { Grid.undo(); return true; }
      return false;
    }
  }, true);

  Grid.onPlace(() => { drawingId = null; hover = null; });
}
