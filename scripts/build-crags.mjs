// Builds the prebuilt crag dataset used by the site, so visitors don't depend
// on public Overpass servers (which are often overloaded).
//
// Output: data/crags/<lat>_<lon>.json, one file per 1°×1° cell (the same cells
// the site loads), plus data/crags/index.json listing non-empty cells.
// Data © OpenStreetMap contributors, ODbL. Run: node scripts/build-crags.mjs

import { mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { buildQuery, elementToFeature } from '../src/osm.js';

const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const OUT = new URL('../data/crags/', import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass(query) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = SERVERS[attempt % SERVERS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'mounted-crag-builder (github.com/gusglenn14/Mounted)' },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(600_000),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) return JSON.parse(text);
      console.warn(`  ${url} -> ${res.status}, retrying`);
    } catch (err) {
      console.warn(`  ${url} -> ${err.message}, retrying`);
    }
    await sleep(15_000 * (attempt + 1));
  }
  throw new Error('all Overpass attempts failed');
}

// Query the world in 30°×60° tiles to keep each request a reasonable size.
const cells = new Map();
for (let s = -60; s < 90; s += 30) {
  for (let w = -180; w < 180; w += 60) {
    const q = buildQuery(s, w, s + 30, w + 60).replace('[timeout:25]', '[timeout:540][maxsize:1073741824]');
    console.log(`tile ${s},${w}`);
    const json = await overpass(q);
    let n = 0;
    for (const el of json.elements) {
      const f = elementToFeature(el);
      if (!f) continue;
      const [lon, lat] = f.geometry.coordinates;
      const key = `${Math.floor(lat)}_${Math.floor(lon)}`;
      if (!cells.has(key)) cells.set(key, new Map());
      cells.get(key).set(f.id, f);
      n++;
    }
    console.log(`  ${n} crags`);
    await sleep(5_000);
  }
}

await mkdir(OUT, { recursive: true });
for (const name of await readdir(OUT)) if (name.endsWith('.json')) await rm(new URL(name, OUT));
let total = 0;
for (const [key, feats] of cells) {
  const list = [...feats.values()].sort((a, b) => a.id.localeCompare(b.id));
  total += list.length;
  await writeFile(new URL(`${key}.json`, OUT), JSON.stringify(list));
}
await writeFile(new URL('index.json', OUT), JSON.stringify({
  built: new Date().toISOString(),
  attribution: '© OpenStreetMap contributors, ODbL',
  count: total,
  cells: [...cells.keys()].sort(),
}));
console.log(`wrote ${cells.size} cells, ${total} crags`);
