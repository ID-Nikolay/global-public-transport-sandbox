// Shared network logic, used by the website (app.js) and by the data
// pipeline (scripts/build-data.mjs, run by GitHub Actions).
// Turns OpenStreetMap route relations into map-ready lines and stations.
(function (root) {
  'use strict';

  const OVERPASS = [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ];

  // Drawing order: higher "sort" is drawn on top.
  const MODES = [
    { id: 'sbahn',     label: 'S-Bahn / commuter rail', color: '#0f8a4a', on: true,  w: [1.8, 5],   sort: 2 },
    { id: 'metro',     label: 'Metro / subway',         color: '#1f5fbf', on: true,  w: [2.2, 6],   sort: 5 },
    { id: 'lightrail', label: 'Light rail',             color: '#8a3fb3', on: true,  w: [1.6, 4.5], sort: 4 },
    { id: 'tram',      label: 'Tram',                   color: '#d63a2f', on: true,  w: [1, 3.5],   sort: 3 },
    { id: 'regional',  label: 'Other regional rail',    color: '#7a7a7a', on: false, w: [1.2, 3],   sort: 1 }
  ];
  const M = Object.fromEntries(MODES.map(m => [m.id, m]));
  const COMMUTER_RX = /S-Bahn|\bRER\b|Transilien|Overground|Elizabeth line|Thameslink|Sprinter|Long Island Rail|Metro-North|NJ Transit|МЦД|МЦК|Diameter|Aeroexpress/i;

  // Line status. '' = in service.
  const STATUS = {
    construction: 'Under construction',
    proposed: 'Planned',
    suspended: 'Service suspended (works)'
  };
  const isPlanned = s => s === 'construction' || s === 'proposed';

  function classify(t) {
    switch (t.route) {
      case 'subway': return 'metro';
      case 'light_rail': return 'lightrail';
      case 'tram': return 'tram';
      case 'train': case 'rail': case 'railway': {
        if (/^(long_distance|high_speed|night|international|car_shuttle|tourism)$/.test(t.service || '')) return null;
        if (/^(ICE|ICE L|IC|EC|ECE|EN|NJ|RJX?|TGV|FLX|ES|EST|Thalys|Eurostar|Acela|Intercity|InterCity)(?=[\s\d-]|$)/i.test(t.ref || t.name || '')) return null;
        if (/^(Amtrak|Deutsche Bahn Fernverkehr|DB Fernverkehr)/i.test(t.operator || '') && !/Keystone/i.test(t.name || '')) return null;
        const txt = [t.ref, t.network, t.name, t.operator, t.brand].join(' ');
        if (/^(commuter|suburban)$/.test(t.service || '') || /^S\s?\d/i.test(t.ref || '') || COMMUTER_RX.test(txt)) return 'sbahn';
        return 'regional';
      }
    }
    return null;
  }

  const ROUTES = /^(train|subway|light_rail|tram)$/;
  const stateOf = v => /^(construction|under_construction|building)$/.test(v || '') ? 'construction'
    : /^(proposed|planned|planning|approved)$/.test(v || '') ? 'proposed'
    : /^(disused|suspended|temporary|closed|maintenance|interrupted)$/.test(v || '') ? 'suspended' : '';

  // Works out the route type and status of a route relation, including the
  // tagging variants used for planned, under-construction and suspended lines.
  function routeInfo(t) {
    if (ROUTES.test(t.route || '')) {
      let status = stateOf(t.state) || stateOf(t.status);
      if (!status && t.construction && t.construction !== 'no') status = 'construction';
      if (!status && t.proposed && t.proposed !== 'no') status = 'proposed';
      return { route: t.route, status };
    }
    if (/^(construction|proposed)$/.test(t.route || '') && ROUTES.test(t[t.route] || '')) return { route: t[t.route], status: t.route };
    for (const [k, status] of [['construction:route', 'construction'], ['proposed:route', 'proposed'], ['planned:route', 'proposed'], ['disused:route', 'suspended']]) {
      if (ROUTES.test(t[k] || '')) return { route: t[k], status };
    }
    return null;
  }

  // Track (way) that is planned or being built but not yet part of any route.
  function plannedWay(t) {
    const s = t.railway === 'construction' ? 'construction' : t.railway === 'proposed' ? 'proposed' : '';
    if (!s || t.service) return null;
    const kind = t[s] || t[s + ':railway'];
    const route = { subway: 'subway', light_rail: 'light_rail', tram: 'tram', rail: 'train' }[kind];
    return route ? { route, status: s } : null;
  }

  // Station that is planned or being built.
  function plannedStation(t) {
    const s = t.railway === 'construction' ? 'construction' : t.railway === 'proposed' ? 'proposed' : '';
    if (!s) return null;
    const kind = t[s] || t[s + ':railway'];
    if (!/^(station|halt|tram_stop|stop)$/.test(kind || '')) return null;
    const mode = t.subway === 'yes' || t.station === 'subway' ? 'metro'
      : t.light_rail === 'yes' || t.station === 'light_rail' ? 'lightrail'
      : t.tram === 'yes' || kind === 'tram_stop' ? 'tram' : 'sbahn';
    return { mode, status: s };
  }

  // bbox = [south, west, north, east]. Route relations touching the area are
  // returned with their full length, so lines aren't cut off at the edge.
  function buildQuery(b, timeout) {
    const bb = b.join(',');
    return `[out:json][timeout:${timeout || 240}];
(
  relation["type"="route"]["route"~"^(subway|light_rail|tram)$"](${bb});
  relation["type"="route"]["route"="train"]["service"!~"^(long_distance|high_speed|night|international|car_shuttle|tourism)$"](${bb});
  relation["type"~"route"]["route"~"^(construction|proposed)$"](${bb});
  relation["type"~"route"]["construction:route"](${bb});
  relation["type"~"route"]["proposed:route"](${bb});
  relation["type"~"route"]["disused:route"](${bb});
)->.r;
.r out geom;
(node(r.r:"stop");node(r.r:"stop_entry_only");node(r.r:"stop_exit_only");)->.s;
.s out;
way["railway"~"^(construction|proposed)$"](${bb});
out geom;
node["railway"~"^(construction|proposed)$"](${bb});
out;`;
  }

  // Accepts #rgb, #rrggbb, rrggbb and CSS colour names; anything else -> fallback.
  function basicColor(c, fallback) {
    if (!c) return fallback;
    c = String(c).trim().toLowerCase();
    if (/^[0-9a-f]{6}$/.test(c)) return '#' + c;
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(c)) return c;
    if (/^[a-z]{3,20}$/.test(c)) return c;
    return fallback;
  }

  // [{lat,lon}|null, …] -> [[[lon,lat],…], …] (split where points are missing)
  function toParts(geom) {
    const parts = []; let seg = [];
    for (const p of geom || []) {
      if (p && p.lat != null) seg.push([+p.lon.toFixed(5), +p.lat.toFixed(5)]);
      else { if (seg.length > 1) parts.push(seg); seg = []; }
    }
    if (seg.length > 1) parts.push(seg);
    return parts;
  }

  const ptKey = p => p[0] + ',' + p[1];
  const reverseParts = parts => parts.slice().reverse().map(s => s.slice().reverse());

  // Gives every track a direction, so that "left of" and "right of" (used for
  // the side-by-side offsets) mean the same thing on neighbouring tracks and on
  // both tracks of a double-track line. Tracks are chained between junctions;
  // each chain then points roughly north-east (whichever way is closer).
  function orientWays(wayGeo) {
    const at = new Map();
    const ends = id => { const g = wayGeo.get(id); return [ptKey(g[0][0]), ptKey(g[g.length - 1][g[g.length - 1].length - 1])]; };
    for (const id of wayGeo.keys()) for (const k of ends(id)) { if (!at.has(k)) at.set(k, []); at.get(k).push(id); }
    const plain = k => (at.get(k) || []).length === 2; // not a junction or a line end
    const done = new Set();
    for (const start of wayGeo.keys()) {
      if (done.has(start)) continue;
      done.add(start);
      const stack = [start], chain = [start];
      while (stack.length) {
        const id = stack.pop();
        const [a, b] = ends(id);
        // Neighbours at my end should start there; at my start they should end there.
        for (const [k, wantStart] of [[b, true], [a, false]]) {
          if (!plain(k)) continue;
          for (const nb of at.get(k)) {
            if (done.has(nb)) continue;
            const [na] = ends(nb);
            if ((na === k) !== wantStart) wayGeo.set(nb, reverseParts(wayGeo.get(nb)));
            done.add(nb); stack.push(nb); chain.push(nb);
          }
        }
      }
      let dx = 0, dy = 0;
      for (const id of chain) {
        const g = wayGeo.get(id), p = g[0][0], q = g[g.length - 1][g[g.length - 1].length - 1];
        dx += (q[0] - p[0]) * Math.cos(p[1] * Math.PI / 180); dy += q[1] - p[1];
      }
      if (dx * 0.8 + dy * 0.6 < 0) for (const id of chain) wayGeo.set(id, reverseParts(wayGeo.get(id)));
    }
  }

  // Order in which lines sit side by side. Lines that run together a lot are
  // placed next to each other, so where a bundle splits, each group leaves
  // from its own side instead of lines crossing over.
  function bundleOrder(lines, wayLines) {
    const shared = new Map(), total = new Map();
    const bump = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
    for (const keys of wayLines.values()) {
      const ks = [...keys];
      for (const a of ks) { bump(total, a, 1); for (const b of ks) if (a !== b) bump(shared, a + '\u0000' + b, 1); }
    }
    const order = [];
    const byMode = [...lines.values()].sort((a, b) => M[b.mode].sort - M[a.mode].sort || naturalRef(a, b) || a.key.localeCompare(b.key));
    const left = new Set(byMode.map(l => l.key));
    while (left.size) {
      // start a new run with the busiest remaining line of the first remaining mode
      const mode = byMode.find(l => left.has(l.key)).mode;
      let cur = byMode.filter(l => left.has(l.key) && l.mode === mode).sort((a, b) => (total.get(b.key) || 0) - (total.get(a.key) || 0))[0].key;
      for (;;) {
        order.push(cur); left.delete(cur);
        let best = null, bestN = 0;
        for (const l of byMode) {
          if (!left.has(l.key)) continue;
          const n = shared.get(cur + '\u0000' + l.key) || 0;
          if (n > bestN) { best = l.key; bestN = n; }
        }
        if (!best) break;
        cur = best;
      }
    }
    return order;
  }

  const naturalRef = (a, b) => (a.ref || a.name).localeCompare(b.ref || b.name, undefined, { numeric: true, sensitivity: 'base' });

  // Existing station (railway=station/halt) and the kind of line it serves.
  function stationKind(t) {
    if (!/^(station|halt)$/.test(t.railway || '')) return null;
    if (t.train === 'yes' || t.station === 'train') return 'rail';
    if (t.station === 'subway' || t.subway === 'yes') return 'metro';
    if (t.station === 'light_rail' || t.light_rail === 'yes') return 'lightrail';
    if (t.station === 'tram' || t.tram === 'yes' && t.train !== 'yes') return 'tram';
    return 'rail';
  }

  // Metres between point p and segment a-b (all [lon, lat]).
  function distToSeg(p, a, b) {
    const k = Math.cos(p[1] * Math.PI / 180) * 111320, m = 111320;
    const ax = (a[0] - p[0]) * k, ay = (a[1] - p[1]) * m, bx = (b[0] - p[0]) * k, by = (b[1] - p[1]) * m;
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
    return Math.hypot(ax + t * dx, ay + t * dy);
  }

  // Nearest point on segment a-b to p (all [lon, lat]): distance in metres,
  // the point itself and the segment's compass bearing (0 = north, clockwise).
  function nearestOnSeg(p, a, b) {
    const k = Math.cos(p[1] * Math.PI / 180) * 111320, m = 111320;
    const ax = (a[0] - p[0]) * k, ay = (a[1] - p[1]) * m, bx = (b[0] - p[0]) * k, by = (b[1] - p[1]) * m;
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
    return { d: Math.hypot(ax + t * dx, ay + t * dy), at: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], b: Math.atan2(dx, dy) * 180 / Math.PI };
  }

  // Interchange stations (two or more lines stopping) are drawn as pills that
  // lie across every line they serve, turned to the direction of the track.
  // One pill per track; connectors join the pills of a station into one shape.
  // Pills of tracks side by side are placed level with each other.
  // A pill is: k = number of slot steps it spans, c2 = 2 × its centre slot
  // (the same "off" slots the lines use), b = bearing of the track.
  function stationPills(wayGeo, wayLines, waySlots, lines, stopLines) {
    const CELL = 0.002, cell = (x, y) => Math.floor(x / CELL) + ':' + Math.floor(y / CELL);
    const index = new Map(); // grid cell -> Set(way id)
    for (const [wid, parts] of wayGeo) for (const s of parts) for (let i = 1; i < s.length; i++) {
      const [a, b] = [s[i - 1], s[i]];
      for (let x = Math.floor(Math.min(a[0], b[0]) / CELL); x <= Math.floor(Math.max(a[0], b[0]) / CELL); x++)
        for (let y = Math.floor(Math.min(a[1], b[1]) / CELL); y <= Math.floor(Math.max(a[1], b[1]) / CELL); y++) {
          const c = x + ':' + y;
          if (!index.has(c)) index.set(c, new Set());
          index.get(c).add(wid);
        }
    }
    const served = key => lines.has(key) && lines.get(key).mode !== 'regional';
    const axial = (a, b) => { const d = Math.abs(((a - b) % 360 + 360) % 360); return d > 180 ? 360 - d : d; };
    return stops => {
      const keys = new Set();
      for (const n of stops) for (const k of stopLines.get(n.id) || []) if (served(k)) keys.add(k);
      if (keys.size < 2) return null;
      // where each line's track passes each stop position
      const hits = [];
      for (const n of stops) {
        const p = [n.lon, n.lat];
        const near = new Set();
        const cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL);
        for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (const w of index.get(x + ':' + y) || []) near.add(w);
        for (const key of stopLines.get(n.id) || []) {
          if (!served(key)) continue;
          let best = null;
          for (const wid of near) {
            if (!wayLines.get(wid).has(key)) continue;
            for (const s of wayGeo.get(wid)) for (let i = 1; i < s.length; i++) {
              const r = nearestOnSeg(p, s[i - 1], s[i]);
              if (!best || r.d < best.d) best = { ...r, wid };
            }
          }
          if (best && best.d < 60) hits.push({ ...best, key });
        }
      }
      if (!hits.length) return null;
      // Hits in the same direction close together form one group: the lines of a
      // street or corridor, which may run on several tracks side by side.
      const across = (p, q, b) => { // metres [along, across] from q to p, for bearing b
        const k = Math.cos(q[1] * Math.PI / 180) * 111320, ex = (p[0] - q[0]) * k, ey = (p[1] - q[1]) * 111320, r = b * Math.PI / 180;
        return [ex * Math.sin(r) + ey * Math.cos(r), ex * Math.cos(r) - ey * Math.sin(r)];
      };
      const parallel = (a, b) => axial(a, b) < 30 || axial(a, b + 180) < 30;
      const groups = [];
      for (const h of hits) {
        const g = groups.find(g => {
          const f = g.hits[0];
          if (!parallel(h.b, f.b)) return false;
          const [al, ac] = across(h.at, f.at, f.b);
          return Math.abs(al) < 120 && Math.abs(ac) < 30;
        });
        if (g) g.hits.push(h); else groups.push({ hits: [h] });
      }
      const mid = [hits.reduce((a, h) => a + h.at[0], 0) / hits.length, hits.reduce((a, h) => a + h.at[1], 0) / hits.length];
      const waysNear = p => {
        const out = new Set(), cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL);
        for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (const w of index.get(x + ':' + y) || []) out.add(w);
        return out;
      };
      const nearestOnWay = (wid, p) => {
        let best = null;
        for (const s of wayGeo.get(wid)) for (let i = 1; i < s.length; i++) { const r = nearestOnSeg(p, s[i - 1], s[i]); if (!best || r.d < best.d) best = r; }
        return best;
      };
      const pills = [];
      for (const g of groups) {
        const f = g.hits[0], gkeys = new Set(g.hits.map(h => h.key));
        const stopAt = [g.hits.reduce((a, h) => a + h.at[0], 0) / g.hits.length, g.hits.reduce((a, h) => a + h.at[1], 0) / g.hits.length];
        // the group's tracks near the stops
        const tracks = [...waysNear(stopAt)].filter(w => [...wayLines.get(w)].some(k => gkeys.has(k)));
        // anchor: the point on those tracks closest to the middle of the station,
        // slid at most 70 m from where the trains stop
        let anchor = null;
        for (const w of tracks) {
          const r = nearestOnWay(w, mid);
          if (!r || !parallel(r.b, f.b) || nearestOnSeg(r.at, stopAt, stopAt).d > 70) continue;
          if (!anchor || r.d < anchor.d) anchor = r;
        }
        if (!anchor) anchor = { at: stopAt, b: f.b };
        // one pill on every track of the group that passes the anchor
        const here = [];
        for (const w of tracks) {
          const r = nearestOnWay(w, anchor.at);
          if (!r || !parallel(r.b, anchor.b) || r.d > 30) continue;
          if (here.some(q => nearestOnSeg(q.at, r.at, r.at).d < 2)) continue; // same track, next piece of it
          let lo = Infinity, hi = -Infinity;
          for (const [k, off] of waySlots.get(w)) if (gkeys.has(k)) { lo = Math.min(lo, off); hi = Math.max(hi, off); }
          here.push({ at: r.at, b: r.b, lo, hi });
        }
        for (const q of here) pills.push({
          at: [+q.at[0].toFixed(6), +q.at[1].toFixed(6)],
          b: Math.round(((q.b % 360) + 360) % 360),
          k: Math.min(24, Math.round(q.hi - q.lo)),
          c2: Math.max(-48, Math.min(48, Math.round(q.lo + q.hi)))
        });
      }
      if (!pills.length) return null;
      // Connectors join all pills of the station into one shape (shortest links first).
      const links = [], dist = (a, b) => nearestOnSeg(a.at, b.at, b.at).d;
      const inTree = new Set([0]);
      while (inTree.size < pills.length) {
        let bi = -1, bj = -1, bd = Infinity;
        for (const i of inTree) for (let j = 0; j < pills.length; j++) if (!inTree.has(j)) { const d = dist(pills[i], pills[j]); if (d < bd) { bd = d; bi = i; bj = j; } }
        inTree.add(bj);
        if (bd > 0.5 && bd < 350) links.push([pills[bi].at, pills[bj].at]);
      }
      return { pills, links };
    };
  }

  // One place, two names: "Praterstern" (metro, tram) and "Wien Praterstern"
  // (S-Bahn) are one station. Entries up to 350 m apart are joined when their
  // names are the same without station words ("Bahnhof", "station") and without
  // a place name in front. A place name is a beginning that at least 4 stations
  // share ("Wien", "Frankfurt (Main)"). Not joined: "North Acton" and "Acton",
  // and stations that one and the same line stops at one after the other.
  // list: [{ name, lon, lat, planned, lines: Set }] -> groups of indexes
  const DIRECTION = /^(north|south|east|west|upper|lower|old|new|high|neu|neue|neuer|alt|alte|alter|ober|unter|nord|süd|ost|noord|zuid|oost|oud|nieuw|нов\p{L}*|стар\p{L}*|верх\p{L}*|ниж\p{L}*)$/u;
  function samePlace(list) {
    const words = n => String(n).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(w => !/^(bahnhof|bf|bhf|station|s|u)$/.test(w));
    const W = list.map(s => words(s.name));
    const starts = new Map(); // beginning -> names that have it
    list.forEach((s, i) => { for (let k = 1; k < W[i].length && k <= 3; k++) { const p = W[i].slice(0, k).join(' '); if (!starts.has(p)) starts.set(p, new Set()); starts.get(p).add(W[i].join(' ')); } });
    const same = (a, b) => {
      if (!a.length || !b.length) return false;
      if (a.length > b.length) [a, b] = [b, a];
      const front = b.slice(0, b.length - a.length);
      if (a.join(' ') !== b.slice(front.length).join(' ')) return false;
      return !front.length || (!front.some(w => DIRECTION.test(w)) && (starts.get(front.join(' ')) || new Set()).size >= 4);
    };
    const group = list.map((_, i) => [i]), at = new Map(), C = 0.006;
    list.forEach((s, i) => { const k = Math.floor(s.lon / C) + ':' + Math.floor(s.lat / C); if (!at.has(k)) at.set(k, []); at.get(k).push(i); });
    const pairs = [];
    list.forEach((s, i) => {
      const cx = Math.floor(s.lon / C), cy = Math.floor(s.lat / C);
      for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (const j of at.get(x + ':' + y) || []) {
        if (j <= i || s.planned !== list[j].planned || !same(W[i], W[j])) continue;
        const d = nearestOnSeg([s.lon, s.lat], [list[j].lon, list[j].lat], [list[j].lon, list[j].lat]).d;
        if (d <= 350) pairs.push([d, i, j]);
      }
    });
    for (const [, i, j] of pairs.sort((a, b) => a[0] - b[0])) {
      const a = group[i], b = group[j];
      if (a === b || a.some(u => b.some(v => [...list[u].lines].some(k => list[v].lines.has(k))))) continue;
      a.push(...b); for (const v of b) group[v] = a;
    }
    return [...new Set(group)];
  }

  // The name of a joined station: the shortest one ("Praterstern"), if possible
  // without a station word ("Den Haag Moerwijk", not "Station Moerwijk"), and
  // with the town where the short one says too little ("Wien Hauptbahnhof").
  function placeName(names) {
    const vague = n => /^(hauptbahnhof|hbf|centraal|central|centrum|nord|noord|süd|zuid|ost|oost|west)$/i.test(n.replace(/\b(station|bahnhof)\b/gi, '').trim());
    const cost = n => n.length + (vague(n) ? 1000 : 0) + (/(^|\s)(station|bahnhof|bf|bhf)($|\s)/i.test(n) ? 500 : 0);
    return names.slice().sort((a, b) => cost(a) - cost(b))[0];
  }

  // opts.sbahnTracks: names of construction / planned tracks that belong to the
  // S-Bahn (set per city in cities.js), e.g. ['Verbindungsbahn'] in Vienna.
  function processData(json, opts) {
    opts = opts || {};
    const sbahnTrack = new RegExp('S-Bahn|Stammstrecke' + (opts.sbahnTracks || []).map(n => '|' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(''), 'i');
    const stopless = new Set();       // planned lines without stops of their own
    const stopModes = new Map();   // node id -> Set(mode)
    const stopLines = new Map();   // node id -> Set(line key)
    const stopActive = new Set();  // node ids served by a line in service
    const stopPlan = new Map();    // node id -> status of the planned line serving it
    const lines = new Map();       // key -> line info
    const wayGeo = new Map();      // way id -> parts
    const wayLines = new Map();    // way id -> Set(line key)
    const nodes = [];

    function addLine(key, info) {
      let L = lines.get(key);
      if (!L) { L = { key, ...info, bbox: [180, 90, -180, -90], n: 0 }; lines.set(key, L); }
      L.n++;
      return L;
    }
    function useWay(wid, parts, key) {
      if (!wayGeo.has(wid)) wayGeo.set(wid, parts);
      if (!wayLines.has(wid)) wayLines.set(wid, new Set());
      wayLines.get(wid).add(key);
    }

    // 1) Route relations
    for (const r of json.elements) {
      if (r.type === 'node') { nodes.push(r); continue; }
      if (r.type !== 'relation') continue;
      const t = r.tags || {};
      const info = routeInfo(t);
      if (!info) continue;
      const mode = classify({ ...t, route: info.route });
      if (!mode) continue;
      const color = basicColor(t.colour || t.color, M[mode].color);
      const label = t.ref || t.name || ('#' + r.id);
      const key = mode + '|' + label + '|' + color + (info.status ? '|' + info.status : '');
      let any = false;
      for (const m of r.members || []) {
        if (m.type === 'way' && m.geometry && !/platform/.test(m.role || '')) {
          const parts = toParts(m.geometry);
          if (!parts.length) continue;
          useWay('w' + m.ref, parts, key); any = true;
        } else if (m.type === 'node' && /^stop/.test(m.role || '')) {
          if (!stopModes.has(m.ref)) stopModes.set(m.ref, new Set());
          stopModes.get(m.ref).add(mode);
          if (!stopLines.has(m.ref)) stopLines.set(m.ref, new Set());
          stopLines.get(m.ref).add(key);
          if (!isPlanned(info.status)) stopActive.add(m.ref);
          else if (stopPlan.get(m.ref) !== 'construction') stopPlan.set(m.ref, info.status);
        }
      }
      if (any) {
        addLine(key, { mode, color, status: info.status, ref: t.ref || '', name: t.name || '', network: t.network || '', operator: t.operator || '' });
        if (isPlanned(info.status) && !(r.members || []).some(m => m.type === 'node' && /^stop/.test(m.role || ''))) stopless.add(key);
      }
    }
    // Colour for planned S-Bahn tracks: the most common colour of the city's S-Bahn lines.
    const sCount = new Map();
    for (const L of lines.values()) if (L.mode === 'sbahn' && !L.status) sCount.set(L.color, (sCount.get(L.color) || 0) + 1);
    const sbahnColor = [...sCount].sort((a, b) => b[1] - a[1]).map(x => x[0])[0] || M.sbahn.color;

    // 2) Planned / under-construction tracks that no route uses yet
    for (const w of json.elements) {
      if (w.type !== 'way' || wayGeo.has('w' + w.id)) continue;
      const t = w.tags || {};
      const info = plannedWay(t);
      if (!info) continue;
      let mode = classify({ ...t, route: info.route, service: '' });
      if (!mode) continue;
      if (mode === 'regional' && sbahnTrack.test(t.name || '')) mode = 'sbahn';
      const color = mode === 'sbahn' ? sbahnColor : M[mode].color;
      const parts = toParts(w.geometry);
      if (!parts.length) continue;
      const name = t.name || (info.status === 'construction' ? 'Under construction' : 'Planned') + ' (' + M[mode].label + ')';
      const key = mode + '|' + name + '|' + color + '|' + info.status;
      useWay('w' + w.id, parts, key);
      addLine(key, { mode, color, status: info.status, ref: '', name, network: '', operator: t.operator || '' });
      stopless.add(key);
    }

    // 3) Lines that share a track are drawn side by side: each line gets an
    //    offset slot on every track it uses (…, -1, 0, 1, … or ±0.5, ±1.5, …).
    orientWays(wayGeo);
    const rank = new Map(bundleOrder(lines, wayLines).map((k, i) => [k, i]));
    const groups = new Map(); // key|off -> parts
    const waySlots = new Map(); // way id -> Map(line key -> off)
    for (const [wid, keys] of wayLines) {
      const ks = [...keys].sort((a, b) => rank.get(a) - rank.get(b));
      const parts = wayGeo.get(wid);
      // "Other regional rail" is hidden by default, so it doesn't take a slot
      // in the bundle: it sits next to it instead.
      const main = ks.filter(k => lines.get(k).mode !== 'regional'), reg = ks.filter(k => lines.get(k).mode === 'regional');
      const slot = new Map(main.map((k, i) => [k, i - (main.length - 1) / 2]));
      reg.forEach((k, i) => slot.set(k, main.length ? (main.length - 1) / 2 + 1 + i : i - (reg.length - 1) / 2));
      waySlots.set(wid, slot);
      ks.forEach(k => {
        const off = slot.get(k);
        const g = k + '\u0000' + off;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(...parts);
        const L = lines.get(k);
        for (const s of parts) for (const [x, y] of s) {
          if (x < L.bbox[0]) L.bbox[0] = x; if (y < L.bbox[1]) L.bbox[1] = y;
          if (x > L.bbox[2]) L.bbox[2] = x; if (y > L.bbox[3]) L.bbox[3] = y;
        }
      });
    }
    const features = [];
    for (const [g, parts] of groups) {
      const [key, off] = g.split('\u0000');
      const L = lines.get(key);
      features.push({ type: 'Feature', properties: { mode: L.mode, color: L.color, key, ref: L.ref, name: L.name, network: L.network, operator: L.operator, status: L.status, off: +off }, geometry: { type: 'MultiLineString', coordinates: parts } });
    }

    // 4) Stations: merge stop positions with the same name that lie close together.
    const byName = new Map();
    const addStop = (name, lat, lon, modes, active) => {
      if (!byName.has(name)) byName.set(name, []);
      const list = byName.get(name);
      let c = list.find(c => Math.abs(c.y / c.k - lat) < 0.004 && Math.abs(c.x / c.k - lon) < 0.006);
      if (!c) { c = { x: 0, y: 0, k: 0, modes: new Set(), active: false, plan: '', stops: [] }; list.push(c); }
      c.x += lon; c.y += lat; c.k++;
      modes.forEach(m => c.modes.add(m));
      return c;
    };
    for (const n of nodes) {
      if (!n.tags || !n.tags.name || n.lat == null) continue;
      const modes = stopModes.get(n.id);
      if (modes) {
        const c = addStop(n.tags.name, n.lat, n.lon, modes);
        c.stops.push(n);
        if (stopActive.has(n.id)) c.active = true;
        else if (c.plan !== 'construction') c.plan = stopPlan.get(n.id) || 'construction';
        continue;
      }
      const ps = plannedStation(n.tags);
      if (ps) { const c = addStop(n.tags.name, n.lat, n.lon, [ps.mode]); if (c.plan !== 'construction') c.plan = ps.status; }
    }
    // Planned lines without stops of their own (e.g. a track being rebuilt):
    // existing stations right on the track become their stations.
    const existing = nodes.filter(n => n.tags && n.tags.name && n.lat != null && !stopModes.has(n.id) && stationKind(n.tags));
    if (existing.length && stopless.size) {
      const wayKeys = new Map();
      for (const [wid, keys] of wayLines) for (const k of keys) if (stopless.has(k)) { if (!wayKeys.has(k)) wayKeys.set(k, []); wayKeys.get(k).push(wid); }
      for (const [k, wids] of wayKeys) {
        const L = lines.get(k), want = L.mode === 'sbahn' || L.mode === 'regional' ? 'rail' : L.mode;
        for (const n of existing) {
          if (stationKind(n.tags) !== want) continue;
          const p = [n.lon, n.lat];
          if (p[0] < L.bbox[0] - 0.002 || p[0] > L.bbox[2] + 0.002 || p[1] < L.bbox[1] - 0.002 || p[1] > L.bbox[3] + 0.002) continue;
          let near = false;
          for (const wid of wids) {
            for (const s of wayGeo.get(wid)) { for (let i = 1; i < s.length && !near; i++) near = distToSeg(p, s[i - 1], s[i]) < 120; if (near) break; }
            if (near) break;
          }
          if (near) { const c = addStop(n.tags.name, n.lat, n.lon, [L.mode]); if (c.plan !== 'construction') c.plan = L.status; }
        }
      }
    }
    const stations = [], pills = [];
    const pillsOf = stationPills(wayGeo, wayLines, waySlots, lines, stopLines);
    const places = [...byName].flatMap(([name, list]) => list.map(c => ({ ...c, name, lon: c.x / c.k, lat: c.y / c.k, planned: !c.active,
      lines: new Set(c.stops.flatMap(n => [...(stopLines.get(n.id) || [])])) })));
    for (const g of samePlace(places)) {
      const parts = g.map(i => places[i]);
      const name = placeName(parts.map(p => p.name));
      const c = { x: 0, y: 0, k: parts.length, modes: new Set(parts.flatMap(p => [...p.modes])), active: parts.some(p => p.active), plan: parts.map(p => p.plan).find(Boolean) || '', stops: parts.flatMap(p => p.stops) };
      for (const p of parts) { c.x += p.lon; c.y += p.lat; }
      const ms = [...c.modes].sort((a, b) => M[b].sort - M[a].sort);
      const status = c.active ? '' : (c.plan || 'construction');
      const ps = pillsOf(c.stops);
      const props = { name, mode: ms[0], color: M[ms[0]].color, modes: ms.join(','), status, big: ms.length > 1 || ms[0] === 'sbahn' || ms[0] === 'metro' ? 1 : 0 };
      if (ps) props.pill = 1;
      // the places of its parts, for finding the station on each line's tracks (grid designer)
      if (parts.length > 1) props.parts = parts.map(p => [+p.lon.toFixed(5), +p.lat.toFixed(5)]);
      stations.push({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [+(c.x / c.k).toFixed(5), +(c.y / c.k).toFixed(5)] } });
      if (!ps) continue;
      for (const p of ps.pills) pills.push({ type: 'Feature', properties: { name, modes: props.modes, status, k: p.k, c2: p.c2, b: p.b }, geometry: { type: 'Point', coordinates: p.at } });
      for (const l of ps.links) pills.push({ type: 'Feature', properties: { name, modes: props.modes, status }, geometry: { type: 'LineString', coordinates: l } });
    }
    return { net: { type: 'FeatureCollection', features }, st: { type: 'FeatureCollection', features: stations }, sp: { type: 'FeatureCollection', features: pills }, lines: [...lines.values()] };
  }

  root.GPTSNet = { OVERPASS, MODES, M, STATUS, isPlanned, classify, routeInfo, plannedWay, plannedStation, buildQuery, processData, samePlace, placeName };
})(typeof window !== 'undefined' ? window : globalThis);
