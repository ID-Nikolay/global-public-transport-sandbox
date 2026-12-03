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

  // Gives every track a consistent direction along connected stretches, so
  // that "left of" and "right of" (used for the side-by-side offsets) mean the
  // same thing on neighbouring tracks.
  function orientWays(wayGeo) {
    const at = new Map();
    const ends = id => { const g = wayGeo.get(id); return [ptKey(g[0][0]), ptKey(g[g.length - 1][g[g.length - 1].length - 1])]; };
    for (const id of wayGeo.keys()) for (const k of ends(id)) { if (!at.has(k)) at.set(k, []); at.get(k).push(id); }
    const done = new Set();
    for (const start of wayGeo.keys()) {
      if (done.has(start)) continue;
      done.add(start);
      const stack = [start];
      while (stack.length) {
        const id = stack.pop();
        const [a, b] = ends(id);
        // Neighbours at my end should start there; at my start they should end there.
        for (const [k, wantStart] of [[b, true], [a, false]]) {
          for (const nb of at.get(k) || []) {
            if (done.has(nb)) continue;
            const [na] = ends(nb);
            if ((na === k) !== wantStart) wayGeo.set(nb, reverseParts(wayGeo.get(nb)));
            done.add(nb); stack.push(nb);
          }
        }
      }
    }
  }

  const naturalRef = (a, b) => (a.ref || a.name).localeCompare(b.ref || b.name, undefined, { numeric: true, sensitivity: 'base' });

  function processData(json) {
    const stopModes = new Map();   // node id -> Set(mode)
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
          if (!isPlanned(info.status)) stopActive.add(m.ref);
          else if (stopPlan.get(m.ref) !== 'construction') stopPlan.set(m.ref, info.status);
        }
      }
      if (any) addLine(key, { mode, color, status: info.status, ref: t.ref || '', name: t.name || '', network: t.network || '', operator: t.operator || '' });
    }

    // 2) Planned / under-construction tracks that no route uses yet
    for (const w of json.elements) {
      if (w.type !== 'way' || wayGeo.has('w' + w.id)) continue;
      const t = w.tags || {};
      const info = plannedWay(t);
      if (!info) continue;
      const mode = classify({ ...t, route: info.route, service: '' });
      if (!mode) continue;
      const parts = toParts(w.geometry);
      if (!parts.length) continue;
      const name = t.name || (info.status === 'construction' ? 'Under construction' : 'Planned') + ' (' + M[mode].label + ')';
      const key = mode + '|' + name + '|' + M[mode].color + '|' + info.status;
      useWay('w' + w.id, parts, key);
      addLine(key, { mode, color: M[mode].color, status: info.status, ref: '', name, network: '', operator: t.operator || '' });
    }

    // 3) Lines that share a track are drawn side by side: each line gets an
    //    offset slot on every track it uses (…, -1, 0, 1, … or ±0.5, ±1.5, …).
    orientWays(wayGeo);
    const order = [...lines.values()].sort((a, b) => M[b.mode].sort - M[a.mode].sort || naturalRef(a, b) || a.key.localeCompare(b.key));
    const rank = new Map(order.map((l, i) => [l.key, i]));
    const groups = new Map(); // key|off -> parts
    for (const [wid, keys] of wayLines) {
      const ks = [...keys].sort((a, b) => rank.get(a) - rank.get(b));
      const parts = wayGeo.get(wid);
      ks.forEach((k, i) => {
        const off = i - (ks.length - 1) / 2;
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
      if (!c) { c = { x: 0, y: 0, k: 0, modes: new Set(), active: false, plan: '' }; list.push(c); }
      c.x += lon; c.y += lat; c.k++;
      modes.forEach(m => c.modes.add(m));
      return c;
    };
    for (const n of nodes) {
      if (!n.tags || !n.tags.name || n.lat == null) continue;
      const modes = stopModes.get(n.id);
      if (modes) {
        const c = addStop(n.tags.name, n.lat, n.lon, modes);
        if (stopActive.has(n.id)) c.active = true;
        else if (c.plan !== 'construction') c.plan = stopPlan.get(n.id) || 'construction';
        continue;
      }
      const ps = plannedStation(n.tags);
      if (ps) { const c = addStop(n.tags.name, n.lat, n.lon, [ps.mode]); if (c.plan !== 'construction') c.plan = ps.status; }
    }
    const stations = [];
    for (const [name, list] of byName) for (const c of list) {
      const ms = [...c.modes].sort((a, b) => M[b].sort - M[a].sort);
      const status = c.active ? '' : (c.plan || 'construction');
      stations.push({ type: 'Feature', properties: { name, mode: ms[0], color: M[ms[0]].color, modes: ms.join(','), status, big: ms.length > 1 || ms[0] === 'sbahn' || ms[0] === 'metro' ? 1 : 0 }, geometry: { type: 'Point', coordinates: [+(c.x / c.k).toFixed(5), +(c.y / c.k).toFixed(5)] } });
    }
    return { net: { type: 'FeatureCollection', features }, st: { type: 'FeatureCollection', features: stations }, lines: [...lines.values()] };
  }

  root.GPTSNet = { OVERPASS, MODES, M, STATUS, isPlanned, classify, routeInfo, plannedWay, plannedStation, buildQuery, processData };
})(typeof window !== 'undefined' ? window : globalThis);
