"""Read listings from Boligsiden's public JSON API (the same one its website uses)."""
import time

import requests

API = "https://api.boligsiden.dk"
HEADERS = {"User-Agent": "house-search/1.0 (private, one request per second)"}
session = requests.Session()
session.headers.update(HEADERS)


def _get(path, **params):
    for attempt in range(4):
        r = session.get(API + path, params=params, timeout=30)
        if r.status_code in (429, 500, 502, 503, 504):
            time.sleep(2 ** attempt * 5)
            continue
        r.raise_for_status()
        time.sleep(1)  # be polite
        return r.json()
    r.raise_for_status()


def search(municipality, address_types, price_max, zip_codes=None):
    """Yield every open case for one municipality (optionally only some zip codes)."""
    page = 1
    # Boligsiden ignores a comma list of zip codes (0 hits); each zip must be its own zipCodes= parameter.
    extra = {"zipCodes": list(zip_codes)} if zip_codes else {}
    while True:
        data = _get(
            "/search/cases",
            **extra,
            addressTypes=",".join(address_types),
            municipalities=municipality,
            priceMax=price_max,
            per_page=50,
            page=page,
        )
        cases = data.get("cases") or []
        yield from cases
        if page * 50 >= (data.get("totalHits") or 0) or not cases:
            return
        page += 1


def address(address_id):
    return _get(f"/addresses/{address_id}")


def _best(image, width=1440):
    """Pick the largest image source up to `width` px wide."""
    srcs = sorted(image.get("imageSources") or [], key=lambda s: s["size"]["width"])
    ok = [s for s in srcs if s["size"]["width"] <= width] or srcs
    return ok[-1]["url"] if ok else None


def to_row(case):
    a = case.get("address") or {}
    zip_ = a.get("zip") or {}
    return {
        "id": case["caseID"],
        "address_id": a.get("addressID"),
        "address": f"{a.get('roadName', '')} {a.get('houseNumber', '')}".strip()
        + (f", {a['floor']}." if a.get("floor") else ""),
        "zip": zip_.get("zipCode") or a.get("zipCode"),
        "city": a.get("cityName"),
        "municipality": (a.get("municipality") or {}).get("name"),
        "kind": case.get("addressType"),
        "price": case.get("priceCash"),
        "living_area": case.get("housingArea"),
        "rooms": case.get("numberOfRooms"),
        "lot_area": case.get("lotArea"),
        "year_built": case.get("yearBuilt"),
        "energy_label": (case.get("energyLabel") or "")[:1].upper() or None,
        "monthly_expense": case.get("monthlyExpense"),
        "lat": (case.get("coordinates") or {}).get("lat"),
        "lon": (case.get("coordinates") or {}).get("lon"),
        "url": f"https://www.boligsiden.dk/adresse/{case.get('slugAddress') or a.get('slug')}",
        "images": [u for u in (_best(i) for i in (case.get("images") or [])) if u],
        "floor_plans": [u for u in (_best(i) for i in (case.get("floorPlanImages") or [])) if u],
        "realtor": (case.get("realtor") or {}).get("name"),
        "days_on_market": case.get("daysOnMarket"),
        "open_house": (case.get("nextOpenHouse") or {}).get("startsAt") if isinstance(case.get("nextOpenHouse"), dict) else None,
    }


def sale_after(addr, since_iso_date):
    """Return (amount, date) of the first registered sale on/after a date, else None."""
    regs = [r for r in (addr.get("registrations") or []) if r.get("type") == "normal" and r.get("date")]
    regs = [r for r in regs if r["date"] >= since_iso_date]
    if not regs:
        return None
    r = min(regs, key=lambda r: r["date"])
    return r.get("amount"), r["date"]
