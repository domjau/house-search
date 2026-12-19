"""Daily scan: fetch listings, enrich, save to Supabase, detect gone/sold, email a digest.

    python -m scanner.run            # full run (needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)
    python -m scanner.run --dry-run  # fetch + enrich + print, no database, no email
"""
import argparse
import datetime as dt
import json
import os
import sys

from . import boligsiden, config, geo, notify, route


def matches(row):
    return (
        (row.get("price") or 0) <= config.PRICE_MAX
        and (row.get("living_area") or 0) >= config.MIN_LIVING_AREA
        and (row.get("rooms") or 0) >= config.MIN_ROOMS
        and (row.get("station_m") or 1e9) <= config.MAX_STATION_M
    )


def fetch_all():
    rows = {}
    areas = [(m, None) for m in config.MUNICIPALITIES] + list(config.ZIP_AREAS)
    for m, zips in areas:
        n = 0
        for case in boligsiden.search(m, config.ADDRESS_TYPES, config.PRICE_MAX, zips):
            row = boligsiden.to_row(case)
            if row["lat"] is None:
                continue
            row["station_name"], row["station_m"] = geo.nearest_station(row["lat"], row["lon"])
            row["noise_db"] = geo.noise_lden(row["lat"], row["lon"])
            school, row["school_walk_m"] = geo.district_school(row["lat"], row["lon"])
            row["school_name"] = school and school["name"]
            row["school_id"] = school and school["osm"]
            g = (school or {}).get("grades") or {}
            row["school_grade"] = g.get("avg")
            row["school_rank"] = g.get("score_rank") or g.get("rank")
            row["school_rank_of"] = g.get("of")
            row["school_wellbeing"] = ((school or {}).get("wellbeing") or {}).get("Generel trivsel")
            row["matches"] = matches(row)
            rows[row["id"]] = row
            n += 1
        print(f"{m}{' ' + ','.join(zips) if zips else ''}: {n} listings")
    route.bike_all(list(rows.values()))
    return rows


def perfect(h):
    if (h.get("school_rank") or 10**6) > config.EMAIL_SCHOOL_TOP:
        return False
    if (h.get("station_m") or 10**9) > config.MAX_STATION_M:
        return False
    times = [m for _, m in notify.bike_times(h)]
    return bool(times) and max(times) <= config.BIKEABLE_MIN


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-email", action="store_true")
    ap.add_argument("--test-email", action="store_true", help="send a sample email with 3 houses from the database, no scan")
    args = ap.parse_args(argv)

    if args.test_email:
        from .supa import Supa
        db = Supa()
        sample = db.select("listings", select="*", matches="eq.true", gone_at="is.null", school_rank=f"lte.{config.EMAIL_SCHOOL_TOP}", order="school_rank.asc", limit="3")
        to = [m["email"] for m in db.select("members", select="email")]
        notify.send(to, "Sample: " + notify.subject(sample, [], []), notify.build(sample, [], [], os.environ.get("SITE_URL", "")))
        return 0

    rows = fetch_all()
    keep = [r for r in rows.values() if r["matches"]]
    print(f"{len(rows)} listings scanned, {len(keep)} match the criteria")
    if args.dry_run:
        for r in sorted(keep, key=lambda r: r["price"])[:10]:
            print(json.dumps({k: r[k] for k in ("address", "city", "price", "living_area", "rooms", "station_name", "station_m", "noise_db")}, ensure_ascii=False))
        return 0

    from .supa import Supa
    db = Supa()
    run = db.insert("scan_runs", {})
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    try:
        existing = {r["id"]: r for r in db.select("listings", select="id,price,price_history,gone_at,first_seen,sold_price,address_id,address,zip,city,url,images,living_area,rooms,station_name,station_m,matches,school_name,school_rank,school_rank_of,school_grade,school_wellbeing,school_walk_m,bike,lat,lon")}
        new, drops, upserts = [], [], []
        for r in rows.values():
            old = existing.get(r["id"])
            # Every scanned house is stored, so the website's filters can loosen the criteria too.
            # "matches" (our default criteria) still decides what goes in the morning email.
            r["last_seen"], r["gone_at"] = now, None
            if old is None:
                r["first_seen"] = now
                r["price_history"] = [{"date": now[:10], "price": r["price"]}]
                new.append(r)
            else:
                hist = old.get("price_history") or []
                if old.get("price") != r["price"]:
                    hist = hist + [{"date": now[:10], "price": r["price"]}]
                    if old.get("price") and r["price"] and r["price"] < old["price"]:
                        drops.append((r, old["price"] - r["price"]))
                r["price_history"] = hist
            upserts.append(r)
        db.upsert("listings", upserts)

        # Listings no longer on Boligsiden: mark gone, then look for a registered sale.
        gone_now = [o for i, o in existing.items() if i not in rows and not o.get("gone_at")]
        for o in gone_now:
            db.update("listings", {"id": o["id"]}, {"gone_at": now})
        cutoff = (dt.date.today() - dt.timedelta(days=config.SOLD_LOOKBACK_DAYS)).isoformat()
        sold = []
        for o in existing.values():
            if o["id"] in rows or o.get("sold_price") or not o.get("address_id"):
                continue
            if (o.get("first_seen") or "")[:10] < cutoff:
                continue
            sale = boligsiden.sale_after(boligsiden.address(o["address_id"]), (o.get("first_seen") or now)[:10])
            if sale:
                amount, date = sale
                db.update("listings", {"id": o["id"]}, {"sold_price": amount, "sold_date": date, "gone_at": o.get("gone_at") or now})
                sold.append({**o, "sold_price": amount})

        first_run = not existing
        new_matching = [r for r in new if r["matches"] and (r.get("days_on_market") or 0) <= 14]
        # The email only carries Perfect match houses (same as the ★ chip on the site):
        # top-25 school, S-train within 1.5 km, and both of you bike to work in 30 min or less.
        top = perfect
        new_matching = [r for r in new_matching if top(r)]
        drops = [(r, d) for r, d in drops if r["matches"] and top(r)]
        sold = [o for o in sold if o.get("matches", True) and top(o)]
        print(f"new: {len(new_matching)}, price drops: {len(drops)}, gone: {len(gone_now)}, sold: {len(sold)}")

        if first_run:
            print("First run: database filled, no email sent.")
        elif not args.no_email and (new_matching or drops or sold):
            body = notify.build(new_matching, drops, sold, os.environ.get("SITE_URL", ""))
            to = [m["email"] for m in db.select("members", select="email")]
            notify.send(to, notify.subject(new_matching, drops, sold), body)
        db.update("scan_runs", {"id": run["id"]}, {"finished_at": dt.datetime.now(dt.timezone.utc).isoformat(), "seen": len(rows), "new_count": len(new_matching), "gone_count": len(gone_now), "sold_count": len(sold)})
    except Exception as e:  # record the failure, then fail the job so GitHub shows it
        db.update("scan_runs", {"id": run["id"]}, {"error": repr(e)[:2000]})
        raise
    return 0


if __name__ == "__main__":
    sys.exit(main())
