# Mounted

**Is it climbable today?** A free, open source map of outdoor climbing crags with a live
climbability score and wet-sandstone warnings.

## What it does

- Shows **every US crag** we can find: OpenStreetMap crags merged with OpenBeta's public-domain
  route database (de-duplicated by distance and name), rebuilt daily. The map covers the US only
  for now; everything else is greyed out.
- Rock type comes from OpenStreetMap when tagged, otherwise from a curated list of major US
  climbing areas (`data/region-rock.json`, corrections welcome).
- Pulls hourly weather from **Open-Meteo** and scores each crag 0–100 for right now, plus a
  best-daytime-hour score for each of the next 10 days (days 6–10 shown faded as low confidence).
- Scores account for recent rain *weighted by how fast that rock type dries*, temperature,
  humidity, dew point (sweaty rock) and wind. Every penalty is shown, so you can see why.
- **Sandstone drying windows**: sandstone loses strength when wet and holds break. For sandstone
  crags Mounted finds the last rain event (≥1 mm) and applies these windows:
  - **24–36 h**: brief rain on warm, dry, windy, *south-facing* rock
  - **48–72 h**: standard baseline after moderate rain
  - **several days to a week+**: cool, humid, shaded/north-facing or winter conditions,
    prolonged rain, or freezing temps
  When the wall direction isn't known (most crags), it uses the **longer** end of the window.
  A light, brief shower (<2.5 mm) drops one level, so a winter drizzle doesn't mean a week off.
  The panel shows which window applied, why, and when the rock should be dry.
- **Observed rain (US)**: Open-Meteo's past hours are archived model forecasts, not measurements.
  In the US, Mounted also pulls the last ~4–7 days of rain-gauge reports from the nearest
  National Weather Service station (within 25 km) and uses whichever of gauge or model is wetter.
- Click anywhere that isn't a crag to get conditions for that exact spot, with a rock-type picker.
- Crag panel shows Wikimedia Commons photos when tagged and links to OpenClimbing for topos.

No server, no accounts, no tracking. It's a static site.

## Honest limitations

- The score is a **heuristic**, not a validated model. The constants in `src/score.js` are first
  guesses that need tuning against real "it was dry / wet" reports.
- Gauges are usually at airports, not crags. Rain is patchy, so a gauge 15 km away can miss a
  storm; that's why Mounted never lets a dry gauge cancel out a wet model.
- Data is only as good as OpenStreetMap. Many crags have no `climbing:rock` or
  `climbing:orientation` tag, so drying
  time falls back to a generic value and sandstone warnings are off. Fix this by adding the tag
  on [OpenClimbing](https://openclimbing.org) or any OSM editor; everyone benefits.
- Crag data comes from a prebuilt dataset rebuilt daily from OpenStreetMap by a GitHub Action
  (`scripts/build-crags.mjs`), because public Overpass servers are often overloaded. If the
  dataset is missing, the site falls back to live Overpass queries.

## Run locally

```sh
npm start          # serves on http://localhost:8000 (needs Python 3)
npm test           # unit tests for scoring and OSM parsing (Node 20+)
```

No build step. MapLibre GL JS is vendored in `vendor/maplibre/`.

## Roadmap

1. **Conditions map** (this release)
2. Guides and photos: OpenBeta route descriptions (CC0), Creative Commons photos, outbound links
3. Seasonal closures and access layer, starting with one region, editable via pull requests
4. User condition reports ("dry today") to validate and tune the score

## Data and credits

- Crag data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL
- Weather: [Open-Meteo](https://open-meteo.com/) (CC BY 4.0; NOAA models in North America)
- Observed rain (US): [National Weather Service API](https://www.weather.gov/documentation/services-web-api)
- Base map: custom topographic style on [OpenFreeMap](https://openfreemap.org/) vector tiles, © OpenMapTiles, OSM contributors
- Elevation: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen/Tilezen); contours drawn in
  the browser with [maplibre-contour](https://github.com/onthegomap/maplibre-contour) (BSD-3-Clause)
- Map library: [MapLibre GL JS](https://maplibre.org/) (BSD-3-Clause)
- Photos: Wikimedia Commons, credited on each file page

We never copy content from Mountain Project, theCrag, or guidebooks.

## License

Code: MIT. See [LICENSE](LICENSE).
