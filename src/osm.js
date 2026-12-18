// Loads outdoor climbing crags and areas from OpenStreetMap via the Overpass API.
// Data © OpenStreetMap contributors, ODbL.

// Public Overpass servers are often busy (queued requests can hang for a
// minute), so give each a time limit and fall through to the next.
const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const OVERPASS_TIMEOUT_MS = 15000;
const KEEP_CLIMBING = new Set([undefined, 'crag', 'area', 'boulder']);
const CELL_DEG = 1; // cache crags in 1°×1° cells

const cellCache = new Map(); // "lat,lon" -> Feature[]
const inflight = new Map();

export function buildQuery(s, w, n, e) {
  const bbox = `${s},${w},${n},${e}`;
  // Outdoor only: crags/areas, or natural features tagged for climbing.
  // Gyms (leisure=sports_centre, indoor=yes, buildings) are excluded.
  return `[out:json][timeout:25];
(
  nwr["sport"="climbing"]["climbing"~"^(crag|area)$"](${bbox});
  nwr["sport"="climbing"]["natural"~"^(cliff|rock|bare_rock|stone|peak|arete)$"](${bbox});
);
out center tags;`;
}

export function elementToFeature(el) {
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (lat == null || lon == null) return null;
  const t = el.tags ?? {};
  if (t.indoor === 'yes' || t.leisure === 'sports_centre' || t.building) return null;
  if (!KEEP_CLIMBING.has(t.climbing)) return null; // skip routes, bolts, etc.
  return {
    type: 'Feature',
    id: `${el.type}/${el.id}`,
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      osmId: `${el.type}/${el.id}`,
      name: t.name ?? t['name:en'] ?? null,
      kind: t.climbing === 'area' ? 'area' : 'crag',
      tags: JSON.stringify(t),
    },
  };
}

export function cellsForBounds(s, w, n, e) {
  const cells = [];
  for (let la = Math.floor(s / CELL_DEG); la <= Math.floor(n / CELL_DEG); la++) {
    for (let lo = Math.floor(w / CELL_DEG); lo <= Math.floor(e / CELL_DEG); lo++) {
      cells.push([la * CELL_DEG, lo * CELL_DEG]);
    }
  }
  return cells;
}

// Prebuilt dataset (rebuilt daily by .github/workflows/crags.yml). When it's
// available we never touch Overpass; if it's missing we fall back to live queries.
const PREBUILT = new URL('../data/crags/', import.meta.url);
let prebuiltIndex; // undefined = not tried, null = unavailable, else Set of cell keys
async function loadIndex() {
  if (prebuiltIndex !== undefined) return prebuiltIndex;
  try {
    const res = await fetch(new URL('index.json', PREBUILT));
    const json = await res.json();
    prebuiltIndex = new Set(json.cells);
    prebuiltBuilt = json.built;
  } catch {
    prebuiltIndex = null;
  }
  return prebuiltIndex;
}
export let prebuiltBuilt = null;

async function fetchCell([la, lo]) {
  const key = `${la},${lo}`;
  if (cellCache.has(key)) return cellCache.get(key);
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const index = await loadIndex();
    let feats;
    if (index) {
      const file = `${la}_${lo}`;
      feats = index.has(file) ? await (await fetch(new URL(`${file}.json`, PREBUILT))).json() : [];
    } else {
      const json = await overpass(buildQuery(la, lo, la + CELL_DEG, lo + CELL_DEG));
      feats = json.elements.map(elementToFeature).filter(Boolean);
    }
    cellCache.set(key, feats);
    return feats;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// Servers sometimes answer 200 with an HTML error page, so only accept real JSON.
async function overpass(query) {
  let lastErr;
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) return JSON.parse(text);
      lastErr = new Error(`Overpass ${res.status} from ${url}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

/**
 * Load all crags in the given bounds, one cell at a time (Overpass asks clients
 * not to hammer it in parallel). Calls onProgress with the merged list so the
 * map fills in as cells arrive.
 */
export async function loadCrags(bounds, onProgress) {
  const cells = cellsForBounds(bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast());
  if (cells.length > 24) throw new Error('zoom-in');
  for (const cell of cells) {
    await fetchCell(cell);
    onProgress(allLoaded());
  }
  return allLoaded();
}

export function allLoaded() {
  const seen = new Map();
  for (const feats of cellCache.values()) for (const f of feats) seen.set(f.id, f);
  return [...seen.values()];
}
