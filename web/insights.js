// Insights: what moves the price per m² — school, S-train, distance to Copenhagen — with a regression model,
// a school x S-train heatmap, a distance curve, an explorable scatter and a "good value" map.
import { loadLeaflet, TILES, LABELS, TILE_CREDIT, allSchools, allStations } from "./schools.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CPH = [55.6761, 12.5683]; // City Hall Square
const GREEN = ["#f0fdf4", "#dcfce7", "#bbf7d0", "#86efac", "#4ade80", "#22c55e", "#16a34a", "#15803d", "#166534"];
const I = { xKey: "school", map: null, layer: null, sel: null, amap: null, alayers: {}, on: { price: true, noise: true, schools: true, stations: true }, noise: null };

// ---------- maths ----------
const median = (a) => { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const quant = (a, q) => { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y), i = (b.length - 1) * q, lo = Math.floor(i); return b[lo] + (b[Math.min(lo + 1, b.length - 1)] - b[lo]) * (i - lo); };
function crowKm(a, b, c, d) { const r = Math.PI / 180, x = (d - b) * r * Math.cos(((a + c) / 2) * r), y = (c - a) * r; return Math.hypot(x, y) * 6371; }
function invert(M) {
  const n = M.length, A = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c]; for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c]; if (f) for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j]; }
  }
  return A.map((r) => r.slice(n));
}
// Ordinary least squares with standard errors.
function ols(X, y) {
  const n = X.length, k = X[0].length;
  const XtX = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => X.reduce((s, r) => s + r[i] * r[j], 0)));
  const inv = invert(XtX); if (!inv) return null;
  const Xty = Array.from({ length: k }, (_, i) => X.reduce((s, r, t) => s + r[i] * y[t], 0));
  const b = inv.map((row) => row.reduce((s, v, j) => s + v * Xty[j], 0));
  const fit = X.map((r) => r.reduce((s, v, j) => s + v * b[j], 0));
  const res = y.map((v, i) => v - fit[i]);
  const sse = res.reduce((s, e) => s + e * e, 0), my = y.reduce((s, v) => s + v, 0) / n, sst = y.reduce((s, v) => s + (v - my) ** 2, 0);
  const s2 = sse / Math.max(1, n - k);
  return { b, se: inv.map((r, i) => Math.sqrt(Math.max(0, r[i] * s2))), fit, res, r2: 1 - sse / sst, n };
}

// ---------- data ----------
function prepare(listings, ctx) {
  const rows = [];
  for (const h of listings) {
    if (!h.price || !h.living_area || h.living_area < 40 || h.lat == null || ctx.isSold(h)) continue;
    if (!["villa", "terraced house"].includes(h.kind)) continue;
    const s = h.school_id ? ctx.getSchool(h.school_id) : null;
    const g = s?.grades; const rank = g?.score_rank ?? g?.rank; const of = g?.of || 817;
    const pct = rank ? 100 * (1 - (rank - 1) / of) : null;
    if (pct == null || h.station_m == null) continue;
    const trip = ctx.cphTrip ? ctx.cphTrip(h) : null;
    if (!trip) continue;
    const npt = trip.total, train = trip.train;
    const bt = ctx.bikeTimes(h);
    rows.push({ h, sqm: h.price / h.living_area, pct, rank, st: h.station_m / 1000, cph: crowKm(h.lat, h.lon, ...CPH), noisy: h.noise_db > 0 ? 1 : 0, npt, train,
      area: h.living_area, terr: h.kind === "terraced house" ? 1 : 0, newb: (h.year_built || 0) >= 2000 ? 1 : 0, old: h.year_built && h.year_built < 1940 ? 1 : 0,
      bike: bt ? Math.max(...bt) : null });
  }
  return rows;
}
const FEATURES = [
  ["School rank (per 10 percentile points)", (r) => r.pct / 10],
  ["S-train distance (per km)", (r) => r.st],
  ["Train ride to Nørreport (per +10 min)", (r) => r.train / 10],
  ["Road noise 55 dB or more", (r) => r.noisy],
  ["House size (per +20 m²)", (r) => Math.log(r.area) / Math.log(1 + 20 / 130)],
  ["Terraced house vs villa", (r) => r.terr],
  ["Built 2000 or later", (r) => r.newb],
  ["Built before 1940", (r) => r.old],
];
function model(rows) {
  if (rows.length < 30) return null;
  const X = rows.map((r) => [1, ...FEATURES.map(([, f]) => f(r))]);
  const m = ols(X, rows.map((r) => Math.log(r.sqm)));
  if (!m) return null;
  rows.forEach((r, i) => { r.res = m.res[i]; r.expected = Math.exp(m.fit[i]); });
  return m;
}
const pctFx = (b) => (Math.exp(b) - 1) * 100;

// ---------- small chart helpers ----------
const fmtK = (v) => `${Math.round(v / 1000)}k`;
const sign = (v, d = 0) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(d).replace(".", ",")}`;
const tip = (html) => esc(html);
function ramp(t) { const i = Math.max(0, Math.min(GREEN.length - 1, Math.round(t * (GREEN.length - 1)))); return GREEN[i]; }

function effectChart(m) {
  const items = FEATURES.map(([label], i) => ({ label, e: pctFx(m.b[i + 1]), lo: pctFx(m.b[i + 1] - 1.96 * m.se[i + 1]), hi: pctFx(m.b[i + 1] + 1.96 * m.se[i + 1]), sig: Math.abs(m.b[i + 1] / (m.se[i + 1] || 1)) > 1.96 }));
  const span = Math.max(10, ...items.map((d) => Math.max(Math.abs(d.lo), Math.abs(d.hi)))) * 1.1;
  const x = (v) => 50 + (v / span) * 50;
  return `<div class="fx">${items.map((d) => `<div class="fx-row" title="${tip(`${d.label}: ${sign(d.e, 1)}% price per m² (95% range ${sign(d.lo, 1)}% to ${sign(d.hi, 1)}%)${d.sig ? "" : " — not statistically clear"}`)}">
      <span class="fx-l">${esc(d.label)}</span>
      <div class="fx-t"><em style="left:50%"></em><i class="ci" style="left:${x(Math.min(d.lo, d.hi))}%;width:${Math.abs(x(d.hi) - x(d.lo))}%"></i>
        <b class="${d.e >= 0 ? "up" : "down"}${d.sig ? "" : " faint"}" style="left:${Math.min(x(0), x(d.e))}%;width:${Math.abs(x(d.e) - x(0))}%"></b></div>
      <span class="fx-v ${d.sig ? (d.e >= 0 ? "up" : "down") : "faint"}">${sign(d.e, 1)}%</span></div>`).join("")}
    <div class="fx-ax"><span>${sign(-span, 0)}%</span><span>0</span><span>${sign(span, 0)}%</span></div></div>`;
}

const SCHOOL_BANDS = [["Top 50", (r) => r.rank <= 50], ["51–200", (r) => r.rank > 50 && r.rank <= 200], ["201–400", (r) => r.rank > 200 && r.rank <= 400], ["401+", (r) => r.rank > 400]];
const ST_BANDS = [["< 0,5", (r) => r.st < 0.5], ["0,5–1", (r) => r.st >= 0.5 && r.st < 1], ["1–1,5", (r) => r.st >= 1 && r.st < 1.5], ["1,5–2,5", (r) => r.st >= 1.5 && r.st < 2.5], ["2,5+", (r) => r.st >= 2.5]];
function heatmap(rows) {
  const cells = SCHOOL_BANDS.map(([sl, sf]) => ST_BANDS.map(([tl, tf]) => { const v = rows.filter((r) => sf(r) && tf(r)).map((r) => r.sqm); return { sl, tl, n: v.length, med: median(v) }; }));
  const all = cells.flat().filter((c) => c.n >= 3).map((c) => c.med);
  const lo = Math.min(...all), hi = Math.max(...all);
  return `<div class="hm"><div class="hm-grid" style="grid-template-columns:64px repeat(${ST_BANDS.length},1fr)">
      <span></span>${ST_BANDS.map(([l]) => `<span class="hm-cx">${l}</span>`).join("")}
      ${cells.map((row) => `<span class="hm-rx">${row[0].sl}</span>${row.map((c) => c.n >= 3
        ? `<button class="hm-c" data-hm="${esc(c.sl)}|${esc(c.tl)}" style="background:${ramp((c.med - lo) / (hi - lo || 1))};color:${(c.med - lo) / (hi - lo || 1) > 0.55 ? "#fff" : "#1c1917"}" title="${tip(`School ${c.sl}, S-train ${c.tl} km: median ${fmtK(c.med)} kr/m² from ${c.n} houses`)}"><b>${fmtK(c.med)}</b><small>${c.n}</small></button>`
        : `<span class="hm-c empty" title="${tip(`Too few houses (${c.n})`)}">${c.n ? c.n : "–"}</span>`).join("")}`).join("")}
    </div>
    <div class="hm-foot"><span>S-train distance (km) →</span><span class="hm-leg">${fmtK(lo)}<i style="background:linear-gradient(90deg,${GREEN.join(",")})"></i>${fmtK(hi)} kr/m²</span></div>
    <p class="ins-note">Rows: district school's national rank. Big number: median asking price per m². Small: number of houses. Cells with fewer than 3 houses are left blank.</p></div>`;
}

function curve(rows, o) {
  const W = 340, H = 170, P = { l: 40, r: 10, t: 12, b: 26 };
  const bins = []; for (let a = o.min; a < o.max; a += o.step) { const v = rows.filter((r) => o.fx(r) >= a && o.fx(r) < a + o.step).map((r) => r.sqm); if (v.length >= 4) bins.push({ a, n: v.length, med: median(v), q1: quant(v, 0.25), q3: quant(v, 0.75) }); }
  if (bins.length < 3) return '<p class="muted">Not enough houses yet.</p>';
  const ymin = Math.min(...bins.map((b) => b.q1)) * 0.95, ymax = Math.max(...bins.map((b) => b.q3)) * 1.03;
  const x = (v) => P.l + ((v - o.min) / (o.max - o.min)) * (W - P.l - P.r), y = (v) => P.t + (1 - (v - ymin) / (ymax - ymin)) * (H - P.t - P.b);
  const mid = (b) => b.a + o.step / 2;
  const nf = (v) => String(v).replace(".", ",");
  const band = bins.map((b) => `${x(mid(b))},${y(b.q3)}`).join(" ") + " " + bins.slice().reverse().map((b) => `${x(mid(b))},${y(b.q1)}`).join(" ");
  const yt = [0, 0.5, 1].map((t) => ymin + t * (ymax - ymin));
  return `<svg class="dc" viewBox="0 0 ${W} ${H}" role="img" aria-label="Median price per m² by ${o.axis}">
    ${yt.map((v) => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${P.l - 6}" y="${y(v) + 3}" class="ax" text-anchor="end">${fmtK(v)}</text>`).join("")}
    ${o.ticks.map((v) => `<text x="${x(v)}" y="${H - 8}" class="ax" text-anchor="middle">${nf(v)}</text>`).join("")}
    ${o.zone ? `<rect x="${x(o.zone[0])}" y="${P.t}" width="${x(o.zone[1]) - x(o.zone[0])}" height="${H - P.t - P.b}" class="zone"/><text x="${x((o.zone[0] + o.zone[1]) / 2)}" y="${P.t + 11}" class="zl" text-anchor="middle">${o.zone[2]}</text>` : ""}
    <polygon points="${band}" class="iqr"/>
    <polyline points="${bins.map((b) => `${x(mid(b))},${y(b.med)}`).join(" ")}" class="med"/>
    ${bins.map((b) => `<g><circle cx="${x(mid(b))}" cy="${y(b.med)}" r="3.5" class="pt"/><circle cx="${x(mid(b))}" cy="${y(b.med)}" r="14" class="hit"><title>${nf(b.a)}–${nf(+(b.a + o.step).toFixed(2))} ${o.unit}: median ${fmtK(b.med)} kr/m², middle half ${fmtK(b.q1)}–${fmtK(b.q3)} (${b.n} houses)</title></circle></g>`).join("")}
  </svg><div class="dc-leg"><span><i class="l"></i>Median</span><span><i class="b"></i>Middle half of houses</span><span>${o.axis} →</span></div>`;
}
const distanceCurve = (rows) => curve(rows, { fx: (r) => r.st, min: 0, max: 3, step: 0.25, unit: "km", axis: "km to S-train", ticks: [0, 0.5, 1, 1.5, 2, 2.5, 3], zone: [0, 1.5, "your 1,5 km limit"] });
const norreportCurve = (rows) => curve(rows, { fx: (r) => r.npt, min: 20, max: 65, step: 5, unit: "min", axis: "minutes to Nørreport", ticks: [20, 30, 40, 50, 60], zone: [20, 30, "30 min or less"] });

const XS = {
  school: ["School rank in Denmark", (r) => r.rank, (v) => "#" + Math.round(v), true],
  station: ["Km to S-train", (r) => r.st, (v) => v.toFixed(1).replace(".", ",") + " km", false],
  npt: ["Minutes to Nørreport", (r) => r.npt, (v) => Math.round(v) + " min", false],
  cph: ["Km to Copenhagen centre", (r) => r.cph, (v) => Math.round(v) + " km", false],
  bike: ["Longest bike commute (min)", (r) => r.bike, (v) => Math.round(v) + " min", false],
};
function scatter(rows, m) {
  const [label, fx, fmt, invertX] = XS[I.xKey];
  const pts = rows.filter((r) => fx(r) != null);
  const W = 340, H = 220, P = { l: 40, r: 10, t: 10, b: 28 };
  const xs = pts.map(fx), ys = pts.map((r) => r.sqm);
  let x0 = Math.min(...xs), x1 = Math.max(...xs); if (invertX) [x0, x1] = [x1, x0];
  const y0 = quant(ys, 0.01) * 0.95, y1 = quant(ys, 0.99) * 1.03;
  const x = (v) => P.l + ((v - x0) / (x1 - x0 || 1)) * (W - P.l - P.r), y = (v) => P.t + (1 - (Math.min(y1, Math.max(y0, v)) - y0) / (y1 - y0)) * (H - P.t - P.b);
  // binned median trend
  const k = 8, step = (Math.max(...xs) - Math.min(...xs)) / k, trend = [];
  for (let i = 0; i < k; i++) { const a = Math.min(...xs) + i * step; const v = pts.filter((r) => fx(r) >= a && fx(r) < a + step + (i === k - 1 ? 1e-9 : 0)).map((r) => r.sqm); if (v.length >= 4) trend.push([a + step / 2, median(v)]); }
  const yt = [0, 0.5, 1].map((t) => y0 + t * (y1 - y0)), xt = [0, 0.5, 1].map((t) => x0 + t * (x1 - x0));
  return `<div class="sc-tabs">${Object.entries(XS).map(([kk, [l]]) => `<button class="chip sm" data-xkey="${kk}" aria-pressed="${I.xKey === kk}">${esc(l)}</button>`).join("")}</div>
    <svg class="scat" viewBox="0 0 ${W} ${H}" role="img" aria-label="Price per m² against ${esc(label)}">
    ${yt.map((v) => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${P.l - 6}" y="${y(v) + 3}" class="ax" text-anchor="end">${fmtK(v)}</text>`).join("")}
    ${xt.map((v, i) => `<text x="${x(v)}" y="${H - 8}" class="ax" text-anchor="${i === 0 ? "start" : i === 2 ? "end" : "middle"}">${fmt(v)}</text>`).join("")}
    ${pts.map((r) => `<circle cx="${x(fx(r)).toFixed(1)}" cy="${y(r.sqm).toFixed(1)}" r="3.2" class="dot ${r.res < -0.1 ? "cheap" : r.res > 0.1 ? "dear" : ""}" data-hid="${esc(r.h.id)}"><title>${esc(r.h.address)}, ${esc(r.h.city)}: ${fmtK(r.sqm)} kr/m² · ${fmt(fx(r))}${m ? ` · ${sign(pctFx(r.res), 0)}% vs model` : ""}</title></circle>`).join("")}
    ${trend.length > 2 ? `<polyline points="${trend.map(([a, v]) => `${x(a)},${y(v)}`).join(" ")}" class="trend"/>` : ""}
    </svg>
    <div class="dc-leg"><span><i class="l"></i>Median trend</span><span><i class="d cheap"></i>Cheaper than the model expects</span><span><i class="d dear"></i>Pricier</span><span>${esc(label)} →${invertX ? " (better)" : ""}</span></div>`;
}

function valueList(rows, ctx) {
  const best = rows.filter((r) => r.res != null && r.rank <= 200).sort((a, b) => a.res - b.res).slice(0, 6);
  return `<div class="val">${best.map((r) => `<button class="val-r" data-gohouse="${esc(r.h.id)}">
      <span class="val-a"><b>${esc(r.h.address)}</b><small>${esc(r.h.city)} · school #${r.rank} · S-train ${r.st.toFixed(1).replace(".", ",")} km</small></span>
      <span class="val-n"><b>${sign(pctFx(r.res), 0)}%</b><small>${fmtK(r.sqm)} vs ${fmtK(r.expected)} kr/m²</small></span></button>`).join("")}</div>`;
}

function drawMap(rows) {
  const el = document.getElementById("insmap"); if (!el || !window.L) return;
  if (I.map && I.map.getContainer() !== el) { I.map.remove(); I.map = null; }
  if (!I.map) {
    I.map = L.map(el, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    L.tileLayer(TILES, { attribution: TILE_CREDIT, maxZoom: 16 }).addTo(I.map);
    L.tileLayer(LABELS, { maxZoom: 16 }).addTo(I.map);
  }
  if (I.layer) I.layer.remove();
  I.layer = L.layerGroup().addTo(I.map);
  const col = (res) => { const t = Math.max(-0.25, Math.min(0.25, res)) / 0.25; return t < 0 ? `rgba(21,128,61,${0.35 + -t * 0.6})` : `rgba(185,28,28,${0.35 + t * 0.6})`; };
  for (const r of rows) {
    if (r.res == null) continue;
    L.circleMarker([r.h.lat, r.h.lon], { radius: 6, weight: 1.5, color: "#fff", fillColor: col(r.res), fillOpacity: 1 })
      .bindTooltip(`${esc(r.h.address)}<br>${fmtK(r.sqm)} kr/m² · expected ${fmtK(r.expected)}<br><b>${sign(pctFx(r.res), 0)}%</b> vs similar houses`).addTo(I.layer);
  }
  const b = L.latLngBounds(rows.map((r) => [r.h.lat, r.h.lon])); if (b.isValid()) I.map.fitBounds(b, { padding: [16, 16] });
}


// ---------- area map: price heat + road noise + schools + S-train ----------
const NOISE = [[55, "#fde68a"], [60, "#fbbf24"], [65, "#f97316"], [70, "#dc2626"], [75, "#7f1d1d"]];
const schoolCol = (r) => (!r ? "#a8a29e" : r <= 50 ? "#166534" : r <= 200 ? "#22c55e" : r <= 400 ? "#f59e0b" : "#a8a29e");
function priceGrid(rows) {
  const dLat = 0.0055, dLon = 0.009; // ~600 m cells
  const lats = rows.map((r) => r.h.lat), lons = rows.map((r) => r.h.lon);
  const cells = [];
  for (let la = Math.min(...lats) - dLat; la <= Math.max(...lats) + dLat; la += dLat)
    for (let lo = Math.min(...lons) - dLon; lo <= Math.max(...lons) + dLon; lo += dLon) {
      const c = [la + dLat / 2, lo + dLon / 2];
      let ws = 0, vs = 0, near = Infinity;
      for (const r of rows) { const d = crowKm(c[0], c[1], r.h.lat, r.h.lon); near = Math.min(near, d); if (d < 2.5) { const w = 1 / Math.max(0.15, d) ** 2; ws += w; vs += w * r.sqm; } }
      if (near <= 1.1 && ws) cells.push({ b: [[la, lo], [la + dLat, lo + dLon]], v: vs / ws });
    }
  return cells;
}
function drawArea(rows, ctx) {
  const el = document.getElementById("areamap"); if (!el || !window.L) return;
  if (I.amap && I.amap.getContainer() !== el) { I.amap.remove(); I.amap = null; I.alayers = {}; }
  if (!I.amap) {
    I.amap = L.map(el, { zoomControl: true, scrollWheelZoom: false, preferCanvas: true });
    L.tileLayer(TILES, { attribution: TILE_CREDIT + " · Noise: Miljøstyrelsen", maxZoom: 17 }).addTo(I.amap);
    I.amap.createPane("labels"); I.amap.getPane("labels").style.zIndex = 450; I.amap.getPane("labels").style.pointerEvents = "none";
    L.tileLayer(LABELS, { maxZoom: 17, pane: "labels" }).addTo(I.amap);
    const b = L.latLngBounds(rows.map((r) => [r.h.lat, r.h.lon])); if (b.isValid()) I.amap.fitBounds(b, { padding: [10, 10] });
  }
  for (const l of Object.values(I.alayers)) l.remove();
  I.alayers = {};
  const canvas = L.canvas({ padding: 0.3 });
  if (I.on.price) {
    const cells = priceGrid(rows), vs = cells.map((c) => c.v), lo = quant(vs, 0.1), hi = quant(vs, 0.9);
    I.alayers.price = L.layerGroup(cells.map((c) => L.rectangle(c.b, { renderer: canvas, stroke: false, fillColor: ramp((c.v - lo) / (hi - lo || 1)), fillOpacity: 0.55, interactive: true })
      .bindTooltip(`About ${fmtK(c.v)} kr/m² here`, { sticky: true }))).addTo(I.amap);
    I.priceRange = [lo, hi];
  }
  if (I.on.noise && I.noise) {
    I.alayers.noise = L.geoJSON(I.noise, { renderer: canvas, interactive: false,
      style: (f) => ({ stroke: false, fillColor: (NOISE.find(([d]) => d === f.properties.lden_min) || NOISE[0])[1], fillOpacity: 0.5 }) }).addTo(I.amap);
  }
  if (I.on.stations) {
    I.alayers.stations = L.layerGroup(allStations().map((st) => L.circleMarker([st.lat, st.lon], { radius: 4.5, weight: 2, color: "#fff", fillColor: "#1d4ed8", fillOpacity: 1, pane: "markerPane" })
      .bindTooltip(`<b>${esc(st.name)} St.</b><br>S-train`, { direction: "top" }))).addTo(I.amap);
  }
  if (I.on.schools) {
    const pub = allSchools().filter((s) => s.public && s.lat != null && (s.grades?.score_rank || s.grades?.rank));
    I.alayers.schools = L.layerGroup(pub.map((s) => { const r = s.grades.score_rank ?? s.grades.rank;
      return L.circleMarker([s.lat, s.lon], { radius: r <= 50 ? 6.5 : r <= 200 ? 5 : 4, weight: 1.5, color: "#fff", fillColor: schoolCol(r), fillOpacity: 1 })
        .bindTooltip(`<b>${esc(s.name)}</b><br>#${r} in Denmark${s.grades.avg ? ` · exams ${String(s.grades.avg).replace(".", ",")}` : ""}`, { direction: "top" })
        .on("click", () => ctx.openSchool?.(s.osm)); })).addTo(I.amap);
  }
}
function areaLegend() {
  return `<div class="am-leg">
    ${I.on.price && I.priceRange ? `<span><i class="grad" style="background:linear-gradient(90deg,${GREEN.join(",")})"></i>${fmtK(I.priceRange[0])}–${fmtK(I.priceRange[1])} kr/m²</span>` : ""}
    ${I.on.noise ? `<span>${NOISE.map(([d, c]) => `<i class="sw" style="background:${c}" title="${d}+ dB"></i>`).join("")} road noise 55→75+ dB</span>` : ""}
    ${I.on.schools ? `<span><i class="pt" style="background:#166534"></i>top 50 <i class="pt" style="background:#22c55e"></i>≤200 <i class="pt" style="background:#f59e0b"></i>≤400 <i class="pt" style="background:#a8a29e"></i>lower · schools</span>` : ""}
    ${I.on.stations ? `<span><i class="pt" style="background:#1d4ed8;width:12px;height:12px"></i>S-train station</span>` : ""}</div>`;
}

// ---------- page ----------
export function renderInsights(target, listings, ctx) {
  if (!ctx.schoolsReady()) { target.innerHTML = '<p class="muted center pad">Loading statistics…</p>'; ctx.loadSchools().then(ctx.rerender); return; }
  const rows = prepare(listings, ctx);
  const m = model(rows);
  if (!m) { target.innerHTML = '<p class="muted center pad">Not enough houses for statistics yet.</p>'; return; }
  const sqms = rows.map((r) => r.sqm);
  const fxSchool = pctFx(m.b[1] * 4); // middle of Denmark (50th percentile) to top 10% (90th) = 4 steps of 10 points
  const fxSt = pctFx(m.b[2]);
  const fxNpt = pctFx(m.b[3]);
  const npts = rows.map((r) => r.npt);
  const kr100 = (p) => Math.round((median(sqms) * p) / 100 / 100) * 100 * 100; // kr for a 100 m² house
  target.innerHTML = `<div class="ins">
    <header class="ins-hero"><div class="g-glow"></div>
      <span class="tkick">Insights · ${rows.length} houses</span>
      <h2>What really moves the price</h2>
      <p>A statistical model on today's asking prices: how much more you pay for a better school, a shorter walk to the S-train and a faster trip to Nørreport.</p>
      <div class="kpis">
        <div><b>${fmtK(median(sqms))}</b><small>median kr/m²</small></div>
        <div><b>${sign(fxSchool, 0)}%</b><small>top-10% school vs an average one</small></div>
        <div><b>${sign(fxSt, 1)}%</b><small>per extra km to S-train</small></div>
        <div><b>${sign(fxNpt, 1)}%</b><small>per extra 10 min on the train to Nørreport</small></div>
        <div><b>${Math.round(m.r2 * 100)}%</b><small>of price differences explained</small></div>
      </div>
    </header>
    <section class="ins-card"><h3>The area at a glance</h3>
      <p class="ins-sub">Price per m² as a heat layer, road noise zones, schools by national rank and S-train stations. Turn layers on and off; tap a school to open it.</p>
      <div class="sc-tabs">${[["price", "Price heat"], ["noise", "Road noise"], ["schools", "Schools"], ["stations", "S-train"]].map(([k, l]) => `<button class="chip sm" data-layer="${k}" aria-pressed="${I.on[k]}">${l}</button>`).join("")}</div>
      <div id="areamap" class="map ins-map tall"></div><div id="amleg"></div>
    </section>
    <section class="ins-card"><h3>The price effect of each factor</h3>
      <p class="ins-sub">Change in price per m² with everything else held equal. Bars show the estimate; the light band is the 95% uncertainty range. Grey means the data can't tell it apart from zero yet.</p>
      ${effectChart(m)}
      <p class="ins-callout">For a 100 m² house, a top-10% school instead of an average one is worth about <b>${(kr100(fxSchool) / 1e6).toFixed(2).replace(".", ",")} million kr</b>, and each extra km to the S-train ${fxSt < 0 ? "lowers" : "raises"} the price by about <b>${(Math.abs(kr100(fxSt)) / 1e6).toFixed(2).replace(".", ",")} million kr</b>.</p>
    </section>
    <section class="ins-card"><h3>School × S-train heatmap</h3><p class="ins-sub">Median price per m² for each combination. Darker green = more expensive.</p>${heatmap(rows)}</section>
    <section class="ins-card"><h3>Price by distance to the S-train</h3><p class="ins-sub">Median price per m² in 250 m steps, with the middle half of houses shaded.</p>${distanceCurve(rows)}</section>
    <section class="ins-card"><h3>Price by train time to Nørreport</h3><p class="ins-sub">Door to Nørreport: walk to the nearest S-train station, about 5 min wait, then the typical timetable train time. Median price per m² in 5-minute steps. Half the houses are within <b>${Math.round(median(npts))} min</b>.</p>${norreportCurve(rows)}</section>
    <section class="ins-card"><h3>Explore every house</h3><p class="ins-sub">Each dot is a house. Pick what to compare price per m² against. Hover or tap a dot for details.</p>${scatter(rows, m)}</section>
    <section class="ins-card"><h3>Good value map</h3><p class="ins-sub">Green houses are cheaper per m² than the model expects for their school, S-train, Nørreport time, size and age. Red ones are pricier.</p>
      <div id="insmap" class="map ins-map"></div>
      <h4>Best value with a top-200 school</h4>${valueList(rows, ctx)}</section>
    <p class="ins-note pad">Method: ordinary least squares on log(asking price per m²), villas and terraced houses with a ranked district school. Asking prices, not sold prices. Only houses up to 8 million kr are scanned, which flattens the effects of expensive areas. Correlation, not proof of cause.</p>
  </div>`;
  target.querySelectorAll("[data-xkey]").forEach((b) => (b.onclick = () => { I.xKey = b.dataset.xkey; ctx.rerender(); }));
  target.querySelectorAll("[data-gohouse]").forEach((b) => (b.onclick = () => ctx.goHouse(b.dataset.gohouse)));
  target.querySelectorAll(".scat .dot").forEach((d) => (d.onclick = () => ctx.goHouse(d.dataset.hid)));
  target.querySelectorAll("[data-layer]").forEach((b) => (b.onclick = () => { I.on[b.dataset.layer] = !I.on[b.dataset.layer]; b.setAttribute("aria-pressed", I.on[b.dataset.layer]); paintArea(); }));
  const paintArea = () => { drawArea(rows, ctx); const lg = document.getElementById("amleg"); if (lg) lg.innerHTML = areaLegend(); };
  const noise = I.noise ? Promise.resolve() : fetch("data/noise_lite.geojson").then((r) => r.json()).then((j) => { I.noise = j; }).catch(() => {});
  loadLeaflet().then(() => { drawMap(rows); paintArea(); return noise; }).then(paintArea);
}
