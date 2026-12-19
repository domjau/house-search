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
                        "osm": f"{el['type']}/{el['id']}", "area": t.get("addr:city") or t.get("addr:suburb"), "tags": {k: v for k, v in t.items() if k.startswith(("school", "isced", "sport", "music", "swimming"))}})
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
    import time
    for attempt in range(4):
        try:
            r = requests.get("https://commons.wikimedia.org/w/api.php", timeout=30, headers={"User-Agent": "house-search/1.0 (https://github.com/domjau/house-search)"}, params={
                "action": "query", "format": "json", "generator": "geosearch", "ggsnamespace": 6, "ggsradius": 250,
                "ggscoord": f"{lat}|{lon}", "ggslimit": 30, "prop": "imageinfo", "iiprop": "url|extmetadata", "iiurlwidth": 900})
            pages = (r.json().get("query") or {}).get("pages", {}).values()
            break
        except Exception as ex:  # noqa: BLE001
            print("  commons failed", r.status_code if "r" in locals() else "", ex)
            time.sleep(5 * (attempt + 1))
    else:
        return []
    time.sleep(0.5)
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


API = "https://api.uddannelsesstatistik.dk/Api/v1/statistik"


def _stat(api_key, emne, underemne, measure, years=None):
    body = {"område": "GS", "emne": emne, "underemne": underemne, "nøgletal": [f"[Measures].[{measure}]"],
            "detaljering": ["[Institution].[Institution]", "[Institution].[Institutionsnummer]", "[Institution].[Institutionstype]",
                            "[Institution].[Beliggenhedskommune]", "[Skoleår].[Skoleår]"],
            "indlejret": False, "medTabelData": True}
    if years:
        body["filtre"] = {"[Skoleår].[Skoleår]": years}
    r = requests.post(API, headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}, json=body, timeout=300)
    r.raise_for_status()
    out = []
    for x in r.json():
        row = {k.split("].[")[-1].strip("[]"): v for k, v in x.items()}
        try:
            row["value"] = float(str(row.pop(measure)).replace(",", "."))
        except (KeyError, ValueError):
            continue
        out.append(row)
    return out


def school_stats(api_key):
    """Exam averages (9th grade, bound exams), national rank and pupil numbers from uddannelsesstatistik.dk.
    Returns a list of {name, number, municipality, avg, year, history, rank, of, pupils}."""
    if not api_key:
        print("No UDDANNELSESSTATISTIK_API_KEY: skipping grades.")
        return []
    try:
        rows = _stat(api_key, "KARA", "KARAGNS", "Gennemsnit i bundne 9.-klasseprøver")
        pupils = _stat(api_key, "ELEV", "ELEVEX", "Antal elever")
    except Exception as ex:  # noqa: BLE001
        print("Grades request failed:", ex)
        return []
    years = sorted({r["Skoleår"] for r in rows})
    latest, recent = years[-1], years[-3:]
    by = {}
    for r in rows:
        if r["Institutionstype"] != "Folkeskoler":
            continue
        e = by.setdefault(r["Institutionsnummer"], {"name": r["Institution"], "number": r["Institutionsnummer"],
                                                    "municipality": r["Beliggenhedskommune"], "history": {}})
        e["history"][r["Skoleår"]] = r["value"]
    for e in by.values():
        e["avg"] = e["history"].get(latest)
        e["year"] = latest
        last3 = [e["history"][y] for y in recent if y in e["history"]]
        e["avg3"] = round(sum(last3) / len(last3), 2) if last3 else None
    ranked = sorted((e for e in by.values() if e["avg"] is not None), key=lambda e: -e["avg"])
    for i, e in enumerate(ranked):
        # Ties share a rank: "#3" for every school with the same average as the 3rd.
        e["rank"] = next(j for j, o in enumerate(ranked) if o["avg"] == e["avg"]) + 1
        e["of"] = len(ranked)
    # Well-being (trivsel): national pupil survey, 1-5 scale, per indicator.
    try:
        body = {"område": "GS", "emne": "TRIV", "underemne": "TRIVIND", "nøgletal": ["[Measures].[Indikatorsvar]"],
                "detaljering": ["[Institution].[Institutionsnummer]", "[Trivselsindikator].[Trivselsindikator]", "[Skoleår].[Skoleår]"],
                "filtre": {"[Skoleår].[Skoleår]": years[-2:]}, "indlejret": False, "medTabelData": True}
        r = requests.post(API, headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}, json=body, timeout=300)
        r.raise_for_status()
        triv = {}
        for x in r.json():
            row = {k.split("].[")[-1].strip("[]"): v for k, v in x.items()}
            try:
                val = float(str(row["Indikatorsvar"]).replace(",", "."))
            except ValueError:
                continue
            triv.setdefault(row["Institutionsnummer"], {}).setdefault(row["Skoleår"], {})[row["Trivselsindikator"]] = val
        for num, by_year in triv.items():
            if num in by:
                y = max(by_year)
                by[num]["wellbeing"] = {"year": y, **{k: by_year[y][k] for k in by_year[y]}}
        print("Well-being for", sum(1 for e in by.values() if "wellbeing" in e), "schools")
    except Exception as ex:  # noqa: BLE001
        print("Well-being request failed:", ex)
    # Overall school score: 70% exam results, 30% general well-being, as national percentiles.
    def pct(vals):
        vals = sorted(vals)
        return lambda v: sum(1 for x in vals if x <= v) / len(vals)
    exams = pct([e["avg"] for e in by.values() if e.get("avg") is not None])
    wb = [e["wellbeing"].get("Generel trivsel") for e in by.values() if e.get("wellbeing", {}).get("Generel trivsel") is not None]
    wbp = pct(wb) if wb else None
    for e in by.values():
        if e.get("avg") is None:
            continue
        g = e.get("wellbeing", {}).get("Generel trivsel")
        e["score"] = round(100 * (0.7 * exams(e["avg"]) + 0.3 * (wbp(g) if (wbp and g is not None) else exams(e["avg"]))))
    scored = sorted((e for e in by.values() if "score" in e), key=lambda e: -e["score"])
    for e in scored:
        e["score_rank"] = next(j for j, o in enumerate(scored) if o["score"] == e["score"]) + 1
    extra_stats(api_key, by)
    national_percentiles(by)
    pv = [int(p["value"]) for p in pupils if p["Skoleår"] == max(x["Skoleår"] for x in pupils) and p.get("Institutionstype", "Folkeskoler") == "Folkeskoler" and p["value"] >= 50]
    if pv:
        NATIONAL["pupils"] = {"avg": round(sum(pv) / len(pv))}
    pyears = sorted({p["Skoleår"] for p in pupils})
    for p in pupils:
        if p["Skoleår"] == pyears[-1] and p["Institutionsnummer"] in by and p["value"] >= 50:  # tiny counts are data errors
            by[p["Institutionsnummer"]]["pupils"] = int(p["value"])
            by[p["Institutionsnummer"]]["pupils_year"] = pyears[-1]
    print(f"Grades: {len(ranked)} public schools ranked for {latest}")
    return list(by.values())


def _rows(api_key, emne, underemne, measures, details, filters=None):
    """Generic uddannelsesstatistik query: list of {short column name: value}."""
    body = {"område": "GS", "emne": emne, "underemne": underemne, "nøgletal": [f"[Measures].[{m}]" for m in measures],
            "detaljering": details, "indlejret": False, "medTabelData": True}
    if filters:
        body["filtre"] = filters
    r = requests.post(API, headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}, json=body, timeout=300)
    r.raise_for_status()
    return [{k.split("].[")[-1].strip("[]"): v for k, v in x.items()} for x in r.json()]


def _num(v):
    try:
        return float(str(v).replace(",", ".").replace("%", "").strip())
    except (TypeError, ValueError):
        return None


def _latest(rows, year_key, value_key):
    """{institution number: value} for each school's most recent year."""
    out = {}
    for r in rows:
        v = _num(r.get(value_key))
        if v is None:
            continue
        n, y = r["Institutionsnummer"], r[year_key]
        if n not in out or y > out[n][0]:
            out[n] = (y, v)
    return out


def extra_stats(api_key, by):
    """More facts per school: absence, qualified teachers, pupils per teacher, and how much
    the school lifts pupils compared with their social background (socioeconomic reference)."""
    jobs = {
        "absence": ("ELEVFRAV", "FRAVAAR", "Gennemsnitligt fravær per skoleår", "Skoleår", "[Tid].[Skoleår]"),
        "qualified_teachers": ("KOMP", "KOMPEX", "Med kompetence andel", "Skoleår", "[Skoleår].[Skoleår]"),
        "pupils_per_teacher": ("PERS", "ELEVERAARSVAERK", "Elever pr lærerårsværk", "Skoleår", "[Skoleår].[Skoleår]"),
    }
    for key, (emne, under, measure, ykey, ydetail) in jobs.items():
        try:
            rows = _rows(api_key, emne, under, [measure], ["[Institution].[Institutionsnummer]", ydetail])
            got = _latest(rows, ykey, measure)
            for n, (y, v) in got.items():
                if n in by:
                    by[n][key] = {"value": v, "year": y}
            print(f"{key}: {sum(1 for n in got if n in by)} schools")
        except Exception as ex:  # noqa: BLE001
            print(f"{key} request failed:", ex)
    try:
        rows = _rows(api_key, "SOCR", "SOCREF3ÅR", ["Karakter - 3-årig", "Soc_ref - 3-årig", "Forskel - 3-årig", "Signifikant - 3-årig"],
                     ["[Institution].[Institutionsnummer]", "[Skoleår].[Skoleårsinterval (3-årig)]"])
        latest = {}
        for r in rows:
            n, y = r["Institutionsnummer"], r["Skoleårsinterval (3-årig)"]
            if _num(r.get("Forskel - 3-årig")) is None:
                continue
            if n not in latest or y > latest[n]["years"]:
                latest[n] = {"years": y, "grade": _num(r.get("Karakter - 3-årig")), "expected": _num(r.get("Soc_ref - 3-årig")),
                             "difference": _num(r.get("Forskel - 3-årig")), "significant": str(r.get("Signifikant - 3-årig", "")).strip()}
        for n, v in latest.items():
            if n in by:
                by[n]["lift"] = v
        print(f"socioeconomic reference: {sum(1 for n in latest if n in by)} schools")
    except Exception as ex:  # noqa: BLE001
        print("socioeconomic reference request failed:", ex)


NATIONAL = {}


def national_percentiles(by):
    """For each measure: where every school sits among Danish public schools (0-100, higher = better),
    plus the national median, so the website can draw 'compared with Denmark' bars."""
    measures = {
        "exams": (lambda e: e.get("avg"), True),
        "wellbeing": (lambda e: (e.get("wellbeing") or {}).get("Generel trivsel"), True),
        "social": (lambda e: (e.get("wellbeing") or {}).get("Social trivsel"), True),
        "calm": (lambda e: (e.get("wellbeing") or {}).get("Ro og orden"), True),
        "learning": (lambda e: (e.get("wellbeing") or {}).get("Faglig trivsel"), True),
        "support": (lambda e: (e.get("wellbeing") or {}).get("Støtte og inspiration"), True),
        "absence": (lambda e: (e.get("absence") or {}).get("value"), False),
        "teachers": (lambda e: (e.get("qualified_teachers") or {}).get("value"), True),
        "ppt": (lambda e: (e.get("pupils_per_teacher") or {}).get("value"), False),  # fewer pupils per teacher = better
    }
    for key, (get, higher) in measures.items():
        vals = sorted(v for v in (get(e) for e in by.values()) if v is not None)
        if not vals:
            continue
        mean = sum(vals) / len(vals)
        below = (sum(1 for x in vals if x < mean) + 0.5 * sum(1 for x in vals if x == mean)) / len(vals)
        # avg_pct: where a school exactly at the Danish average would sit on the same 0-100 (higher = better) scale
        NATIONAL[key] = {"avg": round(mean, 2), "median": vals[len(vals) // 2], "min": vals[0], "max": vals[-1], "n": len(vals),
                         "avg_pct": round(100 * (below if higher else 1 - below))}
        for e in by.values():
            v = get(e)
            if v is None:
                continue
            below = sum(1 for x in vals if x < v) + 0.5 * sum(1 for x in vals if x == v)
            p = below / len(vals)
            e.setdefault("pct", {})[key] = round(100 * (p if higher else 1 - p))


def match_stats(school, stats):
    """Find a school's official statistics by name within its municipality."""
    words = " ".join(norm(school["name"]))
    best, score = None, 0
    for e in stats:
        if school.get("municipality") and e["municipality"] != school["municipality"]:
            continue
        r = difflib.SequenceMatcher(None, words, " ".join(norm(e["name"]))).ratio()
        if r > score:
            best, score = e, r
    return best if score >= 0.75 else None


def main():
    ds = districts()
    print("districts:", len(ds))
    schools = osm_schools()
    print("OSM schools:", len(schools), "public:", sum(s["public"] for s in schools))
    facs = facilities()
    print("facilities:", len(facs))
    stats = school_stats(os.environ.get("UDDANNELSESSTATISTIK_API_KEY"))

    # Districts whose school is not in OpenStreetMap as a school
    for d in ds:
        if not district_schools(d, schools):
            extra = geocode_school(d)
            print("  missing school for", d["name"], "->", extra and extra["name"])
            if extra:
                schools.append(extra)

    # Many schools have no website in OpenStreetMap; the municipality's district data often links to it.
    for d in ds:
        served = district_schools(d, schools)
        if d["link"] and len(served) == 1 and not served[0].get("website") and "/get/" not in d["link"]:
            served[0]["website"] = d["link"]

    from concurrent.futures import ThreadPoolExecutor
    pub = [s for s in schools if s["public"]]
    with ThreadPoolExecutor(12) as pool:  # school websites are slow; fetch several at once
        for s, info in zip(pub, pool.map(lambda s: website_info(s.get("website")), pub)):
            s["web"] = info
    for s in schools:
        near = [dict(f, m=round(meters(s["lat"], s["lon"], f["lat"], f["lon"]))) for f in facs]
        near = sorted((f for f in near if f["m"] <= 600), key=lambda f: f["m"])
        seen, s["facilities"] = set(), []
        for f in near:
            if f["type"] not in seen:
                seen.add(f["type"])
                s["facilities"].append({"type": f["type"], "name": f["name"], "m": f["m"]})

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
    if stats:
        add_grades(schools, stats)
    else:  # no API key here: keep the grades we already had
        try:
            old = {x["osm"]: x for x in json.loads((DATA / "schools.json").read_text())["schools"]}
        except FileNotFoundError:
            old = {}
        for s in schools:
            for k in ("grades", "pupils", "pupils_year", "wellbeing", "absence", "qualified_teachers", "pupils_per_teacher", "lift", "pct"):
                if k in old.get(s["osm"], {}):
                    s[k] = old[s["osm"]][k]
    for s in schools:  # one at a time: Wikimedia rate-limits parallel requests
        if s.get("district_ids"):
            s["photos"] = commons_photos(s["lat"], s["lon"], s["name"])

    (DATA / "school_districts.geojson").write_text(json.dumps({"type": "FeatureCollection", "source": "GeoDanmark GeoFA, FKG 5710", "features": features}, ensure_ascii=False, separators=(",", ":")))
    national = NATIONAL
    if not national:  # no API key: keep last national figures
        try:
            national = json.loads((DATA / "schools.json").read_text()).get("national", {})
        except FileNotFoundError:
            national = {}
    (DATA / "schools.json").write_text(json.dumps({"source": "OpenStreetMap, GeoFA, uddannelsesstatistik.dk", "national": national, "schools": schools}, ensure_ascii=False, indent=1))
    print("wrote", len(features), "districts and", len(schools), "schools")


def add_grades(schools, stats):
    unmatched = []
    for s in schools:
        if not s["public"]:
            continue
        e = match_stats(s, stats)
        if e:
            s["grades"] = {k: e[k] for k in ("avg", "avg3", "year", "history", "rank", "of", "score", "score_rank") if k in e} | {"official_name": e["name"]}
            for k in ("wellbeing", "absence", "qualified_teachers", "pupils_per_teacher", "lift", "pct"):
                if e.get(k):
                    s[k] = e[k]
            if e.get("pupils"):
                s["pupils"], s["pupils_year"] = e["pupils"], e["pupils_year"]
        elif s.get("district_ids"):
            unmatched.append(s["name"])
    print("No grades found for:", ", ".join(unmatched) or "none")


def grades_only():
    """Refresh only grades/pupils in data/schools.json (no OSM / website / photo fetching)."""
    path = DATA / "schools.json"
    data = json.loads(path.read_text())
    stats = school_stats(os.environ.get("UDDANNELSESSTATISTIK_API_KEY"))
    if stats:
        add_grades(data["schools"], stats)
        data["national"] = NATIONAL
        path.write_text(json.dumps(data, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    grades_only() if "--grades-only" in sys.argv else main()
