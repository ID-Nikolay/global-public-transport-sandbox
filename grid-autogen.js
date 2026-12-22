// Global Public Transport Sandbox Editor — grid designer: auto-generate (issues #12, #5).
// Builds a starting grid map from the city's real network (the one loaded on
// the real map), and optionally the lines of "Your plan": which stations each
// line serves, in which order, then a schematic layout on the grid. The result is an ordinary grid map: every
// station, line and name can be changed afterwards, and it can be undone.
//
// How it works, in short:
// 1. For every line, find the stations that lie on its tracks.
// 2. Put them in order: connect each line's stations by the shortest links
//    (a minimum spanning tree), take the longest path as the line and every
//    side branch as a branch line in the same colour. A line whose two ends
//    are close together becomes a ring.
// 3. Layout: squeeze the map towards the centre (the busy centre gets more room
//    than the outskirts), then gently pull every link towards straight or 45°
//    while keeping stations apart, and snap to free grid points.
{
  'use strict';

  const Grid = window.GPTSGrid;
  const App = window.GPTSApp;
  const { MODES, M } = App;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const DEFAULT_ON = new Set(['sbahn', 'metro', 'lightrail']);
  const NEAR_M = 120;          // a station counts as on a line within this distance of its track…
  const NEAR_RAIL_M = 250;     // …or this for trains: big stations' markers can sit far from the tracks
  const MAX_STATIONS = 800;    // above this the grid map gets unwieldy
  const chosen = new Set(DEFAULT_ON);
  let withPlan = true;   // also draw the lines of "Your plan"
  // lines of "Your plan" (real map) with at least two stations
  const planLines = () => {
    const ed = window.GPTSEditor, plan = ed && ed.plan;
    if (!plan) return null;
    const lines = plan.lines.filter(l => l.stops.filter(id => plan.stations[id]).length > 1);
    return lines.length ? { stations: plan.stations, lines } : null;
  };
  // Layout settings, from one slider: 0 = true to the real map, 1 = simpler lines.
  //  fish:  how much the busy centre is enlarged against the outskirts (1 = not at all)
  //  tol:   how far a straight run may stray from the real course (in typical links)
  //  trueW: how much the tidy-up cares about links pointing their real way
  //  hold:  how strongly stations are held near their real place
  //  real:  how much real distances count against even spacing
  let simple = 0.2;
  try { const v = parseFloat(localStorage.getItem('gpts-grid-simple')); if (v >= 0 && v <= 1) simple = v; } catch { /* storage unavailable */ }
  const TUNE = () => Object.assign({
    fish: 0.85 - 0.3 * simple, tol: 0.3 + 1.2 * simple, trueW: 6 * (1 - simple), hold: 0.03, real: 0.2
  }, window.GPTS_TUNE || {});

  // ---------- panel ----------
  function lineCounts(data, box) {
    const n = {};
    for (const l of data.lines) if (!l.status && inBox(l.bbox, box)) n[l.mode] = (n[l.mode] || 0) + 1;
    return n;
  }
  function renderPanel() {
    const { data, cityId, label, loading } = App.network();
    if (!data) {
      $('gaModes').innerHTML = '';
      $('gaBuild').disabled = true;
      $('gaIntro').textContent = loading
        ? `Loading ${label || 'this area'}’s network… The button works as soon as it has arrived.`
        : 'Open a city on the real map first; its network is used to build the grid map.';
      return;
    }
    const box = cityBox(cityId, data);
    const n = lineCounts(data, box);
    $('gaIntro').textContent = `Build a grid map from ${label || 'this area'}’s real lines, then change it as you like.`;
    const pl = planLines();
    $('gaModes').innerHTML = MODES.filter(m => m.id !== 'regional').map(m =>
      `<label class="mode"><input type="checkbox" data-ga="${m.id}"${chosen.has(m.id) ? ' checked' : ''}${n[m.id] ? '' : ' disabled'}><span class="sw" style="background:${m.color}"></span>${esc(m.label)}<span class="n">${n[m.id] || 0}</span></label>`).join('') +
      `<label class="mode" title="${pl ? 'The lines you drew under “Your plan” on the real map' : 'Draw lines under “Your plan” on the real map to add them here'}"><input type="checkbox" data-ga="plan"${withPlan && pl ? ' checked' : ''}${pl ? '' : ' disabled'}><span class="sw" style="background:repeating-linear-gradient(90deg,#e4002b 0 6px,#0072bc 6px 12px)"></span>Your plan<span class="n">${pl ? pl.lines.length : 0}</span></label>`;
    $('gaBuild').disabled = false;
  }
  $('gaSimple').value = Math.round(simple * 100);
  $('gaSimple').addEventListener('input', e => {
    simple = Math.max(0, Math.min(1, e.target.value / 100));
    try { localStorage.setItem('gpts-grid-simple', String(simple)); } catch { /* storage unavailable */ }
  });
  $('gaModes').addEventListener('change', e => {
    const m = e.target.dataset.ga; if (!m) return;
    if (m === 'plan') { withPlan = e.target.checked; return; }
    if (e.target.checked) chosen.add(m); else chosen.delete(m);
  });
  Grid.onPlace(() => { $('gaNote').textContent = ''; setTimeout(renderPanel, 0); });
  // the network loads after the city is picked: refresh when the panel is looked at
  document.getElementById('viewSwitch').addEventListener('click', () => setTimeout(renderPanel, 0));
  $('gridAuto').addEventListener('pointerenter', renderPanel);
  setInterval(() => { if (Grid.active && $('gaBuild').disabled) renderPanel(); }, 1500);

  $('gaBuild').addEventListener('click', () => {
    const { data, cityId, label } = App.network();
    if (!data) { renderPanel(); return; }
    const plan = withPlan ? planLines() : null;
    if (!chosen.size && !plan) { $('gaNote').textContent = 'Pick at least one type of line.'; return; }
    $('gaNote').textContent = 'Building…';
    $('gaBuild').disabled = true;
    // let the "Building…" message show before the work starts
    setTimeout(() => {
      try {
        const r = build(data, cityBox(cityId, data), chosen, plan);
        if (!r.doc) { $('gaNote').textContent = r.message; return; }
        const keep = (Grid.doc.extras || []);
        r.doc.extras = keep; // rivers and zones you drew stay
        Grid.commit(r.doc);
        Grid.select(null);
        Grid.setTool('select');
        Grid.fit();
        $('gaNote').textContent = `Built ${label || 'the'} grid map: ${r.lines} lines${r.planned ? ` (${r.planned} from your plan)` : ''}, ${r.stations} stations.${r.note ? ' ' + r.note : ''} Undo (Ctrl/⌘ + Z) brings back what was there before.`;
      } catch (e) {
        $('gaNote').textContent = 'Something went wrong while building the map: ' + (e.message || e);
      } finally { $('gaBuild').disabled = false; }
    }, 30);
  });

  // ---------- geometry helpers ----------
  const inBox = (b, box) => b[2] >= box[1] && b[0] <= box[3] && b[3] >= box[0] && b[1] <= box[2]; // line bbox [w,s,e,n] vs box [s,w,n,e]
  function cityBox(cityId, data) {
    const c = (window.CITIES || []).find(c => c.id === cityId);
    if (c) return c.bbox;
    // "current map view": the stations' extent
    let s = 90, w = 180, n = -90, e = -180;
    for (const f of data.st.features) { const [x, y] = f.geometry.coordinates; s = Math.min(s, y); n = Math.max(n, y); w = Math.min(w, x); e = Math.max(e, x); }
    return [s, w, n, e];
  }
  function projector(box) {
    const lat0 = (box[0] + box[2]) / 2, lon0 = (box[1] + box[3]) / 2, kx = Math.cos(lat0 * Math.PI / 180) * 111320, ky = 110540;
    return ([lon, lat]) => [(lon - lon0) * kx, -(lat - lat0) * ky];
  }
  function distSeg(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }
  const DIRS = [0, 1, 2, 3, 4, 5, 6, 7].map(i => [Math.cos(i * Math.PI / 4), Math.sin(i * Math.PI / 4)]);

  // ---------- 1 + 2: lines, their stations and the order ----------
  function build(data, box, modes, plan) {
    const proj = projector(box);
    const inside = ([lon, lat]) => lat >= box[0] && lat <= box[2] && lon >= box[1] && lon <= box[3];

    // the stations (already one per name and place in the data)
    const raw = [];
    for (const f of data.st.features) {
      const p = f.properties;
      if (p.status || !inside(f.geometry.coordinates)) continue;
      const ms = String(p.modes).split(',').filter(m => modes.has(m));
      if (!ms.length) continue;
      // "Stratford High Street Platform 1", "Dalston Kingsland (Platform 2)" -> the station's own name
      const name = String(p.name).replace(/\s*[(,–-]?\s*\b(platforms?|gleis|quai|voie|bahnsteig)\s+[\w\s/&+]+\)?$/i, '').trim() || p.name;
      // (a station joined from several entries has each entry's place in `parts`; they are joined again below)
      for (const ll of p.parts || [f.geometry.coordinates]) raw.push({ name, modes: ms, xy: proj(ll), ll });
    }
    // stations of "Your plan" (anywhere, also outside the city's box); one on an
    // existing station is merged with it below and becomes an interchange
    const planRaw = new Map();   // plan station id -> index in raw
    if (plan) for (const l of plan.lines) for (const id of l.stops) {
      const s = plan.stations[id]; if (!s) continue;
      if (!planRaw.has(id)) { planRaw.set(id, raw.length); raw.push({ name: s.name, modes: [], xy: proj([s.lon, s.lat]), ll: [s.lon, s.lat], plan: true }); }
      const r = raw[planRaw.get(id)];
      if (!r.modes.includes(l.mode)) r.modes.push(l.mode);
    }
    // One real place often has several names: "Wien Floridsdorf" (train) and
    // "Floridsdorf" (metro). Merge stations that are very close, or close and
    // with one name inside the other, and keep the shortest name.
    const norm = n => n.toLowerCase().replace(/\b(wien|bahnhof|bf|station|gare de|gare d'|métro)\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const parent = raw.map((_, i) => i);
    const root = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    {
      const C = 300, grid = new Map();
      raw.forEach((s, i) => { const k = Math.floor(s.xy[0] / C) + ',' + Math.floor(s.xy[1] / C); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
      raw.forEach((s, i) => {
        const gx = Math.floor(s.xy[0] / C), gy = Math.floor(s.xy[1] / C), ni = norm(s.name);
        for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) for (const j of grid.get(x + ',' + y) || []) {
          if (j <= i) continue;
          const d = Math.hypot(s.xy[0] - raw[j].xy[0], s.xy[1] - raw[j].xy[1]), nj = norm(raw[j].name);
          const related = ni && nj && (ni === nj || ni.includes(nj) || nj.includes(ni));
          // two stations of your plan stay apart unless they're the same station
          if (s.plan && raw[j].plan) continue;
          if (d < 80 || (related && d < 300) || ((s.plan || raw[j].plan) && ni && ni === nj && d < 400)) parent[root(i)] = root(j);
        }
      });
    }
    const groups = new Map();
    raw.forEach((s, i) => { const r = root(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(s); });
    const groupIndex = new Map([...groups.keys()].map((r, k) => [r, k]));
    const stations = [...groups.values()].map(g => {
      // a planned station joined to an existing one sits where the existing one is
      const real = g.filter(s => !s.plan), at = real.length ? real : g;
      const xy = [at.reduce((t, s) => t + s.xy[0], 0) / at.length, at.reduce((t, s) => t + s.xy[1], 0) / at.length];
      const ll = [at.reduce((t, s) => t + s.ll[0], 0) / at.length, at.reduce((t, s) => t + s.ll[1], 0) / at.length];
      const name = (real.length ? real : g).map(s => s.name).sort((a, b) => a.length - b.length)[0];
      // realModes: what really stops here, for finding the stations on real tracks
      return { name, modes: new Set(g.flatMap(s => s.modes)), realModes: new Set(real.flatMap(s => s.modes)), xy, ll, pts: real.map(s => s.xy) };
    });
    // index the station points in 250 m cells for quick lookups
    const CELL = 250, cells = new Map();
    const ck = (x, y) => Math.floor(x / CELL) + ',' + Math.floor(y / CELL);
    stations.forEach((s, i) => { for (const q of s.pts) { const k = ck(...q); if (!cells.has(k)) cells.set(k, new Set()); cells.get(k).add(i); } });
    const nearby = (a, b) => {
      const x1 = Math.floor((Math.min(a[0], b[0]) - NEAR_RAIL_M) / CELL), x2 = Math.floor((Math.max(a[0], b[0]) + NEAR_RAIL_M) / CELL);
      const y1 = Math.floor((Math.min(a[1], b[1]) - NEAR_RAIL_M) / CELL), y2 = Math.floor((Math.max(a[1], b[1]) + NEAR_RAIL_M) / CELL);
      const out = new Set();
      for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) { const c = cells.get(x + ',' + y); if (c) for (const i of c) out.add(i); }
      return out;
    };

    // track pieces per line (a line can be split over several features)
    const parts = new Map();
    for (const f of data.net.features) {
      const p = f.properties;
      if (!modes.has(p.mode) || p.status) continue;
      if (!parts.has(p.key)) parts.set(p.key, []);
      parts.get(p.key).push(...f.geometry.coordinates);
    }

    const out = [];   // { info, stops: [station index] } — one per line or branch
    let rings = 0;
    for (const L of data.lines) {
      if (!modes.has(L.mode) || L.status || !parts.has(L.key) || !inBox(L.bbox, box)) continue;
      // stations on this line's track
      const near = L.mode === 'sbahn' || L.mode === 'regional' ? NEAR_RAIL_M : NEAR_M;
      const on = new Set();
      // this line's own track, indexed in 500 m cells (to check long links)
      const TC = 500, track = new Map();
      for (const part of parts.get(L.key)) {
        const xy = part.map(proj);
        for (let i = 1; i < xy.length; i++) {
          const a = xy[i - 1], b = xy[i];
          for (let x = Math.floor(Math.min(a[0], b[0]) / TC); x <= Math.floor(Math.max(a[0], b[0]) / TC); x++)
            for (let y = Math.floor(Math.min(a[1], b[1]) / TC); y <= Math.floor(Math.max(a[1], b[1]) / TC); y++) {
              const k = x + ',' + y; if (!track.has(k)) track.set(k, []); track.get(k).push([a, b]);
            }
        }
      }
      const toTrack = p => {
        let best = Infinity;
        const cx = Math.floor(p[0] / TC), cy = Math.floor(p[1] / TC);
        for (let x = cx - 2; x <= cx + 2; x++) for (let y = cy - 2; y <= cy + 2; y++) for (const [a, b] of track.get(x + ',' + y) || []) best = Math.min(best, distSeg(p, a, b));
        return best;
      };
      // a link between two far-apart stations is real if the line's track runs
      // between them (a long stretch without stops); if not, stations are missing
      // from the data there and the line is split instead of drawn across
      const alongTrack = (p, q) => {
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]), tol = Math.max(600, len * 0.2), n = Math.ceil(len / 300);
        for (let k = 1; k < n; k++) if (toTrack([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]) > tol) return false;
        return true;
      };
      for (const part of parts.get(L.key)) {
        const xy = part.map(proj);
        for (let i = 1; i < xy.length; i++) {
          for (const si of nearby(xy[i - 1], xy[i])) {
            if (on.has(si) || !stations[si].realModes.has(L.mode)) continue;
            if (stations[si].pts.some(q => distSeg(q, xy[i - 1], xy[i]) < near)) on.add(si);
          }
        }
      }
      const ids = [...on];
      if (ids.length < 2) continue;
      for (const path of orderStops(ids, stations, alongTrack)) {
        if (path.ring) rings++;
        out.push({ info: L, stops: path.stops, branch: path.branch });
      }
    }
    // lines of your plan: their stations are already in order
    let planned = 0;
    if (plan) for (const l of plan.lines) {
      const stops = l.stops.filter(id => planRaw.has(id)).map(id => groupIndex.get(root(planRaw.get(id))))
        .filter((v, i, a) => i === 0 || a[i - 1] !== v);
      if (stops.length < 2) continue;
      out.push({ info: { key: 'plan|' + l.id, mode: l.mode, color: l.color, ref: l.ref, name: l.name }, stops, plan: true });
      planned++;
    }
    if (!out.length) return { message: 'No lines of the chosen types were found in this city’s network.' };
    const used = new Set(out.flatMap(o => o.stops));
    if (used.size > MAX_STATIONS) {
      // suggest leaving out the type of line with the most stations
      const per = {};
      for (const o of out) for (const i of o.stops) (per[o.info.mode] = per[o.info.mode] || new Set()).add(i);
      const big = Object.entries(per).sort((a, b) => b[1].size - a[1].size)[0];
      return { message: `That would be ${used.size} stations, too many for one grid map (up to ${MAX_STATIONS}). Leave out “${M[big[0]].label}” (${big[1].size} stations) and try again.` };
    }

    // ---------- 3: layout ----------
    const pos = layout([...used], out, stations);

    // ---------- the grid map ----------
    const doc = { stations: {}, lines: [], extras: [], next: 1 };
    const sid = new Map();
    const served = new Map();
    for (const o of out) for (const i of new Set(o.stops)) served.set(i, (served.get(i) || 0) + 1);
    for (const i of used) {
      const id = 's' + (doc.next++).toString(36);
      sid.set(i, id);
      // (geo: the station's real place, for comparing the map with reality and for later features)
      doc.stations[id] = { gx: pos.get(i)[0], gy: pos.get(i)[1], name: stations[i].name, type: served.get(i) > 1 ? 'interchange' : 'single',
        geo: [+stations[i].ll[0].toFixed(5), +stations[i].ll[1].toFixed(5)] };
    }
    for (const o of out) {
      const L = o.info;
      doc.lines.push({
        id: 'l' + (doc.next++).toString(36),
        name: (L.ref && L.name && !L.name.startsWith(L.ref) ? L.ref + ' ' + L.name : L.name || L.ref || 'Line') + (o.branch ? ' (branch)' : ''),
        ref: (L.ref || '').slice(0, 6),
        mode: L.mode, color: L.color || M[L.mode].color,
        stops: o.stops.map(i => sid.get(i)), bends: {}
      });
    }
    return { doc, lines: new Set(out.map(o => o.info.key)).size, planned, stations: used.size, note: rings ? `${rings} ring line${rings > 1 ? 's' : ''} closed.` : '' };
  }

  // Order a line's stations: minimum spanning tree, longest path = the line,
  // what's left = branches (each as its own path from where it leaves). A link
  // far longer than the line's usual links is kept only where the line's track
  // runs between both stations; otherwise stations are missing from the data
  // there, and the line is split at that gap instead of drawn across it.
  function orderStops(ids, stations, alongTrack) {
    const n = ids.length, xy = ids.map(i => stations[i].xy);
    const d = (a, b) => Math.hypot(xy[a][0] - xy[b][0], xy[a][1] - xy[b][1]);
    // Prim's algorithm
    const inTree = new Array(n).fill(false), best = new Array(n).fill(Infinity), from = new Array(n).fill(-1);
    const tree = [];
    best[0] = 0;
    for (let k = 0; k < n; k++) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!inTree[i] && (u < 0 || best[i] < best[u])) u = i;
      inTree[u] = true;
      if (from[u] >= 0) tree.push([u, from[u], d(u, from[u])]);
      for (let v = 0; v < n; v++) if (!inTree[v]) { const w = d(u, v); if (w < best[v]) { best[v] = w; from[v] = u; } }
    }
    const lens = tree.map(e => e[2]).sort((a, b) => a - b);
    const med = lens[Math.floor(lens.length / 2)] || 0;
    const gap = Math.max(3000, med * 5);
    const adj = Array.from({ length: n }, () => []);
    for (const [u, v, w] of tree) if (w <= gap || alongTrack(xy[u], xy[v])) { adj[u].push(v); adj[v].push(u); }

    // farthest node (by distance along the tree) from a start, with the path to it
    const far = (start, blocked) => {
      const dist = new Map([[start, 0]]), prev = new Map(), stack = [start];
      while (stack.length) {
        const u = stack.pop();
        for (const v of adj[u]) if (!dist.has(v) && !blocked.has(v)) { dist.set(v, dist.get(u) + d(u, v)); prev.set(v, u); stack.push(v); }
      }
      let end = start; for (const [v, w] of dist) if (w > dist.get(end)) end = v;
      const path = [end]; while (path[path.length - 1] !== start) path.push(prev.get(path[path.length - 1]));
      return path.reverse();
    };
    const taken = new Set();
    const paths = [];
    // every connected piece of the line (usually just one)
    for (let s0 = 0; s0 < n; s0++) {
      if (taken.has(s0)) continue;
      const first = far(s0, taken);
      const main = far(first[first.length - 1], taken);
      main.forEach(i => taken.add(i));
      if (main.length < 2) continue;
      // a ring: the two ends lie close together compared with the line's length
      const len = main.slice(1).reduce((t, v, i) => t + d(main[i], v), 0);
      const ring = main.length > 6 && d(main[0], main[main.length - 1]) < Math.max(2500, len * 0.08);
      paths.push({ stops: (ring ? [...main, main[0]] : main).map(i => ids[i]), ring, branch: paths.length > 0 });
      // branches: from every station on a path, walk into the untaken part of the tree
      const queue = [...main];
      while (queue.length) {
        const u = queue.shift();
        for (const v of adj[u]) {
          if (taken.has(v)) continue;
          const b = far(v, taken);
          b.forEach(i => taken.add(i));
          queue.push(...b);
          paths.push({ stops: [u, ...b].map(i => ids[i]), branch: true });
        }
      }
    }
    return paths;
  }

  // ---------- 3: schematic layout ----------
  function layout(ids, out, stations) {
    const P = new Map(ids.map(i => [i, stations[i].xy.slice()]));
    // squeeze towards the centre: distances grow more slowly further out
    let cx = 0, cy = 0;
    for (const [x, y] of P.values()) { cx += x; cy += y; }
    cx /= P.size; cy /= P.size;
    let R = 1;
    for (const [x, y] of P.values()) R = Math.max(R, Math.hypot(x - cx, y - cy));
    for (const p of P.values()) {
      const dx = p[0] - cx, dy = p[1] - cy, r = Math.hypot(dx, dy);
      if (!r) continue;
      const k = R * Math.pow(r / R, TUNE().fish) / r;
      p[0] = dx * k; p[1] = dy * k;
    }
    // links between neighbouring stops
    const edges = new Map();
    for (const o of out) for (let i = 1; i < o.stops.length; i++) {
      const a = o.stops[i - 1], b = o.stops[i];
      if (a !== b) edges.set(a < b ? a + ',' + b : b + ',' + a, [a, b]);
    }
    const E = [...edges.values()];
    // how many lines share the busiest link: stations need room for the whole
    // bundle (8 px per line on a 40 px grid) plus their bar
    const per = new Map();
    for (const o of out) for (let i = 1; i < o.stops.length; i++) {
      const a = o.stops[i - 1], b = o.stops[i], k = a < b ? a + ',' + b : b + ',' + a;
      if (!per.has(k)) per.set(k, new Set());
      per.get(k).add(o.info.key);
    }
    const bundle = Math.max(1, ...[...per.values()].map(x => x.size));
    const MIN_D = Math.max(1.4, bundle * 8 / 40 + 0.7);
    // scale so a typical link is about 2.5 grid cells long (room for names)
    const lens = E.map(([a, b]) => Math.hypot(P.get(a)[0] - P.get(b)[0], P.get(a)[1] - P.get(b)[1])).filter(x => x > 0).sort((x, y) => x - y);
    const med = lens[Math.floor(lens.length / 2)] || 1;
    const typical = Math.max(2.5, MIN_D * 1.5);
    for (const p of P.values()) { p[0] *= typical / med; p[1] *= typical / med; }

    // ---- each line as a few straight runs ----
    // Simplify the line's real course (Douglas-Peucker) into a few pieces; every
    // link on a piece gets that piece's direction, rounded to straight or 45°.
    const geo = new Map([...P].map(([i, p]) => [i, p.slice()]));
    const want = new Map(); // edge key -> { a, b, vx, vy, n }: summed wished directions (from a to b)
    const realLen = new Map(); // edge key -> real length
    const dirOf = (dx, dy) => { const k = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)); return [Math.round(Math.cos(k * Math.PI / 4)), Math.round(Math.sin(k * Math.PI / 4))]; };
    const simplify = (pts, tol) => {
      const keep = new Set([0, pts.length - 1]);
      const rec = (i, j) => {
        if (j <= i + 1) return;
        const [ax, ay] = pts[i], [bx, by] = pts[j];
        let best = -1, bd = tol;
        for (let k = i + 1; k < j; k++) {
          const d = distSeg(pts[k], [ax, ay], [bx, by]);
          if (d > bd) { bd = d; best = k; }
        }
        if (best >= 0) { keep.add(best); rec(i, best); rec(best, j); }
      };
      rec(0, pts.length - 1);
      return [...keep].sort((x, y) => x - y);
    };
    for (const o of out) {
      const st = o.stops;
      if (st.length < 2) continue;
      const pts = st.map(i => geo.get(i));
      let len = 0; for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
      // a piece may stray from the real course by about a link and a half
      const brk = simplify(pts, Math.max(typical * TUNE().tol, len * TUNE().tol * 0.027));
      for (let r = 0; r < brk.length - 1; r++) {
        const i0 = brk[r], i1 = brk[r + 1];
        const [ux, uy] = dirOf(pts[i1][0] - pts[i0][0], pts[i1][1] - pts[i0][1]);
        for (let k = i0 + 1; k <= i1; k++) {
          const a = st[k - 1], b = st[k];
          if (a === b) continue;
          const key = a < b ? a + ',' + b : b + ',' + a, sgn = a < b ? 1 : -1;
          if (!want.has(key)) want.set(key, { a: Math.min(a, b), b: Math.max(a, b), vx: 0, vy: 0 });
          const w = want.get(key);
          w.vx += sgn * ux; w.vy += sgn * uy;
          realLen.set(key, Math.hypot(geo.get(a)[0] - geo.get(b)[0], geo.get(a)[1] - geo.get(b)[1]));
        }
      }
    }
    // the link's target step on the grid: straight (n, 0) or diagonal (m, m),
    // about evenly spaced (real distances only stretch it a little)
    const minStep = Math.ceil(MIN_D), minDiag = Math.max(1, Math.ceil(MIN_D / Math.SQRT2));
    const links = [];
    for (const [key, w] of want) {
      const [ux, uy] = (w.vx || w.vy) ? dirOf(w.vx, w.vy) : dirOf(geo.get(w.b)[0] - geo.get(w.a)[0], geo.get(w.b)[1] - geo.get(w.a)[1]);
      const L = Math.min(Math.max(typical * (1 - TUNE().real) + realLen.get(key) * TUNE().real, MIN_D), typical * 2.5);
      const n = ux && uy ? Math.max(minDiag, Math.round(L / Math.SQRT2)) : Math.max(minStep, Math.round(L));
      links.push([w.a, w.b, ux * n, uy * n]);
    }
    // ---- solve: every link as close as possible to its target step, every
    // station gently held near its real place (least squares, Gauss-Seidel) ----
    const HOLD = TUNE().hold;
    const touch = new Map();
    for (const l of links) { for (const i of [l[0], l[1]]) { if (!touch.has(i)) touch.set(i, []); touch.get(i).push(l); } }
    for (let it = 0; it < 1500; it++) {
      for (const [i, p] of P) {
        const ls = touch.get(i); if (!ls) continue;
        const g = geo.get(i);
        let sx = HOLD * g[0], sy = HOLD * g[1], wsum = HOLD;
        for (const [a, b, tx, ty] of ls) {
          if (a === i) { const q = P.get(b); sx += q[0] - tx; sy += q[1] - ty; }
          else { const q = P.get(a); sx += q[0] + tx; sy += q[1] + ty; }
          wsum += 1;
        }
        p[0] = sx / wsum; p[1] = sy / wsum;
      }
    }

    // snap to grid points; busiest stations first, others take the nearest free point
    const degree = new Map();
    for (const [a, b] of E) { degree.set(a, (degree.get(a) || 0) + 1); degree.set(b, (degree.get(b) || 0) + 1); }
    const order = [...P.keys()].sort((a, b) => (degree.get(b) || 0) - (degree.get(a) || 0));
    const taken = new Set(), res = new Map();
    for (const i of order) {
      const [x, y] = P.get(i);
      let bx = Math.round(x), by = Math.round(y);
      if (taken.has(bx + ',' + by)) {
        let found = false;
        for (let r = 1; r < 50 && !found; r++) {
          let bestD = Infinity, cand = null;
          for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
            const px = Math.round(x) + dx, py = Math.round(y) + dy;
            if (taken.has(px + ',' + py)) continue;
            const dd = Math.hypot(px - x, py - y);
            if (dd < bestD) { bestD = dd; cand = [px, py]; }
          }
          if (cand) { [bx, by] = cand; found = true; }
        }
      }
      taken.add(bx + ',' + by);
      res.set(i, [bx, by]);
    }
    if (!TUNE().noTidy) tidy(res, out, taken, Math.ceil(MIN_D - 0.3), geo);
    return res;
  }

  // ---------- tidy up: remove unnecessary bends ----------
  // Move stations by up to two grid points where that makes the lines cleaner:
  // links that run straight or at exactly 45° (no bend needed in between),
  // lines that run straight through stations, and not too far from where the
  // station was. Repeated until nothing improves.
  function tidy(res, out, taken, minGap, geo) {
    const start = new Map([...res].map(([i, p]) => [i, p.slice()]));
    const edges = new Map(), turns = [];
    for (const o of out) {
      const st = o.stops;
      for (let k = 1; k < st.length; k++) if (st[k - 1] !== st[k]) edges.set(st[k - 1] < st[k] ? st[k - 1] + ',' + st[k] : st[k] + ',' + st[k - 1], [st[k - 1], st[k]]);
      for (let k = 1; k < st.length - 1; k++) if (st[k - 1] !== st[k] && st[k] !== st[k + 1]) turns.push([st[k - 1], st[k], st[k + 1]]);
    }
    const E = [...edges.values()];
    const edgesOf = new Map(), turnsOf = new Map();
    const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
    for (const e of E) { push(edgesOf, e[0], e); push(edgesOf, e[1], e); }
    for (const t of turns) for (const i of t) push(turnsOf, i, t);

    // a link needs a bend unless it is straight or exactly diagonal
    const bent = (a, b) => { const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]); return dx && dy && dx !== dy ? 1 : 0; };
    // the direction a link leaves a, as a multiple of 45°
    const dirAt = (a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], ax = Math.abs(dx), ay = Math.abs(dy);
      if (!bent(a, b)) return Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
      return Math.round(Math.atan2(ax > ay ? 0 : Math.sign(dy), ax > ay ? Math.sign(dx) : 0) / (Math.PI / 4));
    };
    // how sharply a line turns at a station: 0 straight, 1 = 45°, 2 = 90°, 3 = 135°
    const turnCost = (p, q, r) => {
      const d1 = dirAt(p, q), d2 = dirAt(q, r);
      const t = Math.abs(((d2 - d1) % 8 + 12) % 8 - 4); // 0 = straight on … 4 = back
      return [0, 1, 2.5, 6, 10][t];
    };
    // how far a link points away from its real direction, beyond what rounding
    // to 0°/45° needs (22.5°): moves must not make the map less true
    const realAng = new Map(E.map(e => [e, Math.atan2(geo.get(e[1])[1] - geo.get(e[0])[1], geo.get(e[1])[0] - geo.get(e[0])[0])]));
    const offTrue = (e, pa, pb) => {
      let dd = Math.abs(Math.atan2(pb[1] - pa[1], pb[0] - pa[0]) - realAng.get(e)) * 180 / Math.PI;
      if (dd > 180) dd = 360 - dd;
      return Math.max(0, dd - 22.5) / 22.5;
    };
    const local = i => {
      let c = 0;
      for (const e of edgesOf.get(i) || []) {
        const [a, b] = e, pa = res.get(a), pb = res.get(b);
        c += offTrue(e, pa, pb) * TUNE().trueW;
        c += bent(pa, pb) * 5;
        // very long links on a crowded map are fine, links of one cell are cramped
        if (Math.max(Math.abs(pa[0] - pb[0]), Math.abs(pa[1] - pb[1])) < 2) c += 1;
      }
      for (const [a, b, d] of turnsOf.get(i) || []) c += turnCost(res.get(a), res.get(b), res.get(d));
      const s = start.get(i), p = res.get(i);
      return c + 0.6 * Math.hypot(p[0] - s[0], p[1] - s[1]);
    };
    // a move must not put a station on a link of another line
    const onLink = (i, x, y) => {
      for (const [a, b] of E) {
        if (a === i || b === i) continue;
        const pa = res.get(a), pb = res.get(b);
        if (Math.min(pa[0], pb[0]) > x || Math.max(pa[0], pb[0]) < x || Math.min(pa[1], pb[1]) > y || Math.max(pa[1], pb[1]) < y) continue;
        const dx = pb[0] - pa[0], dy = pb[1] - pa[1];
        if (!bent(pa, pb) && dx * (y - pa[1]) === dy * (x - pa[0])) return true;
      }
      return false;
    };
    // Safeguards, so tidying never scrambles the map:
    // 1. a link may turn by at most 45° from where the layout put it
    const origin = new Map(E.map(e => [e, [start.get(e[1])[0] - start.get(e[0])[0], start.get(e[1])[1] - start.get(e[0])[1]]]));
    const keepsDirection = i => (edgesOf.get(i) || []).every(e => {
      const [ox, oy] = origin.get(e), p = res.get(e[0]), q = res.get(e[1]);
      const nx = q[0] - p[0], ny = q[1] - p[1];
      const cos = (ox * nx + oy * ny) / (Math.hypot(ox, oy) * Math.hypot(nx, ny) || 1);
      return cos > 0.7;
    });
    // 2. a move may not make links cross that didn't cross before
    const cross = (a, b, c, d) => {
      const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
      return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
    };
    const crossings = i => {
      let n = 0;
      for (const e of edgesOf.get(i) || []) {
        const p = res.get(e[0]), q = res.get(e[1]);
        for (const f of E) {
          if (f === e || f[0] === e[0] || f[0] === e[1] || f[1] === e[0] || f[1] === e[1]) continue;
          const r = res.get(f[0]), t = res.get(f[1]);
          if (Math.max(r[0], t[0]) < Math.min(p[0], q[0]) || Math.min(r[0], t[0]) > Math.max(p[0], q[0]) ||
              Math.max(r[1], t[1]) < Math.min(p[1], q[1]) || Math.min(r[1], t[1]) > Math.max(p[1], q[1])) continue;
          if (cross(p, q, r, t)) n++;
        }
      }
      return n;
    };
    const ids = [...res.keys()];
    for (let pass = 0; pass < 10; pass++) {
      let moved = 0;
      for (const i of ids) {
        const p = res.get(i);
        // cost of this station and its neighbours (their links and turns change too)
        const around = () => local(i) + (edgesOf.get(i) || []).reduce((t, [a, b]) => t + local(a === i ? b : a), 0);
        const before = around();
        const crossBefore = crossings(i);
        let best = null, bestDelta = -0.01;
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
          if (!dx && !dy) continue;
          const x = p[0] + dx, y = p[1] + dy;
          if (taken.has(x + ',' + y)) continue;
          // keep the layout's spacing: no other station closer than minGap grid points
          let tooClose = false;
          for (let ax = -minGap + 1; ax < minGap && !tooClose; ax++) for (let ay = -minGap + 1; ay < minGap; ay++) {
            if ((ax || ay) && taken.has((x + ax) + ',' + (y + ay)) && !(x + ax === p[0] && y + ay === p[1])) { tooClose = true; break; }
          }
          if (tooClose) continue;
          res.set(i, [x, y]);
          const delta = around() - before;
          const ok = delta < bestDelta && keepsDirection(i) && crossings(i) <= crossBefore;
          res.set(i, p);
          if (ok && !onLink(i, x, y)) { best = [x, y]; bestDelta = delta; }
        }
        if (best) {
          taken.delete(p[0] + ',' + p[1]); taken.add(best[0] + ',' + best[1]);
          res.set(i, best); moved++;
        }
      }
      if (!moved) break;
    }
  }

  // for testing
  Grid.autoBuild = (modes) => build(App.network().data, cityBox(App.network().cityId, App.network().data), new Set(modes));
}
