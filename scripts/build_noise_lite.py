"""Make a small copy of the road-noise map for the website (simplified to ~25 m, 5 decimals)."""
import json
from shapely.geometry import shape, mapping

src = json.load(open("data/noise_road_lden.geojson"))
out = []
for f in src["features"]:
    g = shape(f["geometry"]).simplify(0.00025, preserve_topology=True)
    g = g.buffer(0)
    m = mapping(g)
    def rnd(c):
        return [rnd(x) for x in c] if isinstance(c[0], (list, tuple)) else [round(c[0], 5), round(c[1], 5)]
    m = {"type": m["type"], "coordinates": rnd(m["coordinates"])}
    out.append({"type": "Feature", "properties": f["properties"], "geometry": m})
json.dump({"type": "FeatureCollection", "features": out}, open("data/noise_lite.geojson", "w"), separators=(",", ":"))
