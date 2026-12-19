"""Distances to S-train stations and road-noise lookup, all from files in data/."""
import json
import math
from functools import lru_cache
from pathlib import Path

from shapely.geometry import Point, shape

DATA = Path(__file__).resolve().parent.parent / "data"


def meters(lat1, lon1, lat2, lon2):
    """Great-circle distance in metres."""
    r = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


@lru_cache
def stations():
    return json.loads((DATA / "s_tog_stations.json").read_text())["stations"]


def nearest_station(lat, lon):
    s = min(stations(), key=lambda s: meters(lat, lon, s["lat"], s["lon"]))
    return s["name"], round(meters(lat, lon, s["lat"], s["lon"]))


@lru_cache
def noise_bands():
    fc = json.loads((DATA / "noise_road_lden.geojson").read_text())
    bands = [(f["properties"]["lden_min"], shape(f["geometry"])) for f in fc["features"]]
    return sorted(bands, key=lambda b: -b[0])  # loudest first


def noise_lden(lat, lon):
    """Lower bound of the major-road Lden band at a point (55, 60, ... 75), or 0 if below 55 dB."""
    p = Point(lon, lat)
    for low, geom in noise_bands():
        if geom.contains(p):
            return low
    return 0


@lru_cache
def school_data():
    """School districts (polygons) and schools, from scripts/build_schools.py."""
    try:
        fc = json.loads((DATA / "school_districts.geojson").read_text())
        schools = {s["osm"]: s for s in json.loads((DATA / "schools.json").read_text())["schools"]}
    except FileNotFoundError:
        return [], {}
    return [(f["properties"], shape(f["geometry"])) for f in fc["features"]], schools


WALK_FACTOR = 1.3  # streets are longer than a straight line; good enough for "can the kids walk?"


def district_school(lat, lon):
    """The public district school for an address: (school dict, approx walking metres) or (None, None)."""
    districts, schools = school_data()
    p = Point(lon, lat)
    for props, geom in districts:
        if geom.contains(p):
            cands = [schools[o] for o in props["schools"] if o in schools]
            if not cands:
                return None, None
            s = min(cands, key=lambda s: meters(lat, lon, s["lat"], s["lon"]))
            return s, round(meters(lat, lon, s["lat"], s["lon"]) * WALK_FACTOR)
    return None, None
