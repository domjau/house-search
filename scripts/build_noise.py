"""Build data/noise_road_lden.geojson from the official EU road-noise maps for Denmark (Lden).

Sources (Miljøstyrelsen, INSPIRE, 2022 mapping, served as WFS by haleconnect.com):
  - "DK INSPIRE HH Noise Road - Major (Lden)": major roads outside the Copenhagen agglomeration
  - "DK INSPIRE HH Noise Road - Agglomeration (Lden)": all roads inside it (Gentofte, Gladsaxe, Lyngby...)
Polygons are noise bands (55-59, 60-64, ... dB). Outside every polygon is below 55 dB.

Run once (or when the noise map is updated, every 5 years):
    python scripts/build_noise.py
"""
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

import requests
from shapely.geometry import Polygon, MultiPolygon, box, mapping
from shapely.ops import unary_union

SOURCES = [
    "https://haleconnect.com/ows/services/org.223.d858fa85-509e-4000-99cf-c1d635fad150_wfs",  # major roads
    "https://haleconnect.com/ows/services/org.223.e7df8b1d-678e-41db-992e-d470e063e648_wfs",  # agglomeration
]
PAGE = 1000
BBOXES = [  # greater Copenhagen, in four tiles so each WFS request stays small
    (55.76, 12.15, 55.97, 12.42), (55.76, 12.42, 55.97, 12.70),
    (55.55, 12.15, 55.76, 12.42), (55.55, 12.42, 55.76, 12.70),
]
NS = {
    "wfs": "http://www.opengis.net/wfs/2.0",
    "gml": "http://www.opengis.net/gml/3.2",
    "hh": "http://inspire.ec.europa.eu/schemas/hh/5.0",
    "xlink": "http://www.w3.org/1999/xlink",
}
OUT = Path(__file__).resolve().parent.parent / "data" / "noise_road_lden.geojson"


def ring(el):
    nums = [float(x) for x in el.find(".//gml:posList", NS).text.split()]
    # EPSG:4258 axis order is lat, lon -> GeoJSON wants lon, lat
    return [(nums[i + 1], nums[i]) for i in range(0, len(nums), 2)]


def band_low(href):
    m = re.search(r"Lden(\d{2})(\d{2})?$", href)
    if m:
        return int(m.group(1))
    if "75" in href:
        return 75
    raise ValueError(href)


def pages():
    """Yield parsed WFS pages from every source."""
    for url, bbox in ((u, b) for u in SOURCES for b in BBOXES):
        start = 0
        while True:
            params = {
                "SERVICE": "WFS", "VERSION": "2.0.0", "REQUEST": "GetFeature",
                "TYPENAMES": "hh:EnvHealthDeterminantMeasure", "COUNT": PAGE, "STARTINDEX": start,
                "BBOX": ",".join(map(str, bbox)) + ",urn:ogc:def:crs:EPSG::4258",
            }
            root = ET.fromstring(requests.get(url, params=params, timeout=600).content)
            n = len(root.findall("wfs:member", NS))
            print(url[-45:], "start", start, "features", n)
            yield root
            if n < PAGE:
                break
            start += PAGE


def main():
    clip = unary_union([box(b[1], b[0], b[3], b[2]) for b in BBOXES])
    bands = {}
    members = (m for root in pages() for m in root.iterfind(".//hh:EnvHealthDeterminantMeasure", NS))
    for m in members:
        low = band_low(m.find("hh:category", NS).get(f"{{{NS['xlink']}}}href"))
        polys = []
        for patch in m.iterfind(".//gml:PolygonPatch", NS):
            ext = ring(patch.find("gml:exterior", NS))
            holes = [ring(i) for i in patch.iterfind("gml:interior", NS)]
            p = Polygon(ext, holes).buffer(0)
            if not p.is_empty:
                polys.append(p)
        if polys:
            bands.setdefault(low, []).extend(polys)
    features = []
    for low in sorted(bands):
        geom = unary_union(bands[low]).intersection(clip).simplify(0.00002)
        if geom.is_empty:
            continue
        features.append({"type": "Feature", "properties": {"lden_min": low}, "geometry": mapping(geom)})
        print(f"Lden {low}+: {geom.area * 1e4:.1f} (deg² x1e4)")
    OUT.write_text(json.dumps({"type": "FeatureCollection", "source": "Miljøstyrelsen, DK INSPIRE HH Noise Road - Major + Agglomeration (Lden), 2022 mapping", "features": features}, separators=(",", ":")))
    print("wrote", OUT, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
