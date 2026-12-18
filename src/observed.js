// Observed rainfall from real rain gauges (US only), via the National Weather
// Service API (api.weather.gov, free, no key). Open-Meteo's "past" hours are
// archived model forecasts, not measurements, so for the drying rules we
// prefer what a nearby station actually recorded.
//
// Most NWS stations are airport ASOS/AWOS sites. They report rain in the hourly
// METAR (precipitationLastHour). Rain is patchy, so a station 15 km away can
// miss a storm that hit the crag. That's why we merge conservatively:
// rain for an hour = max(model, gauge).

const NWS = 'https://api.weather.gov';
const MAX_STATION_KM = 25;
const LOOKBACK_DAYS = 7;

export function distKm([lon1, lat1], [lon2, lat2]) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/geo+json' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`NWS ${res.status}`);
  return res.json();
}

/**
 * Hourly rain buckets from NWS observations. Each METAR's precipitationLastHour
 * covers the hour ending at its timestamp, so it goes in the bucket labelled
 * with the next full hour (matching Open-Meteo, whose value at time T is the
 * rain in the hour before T).
 * @returns {{ coverageStart:number, coverageEnd:number, rain: Map<number, number>, reports:number }}
 */
export function bucketObservations(features) {
  const rain = new Map();
  let start = Infinity, end = -Infinity, reports = 0;
  for (const f of features) {
    const t = Date.parse(f.properties.timestamp) / 1000;
    if (!Number.isFinite(t)) continue;
    start = Math.min(start, t);
    end = Math.max(end, t);
    const v = f.properties.precipitationLastHour?.value;
    if (v == null) continue;
    reports++;
    const bucket = Math.ceil(t / 3600) * 3600;
    rain.set(bucket, Math.max(rain.get(bucket) ?? 0, v));
  }
  return { coverageStart: start, coverageEnd: end, rain, reports };
}

/**
 * Find the nearest NWS station to a point and fetch its recent observations.
 * Returns null outside the US or when no station is close enough.
 */
export async function fetchObserved(lat, lon) {
  let point;
  try {
    point = await getJson(`${NWS}/points/${lat.toFixed(4)},${lon.toFixed(4)}`);
  } catch {
    return null; // outside NWS coverage (non-US) or service hiccup
  }
  const stations = await getJson(point.properties.observationStations);
  const nearest = stations.features
    .map((f) => ({ id: f.properties.stationIdentifier, name: f.properties.name,
      km: distKm(f.geometry.coordinates, [lon, lat]) }))
    .sort((a, b) => a.km - b.km)[0];
  if (!nearest || nearest.km > MAX_STATION_KM) return null;

  const start = new Date(Date.now() - LOOKBACK_DAYS * 864e5).toISOString().slice(0, 19) + 'Z';
  const obs = await getJson(`${NWS}/stations/${nearest.id}/observations?start=${start}&limit=500`);
  return { station: nearest, ...bucketObservations(obs.features) };
}

/**
 * Merge gauge rain into Open-Meteo hourly data. Hours inside the station's
 * coverage take max(model, gauge); hours outside keep the model value.
 * Returns a new hourly object plus a summary of what changed.
 */
export function mergeObserved(hourly, observed) {
  const precipitation = hourly.precipitation.slice();
  let modelPast = 0, gaugePast = 0, hoursCovered = 0;
  for (let k = 0; k < hourly.time.length; k++) {
    const t = hourly.time[k];
    if (t < observed.coverageStart || t > observed.coverageEnd + 3600) continue;
    hoursCovered++;
    const g = observed.rain.get(t) ?? 0;
    modelPast += precipitation[k] ?? 0;
    gaugePast += g;
    precipitation[k] = Math.max(precipitation[k] ?? 0, g);
  }
  return { hourly: { ...hourly, precipitation }, summary: { hoursCovered, modelPast, gaugePast } };
}
