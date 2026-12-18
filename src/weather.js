// Hourly weather from Open-Meteo (free, no API key, CC BY 4.0).
// Nearby crags share weather: coordinates are snapped to a 0.1° grid so one
// request serves every crag in that ~10 km cell.

const API = 'https://api.open-meteo.com/v1/forecast';
const GRID = 0.1;
const BATCH = 50;
const TTL_MS = 30 * 60 * 1000;
const VARS = 'temperature_2m,relative_humidity_2m,dew_point_2m,precipitation,wind_speed_10m';

const cache = new Map(); // gridKey -> { at, data }

export function gridKey(lon, lat) {
  const g = (v) => (Math.round(v / GRID) * GRID).toFixed(1);
  return `${g(lat)},${g(lon)}`;
}

export function getCached(key) {
  const hit = cache.get(key);
  return hit && Date.now() - hit.at < TTL_MS ? hit.data : null;
}

/** Ensure weather is cached for every grid key; fetches only the missing ones. */
export async function ensureWeather(keys) {
  const missing = [...new Set(keys)].filter((k) => !getCached(k));
  for (let i = 0; i < missing.length; i += BATCH) {
    const chunk = missing.slice(i, i + BATCH);
    const lats = chunk.map((k) => k.split(',')[0]).join(',');
    const lons = chunk.map((k) => k.split(',')[1]).join(',');
    const url = `${API}?latitude=${lats}&longitude=${lons}&hourly=${VARS}` +
      `&past_days=3&forecast_days=10&timezone=auto&timeformat=unixtime&wind_speed_unit=kmh`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
    let json = await res.json();
    if (!Array.isArray(json)) json = [json]; // single location returns an object
    json.forEach((loc, idx) => cache.set(chunk[idx], { at: Date.now(), data: loc }));
  }
}
