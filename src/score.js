// Climbability score: a transparent, heuristic 0–100 rating of how good
// conditions are at a crag for a given hour. Pure functions, no DOM, so it
// can be unit tested with `node --test`.
//
// This is a first guess, not science. Every penalty is listed in the result
// so users can see why a crag scored the way it did.

// ---------------------------------------------------------------------------
// Non-sandstone rock: rain "decays" off the rock exponentially. Values are
// the e-folding time in hours (how long until ~63% of the wetness is gone).
const DRYING_HOURS = {
  gritstone: 14,
  conglomerate: 14,
  limestone: 8,
  dolomite: 8,
  granite: 5,
  monzonite: 5,
  'quartz monzonite': 5,
  quartz_monzonite: 5,
  monzogranite: 5,
  gneiss: 6,
  quartzite: 6,
  basalt: 7,
  rhyolite: 7,
  default: 10,
};

// Rock that is physically damaged by climbing it wet (holds snap, grooves wear).
// These use the stricter drying-window rules below instead of the decay model.
const FRAGILE_WHEN_WET = new Set(['sandstone']);

const RAINING_MM = 0.3; // mm in the current hour that counts as "raining now"
const LOOKBACK_HOURS = 240; // 10 days: long enough for the week+ window

// ---------------------------------------------------------------------------
// Sandstone drying windows (community rule of thumb):
//   24–36 h  brief rain / summer storm on warm, south-facing, windy, sunny rock
//   48–72 h  standard baseline after moderate rain
//   days–week+  cool, humid, shaded or winter conditions, prolonged rain,
//               snowmelt or freeze cycles (seepage lines stay wet even longer)
// When we don't know something (usually wall direction), we use the longer end.
const EVENT_GAP_HOURS = 6; // rain hours closer than this belong to one event
const EVENT_MIN_MM = 1; // ignore trace events smaller than this
const RAIN_HOUR_MM = 0.1;

export const SANDSTONE_WINDOWS = {
  fast: { hours: 36, label: '24–36 h (brief rain, warm sunny south-facing rock)' },
  standard: { hours: 72, label: '48–72 h (standard)' },
  standardKnownAspect: { hours: 48, label: '48–72 h (standard, sunny aspect)' },
  slow: { hours: 120, label: 'several days (cool, humid, shaded or winter)' },
  verySlow: { hours: 168, label: 'a week or more (several slow-drying factors)' },
};

export function normalizeRock(raw) {
  if (!raw) return null;
  const parts = String(raw).toLowerCase().split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  // If any listed rock is fragile when wet, treat the crag as that rock: safer.
  return parts.find((p) => FRAGILE_WHEN_WET.has(p)) ?? parts[0];
}

const COMPASS = { n: 0, nne: 22.5, ne: 45, ene: 67.5, e: 90, ese: 112.5, se: 135, sse: 157.5,
  s: 180, ssw: 202.5, sw: 225, wsw: 247.5, w: 270, wnw: 292.5, nw: 315, nnw: 337.5,
  north: 0, east: 90, south: 180, west: 270 };

/**
 * Which way the wall faces, from OSM tags like climbing:orientation=S,
 * direction=SW or direction=200. Returns 'south', 'north', 'other' or null
 * (unknown). With several values, the slowest-drying one wins.
 */
export function normalizeAspect(raw) {
  if (raw == null || raw === '') return null;
  const kinds = String(raw).toLowerCase().split(/[;,/ ]+/).filter(Boolean).map((v) => {
    const deg = /^\d+(\.\d+)?$/.test(v) ? Number(v) % 360 : COMPASS[v];
    if (deg == null) return null;
    if (deg >= 135 && deg <= 225) return 'south';
    if (deg >= 315 || deg <= 45) return 'north';
    return 'other';
  }).filter(Boolean);
  if (!kinds.length) return null;
  for (const k of ['north', 'other', 'south']) if (kinds.includes(k)) return k;
  return null;
}

export function dryingHours(rock) {
  return DRYING_HOURS[rock] ?? DRYING_HOURS.default;
}

// Rain from the past few days, weighted so recent rain counts most.
export function residualWetness(precip, i, rock) {
  const tau = dryingHours(rock);
  let w = 0;
  for (let j = Math.max(0, i - 72); j < i; j++) {
    const mm = precip[j] ?? 0;
    if (mm > 0) w += mm * Math.exp(-(i - j) / tau);
  }
  return w;
}

/**
 * Most recent rain event (≥ EVENT_MIN_MM) that ended before hour i.
 * Returns { startIdx, endIdx, total, durationH, hoursSince } or null.
 */
export function lastRainEvent(precip, i) {
  const from = Math.max(0, i - LOOKBACK_HOURS);
  let j = i - 1;
  while (j >= from) {
    // find the end of the next event going backwards
    while (j >= from && (precip[j] ?? 0) < RAIN_HOUR_MM) j--;
    if (j < from) return null;
    const endIdx = j;
    let total = 0;
    let startIdx = j;
    let gap = 0;
    while (j >= from && gap < EVENT_GAP_HOURS) {
      const mm = precip[j] ?? 0;
      if (mm >= RAIN_HOUR_MM) {
        total += mm;
        startIdx = j;
        gap = 0;
      } else gap++;
      j--;
    }
    if (total >= EVENT_MIN_MM) {
      return { startIdx, endIdx, total, durationH: endIdx - startIdx + 1, hoursSince: i - endIdx };
    }
    // trace event: keep looking further back
  }
  return null;
}

const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;

/**
 * Decide which sandstone drying window applies after a rain event.
 * @param h hourly weather arrays (needs temperature_2m, relative_humidity_2m, wind_speed_10m, time)
 * @param ev result of lastRainEvent
 * @param i the hour being scored
 * @param site { aspect, lat }
 */
export function sandstoneWindow(h, ev, i, site = {}) {
  // Conditions while drying: from the end of the rain to now (at least 6 h of data).
  const a = ev.endIdx;
  const b = Math.max(i, Math.min(a + 6, h.temperature_2m.length - 1));
  const T = h.temperature_2m.slice(a, b + 1);
  const RH = h.relative_humidity_2m.slice(a, b + 1);
  const W = h.wind_speed_10m.slice(a, b + 1);
  const meanT = mean(T);
  const minT = Math.min(...T);
  const meanRH = mean(RH);
  const meanWind = mean(W);

  const aspect = site.aspect ?? null;
  const slow = [];
  const winter = isWinter(h.time?.[i], site.lat);
  if (meanT < 10 || (winter && meanT < 15)) slow.push(`${winter ? 'winter, ' : ''}cool (avg ${Math.round(meanT)}°C)`);
  if (meanRH > 75) slow.push(`humid (avg ${Math.round(meanRH)}%)`);
  if (minT <= 0) slow.push('freezing temps (freeze/thaw)');
  if (ev.total >= 25 || ev.durationH >= 12) slow.push(`prolonged rain (${ev.total.toFixed(0)} mm over ${ev.durationH} h)`);
  if (aspect === 'north') slow.push('north-facing / shaded');

  const notes = [];
  if (aspect == null) notes.push("wall direction isn't mapped, so using the longer end of the window");

  // A brief, light shower soaks in far less than a real storm: drop one level.
  let severity = slow.length;
  const light = ev.total < 2.5 && ev.durationH <= 3;
  if (light && severity > 0) {
    severity--;
    notes.push(`light rain (${ev.total.toFixed(1)} mm), so one level shorter`);
  }

  let key;
  if (severity >= 2) key = 'verySlow';
  else if (severity === 1) key = 'slow';
  else if (aspect === 'south' && ev.total < 5 && ev.durationH <= 3 && meanT >= 20 && meanRH < 60 && meanWind >= 8) key = 'fast';
  else if (aspect === 'south' || aspect === 'other') key = 'standardKnownAspect';
  else key = 'standard';

  const w = SANDSTONE_WINDOWS[key];
  return { key, hours: w.hours, label: w.label, reasons: slow, notes, meanT, meanRH };
}

function isWinter(unixSec, lat) {
  if (unixSec == null) return false;
  const m = new Date(unixSec * 1000).getUTCMonth(); // 0 = Jan
  const north = lat == null || lat >= 0;
  return north ? (m === 11 || m <= 1) : (m >= 5 && m <= 7);
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * @param {object} h  hourly arrays from Open-Meteo: time (unix s), temperature_2m,
 *   relative_humidity_2m, dew_point_2m, precipitation, wind_speed_10m
 * @param {number} i  index of the hour to score
 * @param {object|string|null} site  { rock, aspect, lat } (a bare rock string also works)
 */
export function scoreHour(h, i, site) {
  if (typeof site === 'string' || site == null) site = { rock: site ?? null };
  const rock = site.rock ?? null;
  const T = h.temperature_2m[i];
  const rh = h.relative_humidity_2m[i];
  const dew = h.dew_point_2m[i];
  const wind = h.wind_speed_10m[i];
  const rainNow = h.precipitation[i] ?? 0;

  const factors = [];
  const add = (name, penalty, detail) => {
    if (penalty > 0.5) factors.push({ name, penalty: Math.round(penalty), detail });
  };

  if (rainNow >= RAINING_MM) add('Raining', 100, `${rainNow.toFixed(1)} mm this hour`);

  let sandstone = null;
  let sandstoneWet = false;
  let wet = 0;
  if (FRAGILE_WHEN_WET.has(rock)) {
    const ev = lastRainEvent(h.precipitation, i);
    if (ev) {
      const win = sandstoneWindow(h, ev, i, site);
      const dryAt = h.time ? h.time[ev.endIdx] + win.hours * 3600 : null;
      sandstone = { event: ev, window: win, dryAt, wet: ev.hoursSince < win.hours };
      if (sandstone.wet) {
        sandstoneWet = true;
        add('Sandstone drying', 90, `${ev.hoursSince} h since ${ev.total.toFixed(1)} mm of rain; needs ~${win.hours} h`);
      }
    }
    if (rainNow >= RAINING_MM) sandstoneWet = true;
  } else {
    wet = residualWetness(h.precipitation, i, rock);
    add('Recent rain', Math.min(60, wet * 15), `rock still drying (${rock ?? 'unknown rock'})`);
  }

  if (T > 18) add('Too warm', Math.min(40, (T - 18) * 2.5), `${Math.round(T)}°C, poor friction`);
  if (T < 4) add('Too cold', Math.min(40, (4 - T) * 3), `${Math.round(T)}°C`);
  if (rh > 60) add('Humid', Math.min(25, (rh - 60) * 0.8), `${Math.round(rh)}% humidity`);
  if (T - dew < 2) add('Condensation', 15, 'near dew point, rock may sweat');
  if (wind > 35) add('Windy', Math.min(20, wind - 35), `${Math.round(wind)} km/h`);

  const total = factors.reduce((s, f) => s + f.penalty, 0);
  const score = Math.round(clamp(100 - total, 0, 100));
  return { score, label: labelFor(score), factors, sandstoneWet, sandstone, wetness: wet };
}

export function labelFor(score) {
  if (score >= 80) return 'Great';
  if (score >= 60) return 'Good';
  if (score >= 40) return 'Fair';
  if (score >= 20) return 'Poor';
  return 'Bad';
}

/** Index of the hour containing `nowSec` (unix seconds) in `times` (unix seconds). */
export function nowIndex(times, nowSec) {
  let idx = 0;
  for (let k = 0; k < times.length; k++) {
    if (times[k] <= nowSec) idx = k;
    else break;
  }
  return idx;
}

/**
 * Per-day summary for the forecast: best daytime (08–18 local) score, plus
 * rain and temperature range. Days before `fromIndex`'s day are skipped.
 */
export function dailySummary(h, times, utcOffsetSec, site, fromIndex) {
  const days = new Map();
  for (let k = fromIndex; k < times.length; k++) {
    const local = new Date((times[k] + utcOffsetSec) * 1000);
    const key = local.toISOString().slice(0, 10);
    const hour = local.getUTCHours();
    let d = days.get(key);
    if (!d) {
      d = { date: key, best: null, bestHour: null, rain: 0, tMin: Infinity, tMax: -Infinity, sandstoneWet: false };
      days.set(key, d);
    }
    d.rain += h.precipitation[k] ?? 0;
    d.tMin = Math.min(d.tMin, h.temperature_2m[k]);
    d.tMax = Math.max(d.tMax, h.temperature_2m[k]);
    if (hour >= 8 && hour <= 18) {
      const s = scoreHour(h, k, site);
      if (d.best === null || s.score > d.best) {
        d.best = s.score;
        d.bestHour = hour;
      }
      if (s.sandstoneWet) d.sandstoneWet = true;
    }
  }
  return [...days.values()].filter((d) => d.best !== null);
}
