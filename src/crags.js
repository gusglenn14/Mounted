// The US crag dataset: OpenStreetMap + OpenBeta, merged and de-duplicated by
// scripts/build_us_crags.py (rebuilt daily by a GitHub Action).
// data/us-crags.json is a compact index used to draw every crag;
// data/details/<lat>_<lon>.json holds the per-crag details shown in the panel.

const DATA = new URL('../data/', import.meta.url);
const KINDS = ['crag', 'area'];
const SOURCES = ['osm', 'openbeta', 'osm+openbeta'];

export let datasetInfo = null;

/** All US crags as GeoJSON features, or null if the dataset can't be loaded. */
export async function loadUSCrags() {
  try {
    const res = await fetch(new URL('us-crags.json', DATA));
    if (!res.ok) return null;
    const json = await res.json();
    datasetInfo = { built: json.built, stats: json.stats };
    return json.crags.map(([id, lon, lat, name, kind, rock, aspect, src]) => ({
      type: 'Feature',
      id,
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: { fid: id, name, kind: KINDS[kind], rock, aspect, src: SOURCES[src] },
    }));
  } catch {
    return null;
  }
}

const detailCache = new Map();
/** Details for one crag: { tags?, ob?, rockSrc }. */
export async function loadDetails(f) {
  const [lon, lat] = f.geometry.coordinates;
  const cell = `${Math.floor(lat)}_${Math.floor(lon)}`;
  if (!detailCache.has(cell)) {
    detailCache.set(cell, fetch(new URL(`details/${cell}.json`, DATA)).then((r) => r.json()).catch(() => ({})));
  }
  return (await detailCache.get(cell))[f.id] ?? {};
}
