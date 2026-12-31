"""Build the ODbL Bengaluru directory snapshot from public source exports."""
import csv
import json
import math
import re
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import NAMESPACE_URL, uuid5

BOUNDS = [12.79, 77.39, 13.19, 77.83]
MERGED_SOURCE = "https://github.com/reclaimchennai/india-ev-charging-dataset"
OVERPASS = "https://maps.mail.ru/osm/tools/overpass/api/interpreter"


def download(url, destination):
    for attempt in range(3):
        try:
            request = Request(url, headers={"User-Agent": "FedGrid-directory-import/1.0"})
            with urlopen(request, timeout=55) as response:
                content = response.read(32_000_001)
            if len(content) > 32_000_000:
                raise ValueError("Source export exceeds the import size limit")
            destination.write_bytes(content)
            return
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def download_inputs(directory):
    station_filter = 'nwr["amenity"="charging_station"](' + ",".join(map(str, BOUNDS)) + ")"
    files = [directory / name for name in ("stations.csv", "osm-stations.json", "osm-geometry.json")]
    urls = [
        "https://raw.githubusercontent.com/reclaimchennai/india-ev-charging-dataset/main/data/charging_stations.csv",
        OVERPASS + "?" + urlencode({"data": "[out:json][timeout:25];" + station_filter + ";out center;"}),
        OVERPASS + "?" + urlencode({"data": "[out:json][timeout:45];" + station_filter +
                                    '->.sites;(way(around.sites:65)["building"];way(around.sites:65)["highway"];);out geom;'}),
    ]
    for url, file in zip(urls, files):
        download(url, file)
    return files


def category(name):
    for kind, pattern in {
        "Mall": r"\b(mall|shopping complex|shopping centre)\b",
        "Residential": r"\b(apartments?|residency|residential|housing|society)\b",
        "IT park": r"\b(tech\s*park|it park|technology park|tech village)\b",
        "Office": r"\b(office|business park|corporate)\b",
        "Hospital": r"\b(hospital|medical cent[er]{2})\b",
        "Hotel": r"\b(hotel|resort|inn)\b",
        "Fuel station": r"\b(petrol|fuel|filling station|service station|iocl|bpcl|hpcl)\b",
        "Parking": r"\bparking\b",
        "Charging hub": r"\bcharging hub\b",
    }.items():
        if re.search(pattern, name, re.I):
            return kind
    return "Unclassified"


def distance(lat, lon, other_lat, other_lon):
    return math.hypot((lat - other_lat) * 111_200, (lon - other_lon) * 108_400)


def contains(points, lat, lon):
    if len(points) < 4 or points[0] != points[-1]:
        return False
    inside = False
    for a, b in zip(points, points[1:]):
        if (a["lat"] > lat) == (b["lat"] > lat):
            continue
        intersection = (b["lon"] - a["lon"]) * (lat - a["lat"]) / (b["lat"] - a["lat"]) + a["lon"]
        if lon < intersection:
            inside = not inside
    return inside


def tagged_category(tags):
    if tags.get("shop") == "mall":
        return "Mall"
    if tags.get("amenity") in {"hospital", "fuel", "parking"}:
        return {"hospital": "Hospital", "fuel": "Fuel station", "parking": "Parking"}[tags["amenity"]]
    if tags.get("tourism") == "hotel":
        return "Hotel"
    return {"apartments": "Residential", "hospital": "Hospital", "hotel": "Hotel", "office": "Office"}.get(tags.get("building"))

download_directory = tempfile.TemporaryDirectory(prefix="fedgrid-directory-") if sys.argv[1:] == ["--download"] else None
source_csv, osm_json, *geometry_json = download_inputs(Path(download_directory.name)) if download_directory else sys.argv[1:]
stations = []
by_identity = set()
with open(source_csv, encoding="utf-8-sig", newline="") as stream:
    for row in csv.DictReader(stream):
        lat, lon = float(row["lat"]), float(row["lng"])
        if not (BOUNDS[0] <= lat <= BOUNDS[2] and BOUNDS[1] <= lon <= BOUNDS[3]):
            continue
        name = row["name"].strip() or row["operator"].strip() or "Unnamed charging location"
        key = f"{name.lower()}|{row['operator'].lower()}|{lat:.6f}|{lon:.6f}"
        if key in by_identity:
            continue
        by_identity.add(key)
        stations.append(dict(
            id=str(uuid5(NAMESPACE_URL, key)), lat=lat, lon=lon, name=name,
            operator=row["operator"] or None, address=row["address"] or None,
            locality=row["city"] or row["district"], category=category(name),
            access={"public": "public",
                    "private": "restricted", "restricted": "restricted", "customers": "restricted",
                    "public - membership required": "restricted",
                    "private - for staff, visitors or customers": "restricted"}.get(
                        row["access"].replace("|", "").lower(), "unknown"),
            connectors=row["connectors"] or None,
            power=float(row["max_power_kw"]) if row["max_power_kw"] else None,
            source=MERGED_SOURCE, provenance=row["sources"], sourceAccess=row["access"] or None,
            observed=row["last_updated"] or None,
        ))

deduplicated = []
candidate_groups = {}
for station in stations:
    identity = (
        station["name"].strip().casefold(),
        (station["operator"] or "").strip().casefold(),
        (station["address"] or "").split(",")[0].strip().casefold(),
    )
    match = next((candidate for candidate in candidate_groups.get(identity, [])
                  if distance(station["lat"], station["lon"], candidate["lat"], candidate["lon"]) <= 20), None)
    if match and identity[1] and identity[2]:
        match.setdefault("sourceAliases", []).append(station["id"])
        if len(station["address"] or "") > len(match["address"] or ""):
            match["address"] = station["address"]
        if not match["power"]:
            match["power"] = station["power"]
        if not match["connectors"]:
            match["connectors"] = station["connectors"]
        match["provenance"] = "; ".join(dict.fromkeys(filter(None, [match["provenance"], station["provenance"]])))
    else:
        candidate_groups.setdefault(identity, []).append(station)
        deduplicated.append(station)
stations = deduplicated

document = json.loads(Path(osm_json).read_text(encoding="utf-8"))
if document.get("remark") or not document.get("osm3s", {}).get("timestamp_osm_base"):
    raise ValueError("Incomplete Overpass export")
geometry = json.loads(Path(geometry_json[0]).read_text(encoding="utf-8")) if geometry_json else {}
if geometry.get("remark"):
    raise ValueError("Incomplete Overpass geometry export")
features = [feature for feature in geometry.get("elements", []) if feature.get("geometry")]
for element in document["elements"]:
    point = element.get("center", element)
    tags = element["tags"]
    lat, lon = point["lat"], point["lon"]
    osm_url = f"https://www.openstreetmap.org/{element['type']}/{element['id']}"
    existing = min(stations, key=lambda row: distance(lat, lon, row["lat"], row["lon"]), default=None)
    if existing and distance(lat, lon, existing["lat"], existing["lon"]) <= 20:
        existing["osm"] = osm_url
        continue
    name = tags.get("name") or tags.get("operator") or "Unnamed charging location"
    sockets = [tag.removeprefix("socket:") for tag, value in tags.items()
               if tag.startswith("socket:") and tag.count(":") == 1 and value != "no"]
    stations.append(dict(
        id=str(uuid5(NAMESPACE_URL, osm_url)), lat=lat, lon=lon, name=name,
        operator=tags.get("operator"), address=tags.get("addr:full"), locality=tags.get("addr:suburb"),
        category=category(name), access={"yes": "public", "customers": "restricted",
                                       "private": "restricted", "no": "restricted"}.get(tags.get("access"), "unknown"),
        connectors="; ".join(sockets) or None, power=None, source=osm_url, provenance="OpenStreetMap",
        observed=document["osm3s"]["timestamp_osm_base"],
    ))

for feature in features:
    points = feature["geometry"]
    lat = sum(p["lat"] for p in points) / len(points)
    lon = sum(p["lon"] for p in points) / len(points)
    for station in stations:
        if distance(lat, lon, station["lat"], station["lon"]) <= 100:
            station.setdefault("geometry", []).append(dict(
                id=feature["id"], type="building" if "building" in feature["tags"] else "road",
                points=[[p["lat"], p["lon"]] for p in points],
            ))
            assigned = tagged_category(feature["tags"])
            if assigned and station["category"] == "Unclassified" and contains(points, station["lat"], station["lon"]):
                station["category"] = assigned
                station["categoryBasis"] = "station lies inside a categorized OpenStreetMap footprint"

if not stations:
    raise ValueError("Empty Bengaluru snapshot")
snapshot = dict(source="EV Charge India and OpenStreetMap", license="ODbL 1.0", bounds=BOUNDS,
                timestamp=document["osm3s"]["timestamp_osm_base"], stations=stations)
output = Path("data/bengaluru-directory.json")
temporary = output.with_suffix(".tmp")
temporary.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
temporary.replace(output)
print(dict(stations=len(stations), osm=len(document["elements"]), geometry=len(features),
           categories=dict(Counter(row["category"] for row in stations)),
           missing_power=sum(row["power"] is None for row in stations)))
