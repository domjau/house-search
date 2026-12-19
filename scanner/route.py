"""Real bike routes (not straight lines) from each house to each workplace.

Uses the open-source OSRM engine with its bicycle profile on OpenStreetMap roads and paths,
hosted by FOSSGIS (routing.openstreetmap.de). One "table" request answers up to ~80 houses x all
workplaces at once, so a daily scan makes a handful of requests (their policy: max 1 request/second,
valid User-Agent, no heavy use, credit OpenStreetMap).
"""
import math
import time

import requests

from . import config

URL = "https://routing.openstreetmap.de/routed-bike/table/v1/driving/"
HEADERS = {"User-Agent": "house-search/1.0 (private family house search; github.com/domjau/house-search)"}
BATCH = 80
MAX_CROW_M = 15000  # don't route houses that are obviously too far to bike


def _crow(lat1, lon1, lat2, lon2):
    x = math.radians(lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2))
    y = math.radians(lat2 - lat1)
    return math.hypot(x, y) * 6371e3


def minutes(metres):
    return max(1, round(metres / 1000 / config.BIKE_KMH * 60))


def bike_all(rows):
    """Set row['bike'] = [{'who','place','m','min'}...] using real bike routes. Falls back to nothing on error."""
    work = config.WORKPLACES
    todo = [r for r in rows if r.get("lat") is not None and min(_crow(r["lat"], r["lon"], w[2], w[3]) for w in work) <= MAX_CROW_M]
    done = 0
    for i in range(0, len(todo), BATCH):
        part = todo[i:i + BATCH]
        coords = ";".join(f"{r['lon']:.6f},{r['lat']:.6f}" for r in part) + ";" + ";".join(f"{w[3]:.6f},{w[2]:.6f}" for w in work)
        src = ";".join(str(k) for k in range(len(part)))
        dst = ";".join(str(len(part) + k) for k in range(len(work)))
        try:
            r = requests.get(URL + coords, params={"sources": src, "destinations": dst, "annotations": "distance"}, headers=HEADERS, timeout=60)
            r.raise_for_status()
            dist = r.json()["distances"]
        except Exception as e:  # keep the scan going; the site falls back to an estimate
            print(f"bike routing failed for batch {i // BATCH}: {e}")
            time.sleep(1.5)
            continue
        for row, ds in zip(part, dist):
            if all(d is not None for d in ds):
                row["bike"] = [{"who": w[0], "place": w[1], "m": round(d), "min": minutes(d)} for w, d in zip(work, ds)]
                done += 1
        time.sleep(1.5)
    print(f"bike routes: {done} of {len(todo)} houses routed")
