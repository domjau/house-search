"""Build data/schools.json and data/school_districts.geojson.

Sources:
  - School districts: GeoDanmark GeoFA, FKG theme 5710 "Skoledistrikter" (municipalities' official data)
  - School locations and type: OpenStreetMap (amenity=school) via Overpass
  - Facilities near each school: GeoFA facilities (swimming pool, sports hall, pitches) + OSM
  - Grades and national ranking: uddannelsesstatistik.dk API (needs UDDANNELSESSTATISTIK_API_KEY)

Runs in GitHub Actions ("Build school data" workflow), which commits the result.
    python scripts/build_schools.py
"""
import difflib
import json
import os
import re
import sys
from pathlib import Path

import requests
from shapely.geometry import Point, mapping, shape

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scanner.geo import meters  # noqa: E402

DATA = Path(__file__).resolve().parent.parent / "data"
BBOX = (55.55, 12.15, 55.97, 12.70)  # lat/lon, greater Copenhagen
GEOFA = "https://geofa.geodanmark.dk/ows/fkg/fkg"
OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
# Greater Copenhagen. The house search itself only covers some of these (see scanner/config.py).
MUNICIPALITIES = {101: "København", 147: "Frederiksberg", 151: "Ballerup", 153: "Brøndby", 155: "Dragør", 157: "Gentofte",
                  159: "Gladsaxe", 161: "Glostrup", 163: "Herlev", 165: "Albertslund", 167: "Hvidovre", 169: "Høje-Taastrup",
                  173: "Lyngby-Taarbæk", 175: "Rødovre", 183: "Ishøj", 185: "Tårnby", 187: "Vallensbæk", 190: "Furesø",
                  201: "Allerød", 210: "Fredensborg", 219: "Hillerød", 223: "Hørsholm", 230: "Rudersdal", 240: "Egedal", 253: "Greve"}
FACILITY_TYPES = {"Svømmehal": "Swimming pool", "Idrætshal": "Sports hall", "Idrætsanlæg": "Sports grounds",
                  "Boldbane": "Football pitch", "Ketchersportsanlæg": "Tennis/padel", "Klatreanlæg": "Climbing",
                  "Naturskole": "Nature school", "Skøjtebane": "Ice rink", "Teater": "Theatre", "Rideanlæg": "Riding"}
NOT_SCHOOLS = ("dtu", "center for", "kriminalforsorg", "naturskole", "uddannelsescenter", "fgu", "sprogskole", "kursus", "tandklinik")
PRIVATE_WORDS = ("privatskole", "private", "friskole", "lille skole", "vidar", "rygaard", "busses skole", "sankt ", "skt. ", "waldorf", "lilleskole", "efterskole", "international", "rudolf steiner", "steinerskole",
                 "katedralskole", "institut", "gymnasium", "kostskole", "realskole", "akademi", "french", "deutsche", "montessori")


def wfs(layer):
    params = {"SERVICE": "WFS", "VERSION": "1.1.0", "REQUEST": "GetFeature", "TYPENAME": layer, "SRSNAME": "EPSG:4326",
              "OUTPUTFORMAT": "application/json", "BBOX": f"{BBOX[0]},{BBOX[1]},{BBOX[2]},{BBOX[3]},EPSG:4326"}
    r = requests.get(GEOFA, params=params, timeout=300)
    r.raise_for_status()
    return r.json()["features"]


def norm(name):
    n = (name or "").lower()
    for w in ("skoledistrikt", "skolen", "skole", "afdeling", "afd.", "  "):
        n = n.replace(w, " ")
    return re.sub(r"[^a-zæøå0-9 ]", " ", n).split()


def districts():
    out = []
    for f in wfs("fkg:fkg.t_5710_born_skole_dis"):
        p = f["properties"]
        if p.get("kommunekode") not in MUNICIPALITIES or p.get("udd_distrikt_type") != "Skole":
            continue
        start, end = p.get("starttrin_kode"), p.get("sluttrin_kode")
        if start not in (0, 11) and start is not None and start > 1:  # skip 7-9th / 10th-grade-only districts
            continue
        if end == 10 and start == 10:
            continue
        geom = shape(f["geometry"]).buffer(0)
        out.append({"name": p["udd_distrikt_navn"], "municipality": MUNICIPALITIES[p["kommunekode"]],
                    "grades": f"{p.get('starttrin') or ''}–{p.get('slutttrin') or ''}", "link": p.get("link") or None, "geom": geom})
    return out


def osm_schools():
    q = f"""[out:json][timeout:120];
(nwr["amenity"="school"]({BBOX[0]},{BBOX[1]},{BBOX[2]},{BBOX[3]}););
out center tags;"""
    import time
    for attempt in range(8):
        url = OVERPASS[attempt % len(OVERPASS)]
        try:
            r = requests.post(url, data={"data": q}, timeout=180, headers={"User-Agent": "house-search/1.0"})
            r.raise_for_status()
            r.json()
            break
        except Exception as ex:  # noqa: BLE001
            print("  overpass failed", url, ex)
            time.sleep(10)
    else:
        raise SystemExit("All Overpass servers failed")
    schools = []
    for el in r.json()["elements"]:
        t = el.get("tags", {})
        name = t.get("name")
        if not name:
            continue
        lat = el.get("lat") or el.get("center", {}).get("lat")
        lon = el.get("lon") or el.get("center", {}).get("lon")
        low = name.lower()
        op = (t.get("operator:type") or t.get("school:type") or "").lower()
        private = op in ("private", "privat") or any(w in low for w in PRIVATE_WORDS)
        if any(w in low for w in ("gymnasium", "hf", "erhvervs", "musikskole", "sprogcenter", "køreskole", "danseskole", "efterskole") + NOT_SCHOOLS):
            continue
        schools.append({"name": name, "lat": lat, "lon": lon, "public": not private, "website": t.get("website") or t.get("contact:website"),
                        "osm": f"{el['type']}/{el['id']}", "tags": {k: v for k, v in t.items() if k.startswith(("school", "isced", "sport", "music", "swimming"))}})
    return schools


def facilities():
    out = []
    for f in wfs("fkg:fkg.t_5800_fac_pkt"):
        p = f["properties"]
        label = FACILITY_TYPES.get(p.get("facil_ty"))
        if label and f.get("geometry"):
            pt = shape(f["geometry"]).representative_point()
            lon, lat = pt.x, pt.y
            out.append({"type": label, "name": p.get("navn") or label, "lat": lat, "lon": lon})
    return out


HIGHLIGHTS = {
    "Swimming": ["svømmehal", "svømning", "svømmebad"],
    "Music": ["musikklasse", "musiklinje", "musikprofil", "kor ", "skolekor", "band", "musikskole"],
    "Sports": ["idrætsklasse", "idrætsprofil", "sportsklasse", "talentklasse", "idrætsskole", "eliteidræt"],
    "Science & tech": ["science", "naturfag", "stem", "teknologi", "kodning", "makerspace", "fablab"],
    "International": ["international", "engelsksproget", "bilingual", "tosproget linje"],
    "Outdoor": ["udeskole", "naturskole", "skoleskov", "skolehave"],
    "Arts": ["billedkunst", "drama", "teaterklasse", "kreativ linje"],
}


def website_info(url):
    """Photo, short description, SFO and highlight keywords from a school's own website."""
    if not url:
        return {}
    if not url.startswith("http"):
        url = "https://" + url
    try:
        r = requests.get(url, timeout=20, headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml", "Accept-Language": "da,en;q=0.8"})
        r.raise_for_status()
    except Exception as ex:  # noqa: BLE001
        print("  website failed", url, ex)
        return {}
    page = r.text
    def meta(prop):
        m = re.search(r'<meta[^>]+(?:property|name)=["\']%s["\'][^>]+content=["\']([^"\']+)' % re.escape(prop), page, re.I) or \
            re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']%s["\']' % re.escape(prop), page, re.I)
        return m.group(1).strip() if m else None
    text = re.sub(r"<script.*?</script>|<style.*?</style>", " ", page, flags=re.S | re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    low = " " + re.sub(r"\s+", " ", text).lower() + " "
    image = meta("og:image")
    if image and image.startswith("/"):
        image = requests.compat.urljoin(r.url, image)
    return {
        "url": r.url,
        "image": image,
        "description": meta("og:description") or meta("description"),
        "sfo": any(w in low for w in (" sfo", "skolefritidsordning", "fritidsordning", "fritidshjem")),
        "highlights": [k for k, words in HIGHLIGHTS.items() if any(w in low for w in words)],
    }


def commons_photos(lat, lon, name, limit=4):
    """Photos taken at the school from Wikimedia Commons (free licences)."""
    try:
        r = requests.get("https://commons.wikimedia.org/w/api.php", timeout=30, headers={"User-Agent": "house-search/1.0 (private family project)"}, params={
            "action": "query", "format": "json", "generator": "geosearch", "ggsnamespace": 6, "ggsradius": 250,
            "ggscoord": f"{lat}|{lon}", "ggslimit": 30, "prop": "imageinfo", "iiprop": "url|extmetadata", "iiurlwidth": 900})
        pages = (r.json().get("query") or {}).get("pages", {}).values()
    except Exception as ex:  # noqa: BLE001
        print("  commons failed", ex)
        return []
    key = [w for w in norm(name) if len(w) > 3]
    out = []
    for p in pages:
        title = p["title"].lower()
        if not title.endswith((".jpg", ".jpeg", ".png", ".webp")):
            continue
        info = (p.get("imageinfo") or [{}])[0]
        relevant = any(k in title for k in key) or "skole" in title or "school" in title
        out.append((0 if relevant else 1, {"url": info.get("thumburl") or info.get("url"), "page": info.get("descriptionurl"),
                                         "credit": re.sub("<[^>]+>", "", ((info.get("extmetadata") or {}).get("Artist") or {}).get("value", ""))[:80]}))
    return [x for _, x in sorted(out, key=lambda t: t[0]) if _ == 0][:limit]


def district_schools(d, schools):
    """Public schools that serve a district: matched by name (each part of 'A/B/C'), else every public school inside it."""
    inside = [s for s in schools if s["public"] and d["geom"].buffer(0.003).contains(Point(s["lon"], s["lat"]))]
    if norm(d["name"]) == norm(d["municipality"]) or len(norm(d["name"])) == 0:
        return inside  # one district for the whole municipality: every public school in it (houses use the nearest)
    parts = [p for p in re.split(r"[/,]| og ", d["name"]) if norm(p)]
    found = []
    for part in parts:
        target = " ".join(norm(part))
        scored = sorted(((difflib.SequenceMatcher(None, target, " ".join(norm(s["name"]))).ratio(), s) for s in inside), key=lambda t: -t[0])
        if scored and scored[0][0] >= 0.6:
            found.append(scored[0][1])
    return found or inside


def geocode_school(d):
    """A district's school that is missing from OpenStreetMap: look its name up with Nominatim."""
    import time
    name = d["name"] if "skol" in d["name"].lower() else d["name"] + " Skole"
    time.sleep(1.1)  # Nominatim allows 1 request per second
    try:
        r = requests.get("https://nominatim.openstreetmap.org/search", timeout=30, headers={"User-Agent": "house-search/1.0 (private family project)"},
                         params={"q": f"{name}, {d['municipality']}", "countrycodes": "dk", "format": "json", "limit": 3})
        hits = r.json()
    except Exception as ex:  # noqa: BLE001
        print("  nominatim failed", name, ex)
        return None
    for h in hits:
        lat, lon = float(h["lat"]), float(h["lon"])
        if d["geom"].buffer(0.01).contains(Point(lon, lat)):
            return {"name": name, "lat": lat, "lon": lon, "public": True, "website": None, "osm": f"{h.get('osm_type', 'x')}/{h.get('osm_id', name)}",
                    "tags": {}, "facilities": [], "located_by": "address search"}
    return None


def match_district(d, schools):
    """Find the public school a district belongs to: by name, and it should be inside or near the district."""
    target = norm(d["name"])
    best, best_score = None, 0
    for s in schools:
        if not s["public"]:
            continue
        score = difflib.SequenceMatcher(None, " ".join(target), " ".join(norm(s["name"]))).ratio()
        inside = d["geom"].buffer(0.003).contains(Point(s["lon"], s["lat"]))
        score += 0.35 if inside else -0.5
        if score > best_score:
            best, best_score = s, score
    return best if best_score >= 0.75 else None


def grades(api_key):
    """National 9th-grade averages per school from uddannelsesstatistik.dk. Returns {institution name: {...}}."""
    if not api_key:
        print("No UDDANNELSESSTATISTIK_API_KEY: skipping grades.")
        return {}
    base = "https://api.uddannelsesstatistik.dk/Api/v1"
    h = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    body = {"område": "Grundskole", "emne": "Karakterer", "underemne": "Karaktergennemsnit",
            "nøgletal": ["Gennemsnit"], "detaljering": ["Institution", "Skoleår", "Institutionstype"], "formattering": "json"}
    r = requests.post(f"{base}/statistik", headers=h, json=body, timeout=300)
    if r.status_code != 200:
        print("Grades request failed:", r.status_code, r.text[:500])
        # Print the schema so the request can be adjusted.
        s = requests.post(f"{base}/skema", headers=h, json={"område": "Grundskole"}, timeout=120)
        print("Schema:", s.status_code, s.text[:3000])
        return {}
    rows = r.json()
    print("Grade rows:", len(rows), "example:", rows[:2])
    latest = max(str(x.get("Skoleår", "")) for x in rows)
    out = {}
    for x in rows:
        if str(x.get("Skoleår")) != latest:
            continue
        try:
            avg = float(str(x.get("Gennemsnit")).replace(",", "."))
        except ValueError:
            continue
        out[x["Institution"]] = {"avg": avg, "year": latest, "type": x.get("Institutionstype")}
    ranked = sorted((v for v in out.values() if (v["type"] or "").lower().startswith("folkeskol")), key=lambda v: -v["avg"])
    for i, v in enumerate(ranked):
        v["rank"], v["of"] = i + 1, len(ranked)
    return out


def main():
    ds = districts()
    print("districts:", len(ds))
    schools = osm_schools()
    print("OSM schools:", len(schools), "public:", sum(s["public"] for s in schools))
    facs = facilities()
    print("facilities:", len(facs))
    grade = grades(os.environ.get("UDDANNELSESSTATISTIK_API_KEY"))

    # Districts whose school is not in OpenStreetMap as a school
    for d in ds:
        if not district_schools(d, schools):
            extra = geocode_school(d)
            print("  missing school for", d["name"], "->", extra and extra["name"])
            if extra:
                schools.append(extra)

    for s in schools:
        if s["public"]:
            s["web"] = website_info(s.get("website"))
        near = [dict(f, m=round(meters(s["lat"], s["lon"], f["lat"], f["lon"]))) for f in facs]
        near = sorted((f for f in near if f["m"] <= 600), key=lambda f: f["m"])
        seen, s["facilities"] = set(), []
        for f in near:
            if f["type"] not in seen:
                seen.add(f["type"])
                s["facilities"].append({"type": f["type"], "name": f["name"], "m": f["m"]})
        if grade:
            key = difflib.get_close_matches(s["name"], list(grade), n=1, cutoff=0.8)
            if key:
                s["grades"] = grade[key[0]] | {"matched_name": key[0]}

    features = []
    for i, d in enumerate(ds):
        served = district_schools(d, schools)
        for s in served:
            s.setdefault("district_ids", []).append(i)
            s["municipality"] = d["municipality"]
        features.append({"type": "Feature", "properties": {"id": i, "name": d["name"], "municipality": d["municipality"], "grades": d["grades"],
                                                           "link": d["link"], "schools": [s["osm"] for s in served]},
                         "geometry": mapping(d["geom"].simplify(0.00005))})
        print(f"{d['municipality']:15} {d['name'][:40]:40} -> {', '.join(s['name'] for s in served) or '??'}")
    for s in schools:
        if s.get("district_ids"):
            s["photos"] = commons_photos(s["lat"], s["lon"], s["name"])

    (DATA / "school_districts.geojson").write_text(json.dumps({"type": "FeatureCollection", "source": "GeoDanmark GeoFA, FKG 5710", "features": features}, ensure_ascii=False, separators=(",", ":")))
    (DATA / "schools.json").write_text(json.dumps({"source": "OpenStreetMap, GeoFA, uddannelsesstatistik.dk", "schools": schools}, ensure_ascii=False, indent=1))
    print("wrote", len(features), "districts and", len(schools), "schools")


if __name__ == "__main__":
    main()
