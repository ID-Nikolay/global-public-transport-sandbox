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

function download(region) {
  const f = regionFile(region);
  if (fs.existsSync(f)) return f;
  console.log(`  downloading ${region}…`);
  run('curl', ['-fsSL', '--retry', '6', '--retry-delay', '60', '--retry-all-errors', '-o', f + '.part', `https://download.geofabrik.de/${region}-latest.osm.pbf`]);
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
async function oplToElements(file, bbox) {
  const [S, W, N, E] = bbox;
  const nodes = new Map(), nodeTags = new Map(), ways = new Map(), rels = [];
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
    } else if (kind === 'r') {
      const members = (f.M ? f.M.split(',') : []).map(m => {
        const at = m.indexOf('@');
        return { type: { n: 'node', w: 'way', r: 'relation' }[m[0]], ref: Number(m.slice(1, at)), role: unesc(m.slice(at + 1)) };
      });
      rels.push({ type: 'relation', id, tags: parseTags(f.T), members });
    }
  }
  const pt = id => { const c = nodes.get(id); return c ? { lon: c[0], lat: c[1] } : null; };
  for (const r of rels) for (const m of r.members) {
    if (m.type === 'way' && ways.has(m.ref)) m.geometry = ways.get(m.ref).map(pt);
    else if (m.type === 'node' && nodes.has(m.ref)) Object.assign(m, pt(m.ref));
  }
  const elements = rels;
  for (const [id, tags] of nodeTags) {
    const c = nodes.get(id);
    if (c && c[1] >= S && c[1] <= N && c[0] >= W && c[0] <= E) elements.push({ type: 'node', id, lat: c[1], lon: c[0], tags });
  }
  return { elements };
}

let ok = 0;
for (const c of cities) {
  console.log(`${c.name} (${c.id})`);
  const t0 = Date.now();
  try {
    if (!c.osm || !c.osm.length) throw new Error('no osm region files listed in cities.js');
    const [S, W, N, E] = c.bbox;
    const parts = c.osm.map((region, i) => {
      const src = download(region);
      const out = path.join(tmp, `${c.id}-${i}.osm.pbf`);
      run('osmium', ['extract', '--overwrite', '-b', `${W},${S},${E},${N}`, '-s', 'complete_ways', '-o', out, src]);
      return out;
    });
    let area = parts[0];
    if (parts.length > 1) {
      area = path.join(tmp, `${c.id}-merged.osm.pbf`);
      run('osmium', ['merge', '--overwrite', '-o', area, ...parts]);
    }
    const routes = path.join(tmp, `${c.id}-routes.osm.pbf`);
    run('osmium', ['tags-filter', '--overwrite', '-o', routes, area, 'r/route=train,subway,light_rail,tram']);
    const opl = path.join(tmp, `${c.id}-routes.opl`);
    run('osmium', ['cat', '--overwrite', '-f', 'opl,add_metadata=false', '-o', opl, routes]);
    const d = processData(await oplToElements(opl, c.bbox));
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
