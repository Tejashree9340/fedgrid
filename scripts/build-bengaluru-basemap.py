"""Build a compact Bengaluru basemap from an OpenStreetMap Overpass export."""
import json
import gzip
import sys
import unicodedata
from pathlib import Path

raw = json.loads(Path(sys.argv[1]).read_text(encoding="utf8"))
if raw.get("remark") or not raw.get("elements"):
    raise ValueError("Incomplete OpenStreetMap export")
features = []
for row in raw["elements"]:
    tags = row.get("tags", {})
    name = tags.get("name:en", tags.get("name", ""))
    name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().strip()
    coords = [[round(p["lon"], 5), round(p["lat"], 5)] for p in row.get("geometry", [])]
    if "highway" in tags and len(coords) >= 2:
        kind, geometry = "road", {"type": "LineString", "coordinates": coords}
    elif ("water" in tags or tags.get("leisure") == "park") and len(coords) >= 4 and coords[0] == coords[-1]:
        kind, geometry = ("water" if "water" in tags else "park"), {"type": "Polygon", "coordinates": [coords]}
    elif name and row.get("type") == "node":
        kind = "mall" if tags.get("shop") == "mall" else tags.get("place", "other")
        geometry = {"type": "Point", "coordinates": [round(row["lon"], 5), round(row["lat"], 5)]}
    else:
        continue
    features.append({"type": "Feature", "geometry": geometry,
                     "properties": {"kind": kind, "name": name, "highway": tags.get("highway", "")}})
directory_path = Path("data/bengaluru-directory.json")
if directory_path.exists():
    directory = json.loads(directory_path.read_text(encoding="utf8"))
    mapped = {feature["id"]: feature for station in directory["stations"]
              for feature in station.get("geometry", []) if feature["type"] == "building"}
    for feature in mapped.values():
        coords = [[lon, lat] for lat, lon in feature["points"]]
        if len(coords) >= 4 and coords[0] == coords[-1]:
            features.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [coords]},
                             "properties": {"kind": "building"}})
from collections import Counter
print(dict(Counter(feature["properties"]["kind"] for feature in features)))
payload = json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":")).encode("utf8")
Path("data/bengaluru-basemap.geojson.gz").write_bytes(gzip.compress(payload, mtime=0))
