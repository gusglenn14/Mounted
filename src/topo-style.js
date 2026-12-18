// Mounted's topographic base map: a modern take on the USGS quad look.
// Paper tones, muted woodland green, blue water, red roads and dashed trails,
// soft hillshade, and brown contour lines drawn in the browser from free
// terrain tiles. Everything here is free and needs no API key:
//   - vector tiles + fonts: OpenFreeMap (OpenMapTiles schema)
//   - elevation: AWS Terrain Tiles (Terrarium encoding, Mapzen/Tilezen)
//   - contours: generated client-side by maplibre-contour

export const PALETTE = {
  paper: '#f6f2e8',
  ink: '#2f2b24',
  wood: '#dde6cc',
  scrub: '#e8ead6',
  water: '#cfe2e8',
  waterLine: '#5d97b5',
  contour: '#a9825c',
  contourIndex: '#8c6440',
  road: '#c4513f',
  trail: '#b0473a',
  park: '#c25a48',
  building: '#d9d1c1',
  label: '#3b372f',
};

export const DEM_TILES = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png';

// Contour intervals in feet, per zoom: [minor, index]. Index lines are bold and labelled.
export const CONTOUR_THRESHOLDS = {
  9: [200, 1000],
  10: [100, 500],
  11: [50, 250],
  12: [20, 100],
  13: [20, 100],
  14: [10, 50],
  15: [10, 50],
};

/**
 * @param {object} opts
 * @param {string} opts.contourTiles  tile URL from demSource.contourProtocolUrl()
 * @param {string} opts.demTiles      tile URL from demSource.sharedDemProtocolUrl
 */
export function topoStyle({ contourTiles, demTiles }) {
  const P = PALETTE;
  const font = (w = 'Regular') => [`Noto Sans ${w}`];
  return {
    version: 8,
    name: 'Mounted Topo',
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
      dem: { type: 'raster-dem', encoding: 'terrarium', tiles: [demTiles], tileSize: 256, maxzoom: 13,
        attribution: 'Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen/Tilezen terrain</a>' },
      contours: { type: 'vector', tiles: [contourTiles], minzoom: 9, maxzoom: 15 },
    },
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-color': P.paper } },
      { id: 'wood', type: 'fill', source: 'omt', 'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['wood', 'forest']]],
        paint: { 'fill-color': P.wood, 'fill-opacity': 0.85 } },
      { id: 'scrub', type: 'fill', source: 'omt', 'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['grass', 'scrub', 'wetland']]],
        paint: { 'fill-color': P.scrub, 'fill-opacity': 0.6 } },
      { id: 'hillshade', type: 'hillshade', source: 'dem',
        paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#5a4632',
          'hillshade-highlight-color': '#fffdf6', 'hillshade-accent-color': '#5a4632' } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water',
        paint: { 'fill-color': P.water, 'fill-outline-color': P.waterLine } },
      { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway',
        paint: { 'line-color': P.waterLine, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.3, 14, 1.2] } },

      // Contours: thin minor lines, bolder index lines, labels on index lines.
      { id: 'contour-minor', type: 'line', source: 'contours', 'source-layer': 'contours',
        filter: ['==', ['get', 'level'], 0],
        paint: { 'line-color': P.contour, 'line-opacity': 0.7,
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.35, 15, 0.9] } },
      { id: 'contour-index', type: 'line', source: 'contours', 'source-layer': 'contours',
        filter: ['>', ['get', 'level'], 0],
        paint: { 'line-color': P.contourIndex, 'line-opacity': 0.9,
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 15, 1.8] } },

      { id: 'park-boundary', type: 'line', source: 'omt', 'source-layer': 'park', minzoom: 9,
        paint: { 'line-color': P.park, 'line-opacity': 0.55, 'line-width': 1.4, 'line-dasharray': [6, 3] } },
      { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 13,
        paint: { 'fill-color': P.building, 'fill-outline-color': '#bfb4a0' } },

      { id: 'trail', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['path', 'track']]], minzoom: 11,
        paint: { 'line-color': P.trail, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 16, 1.6],
          'line-dasharray': [3, 2] } },
      { id: 'road-tertiary', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['==', ['get', 'class'], 'tertiary'], minzoom: 10,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': P.road, 'line-opacity': 0.5,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.4, 16, 1.8] } },
      { id: 'road-minor', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service']]], minzoom: 13,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': P.road, 'line-opacity': 0.4,
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.3, 16, 1.4] } },
      { id: 'road-major', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': P.road, 'line-opacity': 0.85,
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 10, 1.1, 16, 3.2] } },
      { id: 'boundary', type: 'line', source: 'omt', 'source-layer': 'boundary',
        filter: ['<=', ['get', 'admin_level'], 4],
        paint: { 'line-color': '#8d8577', 'line-width': 0.8, 'line-dasharray': [4, 2, 1, 2] } },

      { id: 'contour-label', type: 'symbol', source: 'contours', 'source-layer': 'contours',
        filter: ['>', ['get', 'level'], 0], minzoom: 11,
        layout: { 'symbol-placement': 'line', 'text-size': 10, 'text-font': font(),
          'text-field': ['number-format', ['get', 'ele'], {}], 'symbol-spacing': 350 },
        paint: { 'text-color': P.contourIndex, 'text-halo-color': P.paper, 'text-halo-width': 1.6 } },
      { id: 'waterway-label', type: 'symbol', source: 'omt', 'source-layer': 'waterway', minzoom: 12,
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-size': 11, 'text-font': font('Italic') },
        paint: { 'text-color': P.waterLine, 'text-halo-color': P.paper, 'text-halo-width': 1.2 } },
      { id: 'water-label', type: 'symbol', source: 'omt', 'source-layer': 'water_name',
        layout: { 'text-field': ['get', 'name'], 'text-size': 12, 'text-font': font('Italic') },
        paint: { 'text-color': P.waterLine, 'text-halo-color': P.paper, 'text-halo-width': 1.2 } },
      { id: 'road-label', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 12,
        layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'ref'], ['get', 'name']],
          'text-size': 10, 'text-font': font() },
        paint: { 'text-color': P.road, 'text-halo-color': P.paper, 'text-halo-width': 1.4 } },
      { id: 'peak', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 10,
        layout: { 'text-field': ['format', '▲ ', {}, ['coalesce', ['get', 'name'], ''], {},
            '\n', {}, ['case', ['has', 'ele_ft'], ['concat', ['to-string', ['get', 'ele_ft']], ' ft'], ''], { 'font-scale': 0.85 }],
          'text-size': 11, 'text-font': font(), 'text-anchor': 'top', 'text-offset': [0, -0.5] },
        paint: { 'text-color': P.ink, 'text-halo-color': P.paper, 'text-halo-width': 1.4 } },
      { id: 'place', type: 'symbol', source: 'omt', 'source-layer': 'place',
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet']]],
        layout: { 'text-field': ['get', 'name'], 'text-font': font('Bold'), 'text-transform': 'uppercase',
          'text-letter-spacing': 0.08,
          'text-size': ['match', ['get', 'class'], 'city', 14, 'town', 12, 10] },
        paint: { 'text-color': P.label, 'text-halo-color': P.paper, 'text-halo-width': 1.6 } },
    ],
  };
}
