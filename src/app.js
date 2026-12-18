import * as maplibregl from '../vendor/maplibre/maplibre-gl.mjs';
import mlcontour from '../vendor/maplibre-contour/maplibre-contour.mjs';
import { topoStyle, DEM_TILES, CONTOUR_THRESHOLDS, PALETTE } from './topo-style.js';
import { loadCrags, allLoaded } from './osm.js';
import { loadUSCrags, loadDetails, datasetInfo } from './crags.js';
import { ensureWeather, ensureObserved, getCached, gridKey, cachedKeys } from './weather.js';
import { scoreHour, dailySummary, nowIndex, normalizeRock, normalizeAspect } from './score.js';

const MIN_LOAD_ZOOM = 8;
const MIN_MARKER_ZOOM = 6.5; // markers are hidden at whole-country zoom
const MAX_SCORED = 300;
const PRESETS = {
  'All of the US': { center: [-98.5, 39], zoom: 3.6 },
  'Mineral Wells, TX': { center: [-98.03, 32.82], zoom: 14 },
  'Joshua Tree, CA': { center: [-116.165, 34.01], zoom: 12 },
  'San Diego, CA': { center: [-117.05, 32.84], zoom: 10 },
};
const ROCKS = ['unknown', 'sandstone', 'granite', 'limestone', 'conglomerate', 'gneiss', 'basalt', 'quartzite'];
const ASPECTS = [['', 'unknown'], ['S', 'south (sunny)'], ['E', 'east / west'], ['N', 'north (shaded)']];

const $ = (sel) => document.querySelector(sel);
const statusEl = $('#status');
const panel = $('#panel');
let selected = null; // { feature } or { point:[lon,lat], rock }

// Contour lines are computed in the browser from free terrain tiles.
const demSource = new mlcontour.DemSource({ url: DEM_TILES, encoding: 'terrarium', maxzoom: 13, worker: true });
demSource.setupMaplibre(maplibregl);

const map = new maplibregl.Map({
  container: 'map',
  style: topoStyle({
    demTiles: demSource.sharedDemProtocolUrl,
    contourTiles: demSource.contourProtocolUrl({
      multiplier: 3.28084, // feet
      thresholds: CONTOUR_THRESHOLDS,
      contourLayer: 'contours',
      elevationKey: 'ele',
      levelKey: 'level',
      extent: 4096,
      buffer: 1,
    }),
  }),
  center: PRESETS['All of the US'].center,
  zoom: PRESETS['All of the US'].zoom,
  hash: true,
  attributionControl: { compact: true },
});
map.addControl(new maplibregl.NavigationControl(), 'top-right');
map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: false } }), 'top-right');

// ---------- UI wiring ----------
const presetSel = $('#preset');
for (const name of Object.keys(PRESETS)) presetSel.append(new Option(name, name));
presetSel.addEventListener('change', () => {
  const p = PRESETS[presetSel.value];
  if (p) map.flyTo({ ...p, essential: true });
  presetSel.value = '';
});
$('#panel-close').addEventListener('click', closePanel);

function setStatus(msg) {
  statusEl.textContent = msg ?? '';
  statusEl.hidden = !msg;
}

// ---------- map layers ----------
const scoreColor = [
  'case', ['<', ['coalesce', ['get', 'score'], -1], 0], '#b8a68a',
  ['interpolate', ['linear'], ['get', 'score'], 0, '#c0392b', 30, '#e67e22', 55, '#f1c40f', 80, '#27ae60'],
];
const clusterColor = [
  'case', ['<', ['get', 'maxScore'], 0], '#b8a68a',
  ['interpolate', ['linear'], ['get', 'maxScore'], 0, '#c0392b', 30, '#e67e22', 55, '#f1c40f', 80, '#27ae60'],
];

map.on('load', async () => {
  // For now Mounted covers the US only: the rest of the world is plain grey
  // (under the labels, so place names stay readable), the US keeps the paper look.
  map.addSource('outside-us', { type: 'geojson', data: new URL('../data/outside-us.geojson', import.meta.url).href });
  map.addLayer({ id: 'outside-us', type: 'fill', source: 'outside-us',
    paint: { 'fill-color': '#e3e1dc', 'fill-opacity': 0.94 } }, 'contour-label');
  map.addLayer({ id: 'us-edge', type: 'line', source: 'outside-us',
    paint: { 'line-color': '#b9b2a4', 'line-width': 1 } }, 'contour-label');
  map.addImage('triangle', triangleIcon(), { sdf: true });
  map.addSource('crags', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: true,
    clusterMaxZoom: 10,
    clusterRadius: 40,
    clusterProperties: { maxScore: ['max', ['coalesce', ['get', 'score'], -1]] },
  });
  // Groups of crags are triangles (like the map's peak symbol); single crags are circles.
  map.addLayer({
    id: 'clusters', type: 'symbol', source: 'crags', filter: ['has', 'point_count'], minzoom: MIN_MARKER_ZOOM,
    layout: {
      'icon-image': 'triangle', 'icon-allow-overlap': true, 'text-allow-overlap': true,
      'icon-size': ['step', ['get', 'point_count'], 0.42, 10, 0.52, 50, 0.64],
      'text-field': ['get', 'point_count_abbreviated'], 'text-size': 11, 'text-font': ['Noto Sans Bold'],
      'text-offset': [0, 0.35],
    },
    paint: { 'icon-color': clusterColor, 'icon-halo-color': PALETTE.ink, 'icon-halo-width': 1.2, 'text-color': PALETTE.ink },
  });
  map.addLayer({
    id: 'crag', type: 'circle', source: 'crags', filter: ['!', ['has', 'point_count']], minzoom: MIN_MARKER_ZOOM,
    paint: { 'circle-color': scoreColor,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['case', ['==', ['get', 'kind'], 'area'], 6, 4.5],
        13, ['case', ['==', ['get', 'kind'], 'area'], 10, 7]],
      'circle-stroke-width': 1.5, 'circle-stroke-color': PALETTE.ink },
  });
  map.addLayer({
    id: 'crag-label', type: 'symbol', source: 'crags', filter: ['!', ['has', 'point_count']], minzoom: 11,
    layout: { 'text-field': ['coalesce', ['get', 'name'], ''], 'text-size': 12, 'text-offset': [0, 1.1],
      'text-anchor': 'top', 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': PALETTE.ink, 'text-halo-color': PALETTE.paper, 'text-halo-width': 2 },
  });

  map.on('click', 'clusters', async (e) => {
    const f = e.features[0];
    const zoom = await map.getSource('crags').getClusterExpansionZoom(f.properties.cluster_id);
    map.easeTo({ center: f.geometry.coordinates, zoom });
  });
  map.on('click', (e) => {
    const hit = map.queryRenderedFeatures(e.point, { layers: ['crag', 'clusters'] });
    if (hit.length && hit[0].layer.id === 'crag') return openCrag(hit[0]);
    if (hit.length) return;
    // Anywhere else: conditions for that exact spot.
    openPoint([e.lngLat.lng, e.lngLat.lat], 'unknown');
  });
  for (const layer of ['crag', 'clusters']) {
    map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
  }

  refresh();
  map.on('moveend', debounce(refresh, 500));
});

// ---------- data refresh ----------
// The whole US dataset loads once; weather is fetched for what's on screen.
let usFeatures = null; // null = not loaded/unavailable (fall back to live Overpass)
let datasetTried = false;

let refreshToken = 0;
async function refresh() {
  const token = ++refreshToken;
  if (!datasetTried) {
    datasetTried = true;
    setStatus('Loading US crags…');
    usFeatures = await loadUSCrags();
    render();
  }
  if (map.getZoom() < MIN_MARKER_ZOOM) {
    const n = allFeatures().length;
    setStatus(n ? `${n.toLocaleString()} US crags. Zoom in to see them.` : 'Zoom in to load crags.');
    return;
  }
  if (map.getZoom() < MIN_LOAD_ZOOM) {
    setStatus('Zoom in a little more to see conditions.');
    return;
  }
  if (!usFeatures) {
    setStatus('Loading crags from OpenStreetMap…');
    try {
      await loadCrags(map.getBounds(), () => token === refreshToken && render());
    } catch (err) {
      if (err.message === 'zoom-in') return setStatus('Zoom in a bit more to load crags.');
      console.error(err);
      return setStatus('Could not reach OpenStreetMap (Overpass). Try again in a minute.');
    }
  }
  if (token !== refreshToken) return;
  setStatus('Fetching weather…');
  try {
    await ensureWeather(visibleFeatures().slice(0, MAX_SCORED).map((f) => gridKey(...f.geometry.coordinates)));
  } catch (err) {
    console.error(err);
    return setStatus('Could not reach Open-Meteo for weather.');
  }
  if (token !== refreshToken) return;
  render();
  const visible = visibleFeatures().length;
  setStatus(visible > MAX_SCORED ? `Showing conditions for ${MAX_SCORED} of ${visible} crags here. Zoom in for the rest.`
    : visible ? null : 'No crags mapped here yet. Click the map for spot conditions.');
}

function allFeatures() {
  return usFeatures ?? allLoaded();
}

// Many crags have no climbing:rock or orientation tag yet. Users can set them
// locally (and are nudged to add them to OSM so everyone benefits).
const SITE_KEY = 'mounted.siteOverrides';
const siteOverrides = loadOverrides();
function loadOverrides() {
  try {
    const raw = JSON.parse(localStorage.getItem(SITE_KEY) ?? 'null')
      ?? JSON.parse(localStorage.getItem('mounted.rockOverrides') ?? '{}'); // v0.1 format: id -> rock
    for (const k of Object.keys(raw)) if (typeof raw[k] === 'string') raw[k] = { rock: raw[k] };
    return raw;
  } catch { return {}; }
}
function saveOverrides() {
  try { localStorage.setItem(SITE_KEY, JSON.stringify(siteOverrides)); } catch { /* private mode */ }
}


/** Everything the scorer needs to know about a crag: rock, wall direction, latitude. */
function siteFor(f) {
  const o = siteOverrides[f.id] ?? {};
  return {
    rock: normalizeRock(f.properties.rock ?? o.rock),
    aspect: normalizeAspect(f.properties.aspect ?? o.aspect),
    lat: f.geometry.coordinates[1],
  };
}

function visibleFeatures() {
  const b = map.getBounds();
  return allFeatures().filter((f) => b.contains(f.geometry.coordinates));
}

// Scores are cached per crag and only recomputed when that crag's weather,
// the current hour, or its rock/aspect changes. With 30k+ crags, rescoring
// everything on every pan was what made the page stutter and crash.
const scoreCache = new Map(); // id -> { w, hour, sig, result }
function scoreFeature(f) {
  const w = getCached(gridKey(...f.geometry.coordinates));
  if (!w) return null;
  const i = nowIndex(w.hourly.time, Date.now() / 1000);
  const site = siteFor(f);
  const sig = `${site.rock}|${site.aspect}`;
  const hit = scoreCache.get(f.id);
  if (hit && hit.w === w && hit.hour === i && hit.sig === sig) return hit.result;
  const result = scoreHour(w.hourly, i, site);
  scoreCache.set(f.id, { w, hour: i, sig, result });
  return result;
}

// Crags grouped by weather cell, rebuilt only when the crag list changes.
let byCell = null;
let byCellFor = null;
function cellIndex(features) {
  if (byCellFor === features) return byCell;
  byCell = new Map();
  for (const f of features) {
    const k = gridKey(...f.geometry.coordinates);
    if (!byCell.has(k)) byCell.set(k, []);
    byCell.get(k).push(f);
  }
  byCellFor = features;
  return byCell;
}

// Only push data to the map when a score actually changed.
let lastFeatures = null;
let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderNow(); });
}
function renderNow() {
  const src = map.getSource('crags');
  if (!src) return;
  const features = allFeatures();
  let changed = features !== lastFeatures;
  if (changed) for (const f of features) if (f.properties.score == null) f.properties.score = -1;
  const index = cellIndex(features);
  for (const k of cachedKeys()) {
    for (const f of index.get(k) ?? []) {
      const s = scoreFeature(f);
      const score = s ? s.score : -1;
      if (f.properties.score !== score) {
        f.properties.score = score;
        changed = true;
      }
    }
  }
  if (changed) {
    lastFeatures = features;
    src.setData({ type: 'FeatureCollection', features });
  }
  if (selected) renderPanel();
}

// ---------- side panel ----------
function openCrag(rendered) {
  const f = allFeatures().find((x) => x.id === rendered.properties.fid);
  if (!f) return;
  selected = { feature: f, details: null };
  showPanel();
  const mine = selected;
  // Prebuilt crags keep tags and OpenBeta stats in a per-area detail file.
  const fromTags = f.properties.tags ? Promise.resolve({ tags: JSON.parse(f.properties.tags) }) : loadDetails(f);
  fromTags.then((d) => { if (selected === mine) { mine.details = d; renderPanel(); } });
}

function openPoint(point, rock) {
  selected = { point, rock, aspect: '' };
  showPanel();
}

// Load model weather, then (US only) gauge rain from the nearest NWS station.
function showPanel() {
  panel.hidden = false;
  renderPanel();
  const key = gridKey(...(selected.feature ? selected.feature.geometry.coordinates : selected.point));
  const mine = selected;
  ensureWeather([key])
    .then(() => { if (selected === mine) renderPanel(); return ensureObserved(key); })
    .then(() => { render(); })
    .catch(() => {
      if (selected === mine) $('#panel-body').innerHTML = '<p class="muted">Could not reach Open-Meteo for weather.</p>';
    });
}

function closePanel() {
  panel.hidden = true;
  selected = null;
}

function renderPanel() {
  if (!selected) return;
  const body = $('#panel-body');
  const f = selected.feature;
  const coords = f ? f.geometry.coordinates : selected.point;
  const details = selected.details ?? {};
  const tags = details.tags ?? {};
  const site = f ? siteFor(f) : {
    rock: normalizeRock(selected.rock === 'unknown' ? null : selected.rock),
    aspect: normalizeAspect(selected.aspect), lat: coords[1],
  };
  const title = f ? esc(f.properties.name ?? 'Unnamed crag') : `Conditions at ${coords[1].toFixed(3)}, ${coords[0].toFixed(3)}`;

  let html = `<h2>${title}</h2>`;
  if (f) {
    html += cragFacts(f, details);
    const o = siteOverrides[f.id] ?? {};
    const missingRock = !f.properties.rock;
    const missingAspect = !f.properties.aspect;
    if (missingRock || missingAspect) {
      html += '<div class="pickers">';
      if (missingRock) html += rockPicker(o.rock ?? 'unknown');
      if (missingAspect) html += aspectPicker(o.aspect ?? '');
      html += `</div><p class="muted small">${missingRock && missingAspect ? 'Rock type and wall direction aren\'t' : missingRock ? 'Rock type isn\'t' : 'Wall direction isn\'t'}
        known for this crag. Your choice is saved in this browser only.
        ${isOsm(f) ? `<a href="https://openclimbing.org/${f.id}" target="_blank" rel="noopener">Add it on OpenClimbing</a>`
          : '<a href="https://openclimbing.org/" target="_blank" rel="noopener">Map this crag on OpenClimbing</a>'}
        so everyone gets accurate drying times.</p>`;
    }
  } else {
    html += `<div class="pickers">${rockPicker(selected.rock)}${aspectPicker(selected.aspect)}</div>`;
  }

  const w = getCached(gridKey(...coords));
  if (!w) {
    body.innerHTML = html + '<p class="muted">Loading weather…</p>';
    wirePanel();
    return;
  }
  const i = nowIndex(w.hourly.time, Date.now() / 1000);
  const now = scoreHour(w.hourly, i, site);
  html += `<div class="score-now" style="--c:${colorFor(now.score)}">
      <div class="score-big">${now.score}</div>
      <div><div class="score-label">${now.label} right now</div>
      <div class="muted">${Math.round(w.hourly.temperature_2m[i])}°C · ${Math.round(w.hourly.relative_humidity_2m[i])}% RH ·
      wind ${Math.round(w.hourly.wind_speed_10m[i])} km/h</div></div></div>`;
  if (now.sandstoneWet) {
    const dry = now.sandstone?.dryAt ? ` Estimated dry around <strong>${fmtTime(now.sandstone.dryAt, w.utc_offset_seconds)}</strong>.` : '';
    html += `<div class="warn"><strong>Wet sandstone. Don't climb.</strong> Sandstone loses strength when wet and holds break,
      even when the surface looks dry.${dry} Seepage lines can stay wet longer.</div>`;
  }
  if (site.rock === 'sandstone') html += sandstoneDetails(now.sandstone, w.utc_offset_seconds);
  if (!site.rock) html += `<p class="muted small">Rock type unknown, so drying time is a generic guess and sandstone rules are off.</p>`;
  if (now.factors.length) {
    html += '<ul class="factors">' + now.factors.map((x) =>
      `<li><span>${esc(x.name)}</span><span class="muted">${esc(x.detail)}</span><span class="pen">−${x.penalty}</span></li>`).join('') + '</ul>';
  }
  const days = dailySummary(w.hourly, w.hourly.time, w.utc_offset_seconds, site, i);
  html += '<h3>Next 10 days (best daytime hour)</h3><div class="days">' + days.map((d, n) => {
    const name = new Date(d.date + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
    // Forecasts past ~5 days are rough; show them faded.
    return `<div class="day${n > 4 ? ' far' : ''}" title="Best around ${d.bestHour}:00${n > 4 ? ' (long-range, low confidence)' : ''}">
      <div>${name}</div><div class="chip" style="background:${colorFor(d.best)}">${d.best}</div>
      <div class="muted small">${Math.round(d.tMin)}–${Math.round(d.tMax)}°</div>
      <div class="muted small">${d.rain >= 0.1 ? d.rain.toFixed(1) + ' mm' : 'dry'}</div>
      ${d.sandstoneWet ? '<div class="small warn-text">wet SS</div>' : ''}</div>`;
  }).join('') + '</div>';
  html += `<p class="muted small">Faded days are long-range forecasts and less reliable.</p>`;
  html += sourceNote(w.source);
  html += `<p class="muted small">Score is a heuristic: recent rain (weighted by rock type), temperature, humidity,
    dew point and wind. It can be wrong; always judge the rock yourself.</p>`;
  body.innerHTML = html;
  wirePanel();
}

function sandstoneDetails(ss, offset) {
  if (!ss) return `<p class="small">No significant rain (≥1 mm) in the last 10 days.</p>`;
  const ev = ss.event, win = ss.window;
  const ago = ev.hoursSince < 48 ? `${ev.hoursSince} h ago` : `${Math.round(ev.hoursSince / 24)} days ago`;
  let html = `<div class="ss"><div><strong>Sandstone drying</strong></div>
    <div class="small">Last rain: ${ev.total.toFixed(1)} mm over ${ev.durationH} h, ended ${ago}.</div>
    <div class="small">Window: ${esc(win.label)} → needs ~${win.hours} h.</div>`;
  if (win.reasons.length) html += `<div class="small muted">Slow drying: ${win.reasons.map(esc).join(', ')}.</div>`;
  for (const n of win.notes) html += `<div class="small muted">Note: ${esc(n)}.</div>`;
  if (!ss.wet) html += `<div class="small">Should be dry since ${fmtTime(ss.dryAt, offset)}.</div>`;
  return html + '</div>';
}

function sourceNote(src) {
  const base = 'Forecast: Open-Meteo (NOAA models in the US).';
  if (src?.kind === 'gauge') {
    const st = src.station;
    return `<p class="muted small">${base} Past rain: rain gauge at ${esc(st.name)} (${esc(st.id)}, ${st.km.toFixed(0)} km away)
      merged with the model, using whichever is wetter. Last ${Math.round(src.hoursCovered / 24)} days: gauge
      ${src.gaugePast.toFixed(1)} mm, model ${src.modelPast.toFixed(1)} mm.</p>`;
  }
  if (src?.checked) return `<p class="muted small">${base} Past rain: model estimate (no NWS rain gauge within 25 km).</p>`;
  return `<p class="muted small">${base} Past rain: model estimate.</p>`;
}

function fmtTime(unixSec, offset) {
  const d = new Date((unixSec + offset) * 1000);
  const day = d.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
  let h = d.getUTCHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${day} ${h} ${ampm}`;
}

const isOsm = (f) => /^(node|way|relation)\//.test(f.id);

function cragFacts(f, details) {
  const tags = details.tags ?? {};
  const ob = details.ob;
  let html = '';
  if (ob?.path) html += `<p class="muted small crumbs">${esc(ob.path)}</p>`;
  const facts = [];
  if (f.properties.rock) {
    const from = details.rockSrc === 'regional list' ? ' <span class="muted">(regional list)</span>' : '';
    facts.push(`Rock: ${esc(f.properties.rock)}${from}`);
  }
  if (f.properties.aspect) facts.push(`Faces: ${esc(f.properties.aspect)}`);
  const osmStyles = ['sport', 'trad', 'boulder', 'toprope', 'multipitch', 'ice', 'mixed', 'deepwater']
    .filter((s) => tags[`climbing:${s}`] && tags[`climbing:${s}`] !== 'no');
  if (ob) {
    const styles = [['sport', ob.sport], ['trad', ob.trad], ['boulder', ob.boulder], ['top rope', ob.tr]]
      .filter(([, n]) => n > 0).map(([s, n]) => `${n} ${s}`);
    facts.push(`${ob.routes} route${ob.routes === 1 ? '' : 's'}${styles.length ? ` (${styles.join(', ')})` : ''}`);
    if (ob.grades) facts.push(esc(ob.grades));
  } else {
    if (osmStyles.length) facts.push(`Styles: ${osmStyles.join(', ')}`);
    if (tags['climbing:routes']) facts.push(`${esc(tags['climbing:routes'])} routes`);
  }
  if (facts.length) html += `<p class="facts">${facts.join(' · ')}</p>`;

  const img = commonsImage(tags);
  if (img) {
    html += `<figure><a href="${img.page}" target="_blank" rel="noopener"><img src="${img.src}" alt="Photo of ${esc(f.properties.name ?? 'crag')}" loading="lazy"></a>
      <figcaption class="muted small">Photo: Wikimedia Commons (see file page for author and license)</figcaption></figure>`;
  }

  const links = [];
  if (isOsm(f)) {
    links.push(`<a href="https://openclimbing.org/${f.id}" target="_blank" rel="noopener">Topos on OpenClimbing</a>`);
    links.push(`<a href="https://www.openstreetmap.org/${f.id}" target="_blank" rel="noopener">OSM</a>`);
  }
  if (ob?.climb) links.push(`<a href="https://openbeta.io/climb/${encodeURIComponent(ob.climb)}" target="_blank" rel="noopener">Routes on OpenBeta</a>`);
  if (tags.website) links.push(`<a href="${safeUrl(tags.website)}" target="_blank" rel="noopener">Website</a>`);
  for (const [k, v] of Object.entries(tags)) {
    if (k.startsWith('climbing:url:')) links.push(`<a href="${safeUrl(v)}" target="_blank" rel="noopener">${esc(k.slice(13))}</a>`);
  }
  if (links.length) html += `<p class="links">${links.join(' · ')}</p>`;
  return html;
}

function rockPicker(current) {
  return `<label class="rock-pick">Rock type: <select id="rock-select">${ROCKS.map((r) =>
    `<option ${r === current ? 'selected' : ''}>${r}</option>`).join('')}</select></label>`;
}

function aspectPicker(current) {
  return `<label class="rock-pick">Wall faces: <select id="aspect-select">${ASPECTS.map(([v, label]) =>
    `<option value="${v}" ${v === (current ?? '') ? 'selected' : ''}>${label}</option>`).join('')}</select></label>`;
}

function wirePanel() {
  const update = (field, value) => {
    if (selected.feature) {
      const o = siteOverrides[selected.feature.id] ?? {};
      if (!value || value === 'unknown') delete o[field];
      else o[field] = value;
      siteOverrides[selected.feature.id] = o;
      saveOverrides();
      render();
    } else {
      selected[field] = value;
    }
    renderPanel();
  };
  $('#rock-select')?.addEventListener('change', (e) => update('rock', e.target.value));
  $('#aspect-select')?.addEventListener('change', (e) => update('aspect', e.target.value));
}

function commonsImage(tags) {
  const raw = tags.wikimedia_commons ?? tags['wikimedia_commons:1'] ?? tags['wikimedia_commons:2'];
  if (!raw || !/^File:/i.test(raw)) return null;
  const file = raw.replace(/^File:/i, '');
  return {
    src: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=640`,
    page: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file)}`,
  };
}

function colorFor(score) {
  if (score >= 80) return '#27ae60';
  if (score >= 55) return '#f1c40f';
  if (score >= 30) return '#e67e22';
  return '#c0392b';
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function safeUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' || url.protocol === 'http:' ? esc(url.href) : '#';
  } catch { return '#'; }
}

// Upward-pointing triangle drawn on a canvas, used as an SDF icon so its fill
// can follow the score color.
function triangleIcon() {
  const size = 64, pad = 6;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.moveTo(size / 2, pad);
  ctx.lineTo(size - pad, size - pad - 4);
  ctx.lineTo(pad, size - pad - 4);
  ctx.closePath();
  ctx.fill();
  const img = ctx.getImageData(0, 0, size, size);
  return { width: size, height: size, data: new Uint8Array(img.data.buffer) };
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

