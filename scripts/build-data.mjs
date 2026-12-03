// Builds data/<city>.json for every city in cities.js.
// Run by GitHub Actions (.github/workflows/update-data.yml). Needs Node 20+,
// curl and osmium-tool. Data source: OpenStreetMap region files from
// download.geofabrik.de, so it doesn't depend on the (often busy) Overpass API.
// Optional: CITIES=vienna,paris node scripts/build-data.mjs  (only those cities)
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
globalThis.window = globalThis;
vm.runInThisContext(fs.readFileSync(path.join(root, 'network.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'cities.js'), 'utf8'));
const { processData } = globalThis.GPTSNet;

const only = (process.env.CITIES || '').split(',').map(s => s.trim()).filter(Boolean);
const cities = globalThis.CITIES.filter(c => !only.length || only.includes(c.id));
const tmp = process.env.TMP_DIR || path.join(root, '.osm-tmp');
fs.mkdirSync(tmp, { recursive: true });
fs.mkdirSync(path.join(root, 'data'), { recursive: true });

const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
const regionFile = r => path.join(tmp, r.replace(/\//g, '_') + '.osm.pbf');

const curl = (url, out, retries) =>
  run('curl', ['-fsSL', '--retry', String(retries), '--retry-delay', '30', '--retry-all-errors', '-o', out, url]);

// Backup source: download.openstreetmap.fr has the same regions, but names them a
// little differently (zuid_holland, central_federal_district…). Walk its folder
// listings and pick the entry whose words match the Geofabrik name.
const MIRROR = 'https://download.openstreetmap.fr/extracts/';
const words = s => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const sameName = (geo, cand) => {
  const a = words(geo), b = words(cand);
  return a.length === b.length && a.every((w, i) => b[i].startsWith(w) || w.startsWith(b[i]));
};
async function mirrorUrl(region) {
  let dir = MIRROR;
  const segs = region.split('/');
  for (let i = 0; i < segs.length; i++) {
    const html = await (await fetch(dir)).text();
    const entries = [...html.matchAll(/href="([^"?#]+)"/g)].map(m => {
      const h = decodeURIComponent(m[1]);
      return { name: h.replace(/\/$/, '').split('/').pop(), isDir: h.endsWith('/') };
    });
    const last = i === segs.length - 1, ext = '-latest.osm.pbf';
    const hit = entries.find(e => last
      ? !e.isDir && e.name.endsWith(ext) && sameName(segs[i], e.name.slice(0, -ext.length))
      : e.isDir && sameName(segs[i], e.name));
    if (!hit) throw new Error(`mirror has no match for "${segs[i]}" in ${dir}`);
    dir += hit.name + (last ? '' : '/');
  }
  return dir;
}

async function download(region) {
  const f = regionFile(region);
  if (fs.existsSync(f)) return f;
  console.log(`  downloading ${region}…`);
  try {
    curl(`https://download.geofabrik.de/${region}-latest.osm.pbf`, f + '.part', 3);
  } catch {
    const url = await mirrorUrl(region);
    console.log(`  Geofabrik unreachable, using mirror ${url}`);
    curl(url, f + '.part', 6);
  }
  fs.renameSync(f + '.part', f);
  return f;
}

// OPL escapes: %<hex codepoint>%
const unesc = s => s.replace(/%([0-9a-f]+)%/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
function parseTags(s) {
  const t = {};
  if (!s) return t;
  for (const kv of s.split(',')) {
    const i = kv.indexOf('=');
    if (i > 0) t[unesc(kv.slice(0, i))] = unesc(kv.slice(i + 1));
  }
  return t;
}

// Reads an OPL file and returns Overpass-style JSON ({elements:[…]}) with geometry.
// Keeps every route that touches the wider area around the city, with its full
// length (so e.g. S-Bahn lines run all the way to Wiesbaden or Mainz), plus
// planned / under-construction tracks and stations in that area.
async function oplToElements(file, area) {
  const [S, W, N, E] = area;
  const inside = c => c && c[1] >= S && c[1] <= N && c[0] >= W && c[0] <= E;
  const nodes = new Map(), nodeTags = new Map(), ways = new Map(), wayTags = new Map(), rels = [];
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    const f = {};
    for (const part of line.split(' ')) f[part[0]] = part.slice(1);
    const kind = line[0], id = Number(line.slice(1, line.indexOf(' ') > 0 ? line.indexOf(' ') : undefined));
    if (kind === 'n') {
      if (f.x && f.y) nodes.set(id, [Number(f.x), Number(f.y)]);
      if (f.T) nodeTags.set(id, parseTags(f.T));
    } else if (kind === 'w') {
      ways.set(id, f.N ? f.N.split(',').map(r => Number(r.slice(1))) : []);
      if (f.T) wayTags.set(id, parseTags(f.T));
    } else if (kind === 'r') {
      const members = (f.M ? f.M.split(',') : []).map(m => {
        const at = m.indexOf('@');
        return { type: { n: 'node', w: 'way', r: 'relation' }[m[0]], ref: Number(m.slice(1, at)), role: unesc(m.slice(at + 1)) };
      });
      rels.push({ type: 'relation', id, tags: parseTags(f.T), members });
    }
  }
  const pt = id => { const c = nodes.get(id); return c ? { lon: c[0], lat: c[1] } : null; };
  const wayInside = wid => (ways.get(wid) || []).some(n => inside(nodes.get(n)));
  const { routeInfo, plannedWay, plannedStation } = globalThis.GPTSNet;
  const isStation = t => /^(station|halt)$/.test(t.railway || '');

  const elements = [];
  const stopIds = new Set();
  for (const r of rels) {
    if (!routeInfo(r.tags)) continue;
    const touches = r.members.some(m => m.type === 'way' ? wayInside(m.ref) : m.type === 'node' && inside(nodes.get(m.ref)));
    if (!touches) continue;
    for (const m of r.members) {
      if (m.type === 'way' && ways.has(m.ref)) m.geometry = ways.get(m.ref).map(pt);
      else if (m.type === 'node') { stopIds.add(m.ref); if (nodes.has(m.ref)) Object.assign(m, pt(m.ref)); }
    }
    elements.push(r);
  }
  for (const [id, tags] of wayTags) {
    if (plannedWay(tags) && wayInside(id)) elements.push({ type: 'way', id, tags, geometry: ways.get(id).map(pt) });
  }
  for (const [id, tags] of nodeTags) {
    const c = nodes.get(id);
    if (c && (stopIds.has(id) || ((plannedStation(tags) || isStation(tags)) && inside(c)))) elements.push({ type: 'node', id, lat: c[1], lon: c[0], tags });
  }
  return { elements };
}

// The city's bbox widened by half its size on every side.
const widen = ([S, W, N, E], f = 0.5) => [S - (N - S) * f, W - (E - W) * f, N + (N - S) * f, E + (E - W) * f];

const FILTERS = [
  'r/route=train,subway,light_rail,tram,construction,proposed',
  'r/construction:route', 'r/proposed:route', 'r/planned:route', 'r/disused:route',
  'w/railway=construction,proposed',
  'n/railway=construction,proposed,station,halt'
];

let ok = 0;
for (const c of cities) {
  console.log(`${c.name} (${c.id})`);
  const t0 = Date.now();
  try {
    if (!c.osm || !c.osm.length) throw new Error('no osm region files listed in cities.js');
    // Rail routes of each whole region file (not cut to the city's box), merged.
    const parts = [];
    for (const [i, region] of c.osm.entries()) {
      let src;
      try { src = await download(region); } catch (e) {
        if (!i) throw e; // the main region file is required; neighbouring ones are a bonus
        console.log(`  WARNING: couldn't get ${region} (${e.message || e}), continuing without it`);
        continue;
      }
      const out = path.join(tmp, `${c.id}-${i}-routes.osm.pbf`);
      run('osmium', ['tags-filter', '--overwrite', '-o', out, src, ...FILTERS]);
      parts.push(out);
    }
    let routes = parts[0];
    if (parts.length > 1) {
      routes = path.join(tmp, `${c.id}-routes.osm.pbf`);
      run('osmium', ['merge', '--overwrite', '-o', routes, ...parts]);
    }
    const opl = path.join(tmp, `${c.id}-routes.opl`);
    run('osmium', ['cat', '--overwrite', '-f', 'opl,add_metadata=false', '-o', opl, routes]);
    const d = processData(await oplToElements(opl, c.area || widen(c.bbox)), { sbahnTracks: c.sbahnTracks });
    if (!d.lines.length) throw new Error('no lines found — keeping the previous file');
    const out = { generated: Date.now(), city: c.id, name: c.name, bbox: c.bbox, ...d };
    const file = path.join(root, 'data', c.id + '.json');
    fs.writeFileSync(file, JSON.stringify(out));
    console.log(`  ${d.lines.length} lines, ${d.st.features.length} stations, ${(fs.statSync(file).size / 1048576).toFixed(1)} MB, ${Math.round((Date.now() - t0) / 1000)} s`);
    ok++;
  } catch (e) {
    console.log(`  SKIPPED: ${e.message || e}`);
  }
}
console.log(`Done: ${ok}/${cities.length} cities updated.`);
if (!ok) process.exit(1);
