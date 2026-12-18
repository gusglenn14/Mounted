import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreHour, normalizeRock, normalizeAspect, residualWetness, nowIndex, dailySummary, labelFor, lastRainEvent, sandstoneWindow } from '../src/score.js';

// Build N hours of identical weather, then let tests tweak single hours.
function hours(n, { T = 12, rh = 45, dew = 0, wind = 10, rain = 0 } = {}) {
  const fill = (v) => Array.from({ length: n }, () => v);
  return {
    temperature_2m: fill(T), relative_humidity_2m: fill(rh), dew_point_2m: fill(dew),
    wind_speed_10m: fill(wind), precipitation: fill(rain),
    // July 2026, so the winter rule stays off unless a test asks for it
    time: Array.from({ length: n }, (_, k) => 1782864000 + k * 3600),
  };
}

test('perfect conditions score 100', () => {
  const h = hours(80);
  const s = scoreHour(h, 79, 'granite');
  assert.equal(s.score, 100);
  assert.equal(s.label, 'Great');
  assert.deepEqual(s.factors, []);
});

test('raining now scores 0', () => {
  const h = hours(80);
  h.precipitation[79] = 2;
  assert.equal(scoreHour(h, 79, 'granite').score, 0);
});

test('sandstone stays wet far longer than granite after the same rain', () => {
  const h = hours(80);
  h.precipitation[55] = 10; // 24 h before hour 79
  const granite = scoreHour(h, 79, 'granite');
  const sandstone = scoreHour(h, 79, 'sandstone');
  assert.ok(granite.score > 95, `granite should be ~dry, got ${granite.score}`);
  assert.ok(sandstone.score <= 10, `sandstone should be unclimbable, got ${sandstone.score}`);
  assert.equal(sandstone.sandstoneWet, true);
  assert.equal(granite.sandstoneWet, false);
});

test('lastRainEvent groups nearby rain hours and skips trace events', () => {
  const p = Array(100).fill(0);
  p[50] = 3; p[52] = 4; // one event (gap < 6 h)
  p[90] = 0.4;          // trace event, ignored
  const ev = lastRainEvent(p, 99);
  assert.equal(ev.startIdx, 50);
  assert.equal(ev.endIdx, 52);
  assert.equal(ev.total, 7);
  assert.equal(ev.hoursSince, 47);
  assert.equal(lastRainEvent(Array(50).fill(0), 49), null);
});

test('sandstone: standard window uses 72 h when wall direction is unknown, 48 h when known', () => {
  const h = hours(200, { T: 15, rh: 50 });
  h.precipitation[100] = 8;
  const unknown = scoreHour(h, 160, { rock: 'sandstone' }); // 60 h later
  assert.equal(unknown.sandstone.window.hours, 72);
  assert.equal(unknown.sandstoneWet, true);
  assert.ok(unknown.sandstone.window.notes.length > 0);
  const east = scoreHour(h, 160, { rock: 'sandstone', aspect: 'other' });
  assert.equal(east.sandstone.window.hours, 48);
  assert.equal(east.sandstoneWet, false);
});

test('sandstone: fast 24–36 h window needs brief rain, warm, dry air, wind and a south face', () => {
  const h = hours(100, { T: 26, rh: 40, dew: 10, wind: 15 });
  h.precipitation[50] = 3;
  const south = scoreHour(h, 90, { rock: 'sandstone', aspect: 'south' }); // 40 h later
  assert.equal(south.sandstone.window.key, 'fast');
  assert.equal(south.sandstoneWet, false);
  const unknown = scoreHour(h, 90, { rock: 'sandstone' });
  assert.equal(unknown.sandstone.window.key, 'standard');
  assert.equal(unknown.sandstoneWet, true);
});

test('sandstone: cool, humid or prolonged rain pushes to several days or a week', () => {
  const cool = hours(250, { T: 7, rh: 70, dew: 0 });
  cool.precipitation[100] = 8;
  const one = sandstoneWindow(cool, lastRainEvent(cool.precipitation, 200), 200, {});
  assert.equal(one.key, 'slow');
  assert.equal(one.hours, 120);

  const bad = hours(250, { T: 7, rh: 85, dew: 4 });
  for (let k = 80; k < 96; k++) bad.precipitation[k] = 2; // 32 mm over 16 h
  const s = scoreHour(bad, 230, { rock: 'sandstone' }); // ~5.5 days later
  assert.equal(s.sandstone.window.key, 'verySlow');
  assert.equal(s.sandstone.window.hours, 168);
  assert.equal(s.sandstoneWet, true);
  assert.ok(s.sandstone.window.reasons.length >= 2);
});

test('sandstone: winter counts as a slow-drying factor in the northern hemisphere', () => {
  const h = hours(150, { T: 12, rh: 50, dew: 0 });
  h.time = h.time.map((t, k) => Date.UTC(2026, 11, 10) / 1000 + k * 3600); // December
  h.precipitation[20] = 5;
  const w = sandstoneWindow(h, lastRainEvent(h.precipitation, 120), 120, { lat: 32.8 });
  assert.ok(w.reasons.some((r) => r.startsWith('winter')));
  const south = sandstoneWindow(h, lastRainEvent(h.precipitation, 120), 120, { lat: -33 });
  assert.equal(south.reasons.length, 0);
});

test('sandstone: a light shower drops one level', () => {
  const h = hours(200, { T: 5, rh: 50, dew: -5 });
  h.time = h.time.map((t, k) => Date.UTC(2026, 11, 10) / 1000 + k * 3600); // December
  h.temperature_2m[110] = -1; // a freezing night after the rain
  h.precipitation[100] = 1.2;
  const w = sandstoneWindow(h, lastRainEvent(h.precipitation, 190), 190, { lat: 32.8 });
  assert.equal(w.reasons.length, 2); // winter/cool + freezing
  assert.equal(w.key, 'slow'); // not a full week for 1.2 mm
});

test('sandstone warning clears after the window passes', () => {
  const h = hours(250);
  h.precipitation[5] = 10;
  assert.equal(scoreHour(h, 240, 'sandstone').sandstoneWet, false);
});

test('normalizeAspect handles compass, degrees and lists', () => {
  assert.equal(normalizeAspect('S'), 'south');
  assert.equal(normalizeAspect('SW'), 'south');
  assert.equal(normalizeAspect('200'), 'south');
  assert.equal(normalizeAspect('N'), 'north');
  assert.equal(normalizeAspect('E'), 'other');
  assert.equal(normalizeAspect('S;N'), 'north'); // slowest wins
  assert.equal(normalizeAspect(undefined), null);
  assert.equal(normalizeAspect('banana'), null);
});

test('heat, humidity and condensation reduce the score', () => {
  const hot = hours(10, { T: 35, rh: 30, dew: 10 });
  assert.ok(scoreHour(hot, 9, null).score <= 60);
  const muggy = hours(10, { T: 15, rh: 95, dew: 14 });
  const s = scoreHour(muggy, 9, null);
  assert.ok(s.factors.some((f) => f.name === 'Condensation'));
  assert.ok(s.factors.some((f) => f.name === 'Humid'));
});

test('normalizeRock picks fragile rock from a list and lowercases', () => {
  assert.equal(normalizeRock('Limestone;Sandstone'), 'sandstone');
  assert.equal(normalizeRock('Granite'), 'granite');
  assert.equal(normalizeRock(''), null);
  assert.equal(normalizeRock(undefined), null);
});

test('residual wetness decays with time', () => {
  const p = Array(80).fill(0);
  p[70] = 5;
  assert.ok(residualWetness(p, 72, 'granite') > residualWetness(p, 79, 'granite'));
});

test('nowIndex finds the current hour', () => {
  assert.equal(nowIndex([0, 3600, 7200], 4000), 1);
  assert.equal(nowIndex([0, 3600, 7200], 99999), 2);
});

test('dailySummary groups by local day and only daytime hours', () => {
  const n = 72;
  const h = hours(n);
  const times = Array.from({ length: n }, (_, k) => k * 3600); // starts 1970-01-01T00:00Z
  const days = dailySummary(h, times, 0, 'granite', 0);
  assert.equal(days.length, 3);
  assert.equal(days[0].best, 100);
  assert.equal(days[0].bestHour, 8);
});

test('labels', () => {
  assert.equal(labelFor(85), 'Great');
  assert.equal(labelFor(65), 'Good');
  assert.equal(labelFor(45), 'Fair');
  assert.equal(labelFor(25), 'Poor');
  assert.equal(labelFor(5), 'Bad');
});
