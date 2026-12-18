import { test } from 'node:test';
import assert from 'node:assert/strict';
import { elementToFeature, cellsForBounds } from '../src/osm.js';

test('keeps crags and areas, uses way/relation centers', () => {
  const f = elementToFeature({ type: 'relation', id: 20342303, center: { lat: 32.82, lon: -98.027 },
    tags: { sport: 'climbing', climbing: 'area', name: 'Penitentiary Hollow' } });
  assert.equal(f.id, 'relation/20342303');
  assert.deepEqual(f.geometry.coordinates, [-98.027, 32.82]);
  assert.equal(f.properties.kind, 'area');
});

test('drops routes, bolts, gyms and elements without coordinates', () => {
  const base = { type: 'node', id: 1, lat: 1, lon: 1 };
  assert.equal(elementToFeature({ ...base, tags: { sport: 'climbing', climbing: 'route' } }), null);
  assert.equal(elementToFeature({ ...base, tags: { sport: 'climbing', climbing: 'bolt', natural: 'bare_rock' } }), null);
  assert.equal(elementToFeature({ ...base, tags: { sport: 'climbing', leisure: 'sports_centre' } }), null);
  assert.equal(elementToFeature({ type: 'way', id: 2, tags: { sport: 'climbing' } }), null);
  assert.ok(elementToFeature({ ...base, tags: { sport: 'climbing', natural: 'cliff' } }));
});

test('cellsForBounds covers the bounds with 1° cells', () => {
  assert.deepEqual(cellsForBounds(32.7, -98.2, 32.9, -97.9), [[32, -99], [32, -98]]);
});
