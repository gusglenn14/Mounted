import * as maplibregl from '../vendor/maplibre/maplibre-gl.mjs';
import { loadCrags, allLoaded } from './osm.js';
import { ensureWeather, getCached, gridKey } from './weather.js';
import { scoreHour, dailySummary, nowIndex, normalizeRock } from './score.js';

const MIN_LOAD_ZOOM = 8;
const MAX_SCORED = 300;
const PRESETS = {
  'Mineral Wells, TX': { center: [-98.04, 32.82], zoom: 12 },
  'Joshua Tree, CA': { center: [-116.165, 34.01], zoom: 12 },
  'San Diego, CA': { center: [-117.05, 32.84], zoom: 10 },
  'Fontainebleau, FR': { center: [2.65, 48.4], zoom: 11 },
};
const ROCKS = ['unknown', 'sandstone', 'granite', 'limestone', 'conglomerate', 'gneiss', 'basalt', 'quartzite'];

const $ = (sel) => document.querySelector(sel);
const statusEl = $('#status');
const panel = $('#panel');
let selected = null; // { feature } or { point:[lon,lat], rock }

const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: PRESETS['Mineral Wells, TX'].center,
  zoom: PRESETS['Mineral Wells, TX'].zoom,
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
  'case', ['<', ['coalesce', ['get', 'score'], -1], 0], '#9aa0a6',
  ['interpolate', ['linear'], ['get', 'score'], 0, '#c0392b', 30, '#e67e22', 55, '#f1c40f', 80, '#27ae60'],
];
const clusterColor = [
  'case', ['<', ['get', 'maxScore'], 0], '#9aa0a6',
  ['interpolate', ['linear'], ['get', 'maxScore'], 0, '#c0392b', 30, '#e67e22', 55, '#f1c40f', 80, '#27ae60'],
];

map.on('load', async () => {
  map.addSource('crags', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: true,
    clusterMaxZoom: 10,
    clusterRadius: 40,
    clusterProperties: { maxScore: ['max', ['coalesce', ['get', 'score'], -1]] },
  });
  map.addLayer({
    id: 'clusters', type: 'circle', source: 'crags', filter: ['has', 'point_count'],
    paint: { 'circle-color': clusterColor, 'circle-radius': ['step', ['get', 'point_count'], 14, 10, 18, 50, 24],
      'circle-stroke-width': 2, 'circle-stroke-color': '#fff' },
  });
  map.addLayer({
    id: 'cluster-count', type: 'symbol', source: 'crags', filter: ['has', 'point_count'],
    layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-size': 12, 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': '#1b1b1b' },
  });
  map.addLayer({
    id: 'crag', type: 'circle', source: 'crags', filter: ['!', ['has', 'point_count']],
    paint: { 'circle-color': scoreColor, 'circle-radius': ['case', ['==', ['get', 'kind'], 'area'], 10, 7],
      'circle-stroke-width': 2, 'circle-stroke-color': '#ffffff' },
  });
  map.addLayer({
    id: 'crag-label', type: 'symbol', source: 'crags', filter: ['!', ['has', 'point_count']], minzoom: 11,
    layout: { 'text-field': ['coalesce', ['get', 'name'], ''], 'text-size': 12, 'text-offset': [0, 1.2],
      'text-anchor': 'top', 'text-font': ['Noto Sans Regular'] },
    paint: { 'text-color': '#222', 'text-halo-color': '#fff', 'text-halo-width': 1.5 },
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
let refreshToken = 0;
async function refresh() {
  const token = ++refreshToken;
  render();
  if (map.getZoom() < MIN_LOAD_ZOOM) {
    setStatus('Zoom in to load crags, or click anywhere for conditions at that spot.');
    return;
  }
  setStatus('Loading crags from OpenStreetMap…');
  try {
    await loadCrags(map.getBounds(), () => token === refreshToken && render());
  } catch (err) {
    if (err.message === 'zoom-in') return setStatus('Zoom in a bit more to load crags.');
    console.error(err);
    return setStatus('Could not reach OpenStreetMap (Overpass). Try again in a minute.');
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
  setStatus(allFeatures().length ? null : 'No outdoor crags mapped here yet. Click the map for spot conditions.');
}

function allFeatures() {
  return allLoaded();
}

// Many crags have no climbing:rock tag yet. Users can set it locally (and are
// nudged to add it to OSM so everyone benefits).
const ROCK_KEY = 'mounted.rockOverrides';
const rockOverrides = JSON.parse(localStorage.getItem(ROCK_KEY) ?? '{}');
function rockFor(f) {
  const tags = JSON.parse(f.properties.tags);
  return normalizeRock(tags['climbing:rock'] ?? rockOverrides[f.id]);
}

function visibleFeatures() {
  const b = map.getBounds();
  return allFeatures().filter((f) => b.contains(f.geometry.coordinates));
}

function scoreFeature(f) {
  const w = getCached(gridKey(...f.geometry.coordinates));
  if (!w) return null;
  const rock = rockFor(f);
  const i = nowIndex(w.hourly.time, Date.now() / 1000);
  return scoreHour(w.hourly, i, rock);
}

function render() {
  const src = map.getSource('crags');
  if (!src) return;
  const features = allFeatures().map((f) => {
    const s = scoreFeature(f);
    return { ...f, properties: { ...f.properties, fid: f.id, score: s ? s.score : -1 } };
  });
  src.setData({ type: 'FeatureCollection', features });
  if (selected) renderPanel();
}

// ---------- side panel ----------
function openCrag(rendered) {
  const f = allFeatures().find((x) => x.id === rendered.properties.fid);
  if (!f) return;
  selected = { feature: f };
  showPanel();
}

async function openPoint(point, rock) {
  selected = { point, rock };
  showPanel();
  try {
    await ensureWeather([gridKey(...point)]);
    renderPanel();
  } catch {
    $('#panel-body').innerHTML = '<p class="muted">Could not reach Open-Meteo for weather.</p>';
  }
}

function showPanel() {
  panel.hidden = false;
  renderPanel();
  const f = selected.feature;
  if (f && !getCached(gridKey(...f.geometry.coordinates))) {
    ensureWeather([gridKey(...f.geometry.coordinates)]).then(renderPanel).catch(() => {});
  }
}

function closePanel() {
  panel.hidden = true;
  selected = null;
}

function renderPanel() {
  if (!selected) return;
  const body = $('#panel-body');
  const coords = selected.feature ? selected.feature.geometry.coordinates : selected.point;
  const tags = selected.feature ? JSON.parse(selected.feature.properties.tags) : {};
  const rock = selected.feature ? rockFor(selected.feature)
    : normalizeRock(selected.rock === 'unknown' ? null : selected.rock);
  const title = selected.feature
    ? esc(tags.name ?? 'Unnamed crag')
    : `Conditions at ${coords[1].toFixed(3)}, ${coords[0].toFixed(3)}`;

  let html = `<h2>${title}</h2>`;
  if (selected.feature) {
    html += cragFacts(tags, selected.feature);
    if (!tags['climbing:rock']) {
      html += rockPicker(rockOverrides[selected.feature.id] ?? 'unknown') +
        `<p class="muted small">Rock type isn't in OpenStreetMap for this crag. Your choice is saved in this browser only.
        <a href="https://openclimbing.org/${selected.feature.id}" target="_blank" rel="noopener">Add it on OpenClimbing</a>
        so everyone gets accurate drying times.</p>`;
    }
  } else html += rockPicker(selected.rock);

  const w = getCached(gridKey(...coords));
  if (!w) {
    body.innerHTML = html + '<p class="muted">Loading weather…</p>';
    wirePanel();
    return;
  }
  const i = nowIndex(w.hourly.time, Date.now() / 1000);
  const now = scoreHour(w.hourly, i, rock);
  html += `<div class="score-now" style="--c:${colorFor(now.score)}">
      <div class="score-big">${now.score}</div>
      <div><div class="score-label">${now.label} right now</div>
      <div class="muted">${Math.round(w.hourly.temperature_2m[i])}°C · ${Math.round(w.hourly.relative_humidity_2m[i])}% RH ·
      wind ${Math.round(w.hourly.wind_speed_10m[i])} km/h</div></div></div>`;
  if (now.sandstoneWet) {
    html += `<div class="warn"><strong>Wet sandstone.</strong> Sandstone loses strength when wet and holds break.
      Wait until it has fully dried (often 24–48 h after soaking rain), even if the surface looks dry.</div>`;
  }
  if (!rock) html += `<p class="muted small">Rock type unknown, so drying time is a generic guess and wet-sandstone warnings are off.</p>`;
  if (now.factors.length) {
    html += '<ul class="factors">' + now.factors.map((f) =>
      `<li><span>${esc(f.name)}</span><span class="muted">${esc(f.detail)}</span><span class="pen">−${f.penalty}</span></li>`).join('') + '</ul>';
  }
  const days = dailySummary(w.hourly, w.hourly.time, w.utc_offset_seconds, rock, i);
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
  html += `<p class="muted small">Score is a heuristic from Open-Meteo hourly weather: recent rain (weighted by rock drying time),
    temperature, humidity, dew point and wind. It can be wrong; always judge the rock yourself.</p>`;
  body.innerHTML = html;
  wirePanel();
}

function cragFacts(tags, f) {
  let html = '';
  const rock = tags['climbing:rock'];
  const styles = ['sport', 'trad', 'boulder', 'toprope', 'multipitch', 'ice', 'mixed', 'deepwater']
    .filter((s) => tags[`climbing:${s}`] && tags[`climbing:${s}`] !== 'no');
  const facts = [];
  if (rock) facts.push(`Rock: ${esc(rock)}`);
  if (styles.length) facts.push(`Styles: ${styles.join(', ')}`);
  if (tags['climbing:routes']) facts.push(`${esc(tags['climbing:routes'])} routes`);
  if (tags['climbing:grade:yds_class:max']) facts.push(`up to ${esc(tags['climbing:grade:yds_class:max'])}`);
  if (facts.length) html += `<p class="facts">${facts.join(' · ')}</p>`;

  const img = commonsImage(tags);
  if (img) {
    html += `<figure><a href="${img.page}" target="_blank" rel="noopener"><img src="${img.src}" alt="Photo of ${esc(tags.name ?? 'crag')}" loading="lazy"></a>
      <figcaption class="muted small">Photo: Wikimedia Commons (see file page for author and license)</figcaption></figure>`;
  }

  const links = [];
  links.push(`<a href="https://openclimbing.org/${f.id}" target="_blank" rel="noopener">Topos &amp; routes on OpenClimbing</a>`);
  links.push(`<a href="https://www.openstreetmap.org/${f.id}" target="_blank" rel="noopener">View on OSM</a>`);
  if (tags.website) links.push(`<a href="${safeUrl(tags.website)}" target="_blank" rel="noopener">Website</a>`);
  for (const [k, v] of Object.entries(tags)) {
    if (k.startsWith('climbing:url:')) links.push(`<a href="${safeUrl(v)}" target="_blank" rel="noopener">${esc(k.slice(13))}</a>`);
  }
  html += `<p class="links">${links.join(' · ')}</p>`;
  return html;
}

function rockPicker(current) {
  return `<label class="rock-pick">Rock type: <select id="rock-select">${ROCKS.map((r) =>
    `<option ${r === current ? 'selected' : ''}>${r}</option>`).join('')}</select></label>`;
}

function wirePanel() {
  const sel = $('#rock-select');
  if (!sel) return;
  sel.addEventListener('change', () => {
    if (selected.feature) {
      if (sel.value === 'unknown') delete rockOverrides[selected.feature.id];
      else rockOverrides[selected.feature.id] = sel.value;
      localStorage.setItem(ROCK_KEY, JSON.stringify(rockOverrides));
      render();
    } else {
      selected.rock = sel.value;
    }
    renderPanel();
  });
}

// ---------- helpers ----------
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

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

