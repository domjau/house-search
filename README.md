# House finder

A private website that shows houses for sale north of Copenhagen that match our criteria.
Every morning a GitHub job scans Boligsiden, adds S-train distance and official road noise to each
house, saves it in Supabase and emails a short digest.

**Website:** https://domjau.github.io/house-search/ (invite only)

## What it filters on

Set in [`scanner/config.py`](scanner/config.py):

| | |
|---|---|
| Area | Gentofte, Lyngby-Taarbæk, Gladsaxe, Rudersdal, Furesø, Hørsholm, Allerød |
| Type | Villa, terraced house |
| Price | up to 8.000.000 kr |
| Size | 100 m²+, 4+ rooms (≈ 3 bedrooms; Boligsiden counts the living room) |
| S-train | nearest station within 1.5 km (straight line) |
| Road noise | website hides 60 dB+ by default (official Lden map, 5 dB bands) |

## How it works

```
GitHub Actions (daily 05:00 UTC)
  └─ scanner/run.py
       ├─ Boligsiden API ─────────── listings, photos, floor plans, price
       ├─ data/s_tog_stations.json ── nearest S-train station
       ├─ data/noise_road_lden.geojson ─ road noise band at the address
       ├─ Boligsiden address registrations ─ sold price once registered (tinglyst)
       ├─ Supabase (Postgres) ─────── listings, votes, members
       └─ SMTP ───────────────────── morning email to everyone in `members`
web/ (GitHub Pages) ── Supabase login (magic link, invite only) + row-level security
supabase/functions/invite ── owner-only invite/remove
```

- **New:** first seen in the last 3 days and on the market ≤ 14 days.
- **Thumbs down** hides a house for you only. **Thumbs up** is shared; "Both like" shows when two people liked it.
- **Sold:** when a listing disappears it shows as off the market; when the sale is registered (usually a few weeks later) the sold price appears.
- **Price drops** are tracked in `price_history` and shown on the card and in the email.

## Noise data

`data/noise_road_lden.geojson` is built from Miljøstyrelsen's INSPIRE noise maps
("DK INSPIRE HH Noise Road – Major" and "– Agglomeration", Lden, 2022 mapping). It is a 5-yearly
dataset, so rebuild only when a new mapping is published: `python scripts/build_noise.py`.

## Run locally

```bash
pip install -r requirements.txt
python -m scanner.run --dry-run      # fetch and print, no database or email
```

## Setup (one time)

GitHub › Settings › Secrets and variables › Actions:

- `SUPABASE_SERVICE_ROLE_KEY` – Supabase › Project settings › API keys › service_role / secret key
- `SMTP_USER`, `SMTP_PASSWORD` – a Gmail address and an [app password](https://myaccount.google.com/apppasswords)

Supabase › Authentication › URL configuration: Site URL `https://domjau.github.io/house-search/`.
Supabase › Authentication › Sign In / Providers: turn off "Allow new users to sign up".

GitHub only runs scheduled jobs in repositories with activity in the last 60 days; if the morning
scan stops, run "Daily scan" once by hand from the Actions tab.
