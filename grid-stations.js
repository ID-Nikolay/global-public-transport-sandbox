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

  let tool = 'select';   // 'select' or 'station'
  let sel = null;        // selected station id

  const clone = () => JSON.parse(Grid.snapshot());
  const stationAt = (doc, gx, gy) => Object.keys(doc.stations).find(id => doc.stations[id].gx === gx && doc.stations[id].gy === gy) || null;

  // ---------- drawing ----------
  const layer = document.createElementNS(SVGNS, 'g');
  layer.setAttribute('class', 'g-stations');

  Grid.onRender((world, doc) => {
    if (layer.parentNode !== world) world.appendChild(layer);
    if (sel && !doc.stations[sel]) sel = null; // e.g. after undo
    let html = '';
    // the selected station is drawn last, so it's on top
    const ids = Object.keys(doc.stations).sort((a, b) => (a === sel) - (b === sel));
    for (const id of ids) {
      const s = doc.stations[id];
      const t = T[s.type] || T.single;
      html += `<g class="g-st${id === sel ? ' sel' : ''}" data-st="${esc(id)}" transform="translate(${s.gx * G} ${s.gy * G})">` +
        (id === sel ? `<circle class="g-st-ring" r="${t.r + 6}"/>` : '') +
        `<circle class="g-st-hit" r="${Math.max(t.r + 6, 14)}"/>` +
        `<circle class="g-st-dot" r="${t.r}" stroke-width="${t.w}"/>` +
        `<text class="g-st-name" x="${t.r + 7}" y="5">${esc(s.name)}</text></g>`;
    }
    layer.innerHTML = html;
    renderPanel(doc);
  });

  // ---------- side panel ----------
  function renderPanel(doc) {
    const n = Object.keys(doc.stations).length;
    $('gCount').textContent = n ? `${n} station${n === 1 ? '' : 's'} on this grid.` : '';
    $('gHelp').textContent = tool === 'station'
      ? 'Click a grid point to place a station. Click a station to select it.'
      : 'Click a station to edit it, drag it to move it. Drag empty space to move around.';
    for (const b of document.querySelectorAll('#gTool .chip')) b.classList.toggle('on', b.dataset.t === tool);
    document.getElementById('gsvg').dataset.tool = tool;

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
      const st = Grid.doc.stations[sel]; if (!st) return;
      st.name = input.value || 'Station';
      Grid.preview();
    });
    const finish = () => { if (before) { const b = before; before = null; Grid.commit(Grid.doc, b); } };
    input.addEventListener('change', finish);
    input.addEventListener('blur', finish);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); e.stopPropagation(); });
    $('gType').addEventListener('change', e => {
      const d = clone(); d.stations[sel].type = e.target.value; Grid.commit(d);
    });
    $('gDel').addEventListener('click', removeSelected);
  }

  // ---------- actions ----------
  function select(id) { sel = id; Grid.preview(); }

  function addStation(gx, gy) {
    const d = clone();
    d.next = d.next || 1;
    const id = 's' + (d.next++).toString(36);
    const n = Object.keys(d.stations).length + 1;
    d.stations[id] = { gx, gy, name: 'Station ' + n, type: 'single' };
    sel = id;
    Grid.commit(d);
  }

  function removeSelected() {
    if (!sel) return;
    const d = clone();
    delete d.stations[sel];
    // lines (coming in #8) lose this stop too
    for (const l of d.lines || []) if (Array.isArray(l.stops)) l.stops = l.stops.filter(x => x !== sel);
    sel = null;
    Grid.commit(d);
  }

  function setTool(t) { tool = t; Grid.preview(); }

  // ---------- canvas interaction ----------
  Grid.addTool({
    // Pressing on a station selects it; dragging moves it from grid point to grid point.
    down(c) {
      const g = c.target.closest && c.target.closest('[data-st]');
      if (!g) return null;
      const id = g.dataset.st;
      const before = Grid.snapshot();
      if (sel !== id) select(id);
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
      if (tool === 'station') {
        const hit = stationAt(Grid.doc, c.gx, c.gy);
        if (hit) select(hit); else addStation(c.gx, c.gy);
        return true;
      }
      if (sel) { select(null); return true; }
      return false;
    },
    key(e) {
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (k === 's') { setTool('station'); return true; }
      if (k === 'v') { setTool('select'); return true; }
      if (k === 'escape') { if (sel) select(null); else setTool('select'); return true; }
      if ((k === 'delete' || k === 'backspace') && sel) { removeSelected(); return true; }
      return false;
    }
  });

  $('gTool').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (b) setTool(b.dataset.t);
  });

  // a new city starts with nothing selected
  Grid.onPlace(() => { sel = null; });
}
