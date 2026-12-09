// Builds data/population/<city>.json for every city in cities.js: how many
// people live in each ~250 m cell around the city. Used by the simulation
// (station catchment and ridership).
// Run by GitHub Actions (.github/workflows/update-population.yml). Needs Node 20+,
// curl and GDAL (gdalwarp, gdal_translate).
// Source: WorldPop 2020, 100 m, people per pixel, constrained to built-up areas
// (www.worldpop.org, CC BY 4.0). The unconstrained version spreads people
// into parks and fields, so a station in the city centre would reach far too few.
// The server doesn't allow partial reads, so each country file is downloaded whole.
// Cities that already have a file from the same source are skipped unless REBUILD=1.
// Optional: CITIES=vienna,paris node scripts/build-population.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
globalThis.window = globalThis;
vm.runInThisContext(fs.readFileSync(path.join(root, 'cities.js'), 'utf8'));

const CELL = 0.0025;  // degrees: 3 × 3 WorldPop pixels, about 280 m × 185 m in Vienna
const only = (process.env.CITIES || '').split(',').map(s => s.trim()).filter(Boolean);
const SOURCE = 'WorldPop 2020, 100 m, constrained (www.worldpop.org, CC BY 4.0)';
const rebuild = process.env.REBUILD === '1' || process.env.REBUILD === 'true';
const current = id => { try { return JSON.parse(fs.readFileSync(path.join(root, 'data', 'population', id + '.json'), 'utf8')).source === SOURCE; } catch { return false; } };
const cities = globalThis.CITIES.filter(c => (!only.length || only.includes(c.id)) && (rebuild || only.length || !current(c.id)));
const tmp = process.env.TMP_DIR || path.join(root, '.pop-tmp');
const outDir = path.join(root, 'data', 'population');
fs.mkdirSync(tmp, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

const env = { ...process.env, GDAL_DISABLE_READDIR_ON_OPEN: 'EMPTY_DIR', CPL_VSIL_CURL_ALLOWED_EXTENSIONS: '.tif',
  GDAL_HTTP_MAX_RETRY: '5', GDAL_HTTP_RETRY_DELAY: '15', GDAL_HTTP_TIMEOUT: '300' };
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], env });
const WP = 'https://data.worldpop.org/GIS/Population/';
const urls = iso => [
  `${WP}Global_2000_2020_Constrained/2020/BSGM/${iso.toUpperCase()}/${iso.toLowerCase()}_ppp_2020_constrained.tif`,
  `${WP}Global_2000_2020/2020/${iso.toUpperCase()}/${iso.toLowerCase()}_ppp_2020.tif`  // fallback: unconstrained
];
const country = {};
function download(iso) {
  if (country[iso]) return country[iso];
  const f = path.join(tmp, iso.toLowerCase() + '.tif');
  let lastErr;
  for (const [i, u] of urls(iso).entries()) {
    try {
      run('curl', ['-fsSL', '--retry', '4', '--retry-delay', '30', '--retry-all-errors', '-o', f + '.part', u]);
      fs.renameSync(f + '.part', f);
      if (i) console.log(`  WARNING: no constrained file for ${iso}, using the unconstrained one`);
      return (country[iso] = f);
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// The city's bbox widened by a quarter of its size on every side, snapped to the cell grid.
function area([S, W, N, E]) {
  const fy = (N - S) * 0.25, fx = (E - W) * 0.25;
  const snap = (v, f) => +(f(v / CELL) * CELL).toFixed(6);
  return [snap(S - fy, Math.floor), snap(W - fx, Math.floor), snap(N + fy, Math.ceil), snap(E + fx, Math.ceil)];
}

function warp(sources, [S, W, N, E], out) {
  run('gdalwarp', ['-q', '-overwrite', '-te', W, S, E, N, '-tr', CELL, CELL, '-r', 'sum', '-ot', 'Float32',
    '-dstnodata', '-1', '-wo', 'NUM_THREADS=ALL_CPUS', ...sources, out].map(String));
}

function readAsc(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const h = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const m = /^([a-z_]+)\s+(\S+)/i.exec(lines[i]);
    if (!m || /^[-\d.]/.test(lines[i].trim())) break;
    h[m[1].toLowerCase()] = Number(m[2]);
  }
  const vals = lines.slice(i).join(' ').trim().split(/\s+/).map(Number);
  if (vals.length !== h.ncols * h.nrows) throw new Error(`grid has ${vals.length} values, expected ${h.ncols * h.nrows}`);
  return { h, vals };
}

let ok = 0;
for (const c of cities) {
  console.log(`${c.name} (${c.id})`);
  const t0 = Date.now();
  try {
    if (!c.pop || !c.pop.length) throw new Error('no country codes (pop) listed in cities.js');
    const box = area(c.bbox);
    const tif = path.join(tmp, c.id + '.tif'), asc = path.join(tmp, c.id + '.asc');
    warp(c.pop.map(download), box, tif);
    run('gdal_translate', ['-q', '-of', 'AAIGrid', tif, asc]);
    const { h, vals } = readAsc(asc);
    const data = vals.map(v => (v > 0 ? Math.round(v) : 0));
    const total = data.reduce((a, b) => a + b, 0);
    if (total < 10000) throw new Error(`only ${total} people found — keeping the previous file`);
    const out = {
      generated: Date.now(), city: c.id, source: SOURCE, year: 2020,
      cell: CELL, west: +h.xllcorner.toFixed(6), north: +(h.yllcorner + h.nrows * CELL).toFixed(6),
      cols: h.ncols, rows: h.nrows, total, data
    };
    const file = path.join(outDir, c.id + '.json');
    fs.writeFileSync(file, JSON.stringify(out));
    console.log(`  ${h.ncols} × ${h.nrows} cells, ${total.toLocaleString('en')} people, ${(fs.statSync(file).size / 1024).toFixed(0)} KB, ${Math.round((Date.now() - t0) / 1000)} s`);
    ok++;
  } catch (e) {
    console.log(`  SKIPPED: ${e.message || e}`);
  }
}
console.log(`Done: ${ok}/${cities.length} cities updated.`);
if (cities.length && !ok) process.exit(1);
