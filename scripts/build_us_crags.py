"""Step 2 of the crag dataset build: merge OpenStreetMap crags (data/osm-us.json,
from scripts/build-crags.mjs) with OpenBeta climbing areas and write
data/us-crags.json, the single file the site loads.

OpenBeta data is public domain (CC0): https://openbeta.io
OSM data © OpenStreetMap contributors, ODbL.

Usage: python3 scripts/build_us_crags.py [path/to/openbeta-climbs.parquet]
Needs: pip install duckdb
"""
import json
import math
import re
import sys
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
PARQUET_URL = "https://github.com/OpenBeta/parquet-exporter/releases/latest/download/openbeta-climbs.parquet"

# ---------------------------------------------------------------- US filter
FILTER = json.loads((DATA / "us-filter.json").read_text())


def in_ring(lon, lat, ring):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


NEIGHBORS = []
for poly in FILTER["neighbors"]:
    ring = poly[0]
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    NEIGHBORS.append((min(xs), min(ys), max(xs), max(ys), ring))


def in_us(lon, lat):
    """Inside a US bounding box and not inside Canada, Mexico, Cuba, Bahamas or Russia.
    This keeps coastal crags that a coarse coastline would cut off."""
    if not any(w <= lon <= e and s <= lat <= n for w, s, e, n in FILTER["usBoxes"]):
        return False
    for x0, y0, x1, y1, ring in NEIGHBORS:
        if x0 <= lon <= x1 and y0 <= lat <= y1 and in_ring(lon, lat, ring):
            return False
    return True


# ---------------------------------------------------------------- helpers
RULES = [(st, re.compile(rx, re.I), rock)
         for st, rx, rock in json.loads((DATA / "region-rock.json").read_text())["rules"]]


def regional_rock(state, text):
    for st, rx, rock in RULES:
        if st == state and rx.search(text):
            return rock
    return None


def yds_key(g):
    m = re.match(r"5\.(\d+)([abcd])?", g or "")
    if not m:
        return None
    return int(m.group(1)) * 4 + "abcd".index(m.group(2) or "a")


def v_key(g):
    m = re.match(r"V(\d+)", g or "")
    return int(m.group(1)) if m else None


def km(a, b):
    lon1, lat1 = a
    lon2, lat2 = b
    rad = math.pi / 180
    dlat = (lat2 - lat1) * rad
    dlon = (lon2 - lon1) * rad
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1 * rad) * math.cos(lat2 * rad) * math.sin(dlon / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def norm_name(s):
    s = (s or "").lower()
    s = re.sub(r"\b(the|wall|area|crag|rock|boulders?|cliffs?)\b", " ", s)
    return set(re.findall(r"[a-z0-9]+", s))


def similar(a, b):
    ta, tb = norm_name(a), norm_name(b)
    if not ta or not tb:
        return False
    return len(ta & tb) / len(ta | tb) >= 0.5


# ---------------------------------------------------------------- OpenBeta
def load_openbeta(parquet):
    con = duckdb.connect()
    rows = con.execute(f"""
        SELECT climb_id, state_province, region, area, crag, latitude, longitude,
               is_sport, is_trad, is_boulder, is_top_rope, grade_yds, grade_vscale
        FROM '{parquet}'
        WHERE country = 'USA' AND latitude IS NOT NULL AND longitude IS NOT NULL
          AND NOT (latitude = 0 AND longitude = 0)
    """).fetchall()

    groups = defaultdict(list)
    for r in rows:
        path = tuple(t for t in r[1:5] if t)
        groups[(path, round(r[5], 4), round(r[6], 4))].append(r)

    crags = []
    for (path, lat, lon), rs in groups.items():
        rock = regional_rock(path[0] if path else "", " / ".join(path[1:]))
        yds = sorted(k for k in (yds_key(r[11]) for r in rs) if k is not None)
        vs = sorted(k for k in (v_key(r[12]) for r in rs) if k is not None)
        grades = []
        if yds:
            lo = min((r[11] for r in rs if yds_key(r[11]) == yds[0]))
            hi = min((r[11] for r in rs if yds_key(r[11]) == yds[-1]))
            grades.append(lo if lo == hi else f"{lo}–{hi}")
        if vs:
            grades.append(f"V{vs[0]}" if vs[0] == vs[-1] else f"V{vs[0]}–V{vs[-1]}")
        crags.append({
            "name": path[-1] if path else "Unnamed",
            "path": " › ".join(path[1:-1]),
            "lon": lon, "lat": lat,
            "routes": len(rs),
            "sport": sum(1 for r in rs if r[7]), "trad": sum(1 for r in rs if r[8]),
            "boulder": sum(1 for r in rs if r[9]), "tr": sum(1 for r in rs if r[10]),
            "grades": " · ".join(grades),
            "climb": str(rs[0][0]),
            "rock": rock, "state": path[0] if path else "",
        })
    return crags


# ---------------------------------------------------------------- merge
KIND = {"crag": 0, "area": 1}
SRC = {"osm": 0, "openbeta": 1, "osm+openbeta": 2}


def aspect_of(tags):
    return tags.get("climbing:orientation") or tags.get("direction") or tags.get("orientation")


def main():
    parquet = sys.argv[1] if len(sys.argv) > 1 else None
    if not parquet:
        parquet = "/tmp/openbeta-climbs.parquet"
        print("downloading OpenBeta export…")
        urllib.request.urlretrieve(PARQUET_URL, parquet)

    ob = load_openbeta(parquet)
    print(f"OpenBeta: {len(ob)} areas with coordinates")

    osm_path = DATA / "osm-us.json"
    osm = json.loads(osm_path.read_text()) if osm_path.exists() else []
    osm = [f for f in osm if in_us(*f["geometry"]["coordinates"])]
    print(f"OSM: {len(osm)} US crags")

    def grid_of(items, coord):
        g = defaultdict(list)
        for i, it in enumerate(items):
            lon, lat = coord(it)
            g[(round(lat * 100), round(lon * 100))].append(i)
        return g

    def near(g, items, coord, lon, lat, rings=1):
        cy, cx = round(lat * 100), round(lon * 100)
        for dy in range(-rings, rings + 1):
            for dx in range(-rings, rings + 1):
                for i in g.get((cy + dy, cx + dx), []):
                    yield i, km((lon, lat), coord(items[i]))

    osm_xy = lambda f: f["geometry"]["coordinates"]
    ob_xy = lambda c: (c["lon"], c["lat"])
    osm_grid = grid_of(osm, osm_xy)

    # De-duplicate: an OpenBeta area is the same place as an OSM crag when it is
    # within 80 m, or within 500 m with a similar name.
    attach = defaultdict(list)
    standalone = []
    for c in ob:
        best = None
        for i, d in near(osm_grid, osm, osm_xy, c["lon"], c["lat"]):
            if d < 0.08 or (d < 0.5 and similar(osm[i]["properties"]["name"], c["name"])):
                if best is None or d < best[1]:
                    best = (i, d)
        if best:
            attach[best[0]].append(c)
        else:
            standalone.append(c)

    ob_with_rock = [c for c in ob if c["rock"]]
    rock_grid = grid_of(ob_with_rock, ob_xy)

    index, details = [], defaultdict(dict)

    def add(id_, lon, lat, name, kind, rock, rock_src, aspect, src, detail):
        lon, lat = round(lon, 5), round(lat, 5)
        index.append([id_, lon, lat, name, KIND[kind], rock, aspect, SRC[src]])
        detail["rockSrc"] = rock_src
        details[f"{math.floor(lat)}_{math.floor(lon)}"][id_] = detail

    def ob_detail(cs):
        top = max(cs, key=lambda c: c["routes"])
        return {"path": top["path"], "routes": sum(c["routes"] for c in cs),
                "sport": sum(c["sport"] for c in cs), "trad": sum(c["trad"] for c in cs),
                "boulder": sum(c["boulder"] for c in cs), "tr": sum(c["tr"] for c in cs),
                "grades": top["grades"], "climb": top["climb"]}

    for c in standalone:
        add("ob/" + c["climb"].replace("-", "")[:12], c["lon"], c["lat"], c["name"], "crag", c["rock"],
            "regional list" if c["rock"] else None, None, "openbeta", {"ob": ob_detail([c])})

    for i, f in enumerate(osm):
        tags = json.loads(f["properties"]["tags"])
        lon, lat = f["geometry"]["coordinates"]
        cs = attach.get(i, [])
        rock, rock_src = tags.get("climbing:rock"), "OpenStreetMap"
        if not rock:
            rock_src = None
            rocks = [c["rock"] for c in cs if c["rock"]]
            if not rocks:  # nearest OpenBeta area with a known rock type, within ~3 km
                hits = sorted(near(rock_grid, ob_with_rock, ob_xy, lon, lat, rings=3), key=lambda x: x[1])
                rocks = [ob_with_rock[j]["rock"] for j, d in hits if d < 3][:1]
            if rocks:
                rock, rock_src = rocks[0], "regional list"
        detail = {"tags": tags}
        if cs:
            detail["ob"] = ob_detail(cs)
        add(f["id"], lon, lat, f["properties"]["name"], f["properties"]["kind"], rock, rock_src,
            aspect_of(tags), "osm+openbeta" if cs else "osm", detail)

    index.sort(key=lambda x: x[0])
    stats = {
        "total": len(index),
        "osmOnly": sum(1 for x in index if x[7] == 0),
        "openbetaOnly": sum(1 for x in index if x[7] == 1),
        "both": sum(1 for x in index if x[7] == 2),
        "withRock": sum(1 for x in index if x[5]),
        "sandstone": sum(1 for x in index if x[5] and "sandstone" in x[5].lower()),
        "withAspect": sum(1 for x in index if x[6]),
    }
    (DATA / "us-crags.json").write_text(json.dumps({
        "built": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "attribution": "OpenStreetMap contributors (ODbL); OpenBeta (CC0)",
        "fields": ["id", "lon", "lat", "name", "kind(0 crag,1 area)", "rock", "aspect", "src(0 osm,1 openbeta,2 both)"],
        "stats": stats,
        "crags": index,
    }, separators=(",", ":"), ensure_ascii=False))

    out = DATA / "details"
    out.mkdir(exist_ok=True)
    for old in out.glob("*.json"):
        old.unlink()
    for cell, d in details.items():
        (out / f"{cell}.json").write_text(json.dumps(d, separators=(",", ":"), ensure_ascii=False))
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
