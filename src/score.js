// Climbability score: a transparent, heuristic 0–100 rating of how good
// conditions are at a crag for a given hour. Pure functions, no DOM, so it
// can be unit tested with `node --test`.
//
// This is a first guess, not science. Every penalty is listed in the result
// so users can see why a crag scored the way it did, and the constants below
// are meant to be tuned against real "it was dry / wet" reports.

// How many hours it takes rain to "decay" off the rock (e-folding time).
// Porous rock holds water much longer than granite.
const DRYING_HOURS = {
  sandstone: 24,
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
const FRAGILE_WHEN_WET = new Set(['sandstone']);

const RAINING_MM = 0.3; // mm in the current hour that counts as "raining now"
const LOOKBACK_HOURS = 72;
const SANDSTONE_WET_THRESHOLD = 0.5; // residual wetness (mm-equivalent)

export function normalizeRock(raw) {
  if (!raw) return null;
  const parts = String(raw).toLowerCase().split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  // If any listed rock is fragile when wet, treat the crag as that rock: safer.
  return parts.find((p) => FRAGILE_WHEN_WET.has(p)) ?? parts[0];
}

export function dryingHours(rock) {
  return DRYING_HOURS[rock] ?? DRYING_HOURS.default;
}

// Rain from the past few days, weighted so recent rain counts most.
export function residualWetness(precip, i, rock) {
  const tau = dryingHours(rock);
  let w = 0;
  for (let j = Math.max(0, i - LOOKBACK_HOURS); j < i; j++) {
    const mm = precip[j] ?? 0;
    if (mm > 0) w += mm * Math.exp(-(i - j) / tau);
  }
  return w;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * @param {object} h  hourly arrays from Open-Meteo: temperature_2m,
 *   relative_humidity_2m, dew_point_2m, precipitation, wind_speed_10m
 * @param {number} i  index of the hour to score
 * @param {string|null} rock  normalized rock type
 */
export function scoreHour(h, i, rock) {
  const T = h.temperature_2m[i];
  const rh = h.relative_humidity_2m[i];
  const dew = h.dew_point_2m[i];
  const wind = h.wind_speed_10m[i];
  const rainNow = h.precipitation[i] ?? 0;
  const wet = residualWetness(h.precipitation, i, rock);

  const factors = [];
  const add = (name, penalty, detail) => {
    if (penalty > 0.5) factors.push({ name, penalty: Math.round(penalty), detail });
  };

  if (rainNow >= RAINING_MM) {
    add('Raining', 100, `${rainNow.toFixed(1)} mm this hour`);
  }
  add('Recent rain', Math.min(60, wet * 15), `rock still drying (${rock ?? 'unknown rock'})`);

  if (T > 18) add('Too warm', Math.min(40, (T - 18) * 2.5), `${Math.round(T)}°C, poor friction`);
  if (T < 4) add('Too cold', Math.min(40, (4 - T) * 3), `${Math.round(T)}°C`);
  if (rh > 60) add('Humid', Math.min(25, (rh - 60) * 0.8), `${Math.round(rh)}% humidity`);
  if (T - dew < 2) add('Condensation', 15, 'near dew point, rock may sweat');
  if (wind > 35) add('Windy', Math.min(20, wind - 35), `${Math.round(wind)} km/h`);

  const total = factors.reduce((s, f) => s + f.penalty, 0);
  const score = Math.round(clamp(100 - total, 0, 100));
  const sandstoneWet = FRAGILE_WHEN_WET.has(rock) && (wet >= SANDSTONE_WET_THRESHOLD || rainNow >= RAINING_MM);

  return { score, label: labelFor(score), factors, sandstoneWet, wetness: wet };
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
export function dailySummary(h, times, utcOffsetSec, rock, fromIndex) {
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
      const s = scoreHour(h, k, rock);
      if (d.best === null || s.score > d.best) {
        d.best = s.score;
        d.bestHour = hour;
      }
      if (s.sandstoneWet) d.sandstoneWet = true;
    }
  }
  return [...days.values()].filter((d) => d.best !== null);
}
