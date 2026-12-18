import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bucketObservations, mergeObserved } from '../src/observed.js';

const obs = (iso, mm) => ({ properties: { timestamp: iso, precipitationLastHour: { value: mm } } });

test('bucketObservations puts each METAR in the following full hour', () => {
  const b = bucketObservations([
    obs('2026-12-17T05:53:00+00:00', 2.5),
    obs('2026-12-17T05:30:00+00:00', null),
    obs('2026-12-17T04:53:00+00:00', 0),
  ]);
  assert.equal(b.rain.get(Date.UTC(2026, 11, 17, 6) / 1000), 2.5);
  assert.equal(b.reports, 2);
  assert.equal(b.coverageStart, Date.parse('2026-12-17T04:53:00Z') / 1000);
});

test('mergeObserved takes the wetter of model and gauge, only inside coverage', () => {
  const t0 = Date.UTC(2026, 11, 17, 0) / 1000;
  const time = [0, 1, 2, 3].map((k) => t0 + k * 3600);
  const hourly = { time, precipitation: [5, 0, 1, 0] };
  const observed = { coverageStart: t0 + 3600, coverageEnd: t0 + 2 * 3600,
    rain: new Map([[t0 + 3600, 4], [t0 + 2 * 3600, 0]]) };
  const { hourly: m, summary } = mergeObserved(hourly, observed);
  assert.deepEqual(m.precipitation, [5, 4, 1, 0]); // hour 0 outside coverage keeps model
  assert.equal(summary.gaugePast, 4);
  assert.deepEqual(hourly.precipitation, [5, 0, 1, 0]); // input untouched
});
