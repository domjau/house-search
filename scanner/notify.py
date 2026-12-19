"""Morning email: new matches, price drops and sold houses, in the website's look.

Email clients are picky, so this is table-based HTML with inline styles only,
system fonts with Inter first, and no external CSS or scripts.
"""
import datetime as dt
import html
import math
import os
import smtplib
from email.message import EmailMessage
from email.utils import formataddr, make_msgid

from . import config

INK, INK2, MUTE, FAINT, LINE, BG, OK = "#1c1917", "#44403c", "#57534e", "#78716c", "#e7e5e4", "#fafaf9", "#166534"
AMBER, RED = "#b45309", "#b91c1c"
FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
KIND = {"villa": "Villa", "terraced house": "Terraced house"}


def kr(n):
    return f"{n:,.0f} kr".replace(",", ".") if n else "?"


def km(m):
    return f"{(m or 0) / 1000:.1f} km".replace(".", ",")


def e(s):
    return html.escape(str(s if s is not None else ""))


def noise_text(db):
    if db is None:
        return None
    if db == 0:
        return "Quiet road (under 55 dB)"
    return "75+ dB road noise" if db >= 75 else f"{int(db)}–{int(db) + 4} dB road noise"


def _pill(text, color=INK2, border=LINE):
    return (f'<span style="display:inline-block;margin:0 6px 6px 0;padding:4px 10px;border:1px solid {border};'
            f'border-radius:999px;font:500 12px/1.4 {FONT};color:{color};white-space:nowrap">{e(text)}</span>')


def _card(h, kind, extra=None):
    """One house. kind: 'new' | 'drop' | 'sold'."""
    img = (h.get("images") or [None])[0]
    plan = (h.get("floor_plans") or [None])[0]
    sold = kind == "sold"
    label = {"new": ("NEW", INK, "#ffffff", INK), "drop": ("PRICE DROP", OK, "#ffffff", OK), "sold": ("SOLD", "#ffffff", INK, INK)}[kind]
    badge = (f'<span style="display:inline-block;padding:3px 8px;border:1px solid {label[3]};border-radius:6px;background:{label[2]};'
             f'font:600 11px/1.3 {FONT};letter-spacing:.06em;color:{label[1]}">{label[0]}</span>')

    photo = ""
    if img:
        style = "display:block;width:100%;height:auto;border:0;border-radius:12px 12px 0 0"
        if sold:
            style += ";filter:grayscale(1);opacity:.85"
        photo = f'<tr><td><a href="{e(h["url"])}"><img src="{e(img)}" width="598" alt="Photo of {e(h["address"])}" style="{style}"></a></td></tr>'

    if sold:
        price = (f'<div style="font:400 13px/1.4 {FONT};color:{FAINT};text-decoration:line-through">Asking {kr(h.get("price"))}</div>'
                 f'<div style="font:600 22px/1.25 {FONT};color:{INK};letter-spacing:-.01em">Sold for {kr(h.get("sold_price"))}</div>')
    elif kind == "drop":
        price = (f'<div style="font:600 22px/1.25 {FONT};color:{INK};letter-spacing:-.01em">{kr(h.get("price"))}'
                 f' <span style="font:500 14px {FONT};color:{OK}">−{kr(extra)}</span></div>')
    else:
        price = f'<div style="font:600 22px/1.25 {FONT};color:{INK};letter-spacing:-.01em">{kr(h.get("price"))}</div>'

    school = school_block(h)
    facts = " · ".join(x for x in [
        f"{h['living_area']} m²" if h.get("living_area") else None,
        f"{h['rooms']} rooms" if h.get("rooms") else None,
        f"{h['lot_area']} m² lot" if h.get("lot_area") else None,
        f"built {h['year_built']}" if h.get("year_built") else None,
        f"energy {h['energy_label']}" if h.get("energy_label") else None,
    ] if x)

    pills = ""
    if h.get("station_name"):
        pills += _pill(f"S-train {h['station_name']} · {km(h.get('station_m'))}")
    nt = noise_text(h.get("noise_db"))
    if nt:
        pills += _pill(nt, color=OK if h.get("noise_db") == 0 else INK2)
    if h.get("school_walk_m") and h["school_walk_m"] <= 1500:
        pills += _pill(f"School {km(h['school_walk_m'])} walk", color=OK)
    for who, mins in bike_times(h):
        color = OK if mins <= config.BIKE_PERFECT_MIN else AMBER if mins <= config.BIKEABLE_MIN else RED
        pills += _pill(f"{who} bikes {mins} min", color=color)
    if plan and not sold:
        pills += f'<a href="{e(plan)}" style="text-decoration:none">{_pill("Floor plan ↗")}</a>'

    place = f"{e(h.get('zip') or '')} {e(h.get('city') or '')} · {e(KIND.get(h.get('kind'), h.get('kind') or ''))}"
    return f"""
<tr><td style="padding:0 0 20px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid {LINE};border-radius:12px;border-collapse:separate">
    {photo}
    <tr><td style="padding:16px 20px 18px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="font:600 15px/1.35 {FONT};color:{INK}">{e(h['address'])}<div style="font:400 13px/1.4 {FONT};color:{MUTE}">{place}</div></td>
        <td align="right" valign="top" style="padding-left:12px">{badge}</td>
      </tr></table>
      <div style="height:12px;line-height:12px">&nbsp;</div>
      {price}
      <div style="font:400 13px/1.5 {FONT};color:{INK2};padding:4px 0 10px">{e(facts)}</div>
      {school}
      <div>{pills}</div>
      <div style="height:8px;line-height:8px">&nbsp;</div>
      <a href="{e(h['url'])}" style="font:600 13px/1.4 {FONT};color:{INK};text-decoration:underline">Open listing →</a>
    </td></tr>
  </table>
</td></tr>"""


def top_label(rank):
    for n in (10, 25, 50, 100, 200):
        if rank and rank <= n:
            return f"Top {n} in Denmark"
    return None


def bike_times(h):
    """Estimated bike minutes to each workplace: straight line x 1.3, at config.BIKE_KMH."""
    if h.get("bike"):
        return [(b["who"], b["min"]) for b in h["bike"]]
    if h.get("lat") is None or h.get("lon") is None:
        return []
    out = []
    for who, _place, lat, lon in config.WORKPLACES:
        x = math.radians(lon - h["lon"]) * math.cos(math.radians((lat + h["lat"]) / 2))
        y = math.radians(lat - h["lat"])
        metres = math.hypot(x, y) * 6371e3 * 1.3
        out.append((who, max(1, round(metres / 1000 / config.BIKE_KMH * 60))))
    return out


def school_block(h):
    """How good the district school is, in one glance."""
    if not h.get("school_name"):
        return ""
    rank, of = h.get("school_rank"), h.get("school_rank_of")
    dk = lambda v: f"{float(v):.1f}".replace(".", ",")
    bits = [f"#{rank} of {of} public schools" if rank and of else None,
            f"exams {dk(h['school_grade'])}" if h.get("school_grade") else None,
            f"well-being {dk(h['school_wellbeing'])}/5" if h.get("school_wellbeing") else None,
            f"{max(1, round(h['school_walk_m'] / 80))} min walk" if h.get("school_walk_m") else None]
    label = top_label(rank)
    tag = (f'<span style="display:inline-block;font:600 11px/1 {FONT};color:#ffffff;background:{OK};border-radius:6px;padding:4px 7px;margin-left:6px;vertical-align:1px">{e(label.upper())}</span>'
           if label else "")
    return (f'<div style="background:{BG};border-radius:10px;padding:10px 12px;margin:0 0 10px">'
            f'<div style="font:600 13px/1.4 {FONT};color:{INK}">School: {e(h["school_name"])}{tag}</div>'
            f'<div style="font:400 12px/1.5 {FONT};color:{MUTE}">{e(" · ".join(b for b in bits if b))}</div></div>')


def _section(title, count_text, cards):
    return f"""
<tr><td style="padding:12px 0 12px">
  <div style="font:600 13px/1.4 {FONT};color:{INK};letter-spacing:.06em;text-transform:uppercase">{e(title)}
  <span style="font-weight:400;color:{FAINT};letter-spacing:0;text-transform:none">&nbsp;{e(count_text)}</span></div>
</td></tr>{cards}"""


def summary_text(new, drops, sold):
    parts = []
    if new:
        parts.append(f"{len(new)} new {'house' if len(new) == 1 else 'houses'}")
    if drops:
        parts.append(f"{len(drops)} price {'drop' if len(drops) == 1 else 'drops'}")
    if sold:
        parts.append(f"{len(sold)} sold")
    return ", ".join(parts[:-1]) + (" and " if len(parts) > 1 else "") + parts[-1]


def subject(new, drops, sold):
    s = summary_text(new, drops, sold)
    return s[0].upper() + s[1:]


def build(new, drops, sold, site_url, today=None):
    if not (new or drops or sold):
        return None
    today = today or dt.date.today()
    date = f"{DAYS[today.weekday()]} {today.day} {MONTHS[today.month - 1]}"
    summary = summary_text(new, drops, sold)
    preheader = summary + " north of Copenhagen."

    body = ""
    if new:
        body += _section("New today", str(len(new)), "".join(_card(h, "new") for h in new[:12]))
        if len(new) > 12:
            body += f'<tr><td style="padding:0 0 20px;font:400 13px {FONT};color:{MUTE}">and {len(new) - 12} more on the website.</td></tr>'
    if drops:
        body += _section("Cheaper", str(len(drops)), "".join(_card(h, "drop", d) for h, d in drops[:8]))
    if sold:
        body += _section("Sold", str(len(sold)), "".join(_card(h, "sold") for h in sold[:8]))

    button = (f'<a href="{e(site_url)}" style="display:inline-block;padding:13px 22px;background:{INK};color:#ffffff;'
              f'border-radius:10px;font:600 14px/1 {FONT};text-decoration:none">Open House finder</a>') if site_url else ""

    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><title>House finder</title></head>
<body style="margin:0;padding:0;background:{BG}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">{e(preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{BG}"><tr><td align="center" style="padding:28px 16px 40px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
  <tr><td style="padding:0 0 22px;border-bottom:1px solid {LINE}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="font:600 18px/1.3 {FONT};color:{INK}"><img src="{e(site_url.rstrip('/'))}/icon-180.png" width="28" height="28" alt="" style="vertical-align:middle;border-radius:7px;margin-right:8px">House finder</td>
      <td align="right" style="font:400 13px/1.3 {FONT};color:{MUTE}">{e(date)}</td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:26px 0 8px">
    <div style="font:600 26px/1.25 {FONT};color:{INK};letter-spacing:-.02em">{e(summary[0].upper() + summary[1:])}</div>
    <div style="font:400 14px/1.55 {FONT};color:{MUTE};padding-top:6px">Matching your search: up to 8 million kr, 100 m²+, 3+ bedrooms, a top-25 school in Denmark, S-train within 1,5 km, and both of you bike to work in 30 minutes or less (Perfect match).</div>
    <div style="height:18px;line-height:18px">&nbsp;</div>{button}
    <div style="height:18px;line-height:18px">&nbsp;</div>
  </td></tr>
  {body}
  <tr><td style="padding:20px 0 0;border-top:1px solid {LINE};font:400 12px/1.6 {FONT};color:{FAINT}">
    Scanned this morning from Boligsiden. Road noise from Miljøstyrelsen's noise map.<br>
    You get this because you're invited to House finder. Vote and comment on the website.
  </td></tr>
</table></td></tr></table></body></html>"""


def send(to, subject, body_html):
    host = os.environ.get("SMTP_HOST", "smtp.gmail.com")
    user, pwd = os.environ.get("SMTP_USER"), os.environ.get("SMTP_PASSWORD")
    if not (user and pwd and to):
        print("Email not configured or no recipients, skipping.")
        return False
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr(("House finder", user))
    msg["To"] = user
    msg["Bcc"] = ", ".join(to)
    msg["Message-ID"] = make_msgid(domain=user.split("@")[-1])
    msg.set_content(subject + "\n\nOpen this email in an app that shows HTML, or visit " + os.environ.get("SITE_URL", "the website") + ".")
    msg.add_alternative(body_html, subtype="html")
    with smtplib.SMTP_SSL(host, int(os.environ.get("SMTP_PORT", "465"))) as s:
        s.login(user, pwd)
        s.send_message(msg)
    print(f"Emailed {len(to)} people.")
    return True
