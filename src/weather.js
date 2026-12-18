// Hourly weather from Open-Meteo (free for non-commercial use, no API key,
// CC BY 4.0). In North America its default "best match" uses NOAA's own
// high-resolution models (RRFS/HRRR, ~3 km), elsewhere the best regional
// national model. Past hours are archived forecasts, not measurements; in the
// US we add real rain-gauge data from the NWS (see observed.js).
import { fetchObserved, mergeObserved } from './observed.js';

// Nearby crags share weather: coordinates are snapped to a 0.1° grid so one
// request serves every crag in that ~10 km cell.

const API = 'https://api.open-meteo.com/v1/forecast';
const GRID = 0.1;
const BATCH = 50;
const TTL_MS = 30 * 60 * 1000;
const VARS = 'temperature_2m,relative_humidity_2m,dew_point_2m,precipitation,wind_speed_10m';

const cache = new Map(); // gridKey -> { at, data }
const observedCache = new Map(); // gridKey -> { at, obs|null }
const observedInflight = new Map();

export function gridKey(lon, lat) {
  const g = (v) => (Math.round(v / GRID) * GRID).toFixed(1);
  return `${g(lat)},${g(lon)}`;
}

function getModel(key) {
  const hit = cache.get(key);
  return hit && Date.now() - hit.at < TTL_MS ? hit.data : null;
}

/**
 * Weather for a grid cell, with gauge rain merged in when we have it.
 * Adds `source` describing where past rain came from.
 */
// The merged result is memoized per cell: it's read for every crag on every
// map render, so rebuilding it each time made panning slow and memory-hungry.
const merged = new Map(); // key -> { model, obs, value }
export function getCached(key) {
  const model = getModel(key);
  if (!model) return null;
  const o = observedCache.get(key);
  const memo = merged.get(key);
  if (memo && memo.model === model && memo.obs === o) return memo.value;
  let value;
  if (!o?.obs) {
    value = { ...model, source: { kind: 'model', checked: !!o } };
  } else {
    const { hourly, summary } = mergeObserved(model.hourly, o.obs);
    value = { ...model, hourly, source: { kind: 'gauge', station: o.obs.station, ...summary } };
  }
  merged.set(key, { model, obs: o, value });
  return value;
}

/** Grid cells that currently have weather (for scoring only what we can). */
export function cachedKeys() {
  return [...cache.keys()].filter((k) => getModel(k));
}

/** Fetch observed rain for a cell (US only). Safe to call repeatedly. */
export async function ensureObserved(key) {
  const hit = observedCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return;
  if (observedInflight.has(key)) return observedInflight.get(key);
  const [lat, lon] = key.split(',').map(Number);
  const p = fetchObserved(lat, lon)
    .catch(() => null)
    .then((obs) => observedCache.set(key, { at: Date.now(), obs }))
    .finally(() => observedInflight.delete(key));
  observedInflight.set(key, p);
  return p;
}

/** Ensure weather is cached for every grid key; fetches only the missing ones. */
export async function ensureWeather(keys) {
  const missing = [...new Set(keys)].filter((k) => !getModel(k));
  for (let i = 0; i < missing.length; i += BATCH) {
    const chunk = missing.slice(i, i + BATCH);
    const lats = chunk.map((k) => k.split(',')[0]).join(',');
    const lons = chunk.map((k) => k.split(',')[1]).join(',');
    const url = `${API}?latitude=${lats}&longitude=${lons}&hourly=${VARS}` +
      `&past_days=10&forecast_days=10&timezone=auto&timeformat=unixtime&wind_speed_unit=kmh`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
    let json = await res.json();
    if (!Array.isArray(json)) json = [json]; // single location returns an object
    json.forEach((loc, idx) => cache.set(chunk[idx], { at: Date.now(), data: loc }));
  }
}
