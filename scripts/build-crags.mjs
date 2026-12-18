// Step 1 of the crag dataset build: fetch outdoor climbing crags in and around
// the US from OpenStreetMap (Overpass API) and write data/osm-us.json.
// Step 2 (scripts/build_us_crags.py) merges these with OpenBeta.
// Data © OpenStreetMap contributors, ODbL. Run: node scripts/build-crags.mjs

import { readFile, writeFile } from 'node:fs/promises';
import { buildQuery, elementToFeature } from '../src/osm.js';

const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
// [south, west, north, east] in small tiles: public servers time out on big ones.
const TILES = [];
for (let s = 24; s < 50; s += 5) for (let w = -125; w < -66; w += 6) TILES.push([s, w, Math.min(s + 5, 50), Math.min(w + 6, -66)]);
for (let w = -180; w < -129; w += 10) TILES.push([51, w, 72, Math.min(w + 10, -129)]);
TILES.push([51, 172, 54, 180], [18, -161, 23, -154]);
const OUT = new URL('../data/osm-us.json', import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass(query) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const url = SERVERS[attempt % SERVERS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'mounted-crag-builder (github.com/gusglenn14/Mounted)' },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(240_000),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) return JSON.parse(text);
      console.warn(`  ${url} -> ${res.status}, retrying`);
    } catch (err) {
      console.warn(`  ${url} -> ${err.message}, retrying`);
    }
    await sleep(10_000 * (attempt + 1));
  }
  throw new Error('all Overpass attempts failed');
}

// Start from the previous run so a tile that fails keeps its old data.
let previous = [];
try { previous = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* first run */ }
const inTile = ([lon, lat], [s, w, n, e]) => lat >= s && lat < n && lon >= w && lon < e;

const all = new Map(previous.map((f) => [f.id, f]));
let ok = 0, failed = 0;
for (const tile of TILES) {
  const [s, w, n, e] = tile;
  const q = buildQuery(s, w, n, e).replace('[timeout:25]', '[timeout:180]');
  let json;
  try {
    json = await overpass(q);
  } catch (err) {
    console.warn(`tile ${tile}: FAILED, keeping previous data`);
    failed++;
    continue;
  }
  for (const [id, f] of all) if (inTile(f.geometry.coordinates, tile)) all.delete(id);
  let count = 0;
  for (const el of json.elements) {
    const f = elementToFeature(el);
    if (f) { all.set(f.id, f); count++; }
  }
  ok++;
  console.log(`tile ${tile}: ${count} crags`);
  await sleep(2_000);
}

const list = [...all.values()].sort((a, b) => a.id.localeCompare(b.id));
await writeFile(OUT, JSON.stringify(list));
console.log(`wrote ${list.length} OSM crags (${ok} tiles ok, ${failed} failed)`);
if (ok === 0 && previous.length === 0) process.exit(1);
