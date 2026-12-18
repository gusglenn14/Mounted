import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreHour, normalizeRock, residualWetness, nowIndex, dailySummary, labelFor } from '../src/score.js';

// Build N hours of identical weather, then let tests tweak single hours.
function hours(n, { T = 12, rh = 45, dew = 0, wind = 10, rain = 0 } = {}) {
  const fill = (v) => Array.from({ length: n }, () => v);
  return {
    temperature_2m: fill(T), relative_humidity_2m: fill(rh), dew_point_2m: fill(dew),
    wind_speed_10m: fill(wind), precipitation: fill(rain),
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
  h.precipitation[55] = 10; // soaking rain 24 h before hour 79
  const granite = scoreHour(h, 79, 'granite');
  const sandstone = scoreHour(h, 79, 'sandstone');
  assert.ok(granite.score > 95, `granite should be ~dry, got ${granite.score}`);
  assert.ok(sandstone.score < granite.score - 30, `sandstone ${sandstone.score} vs granite ${granite.score}`);
  assert.equal(sandstone.sandstoneWet, true);
  assert.equal(granite.sandstoneWet, false);
});

test('sandstone warning clears after several dry days', () => {
  const h = hours(80);
  h.precipitation[5] = 10; // 74 h ago, outside meaningful window
  assert.equal(scoreHour(h, 79, 'sandstone').sandstoneWet, false);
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
