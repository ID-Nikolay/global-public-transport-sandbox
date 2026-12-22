// Global Public Transport Sandbox Editor — step 4: simulation.
// For "Your plan" on the real map: how many people live within walking distance
// of each planned station, roughly how many riders each station and line gets,
// what each line costs to build, and a budget to plan within.
// The model (GPTSSimCore) has no browser code, so it can be checked with Node.
{
  'use strict';

  // ---------- model ----------
  // Walking distance to a station, metres (people further away aren't counted).
  const WALK = { metro: 500, lightrail: 500, tram: 500, sbahn: 1000, regional: 1000 };
  // Riders a day per person living near a station (before reach and interchanges).
  // Calibrated on Vienna: U-Bahn about 1.2 million, trams about 0.8 million riders a day.
  const RATE = { metro: 2.2, lightrail: 1.3, tram: 0.85, sbahn: 0.3, regional: 0.12 };
  // How much people in each city ride, compared with Vienna (car use, how dense the
  // network already is). Set so each city's metro comes out near its real ridership:
  // London Underground ~3.3 M, Paris Métro ~4 M, New York subway ~4 M, Moscow Metro ~6.8 M a day.
  const RIDE = { vienna: 1, frankfurt: 1, 'randstad-zuid': 0.75, paris: 0.6, london: 0.8, moscow: 1.2, nyc: 0.35 };
  const SERVED = 0.4;      // people already near a station of the existing network count this much
  const REACH = 300000;    // people a line must connect you to before it's "fully useful"
  const BASE = 0.25;       // usefulness of a station whose line reaches nobody else
  const XFER = 1.3;        // interchanges get more riders (people change trains there)
  const XFER_M = 250;      // an existing station this close is an interchange

  // How lines are built. Costs in € million, European average, before the country factor.
  const BUILD = {
    tunnel:   { label: 'Tunnel',        km: 120, st: 80 },
    elevated: { label: 'Elevated',      km: 50,  st: 25 },
    surface:  { label: 'Surface rail',  km: 25,  st: 8 },
    street:   { label: 'Tram in street', km: 15, st: 1.5 }
  };
  const AUTO_BUILD = { metro: 'tunnel', lightrail: 'surface', tram: 'street', sbahn: 'surface', regional: 'surface' };
  const DEPOT = { metro: 150, lightrail: 80, tram: 40, sbahn: 60, regional: 60 };   // depot and trains, new lines only
  const XFER_COST = 1.5;   // interchange stations cost more
  // Building costs differ a lot between countries (see the Transit Costs Project).
  const COUNTRY = { Austria: 1, Germany: 1, Netherlands: 1.05, France: 1.15, 'United Kingdom': 1.8, Russia: 0.7, 'United States': 5 };
  const BUDGET = { vienna: 4000, frankfurt: 4000, 'randstad-zuid': 4000, paris: 10000, london: 10000, moscow: 6000, nyc: 20000 };

  const RAD = Math.PI / 180;
  function dist(a, b) {  // metres, [lon, lat]
    const x = (b[0] - a[0]) * Math.cos((a[1] + b[1]) / 2 * RAD), y = b[1] - a[1];
    return Math.hypot(x, y) * 111320;
  }
  function lineKm(l, stations) {
    let d = 0, prev = null;
    for (const id of l.stops) {
      const s = stations[id]; if (!s) continue;
      if (prev) d += dist([prev.lon, prev.lat], [s.lon, s.lat]) / 1000;
      prev = s;
    }
    return d;
  }
  const buildOf = l => BUILD[l.build] ? l.build : (AUTO_BUILD[l.mode] || 'surface');

  // Existing stations in service, as [lon, lat, walk radius, tier] (tier 1 = rail, 0.5 = tram only).
  function existingStations(net) {
    const out = [];
    for (const f of (net && net.st && net.st.features) || []) {
      const p = f.properties || {};
      if (p.status) continue;
      const modes = String(p.modes || '').split(',').filter(m => WALK[m] && m !== 'regional');
      if (!modes.length) continue;
      const [lon, lat] = f.geometry.coordinates;
      out.push([lon, lat, Math.max(...modes.map(m => WALK[m])), modes.some(m => m !== 'tram') ? 1 : 0.5]);
    }
    return out;
  }

  // Population grid helpers. Each cell is split into 3 × 3 points (about the
  // 100 m pixels of the source), so walking circles cut cells fairly.
  const SUB = 3, SUB2 = SUB * SUB;
  function eachPoint(pop, lon, lat, r, fn) {
    const dLat = r / 111320, dLon = r / (111320 * Math.cos(lat * RAD));
    const step = pop.cell / SUB;
    const r0 = Math.max(0, Math.floor((pop.north - lat - dLat) / step)), r1 = Math.min(pop.rows * SUB - 1, Math.floor((pop.north - lat + dLat) / step));
    const c0 = Math.max(0, Math.floor((lon - dLon - pop.west) / step)), c1 = Math.min(pop.cols * SUB - 1, Math.floor((lon + dLon - pop.west) / step));
    for (let y = r0; y <= r1; y++) {
      const plat = pop.north - (y + 0.5) * step;
      for (let x = c0; x <= c1; x++) {
        const d = dist([lon, lat], [pop.west + (x + 0.5) * step, plat]);
        if (d <= r) fn(((y / SUB | 0) * pop.cols + (x / SUB | 0)) * SUB2 + (y % SUB) * SUB + (x % SUB), d);
      }
    }
  }

  // Marks every point within walking distance of an existing station.
  function coverage(pop, existing) {
    const cov = new Uint8Array(pop.cols * pop.rows * SUB2);
    for (const [lon, lat, r] of existing) eachPoint(pop, lon, lat, r, k => { cov[k] = 1; });
    return cov;
  }

  // The whole simulation for one plan.
  //   plan: { stations: {id: {name, lon, lat, ex}}, lines: [{id, mode, stops, build, ext}] }
  //   ctx:  { pop (grid or null), cov (from coverage), existing (from existingStations), country, city }
  function simulate(plan, ctx) {
    const { pop, cov, existing } = ctx;
    const st = new Map();   // station id -> result
    const lines = plan.lines.filter(l => l.stops.length);
    for (const l of lines) for (const id of new Set(l.stops)) {
      const s = plan.stations[id]; if (!s) continue;
      if (!st.has(id)) st.set(id, { id, lon: s.lon, lat: s.lat, ex: !!s.ex, lines: [], walk: 0, pop: 0, popNew: 0, riders: 0, reach: 0, xfer: 0, exTier: 0 });
      const r = st.get(id);
      r.lines.push(l);
      r.walk = Math.max(r.walk, WALK[l.mode] || 500);
    }
    const list = [...st.values()];

    // Interchanges with the existing network.
    for (const r of list) {
      for (const [lon, lat, , tier] of existing || []) {
        if (tier > r.exTier && dist([r.lon, r.lat], [lon, lat]) <= XFER_M) r.exTier = tier;
      }
      if (r.ex) r.exTier = Math.max(r.exTier, 0.5);
      r.xfer = r.exTier > 0 || r.lines.length > 1 ? 1 : 0;
    }

    // Catchment: each person goes to the nearest planned station within walking distance.
    if (pop) {
      const best = new Map();  // point -> [distance, station index]
      list.forEach((r, i) => eachPoint(pop, r.lon, r.lat, r.walk, (k, d) => {
        const b = best.get(k);
        if (!b || d < b[0]) best.set(k, [d, i]);
      }));
      for (const [k, [, i]] of best) {
        const v = pop.data[(k / SUB2) | 0] / SUB2;
        if (!v) continue;
        list[i].pop += v;
        if (!cov || !cov[k]) list[i].popNew += v;
      }
    }

    // Groups of planned lines that share stations: riders can travel within a group.
    const parent = new Map(list.map(r => [r.id, r.id]));
    const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    for (const l of lines) for (let i = 1; i < l.stops.length; i++) if (st.has(l.stops[i - 1]) && st.has(l.stops[i])) parent.set(find(l.stops[i - 1]), find(l.stops[i]));
    const groups = new Map();
    for (const r of list) {
      const g = find(r.id);
      if (!groups.has(g)) groups.set(g, { pop: 0, ex: 0 });
      const G = groups.get(g);
      G.pop += r.pop; G.ex = Math.max(G.ex, r.exTier);
    }

    // Ridership.
    for (const r of list) {
      const real = r.lines.filter(l => l.stops.length > 1);
      if (!real.length) continue;
      const G = groups.get(find(r.id));
      r.reach = Math.min(1, (G.pop - r.pop + G.ex * REACH) / REACH);
      r.rate = Math.max(...real.map(l => RATE[l.mode] || 0.3));
      r.eff = r.popNew + SERVED * (r.pop - r.popNew);
      r.riders = r.eff * r.rate * (RIDE[ctx.city] || 1) * (BASE + (1 - BASE) * r.reach) * (r.xfer ? XFER : 1);
    }

    // Lines: riders shared between the lines stopping at a station; costs.
    const f = COUNTRY[ctx.country] || 1;
    const out = lines.map(l => {
      const ids = [...new Set(l.stops)].filter(id => st.has(id));
      const build = buildOf(l), B = BUILD[build];
      const km = lineKm(l, plan.stations);
      let stCost = 0, xfers = 0;
      for (const id of ids) {
        const r = st.get(id);
        if (r.xfer) xfers++;
        if (l.ext && r.ex) continue;  // extending a line: its existing stations are already built
        stCost += B.st * (r.xfer ? XFER_COST : 1);
      }
      const track = km * B.km, depot = l.ext ? 0 : (DEPOT[l.mode] || 60);
      const cost = (track + stCost + depot) * f;
      let riders = 0, pp = 0, pn = 0, reach = 0;
      for (const id of ids) {
        const r = st.get(id), share = r.lines.filter(x => x.stops.length > 1).length || 1;
        if (l.stops.length > 1) riders += r.riders / share;
        pp += r.pop / r.lines.length; pn += r.popNew / r.lines.length; reach = Math.max(reach, r.reach);
      }
      return { id: l.id, km, stations: ids.length, xfers, pop: pp, popNew: pn, riders, reach, build,
        cost, costParts: { track: track * f, stations: stCost * f, depot: depot * f }, perRider: riders > 0 ? cost * 1e6 / riders : null };
    });

    const total = { km: 0, stations: list.length, pop: 0, popNew: 0, riders: 0, cost: 0 };
    for (const r of list) { total.pop += r.pop; total.popNew += r.popNew; total.riders += r.riders; }
    for (const l of out) { total.km += l.km; total.cost += l.cost; }
    total.perRider = total.riders > 0 ? total.cost * 1e6 / total.riders : null;
    return { stations: st, lines: new Map(out.map(l => [l.id, l])), total, hasPop: !!pop };
  }

  window.GPTSSimCore = { WALK, RATE, RIDE, BUILD, AUTO_BUILD, DEPOT, COUNTRY, BUDGET, buildOf, existingStations, coverage, simulate, eachPoint, lineKm };
}

// ---------- browser part ----------
if (typeof document !== 'undefined' && window.GPTSApp) {
  const A = window.GPTSApp;
  const { map, mapReady, M, esc, badge } = A;
  const C = window.GPTSSimCore;
  const E = () => window.GPTSEditor;
  const $ = id => document.getElementById(id);

  let place = null, country = null;
  let pop = null, popFor = null, popState = 'none';   // none | loading | ok | missing
  let cov = null, covKey = null, existing = [];
  let res = null;
  let showCircles = true;
  let sort = { key: 'riders', dir: -1 };
  let tableOpen = false;

  // ---------- formatting ----------
  const fmtN = n => {
    n = Math.round(n || 0);
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + ' M';
    if (n >= 1e4) return Math.round(n / 1000) + 'k';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return n < 100 ? String(n) : String(Math.round(n / 10) * 10);
  };
  const fmtEur = m => m >= 1000 ? '€' + (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' bn' : '€' + (m >= 100 ? Math.round(m) : m.toFixed(m >= 10 ? 0 : 1)) + ' M';
  const fmtPer = v => v == null ? '–' : '€' + (v >= 1e6 ? (v / 1e6).toFixed(1) + ' M' : v >= 1e4 ? Math.round(v / 1000) + 'k' : Math.round(v).toLocaleString('en'));
  const fmtKm = d => d < 10 ? d.toFixed(1) : Math.round(d).toString();

  // ---------- data ----------
  async function loadPop(id) {
    popFor = id; pop = null; cov = null; covKey = null;
    if (!id) { popState = 'none'; return; }
    popState = 'loading';
    try {
      const r = await fetch('data/population/' + encodeURIComponent(id) + '.json', { cache: 'no-cache' });
      if (!r.ok) throw new Error(r.status);
      const p = await r.json();
      if (popFor !== id) return;
      pop = p; popState = 'ok';
    } catch {
      if (popFor === id) popState = 'missing';
    }
    update();
  }

  function refreshExisting() {
    const n = A.network && A.network();
    const d = n && n.data;
    const key = (popFor || '') + '|' + (d ? d.st.features.length + ':' + (d.generated || '') : '') + '|' + (pop ? pop.generated : '');
    if (key === covKey) return;
    covKey = key;
    existing = C.existingStations(d);
    cov = pop && existing.length ? C.coverage(pop, existing) : null;
  }

  // ---------- run ----------
  let queued = false;
  function update() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; run(); });
  }
  function run() {
    const ed = E(); if (!ed || !ed.plan) return;  // editor.js missing or out of date
    refreshExisting();
    const plan = ed.plan;
    res = C.simulate(plan, { pop, cov, existing, country, city: place });
    drawCircles(plan);
    renderPanel(plan);
    renderTable(plan);
    ed.refreshStats();
  }

  // ---------- map: walking-distance circles ----------
  const empty = { type: 'FeatureCollection', features: [] };
  mapReady.then(() => {
    map.addSource('sim-catch', { type: 'geojson', data: empty });
    const before = map.getLayer('u-case') ? 'u-case' : undefined;
    map.addLayer({ id: 'sim-catch', type: 'fill', source: 'sim-catch', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.08 } }, before);
    map.addLayer({ id: 'sim-catch-edge', type: 'line', source: 'sim-catch',
      paint: { 'line-color': ['get', 'color'], 'line-opacity': 0.35, 'line-width': 1, 'line-dasharray': [3, 2] } }, before);
    update();
  });
  function circle(lon, lat, r) {
    const c = [], dLat = r / 111320, dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
    for (let i = 0; i <= 48; i++) { const a = i / 48 * 2 * Math.PI; c.push([+(lon + dLon * Math.cos(a)).toFixed(6), +(lat + dLat * Math.sin(a)).toFixed(6)]); }
    return c;
  }
  function drawCircles(plan) {
    const src = map.getSource && map.getSource('sim-catch'); if (!src) return;
    const fs = [];
    if (showCircles && res) for (const r of res.stations.values()) {
      if (!plan.stations[r.id]) continue;
      fs.push({ type: 'Feature', properties: { color: r.lines[0].color }, geometry: { type: 'Polygon', coordinates: [circle(r.lon, r.lat, r.walk)] } });
    }
    src.setData({ type: 'FeatureCollection', features: fs });
  }

  // ---------- game settings (stored in the plan, so they're shared too) ----------
  const game = plan => plan.game || { mode: 'sandbox', budget: C.BUDGET[place] || 4000 };
  function setGame(patch) {
    const plan = E().plan;
    plan.game = { ...game(plan), ...patch };
    E().changed();
  }

  // ---------- panel ----------
  function popNote() {
    if (popState === 'ok') return `Population: WorldPop ${esc(pop.year)}, ${fmtN(pop.total)} people in the area.`;
    if (popState === 'loading') return 'Loading population data…';
    if (popState === 'missing') return 'Population data for this city isn’t ready yet, so only costs are shown. It’s prepared by GitHub Actions.';
    return 'Population data is only prepared for the starter cities, so only costs are shown here.';
  }

  function renderPanel(plan) {
    const el = $('simBody'); if (!el) return;
    const g = game(plan), t = res.total, has = res.lines.size > 0;
    const over = g.mode === 'budget' && t.cost > g.budget;
    const pct = g.budget ? Math.min(100, t.cost / g.budget * 100) : 0;
    el.innerHTML = `
      <div class="chips" role="group" aria-label="Game mode">
        <button type="button" class="chip${g.mode === 'sandbox' ? ' on' : ''}" data-gm="sandbox" title="No limits, costs are only shown">Sandbox</button>
        <button type="button" class="chip${g.mode === 'budget' ? ' on' : ''}" data-gm="budget" title="Plan within a budget">Budget</button>
      </div>
      ${g.mode === 'budget' ? `
      <div class="budget${over ? ' over' : ''}">
        <label>Budget in € bn<input id="simBudget" type="number" min="0.1" step="0.5" value="${+(g.budget / 1000).toFixed(2)}"></label>
        <div class="bbar"><i style="width:${pct.toFixed(1)}%"></i></div>
        <p>${over ? `Over budget by <b>${fmtEur(t.cost - g.budget)}</b>. Shorten or drop a line, or build it cheaper (surface instead of tunnel).`
          : `Spent ${fmtEur(t.cost)} · <b>${fmtEur(g.budget - t.cost)} left</b>`}</p>
      </div>` : ''}
      ${has ? `<dl class="simsum">
        <div><dt>People reached</dt><dd>${res.hasPop ? fmtN(t.pop) : '–'}${res.hasPop && cov ? `<small>${fmtN(t.popNew)} new</small>` : ''}</dd></div>
        <div><dt>Riders a day</dt><dd>${res.hasPop ? fmtN(t.riders) : '–'}</dd></div>
        <div><dt>Cost</dt><dd>${fmtEur(t.cost)}</dd></div>
      </dl>
      <div class="tools"><button type="button" id="simTable">${tableOpen ? 'Hide results table' : 'Show results table'}</button>
        <label class="tog"><input type="checkbox" id="simCircles"${showCircles ? ' checked' : ''}> Walking circles</label></div>`
        : '<p class="gnote">Draw a line in “Your plan” to see how many people it reaches, how many riders it gets and what it costs.</p>'}
      <p class="gnote">${popNote()}</p>`;
  }

  function lineWhy(l, r) {
    if (!res.hasPop) return '';
    if (l.stops.length < 2) return 'Add a second station to get riders.';
    const bits = [];
    bits.push(`${fmtN(r.pop)} people live within ${C.WALK[l.mode] || 500} m of its stations` + (cov ? ` (${fmtN(r.popNew)} not near a station today)` : ''));
    if (r.reach >= 0.99) bits.push('it connects to the existing network or enough of your plan to take people anywhere');
    else if (r.reach < 0.3) bits.push('it doesn’t connect to much yet: link it to the existing network or another line');
    else bits.push(`it connects to ${Math.round(r.reach * 100)}% of what a well-linked line would`);
    if (r.xfers) bits.push(`${r.xfers} interchange${r.xfers > 1 ? 's' : ''}`);
    return bits.join('; ') + '.';
  }

  // ---------- results table ----------
  const COLS = [
    ['name', 'Line'], ['km', 'km'], ['stations', 'Stations'], ['pop', 'People reached'], ['riders', 'Riders a day'], ['cost', 'Cost'], ['perRider', '€ per daily rider']
  ];
  const box = document.createElement('div');
  box.id = 'results'; box.hidden = true;
  mapReady.then(() => map.getContainer().appendChild(box));

  function renderTable(plan) {
    box.hidden = !tableOpen || !res || !res.lines.size;
    if (box.hidden) return;
    const rows = plan.lines.filter(l => res.lines.has(l.id)).map(l => ({ l, r: res.lines.get(l.id) }));
    const val = (x, k) => k === 'name' ? (x.l.ref || x.l.name) : x.r[k];
    rows.sort((a, b) => {
      const va = val(a, sort.key), vb = val(b, sort.key);
      if (va == null) return 1; if (vb == null) return -1;
      return (typeof va === 'string' ? va.localeCompare(vb, undefined, { numeric: true }) : va - vb) * sort.dir;
    });
    const t = res.total, np = !res.hasPop;
    const g = game(plan);
    box.innerHTML = `
      <div class="rhead"><h3>Results: ${esc(plan.lines.length === 1 ? '1 line' : plan.lines.length + ' lines')}</h3><button type="button" class="rclose" aria-label="Close">×</button></div>
      <div class="rscroll"><table>
        <thead><tr>${COLS.map(([k, label]) => `<th data-k="${k}"${k === 'name' ? '' : ' class="n"'} aria-sort="${sort.key === k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button">${esc(label)}${sort.key === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`).join('')}</tr></thead>
        <tbody>${rows.map(({ l, r }) => `<tr data-l="${esc(l.id)}" title="Show on the map">
          <td>${badge(l.color, l.ref || '•')} <span class="rn">${esc(l.name)}</span><small>${esc(C.BUILD[r.build].label)}${l.ext ? ' · extension' : ''}</small></td>
          <td class="n">${fmtKm(r.km)}</td><td class="n">${r.stations}</td>
          <td class="n">${np ? '–' : fmtN(r.pop)}${!np && cov ? `<small>${fmtN(r.popNew)} new</small>` : ''}</td>
          <td class="n">${np ? '–' : fmtN(r.riders)}</td><td class="n">${fmtEur(r.cost)}</td><td class="n">${np ? '–' : fmtPer(r.perRider)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Whole plan</td><td class="n">${fmtKm(t.km)}</td><td class="n">${t.stations}</td>
          <td class="n">${np ? '–' : fmtN(t.pop)}${!np && cov ? `<small>${fmtN(t.popNew)} new</small>` : ''}</td>
          <td class="n">${np ? '–' : fmtN(t.riders)}</td><td class="n">${fmtEur(t.cost)}</td><td class="n">${np ? '–' : fmtPer(t.perRider)}</td></tr>
        ${g.mode === 'budget' ? `<tr class="${t.cost > g.budget ? 'over' : ''}"><td colspan="5">Budget ${fmtEur(g.budget)}</td><td class="n" colspan="2">${t.cost > g.budget ? 'over by ' + fmtEur(t.cost - g.budget) : fmtEur(g.budget - t.cost) + ' left'}</td></tr>` : ''}</tfoot>
      </table></div>
      <p class="rnote">Rough estimates: riders grow with the people living nearby, how far the line takes them and interchanges; costs from real projects in Europe, adjusted by country.</p>`;
  }

  box.addEventListener('click', e => {
    if (e.target.closest('.rclose')) { tableOpen = false; update(); return; }
    const th = e.target.closest('th[data-k]');
    if (th) {
      const k = th.dataset.k;
      sort = sort.key === k ? { key: k, dir: -sort.dir } : { key: k, dir: k === 'name' || k === 'perRider' ? 1 : -1 };
      renderTable(E().plan); return;
    }
    const tr = e.target.closest('tr[data-l]');
    if (tr) E().showLine(tr.dataset.l);
  });

  // ---------- panel events ----------
  document.addEventListener('click', e => {
    const gm = e.target.closest('#simBody [data-gm]');
    if (gm) { setGame({ mode: gm.dataset.gm }); return; }
    if (e.target.id === 'simTable') { tableOpen = !tableOpen; update(); }
  });
  document.addEventListener('change', e => {
    if (e.target.id === 'simBudget') { const v = parseFloat(e.target.value); if (v > 0) setGame({ budget: Math.round(v * 1000) }); }
    if (e.target.id === 'simCircles') { showCircles = e.target.checked; update(); }
  });

  // ---------- used by editor.js ----------
  window.GPTSSim = {
    update,
    setPlace(id) {
      place = id;
      const c = (window.CITIES || []).find(c => c.id === id);
      country = c ? c.country : null;
      if (popFor !== id || popState === 'missing') loadPop(id);
      update();
    },
    lineStats(l) {
      const r = res && res.lines.get(l.id);
      if (!r) return '';
      const parts = [fmtEur(r.cost) + ' to build'];
      if (res.hasPop && l.stops.length > 1) parts.unshift(fmtN(r.riders) + ' riders a day', fmtN(r.pop) + ' people reached');
      return parts.join(' · ');
    },
    lineDetail(l) {
      const r = res && res.lines.get(l.id);
      if (!r) return '';
      const cp = r.costParts;
      return `<b>Cost ${fmtEur(r.cost)}</b>: track ${fmtEur(cp.track)}, stations ${fmtEur(cp.stations)}${cp.depot ? `, depot and trains ${fmtEur(cp.depot)}` : ' (extension: no new depot)'}.` +
        (res.hasPop ? ` <b>${fmtN(r.riders)} riders a day</b>: ${esc(lineWhy(l, r))}` : '');
    },
    listStats(l) {
      const r = res && res.lines.get(l.id);
      return r && res.hasPop && l.stops.length > 1 ? ' · ' + fmtN(r.riders) + ' riders' : '';
    },
    stationHtml(id) {
      const r = res && res.stations.get(id);
      if (!r || !res.hasPop) return '';
      return `<p class="simst"><b>${fmtN(r.pop)}</b> people within ${r.walk} m${cov ? ` (${fmtN(r.popNew)} not near a station today)` : ''}` +
        (r.riders ? ` · <b>${fmtN(r.riders)}</b> riders a day` : '') + (r.xfer ? ' · interchange' : '') + '</p>';
    },
    lineResult(id) { return res && res.lines.get(id); },
    stationResult(id) { return res && res.stations.get(id); },
    buildOptions(l) {
      const auto = C.AUTO_BUILD[l.mode] || 'surface';
      return `<option value=""${!l.build ? ' selected' : ''}>Automatic (${esc(C.BUILD[auto].label.toLowerCase())})</option>` +
        Object.entries(C.BUILD).map(([k, b]) => `<option value="${k}"${l.build === k ? ' selected' : ''}>${esc(b.label)}</option>`).join('');
    }
  };
}
