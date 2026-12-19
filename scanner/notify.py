"""Morning email with new matches, price drops and sold houses. Sent via SMTP (e.g. Gmail app password)."""
import html
import os
import smtplib
from email.message import EmailMessage


def kr(n):
    return f"{n:,.0f} kr".replace(",", ".") if n else "?"


def _row(h, note=""):
    img = (h.get("images") or [None])[0]
    pic = f'<img src="{img}" width="160" height="107" style="object-fit:cover;border-radius:8px;display:block" alt="">' if img else ""
    return f"""<tr><td style="padding:10px 12px 10px 0;vertical-align:top">{pic}</td>
<td style="padding:10px 0;vertical-align:top;font:14px/1.45 -apple-system,Segoe UI,sans-serif;color:#1c1917">
<b>{html.escape(h['address'])}</b>, {html.escape(str(h.get('zip') or ''))} {html.escape(h.get('city') or '')}<br>
<span style="font-size:16px;font-weight:600">{kr(h.get('price'))}</span> {note}<br>
<span style="color:#57534e">{h.get('living_area')} m² · {h.get('rooms')} rooms · S-train {h.get('station_name')} {round((h.get('station_m') or 0) / 100) / 10} km</span><br>
<a href="{h['url']}" style="color:#1c1917">Open listing</a></td></tr>"""


def build(new, drops, sold, site_url):
    parts = []
    if new:
        parts.append(f"<h2 style='font:600 18px sans-serif'>{len(new)} new</h2><table>" + "".join(_row(h) for h in new) + "</table>")
    if drops:
        parts.append("<h2 style='font:600 18px sans-serif'>Price drops</h2><table>" +
                     "".join(_row(h, f"<span style='color:#166534'>−{kr(d)}</span>") for h, d in drops) + "</table>")
    if sold:
        parts.append("<h2 style='font:600 18px sans-serif'>Sold</h2><table>" +
                     "".join(_row(h, f"· sold for <b>{kr(h.get('sold_price'))}</b>") for h in sold) + "</table>")
    if not parts:
        return None
    link = f"<p style='font:14px sans-serif'><a href='{site_url}'>Open House finder</a></p>" if site_url else ""
    return "<div style='max-width:600px'>" + "".join(parts) + link + "</div>"


def send(to, subject, body_html):
    host = os.environ.get("SMTP_HOST", "smtp.gmail.com")
    user, pwd = os.environ.get("SMTP_USER"), os.environ.get("SMTP_PASSWORD")
    if not (user and pwd and to):
        print("Email not configured or no recipients, skipping.")
        return False
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, f"House finder <{user}>", ", ".join(to)
    msg.set_content("Open this email in an app that shows HTML.")
    msg.add_alternative(body_html, subtype="html")
    with smtplib.SMTP_SSL(host, int(os.environ.get("SMTP_PORT", "465"))) as s:
        s.login(user, pwd)
        s.send_message(msg)
    print(f"Emailed {len(to)} people.")
    return True
