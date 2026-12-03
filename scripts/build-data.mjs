// Builds data/<city>.json for every city in cities.js from OpenStreetMap.
// Run by GitHub Actions (.github/workflows/update-data.yml). Needs Node 20+.
// Optional: CITIES=vienna,paris node scripts/build-data.mjs  (only those cities)
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
globalThis.window = globalThis;
vm.runInThisContext(fs.readFileSync(path.join(root, 'network.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'cities.js'), 'utf8'));
const { OVERPASS, buildQuery, processData } = globalThis.GPTSNet;

const only = (process.env.CITIES || '').split(',').map(s => s.trim()).filter(Boolean);
const cities = globalThis.CITIES.filter(c => !only.length || only.includes(c.id));
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(path.join(root, 'data'), { recursive: true });

async function overpass(query) {
  const waits = [0, 30, 60, 120, 240, 300]; // seconds, polite back-off
  let last;
  for (let i = 0; i < waits.length; i++) {
    if (waits[i]) { console.log(`  waiting ${waits[i]} s before retry…`); await sleep(waits[i] * 1000); }
    const url = OVERPASS[i % OVERPASS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'global-public-transport-sandbox (GitHub Actions)' },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(400_000)
      });
      if (!res.ok) throw new Error(`${url} answered ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json.elements)) throw new Error('unexpected answer');
      if (json.remark && /error|timed out|out of memory/i.test(json.remark)) throw new Error(json.remark);
      return json;
    } catch (e) {
      last = e;
      console.log('  failed: ' + (e.message || e));
    }
  }
  throw last;
}

let ok = 0;
for (const c of cities) {
  console.log(`${c.name} (${c.id})`);
  try {
    const t0 = Date.now();
    const json = await overpass(buildQuery(c.bbox, 360));
    const d = processData(json);
    if (!d.lines.length) throw new Error('no lines found — keeping the previous file');
    const out = { generated: Date.now(), city: c.id, name: c.name, bbox: c.bbox, ...d };
    const file = path.join(root, 'data', c.id + '.json');
    fs.writeFileSync(file, JSON.stringify(out));
    console.log(`  ${d.lines.length} lines, ${d.st.features.length} stations, ${(fs.statSync(file).size / 1048576).toFixed(1)} MB, ${Math.round((Date.now() - t0) / 1000)} s`);
    ok++;
  } catch (e) {
    console.log(`  SKIPPED: ${e.message || e}`);
  }
  await sleep(10_000); // be gentle with the shared servers
}
console.log(`Done: ${ok}/${cities.length} cities updated.`);
if (!ok) process.exit(1);
