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

  function classify(t) {
    switch (t.route) {
      case 'subway': return 'metro';
      case 'light_rail': return 'lightrail';
      case 'tram': return 'tram';
      case 'train': {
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

  // bbox = [south, west, north, east]
  function buildQuery(b, timeout) {
    const bb = b.join(',');
    return `[out:json][timeout:${timeout || 240}];
(
  relation["type"="route"]["route"~"^(subway|light_rail|tram)$"](${bb});
  relation["type"="route"]["route"="train"]["service"!~"^(long_distance|high_speed|night|international|car_shuttle|tourism)$"](${bb});
)->.r;
.r out geom(${bb});
(node(r.r:"stop");node(r.r:"stop_entry_only");node(r.r:"stop_exit_only");)->.s;
node.s(${bb});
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

  function processData(json) {
    const stopModes = new Map();
    const features = [];
    const lines = new Map();
    for (const r of json.elements) {
      if (r.type !== 'relation') continue;
      const t = r.tags || {};
      const mode = classify(t);
      if (!mode) continue;
      const color = basicColor(t.colour || t.color, M[mode].color);
      const parts = [];
      for (const m of r.members || []) {
        if (m.type === 'way' && m.geometry && !/platform/.test(m.role || '')) {
          let seg = [];
          for (const p of m.geometry) {
            if (p && p.lat != null) seg.push([+p.lon.toFixed(5), +p.lat.toFixed(5)]);
            else { if (seg.length > 1) parts.push(seg); seg = []; }
          }
          if (seg.length > 1) parts.push(seg);
        } else if (m.type === 'node' && /^stop/.test(m.role || '')) {
          if (!stopModes.has(m.ref)) stopModes.set(m.ref, new Set());
          stopModes.get(m.ref).add(mode);
        }
      }
      if (!parts.length) continue;
      const label = t.ref || t.name || ('#' + r.id);
      const key = mode + '|' + label + '|' + color;
      features.push({ type: 'Feature', properties: { id: r.id, mode, color, key, ref: t.ref || '', name: t.name || '', network: t.network || '', operator: t.operator || '' }, geometry: { type: 'MultiLineString', coordinates: parts } });
      let L = lines.get(key);
      if (!L) { L = { key, mode, color, ref: t.ref || '', name: t.name || '', network: t.network || '', bbox: [180, 90, -180, -90], n: 0 }; lines.set(key, L); }
      L.n++;
      for (const s of parts) for (const [x, y] of s) {
        if (x < L.bbox[0]) L.bbox[0] = x; if (y < L.bbox[1]) L.bbox[1] = y;
        if (x > L.bbox[2]) L.bbox[2] = x; if (y > L.bbox[3]) L.bbox[3] = y;
      }
    }

    // Stations: merge stop positions with the same name that lie close together.
    const byName = new Map();
    for (const n of json.elements) {
      if (n.type !== 'node' || !n.tags || !n.tags.name) continue;
      const modes = stopModes.get(n.id);
      if (!modes) continue;
      const name = n.tags.name;
      if (!byName.has(name)) byName.set(name, []);
      const list = byName.get(name);
      let c = list.find(c => Math.abs(c.y / c.k - n.lat) < 0.004 && Math.abs(c.x / c.k - n.lon) < 0.006);
      if (!c) { c = { x: 0, y: 0, k: 0, modes: new Set() }; list.push(c); }
      c.x += n.lon; c.y += n.lat; c.k++;
      modes.forEach(m => c.modes.add(m));
    }
    const stations = [];
    for (const [name, list] of byName) for (const c of list) {
      const ms = [...c.modes].sort((a, b) => M[b].sort - M[a].sort);
      stations.push({ type: 'Feature', properties: { name, mode: ms[0], color: M[ms[0]].color, modes: ms.join(','), big: ms.length > 1 || ms[0] === 'sbahn' || ms[0] === 'metro' ? 1 : 0 }, geometry: { type: 'Point', coordinates: [+(c.x / c.k).toFixed(5), +(c.y / c.k).toFixed(5)] } });
    }
    return { net: { type: 'FeatureCollection', features }, st: { type: 'FeatureCollection', features: stations }, lines: [...lines.values()] };
  }

  root.GPTSNet = { OVERPASS, MODES, M, classify, buildQuery, processData };
})(typeof window !== 'undefined' ? window : globalThis);
