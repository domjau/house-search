// "Best schools" view: school first, then the houses in its district that fit our criteria.
// Data comes from data/schools.json + data/school_districts.geojson (built monthly by scripts/build_schools.py).

const SEARCH_AREAS = []; // parts of København we search in (now all of it)
const SEARCH_MUNIS = ["København", "Frederiksberg", "Ballerup", "Brøndby", "Dragør", "Gentofte", "Gladsaxe", "Glostrup", "Herlev", "Albertslund", "Hvidovre", "Høje-Taastrup", "Lyngby-Taarbæk", "Rødovre", "Ishøj", "Tårnby", "Vallensbæk", "Furesø", "Allerød", "Fredensborg", "Hillerød", "Hørsholm", "Rudersdal", "Egedal", "Greve"];
export const TILES = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}";
export const LABELS = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}";
export const TILE_CREDIT = 'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors';

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const S = { schools: null, districts: null, stations: [], byId: {}, err: null, selected: null, scope: "ours", map: null, mapEl: null, layers: null, fitted: null,
  f: loadF(), showF: false };
const DEFAULT_F = { area: "", station: "", bike: false, top: 0, wellbeing: 0, sfo: false, pool: false, sort: "overall" };
function loadF() { try { return { sort: "overall", area: "", station: "", bike: false, top: 0, wellbeing: 0, sfo: false, pool: false, ...JSON.parse(localStorage.getItem("hf-school-filters") || "{}") }; } catch { return { sort: "overall" }; } }
function saveF() { localStorage.setItem("hf-school-filters", JSON.stringify(S.f)); }

// ---------- data ----------
export async function loadSchools() {
  if (S.schools || S.err) return;
  try {
    const [a, b, c] = await Promise.all([fetch("data/schools.json").then((r) => r.json()), fetch("data/school_districts.geojson").then((r) => r.json()),
      fetch("data/s_tog_stations.json").then((r) => r.json()).catch(() => ({ stations: [] }))]);
    S.schools = a.schools;
    S.stations = c.stations || [];
    S.national = a.national || {};
    S.districts = b.features;
    S.schools.forEach((s) => {
      S.byId[s.osm] = s;
      // Nearest S-train station, and the area name people use (post town / bydel).
      let best = null;
      for (const st of S.stations) { const m = metres(s.lat, s.lon, st.lat, st.lon); if (!best || m < best.m) best = { name: st.name, m }; }
      s.station = best;
      s.areaName = s.area || s.municipality || "";
    });
  } catch (e) {
    S.err = "Could not load the school data.";
  }
}

export const schoolsReady = () => !!S.schools;
export const allSchools = () => S.schools || [];
export const allStations = () => S.stations || [];
export function getSchool(id) { return S.byId[id] || null; }

export function unfocusSchool() { S.focus = false; }
export function selectSchool(id, fromHouse = false) { S.selected = id; S.fitted = null; S.focus = fromHouse; }

// Point in polygon (ray casting) for GeoJSON Polygon / MultiPolygon.
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inGeom(lon, lat, g) {
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  return polys.some((p) => inRing(lon, lat, p[0]) && !p.slice(1).some((h) => inRing(lon, lat, h)));
}

const districtsOf = (s) => S.districts.filter((d) => d.properties.schools.includes(s.osm));
function housesIn(s, listings) {
  const ds = districtsOf(s);
  // A district served by several schools (all of Gentofte is one district): each house goes to its nearest school.
  return listings.filter((h) => h.lat && ds.some((d) => inGeom(h.lon, h.lat, d.geometry) && (d.properties.schools.length === 1 || h.school_id === s.osm)));
}
const metres = (a, b, c, d) => {
  const r = 6371000, p1 = (a * Math.PI) / 180, p2 = (c * Math.PI) / 180, dp = p2 - p1, dl = ((d - b) * Math.PI) / 180;
  return 2 * r * Math.asin(Math.sqrt(Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2));
};

const overallRank = (s) => s.grades?.score_rank ?? s.grades?.rank ?? null;
const gwb = (s) => s.wellbeing?.["Generel trivsel"] ?? null;
const schoolBike = (s) => (S.help?.bikeTimes && s.lat != null ? S.help.bikeTimes({ lat: s.lat, lon: s.lon }) : null);
function passF(s) {
  const f = S.f;
  if (f.area && s.areaName !== f.area) return false;
  if (f.station && !(s.station && s.station.name === f.station && s.station.m <= 1500)) return false;
  if (f.bike && !(schoolBike(s) && Math.max(...schoolBike(s)) <= (S.help?.BIKEABLE || 30))) return false;
  if (f.top && !(overallRank(s) && overallRank(s) <= f.top)) return false;
  if (f.wellbeing && !(gwb(s) >= f.wellbeing)) return false;
  if (f.sfo && !s.web?.sfo) return false;
  if (f.pool && !(s.facilities || []).some((x) => x.type === "Swimming pool" || x.type === "Sports hall")) return false;
  return true;
}
function ranked(listings) {
  const pub = S.schools.filter((s) => s.public && s.district_ids?.length);
  const rows = pub.map((s) => ({ s, houses: housesIn(s, listings) }));
  const inScope = (S.scope === "all" ? rows : rows.filter((r) => SEARCH_MUNIS.includes(r.s.municipality) || SEARCH_AREAS.includes(r.s.areaName) || r.houses.length)).filter((r) => passF(r.s));
  const by = {
    overall: (a, b) => (overallRank(a.s) ?? 9999) - (overallRank(b.s) ?? 9999),
    exams: (a, b) => (b.s.grades?.avg ?? -1) - (a.s.grades?.avg ?? -1),
    wellbeing: (a, b) => (gwb(b.s) ?? -1) - (gwb(a.s) ?? -1) || (b.s.wellbeing?.["Social trivsel"] ?? -1) - (a.s.wellbeing?.["Social trivsel"] ?? -1),
    houses: (a, b) => b.houses.length - a.houses.length,
    station: (a, b) => (a.s.station?.m ?? 1e9) - (b.s.station?.m ?? 1e9),
    absence: (a, b) => (a.s.absence?.value ?? 99) - (b.s.absence?.value ?? 99),
  }[S.f.sort] || (() => 0);
  return inScope.sort((a, b) => by(a, b) || (overallRank(a.s) ?? 9999) - (overallRank(b.s) ?? 9999) || a.s.name.localeCompare(b.s.name, "da"));
}

// ---------- map ----------
export function loadLeaflet() {
  if (window.L) return Promise.resolve();
  return new Promise((ok, fail) => {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
    document.head.append(css);
    const js = document.createElement("script");
    js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    js.onload = ok; js.onerror = fail;
    document.head.append(js);
  });
}

function gradeColor(avg) {
  if (avg == null) return "#a8a29e";
  if (avg >= 8) return "#166534";
  if (avg >= 7) return "#4d7c0f";
  if (avg >= 6) return "#a16207";
  return "#b91c1c";
}

function drawMap(rows, listings, onPick) {
  const L = window.L;
  if (!S.map) {
    S.mapEl = document.createElement("div");
    S.mapEl.className = "map";
    S.map = L.map(S.mapEl, { zoomControl: true, attributionControl: true, scrollWheelZoom: false, tap: true }).setView([55.75, 12.5], 11);
    L.tileLayer(TILES, { attribution: TILE_CREDIT, maxZoom: 16 }).addTo(S.map);
    L.tileLayer(LABELS, { maxZoom: 16, pane: "shadowPane" }).addTo(S.map);
  }
  document.getElementById("mapslot")?.replaceWith(S.mapEl);
  S.map.invalidateSize();
  S.layers?.remove();
  const g = (S.layers = L.layerGroup().addTo(S.map));
  const sel = S.selected && S.byId[S.selected];
  const selDistricts = sel ? districtsOf(sel).map((d) => d.properties.id) : [];
  const shown = new Set(rows.map((r) => r.s.osm));

  for (const d of S.districts) {
    const schools = d.properties.schools.map((o) => S.byId[o]).filter(Boolean);
    const best = Math.max(...schools.map((s) => s.grades?.avg ?? -1));
    const on = selDistricts.includes(d.properties.id);
    const active = schools.some((s) => shown.has(s.osm));
    L.geoJSON(d.geometry, {
      style: { color: on ? "#1c1917" : "#78716c", weight: on ? 2.5 : 0.8, fillColor: gradeColor(best < 0 ? null : best), fillOpacity: on ? 0.28 : active ? 0.12 : 0.04 },
    }).on("click", () => { const pickS = schools.filter((x) => x.public).sort((a, b) => (b.grades?.avg ?? -1) - (a.grades?.avg ?? -1))[0] || schools[0]; if (pickS) onPick(pickS.osm, true); }).addTo(g);
  }
  for (const s of S.schools) {
    const isSel = s.osm === S.selected;
    const m = L.circleMarker([s.lat, s.lon], {
      radius: isSel ? 10 : s.public ? 6 : 3.5, weight: isSel ? 3 : s.public ? 1.5 : 1, color: s.public ? (isSel ? "#1c1917" : "#fff") : "#78716c",
      fillColor: s.public ? gradeColor(s.grades?.avg) : "#f5f5f4", fillOpacity: 1,
    }).addTo(g);
    m.bindTooltip(`${s.name}${s.public ? "" : " (private)"}${s.grades?.avg ? " · " + s.grades.avg.toFixed(1) : ""}`, { direction: "top", offset: [0, -6] });
    m.on("click", () => onPick(s.osm, true));
  }
  for (const h of listings) {
    if (!h.lat) continue;
    L.circleMarker([h.lat, h.lon], { radius: 4, weight: 1.5, color: "#1c1917", fillColor: "#4ade80", fillOpacity: 1 })
      .bindTooltip(`${h.address} · ${(h.price / 1e6).toFixed(1).replace(".", ",")} M`, { direction: "top" })
      .on("click", () => window.open(h.url, "_blank", "noopener"))
      .addTo(g);
  }
  // Zoom to the picked school, or to the area we search in.
  const key = (S.selected || "") + S.scope;
  if (S.fitted !== key) {
    S.fitted = key;
    if (sel) {
      const b = L.geoJSON({ type: "FeatureCollection", features: districtsOf(sel) }).getBounds();
      b.isValid() ? S.map.fitBounds(b, { padding: [20, 20], maxZoom: 15 }) : S.map.setView([sel.lat, sel.lon], 14);
    } else {
      const pts = rows.map((r) => [r.s.lat, r.s.lon]);
      if (pts.length) S.map.fitBounds(L.latLngBounds(pts), { padding: [20, 20] });
    }
  }
}

// ---------- cards ----------
function photosOf(s) {
  const p = [];
  if (s.web?.image) p.push({ url: s.web.image, credit: "School website" });
  for (const c of s.photos || []) p.push({ url: c.url, credit: c.credit ? "Wikimedia Commons · " + c.credit : "Wikimedia Commons", page: c.page });
  return p.slice(0, 5);
}

function topBadge(rank) {
  const n = rank && [10, 25, 50, 100, 200].find((x) => rank <= x);
  return n ? `<span class="badge ok">TOP ${n}</span>` : "";
}

function schoolCard(r, rank, h, open) {
  const { s, houses } = r;
  const { esc, kr, km } = h;
  const pics = photosOf(s);
  const g = s.grades;
  const P = s.pct || {};
  const N = S.national || {};
  const dk = (v, d = 1) => (v == null ? "–" : Number(v).toFixed(d).replace(".", ","));
  const tier = (p, at = 50) => (p >= 90 ? ["Top 10% · better than DK average", "t1"] : p >= 75 ? ["Top 25% · better than DK average", "t2"] : p >= at ? ["Better than DK average", "t3"] : p >= 25 ? ["Worse than DK average", "t4"] : ["Bottom 25% · worse than DK average", "t5"]);
  // One row per measure: a 0-100 track of where the school sits among all Danish public schools (right = better).
  // One block per measure: two bars on the same scale, "This school" and "Denmark average", plus a plain verdict.
  const SCALE = { exams: [0, 12], wellbeing: [1, 5], calm: [1, 5], social: [1, 5], learning: [1, 5] };
  const STYLE = "dot"; // "dot", "bars" or "tiles"
  const LOWER_BETTER = { absence: true, ppt: true };
  const tileRow = (label, key, raw, unit, hint, digits = 1) => {
    if (raw == null) return "";
    const avg = N[key]?.avg;
    const diff = avg == null ? null : raw - avg;
    const good = diff == null ? null : LOWER_BETTER[key] ? diff < 0 : diff > 0;
    const even = diff != null && Math.abs(diff) < (digits ? 0.05 : 0.5);
    const tip = `${label}: this school ${dk(raw, digits)}${unit}, Danish average ${dk(avg, digits)}${unit}`;
    return `<div class="stile" title="${esc(tip)}"><span class="sl">${label}</span><b class="sn">${dk(raw, digits)}${unit}</b>
      ${avg != null ? `<span class="sv">Denmark avg ${dk(avg, digits)}${unit}</span>` : ""}
      ${diff != null ? `<span class="schip ${even ? "even" : good ? "good" : "bad"}">${even ? "same as average" : `${diff > 0 ? "+" : "−"}${dk(Math.abs(diff), digits)} · ${good ? "better" : "worse"}`}</span>` : ""}
      ${hint ? `<small class="sh">${hint}</small>` : ""}</div>`;
  };
  // Option B: the school is a dot on a line, Denmark's average is a grey tick, the coloured gap shows how far off.
  const dotRow = (label, key, raw, unit, hint, digits = 1) => {
    if (raw == null) return "";
    const n = N[key] || {}, avg = n.avg;
    let [lo, hi] = SCALE[key] || [n.min ?? 0, n.max ?? Math.max(raw, avg ?? 0) * 1.25];
    // Centre the line on the Danish average and zoom so the gap is easy to see.
    if (avg != null) { const half = Math.max(Math.abs(raw - avg) * 1.5, (hi - lo) / 6); lo = avg - half; hi = avg + half; }
    else { lo = Math.min(lo, raw); hi = Math.max(hi, raw); }
    const x = (v) => Math.max(2, Math.min(98, ((v - lo) / (hi - lo || 1)) * 100));
    const diff = avg == null ? null : raw - avg;
    const good = diff == null ? null : LOWER_BETTER[key] ? diff < 0 : diff > 0;
    const even = diff != null && Math.abs(diff) < (digits ? 0.05 : 0.5);
    const cls = even ? "even" : good ? "good" : "bad";
    const a = avg == null ? null : x(avg), m = x(raw);
    const tip = `${label}: this school ${dk(raw, digits)}${unit}, Danish average ${dk(avg, digits)}${unit}`;
    return `<div class="drow" role="group" aria-label="${esc(tip)}" title="${esc(tip)}">
      <span class="dl">${label}</span>
      <div class="dtrack"><div class="dline"></div>
        ${a != null ? `<div class="dgap ${cls}" style="left:${Math.min(a, m)}%;width:${Math.abs(m - a)}%"></div><div class="dkm" style="left:${a}%"></div>` : ""}
        <div class="ddot ${cls}" style="left:${m}%"></div>
        <div class="zax"><span class="first" style="left:0%">${dk(lo, digits)}</span>${a != null ? `<span style="left:${a}%">DK</span>` : ""}<span class="last" style="left:100%">${dk(hi, digits)}</span></div></div>
      <span class="dn"><b class="${cls}">${dk(raw, digits)}${unit}</b><small>DK ${dk(avg, digits)}</small></span></div>`;
  };
  const row = (label, key, raw, unit, hint, digits = 1) => {
    if (STYLE === "dot") return dotRow(label, key, raw, unit, hint, digits);
    if (STYLE === "tiles") return tileRow(label, key, raw, unit, hint, digits);
    if (P[key] == null || raw == null) return "";
    const [verdict, cls] = tier(P[key], N[key]?.avg_pct ?? 50);
    const avg = N[key]?.avg;
    const [lo, hi] = SCALE[key] || [0, Math.max(raw, avg ?? 0) * 1.25];
    const w = (v) => Math.max(2, Math.min(100, ((v - lo) / (hi - lo)) * 100));
    const tip = `${label}: this school ${dk(raw, digits)}${unit}, Danish average ${dk(avg, digits)}${unit}. Better than ${P[key]}% of Danish public schools.`;
    return `<div class="cmp" role="group" aria-label="${esc(tip)}" title="${esc(tip)}">
      <div class="cmp-l"><span>${label}</span>${hint ? `<small>${hint}</small>` : ""}</div>
      <div class="bars">
        <div class="br"><span class="bl">This school</span><div class="bt"><i class="${cls}" style="width:${w(raw)}%"></i></div><b>${dk(raw, digits)}${unit}</b></div>
        ${avg != null ? `<div class="br dk"><span class="bl">Denmark avg</span><div class="bt"><i style="width:${w(avg)}%"></i></div><span>${dk(avg, digits)}${unit}</span></div>` : ""}
      </div>
      <span class="cmp-x ${cls}">${verdict}</span></div>`;
  };
  const wb = s.wellbeing || {};
  const hist = g?.history ? Object.entries(g.history).slice(-8) : [];
  let trend = "";
  if (hist.length > 2) {
    const vs = hist.map(([, v]) => v), lo = Math.min(...vs, N.exams?.avg ?? 99) - 0.3, hi = Math.max(...vs) + 0.3;
    const W = 300, H = 72, px = (i) => 14 + (i * (W - 50)) / (hist.length - 1), py = (v) => 10 + ((hi - v) / (hi - lo)) * (H - 34);
    const med = N.exams?.avg;
    trend = `<div class="sec-h">Exam average over time</div>
      <svg class="trend-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Exam average by year: ${hist.map(([y, v]) => `${y} ${v}`).join(", ")}">
        ${med != null ? `<line x1="10" x2="${W - 62}" y1="${py(med)}" y2="${py(med)}" class="t-med"/><text x="${W - 58}" y="${py(med) + 3}" class="t-medl">DK avg ${dk(med)}</text>` : ""}
        <polyline points="${hist.map(([, v], i) => `${px(i)},${py(v)}`).join(" ")}" class="t-line"/>
        ${hist.map(([y, v], i) => `<g><circle cx="${px(i)}" cy="${py(v)}" r="${i === hist.length - 1 ? 5 : 3.5}" class="t-dot${i === hist.length - 1 ? " last" : ""}"/><circle cx="${px(i)}" cy="${py(v)}" r="14" class="t-hit"><title>${esc(y)}: ${dk(v)}</title></circle>
          <text x="${px(i)}" y="${H - 6}" class="t-x">${esc(y.slice(2, 4))}/${esc(y.slice(7, 9))}</text></g>`).join("")}
        <text x="${px(hist.length - 1) + 8}" y="${py(vs[vs.length - 1]) + 4}" class="t-lab">${dk(vs[vs.length - 1])}</text>
      </svg>`;
  }
  const facts = `
    ${g?.score_rank ? `<div class="hero"><div class="big">#${g.score_rank}</div><div><b>in Denmark overall</b><small>of ${g.of} public schools · exams count 70%, well-being 30%</small></div></div>` : '<p class="muted">No published exam results for this school.</p>'}
    ${Object.keys(P).length ? `<div class="sec-h">This school vs the Danish average <small>${STYLE === "dot" ? "● this school · | Danish average · green = better, orange = worse" : "big number = this school · small line = average of all Danish public schools"}</small></div>
    <div class="${STYLE === "tiles" ? "stiles" : STYLE === "dot" ? "drows" : "cmps"}">
      ${row("Exam average", "exams", g?.avg, "", `9th grade ${esc(g?.year || "")} · scale up to 12`)}
      ${row("Well-being", "wellbeing", wb["Generel trivsel"], "/5", "pupil survey, 1–5")}
      ${row("Calm in class", "calm", wb["Ro og orden"], "/5", "")}
      ${row("Friends & social", "social", wb["Social trivsel"], "/5", "")}
      ${row("Enjoys learning", "learning", wb["Faglig trivsel"], "/5", "")}
      ${row("Pupil absence", "absence", s.absence?.value, " %", "lower is better")}
      ${row("Qualified teachers", "teachers", s.qualified_teachers?.value, " %", "trained in the subject", 0)}
      ${row("Pupils per teacher", "ppt", s.pupils_per_teacher?.value, "", "fewer is better")}
    </div>` : ""}
    ${trend}
    <div class="tiles">
      <div class="tile"><span>Pupils</span><b>${s.pupils ? s.pupils.toLocaleString("da-DK") : "–"}</b>${N.pupils ? `<small>DK avg ${N.pupils.avg.toLocaleString("da-DK")}</small>` : ""}</div>
      <div class="tile"><span>SFO</span><b>${s.web?.sfo ? "Yes" : "?"}</b><small>${s.web?.sfo ? "after-school care" : "not on website"}</small></div>
      ${schoolBike(s) ? `<div class="tile"><span>Bike to work</span><b>${schoolBike(s).map((m) => `<span class="bk ${S.help.bikeTier(m)}">${m} min</span>`).join(" · ")}</b><small>≈ ${S.help.WORK.map((w) => esc(w.place)).join(" · ")} from the school</small></div>` : ""}
      ${s.station ? `<div class="tile"><span>S-train</span><b>${esc(s.station.name)}</b><small>${Math.max(1, Math.round((s.station.m * 1.3) / 80))} min walk</small></div>` : ""}
    </div>`;
  const pills = [...(s.web?.highlights || []).map((x) => `<span class="pill hi">${esc(x)}</span>`),
    ...(s.facilities || []).map((f) => `<span class="pill">${esc(f.type)} · ${f.m < 1000 ? f.m + " m" : km(f.m)}</span>`)];
  const site = s.web?.url || s.website;
  const sorted = houses.slice().sort((a, b) => metres(a.lat, a.lon, s.lat, s.lon) - metres(b.lat, b.lon, s.lat, s.lon));
  return `<article class="school${open ? " open" : ""}" data-school-card="${esc(s.osm)}">
    <button class="sc-hd" data-pick="${esc(s.osm)}" aria-expanded="${open}">
      <span class="rank">${overallRank(s) && S.f.sort === "overall" ? overallRank(s) : rank}</span>
      <span class="t"><span class="addr">${esc(s.name)}</span><span class="sub">${esc(s.areaName || "")}${g?.avg != null ? " · exams " + g.avg.toFixed(1) : ""}${gwb(s) ? " · well-being " + gwb(s).toFixed(1) : ""} · ${houses.length} ${houses.length === 1 ? "house" : "houses"}</span></span>
      ${topBadge(overallRank(s))}
    </button>
    ${open ? `
      ${pics.length ? `<div class="sc-pics">${pics.map((p) => `<figure><img src="${esc(p.url)}" alt="${esc(s.name)}" loading="lazy" referrerpolicy="no-referrer"><figcaption>${p.page ? `<a href="${esc(p.page)}" target="_blank" rel="noopener">${esc(p.credit)}</a>` : esc(p.credit)}</figcaption></figure>`).join("")}</div>` : '<div class="sc-nopic muted">No photos found for this school yet.</div>'}
      <div class="body">
        ${s.web?.description ? `<p class="desc">${esc(s.web.description)}</p>` : ""}
        ${facts}
        ${pills.length ? `<div class="pills">${pills.join("")}</div>` : ""}
        ${site ? `<a class="sc-link" href="${esc(site)}" target="_blank" rel="noopener">School website →</a>` : ""}
        <h3>Houses in this district that fit</h3>
        ${sorted.length ? sorted.map((x) => `<a class="mini" href="${esc(x.url)}" target="_blank" rel="noopener">
            ${x.images?.[0] ? `<img src="${esc(x.images[0])}" alt="" loading="lazy" referrerpolicy="no-referrer">` : "<span></span>"}
            <span class="t"><b>${kr(x.price)}</b><span>${esc(x.address)}, ${esc(x.city)}</span><span class="muted">${esc(x.living_area)} m² · ${esc(x.rooms)} rooms · ${km(metres(x.lat, x.lon, s.lat, s.lon) * 1.3)} walk</span></span></a>`).join("")
          : '<p class="muted">None right now. The morning scan adds new ones.</p>'}
      </div>` : ""}
  </article>`;
}

function privateCard(s, h) {
  const { esc, km } = h;
  const pills = (s.facilities || []).map((f) => `<span class="pill">${esc(f.type)} · ${f.m < 1000 ? f.m + " m" : km(f.m)}</span>`).join("");
  return `<article class="school open"><div class="sc-hd"><span class="rank">·</span><span class="t"><span class="addr">${esc(s.name)}</span><span class="sub">Private school · no district, anyone can apply</span></span></div>
    <div class="body">${pills ? `<div class="pills">${pills}</div>` : ""}${s.website ? `<a class="sc-link" href="${esc(s.website)}" target="_blank" rel="noopener">School website →</a>` : ""}</div></article>`;
}

function schoolFilters() {
  const pub = S.schools.filter((s) => s.public && s.district_ids?.length && (S.scope === "all" || SEARCH_MUNIS.includes(s.municipality) || SEARCH_AREAS.includes(s.areaName)));
  const areas = [...new Set(pub.map((s) => s.areaName).filter(Boolean))].sort((a, b) => a.localeCompare(b, "da"));
  const stations = [...new Set(pub.filter((s) => s.station && s.station.m <= 1500).map((s) => s.station.name))].sort((a, b) => a.localeCompare(b, "da"));
  const f = S.f;
  const n = ["area", "station", "bike", "top", "wellbeing", "sfo", "pool"].filter((k) => f[k]).length;
  const opt = (v, t, cur) => `<option value="${v}"${String(cur) === String(v) ? " selected" : ""}>${t}</option>`;
  return `<div class="filters">
      <button class="chip" data-sfopen aria-expanded="${S.showF}" aria-pressed="${n > 0}">School filters${n ? " · " + n : ""}</button>
      <label class="chip sort"><span class="sr">Sort schools</span><select data-sf="sort">${[["overall", "Overall rank"], ["exams", "Exam average"], ["wellbeing", "Well-being"], ["houses", "Most houses"], ["station", "Closest S-train"], ["absence", "Lowest absence"]].map(([v, t]) => opt(v, "Sort: " + t, f.sort)).join("")}</select></label>
    </div>
    ${S.showF ? `<div class="fpanel">
      <label class="fl"><span>Area (town / bydel)</span><select data-sf="area">${opt("", "All areas", f.area)}${areas.map((a) => opt(esc(a), esc(a), f.area)).join("")}</select></label>
      <label class="fl"><span>Near S-train station (≤ 1,5 km)</span><select data-sf="station">${opt("", "Any station", f.station)}${stations.map((a) => opt(esc(a), esc(a) + " St.", f.station)).join("")}</select></label>
      <label class="fl"><span>Overall rank</span><select data-sf="top">${[[0, "Any"], [10, "Top 10 in Denmark"], [25, "Top 25"], [50, "Top 50"], [100, "Top 100"], [200, "Top 200"]].map(([v, t]) => opt(v, t, f.top)).join("")}</select></label>
      <label class="fl"><span>Well-being</span><select data-sf="wellbeing">${[[0, "Any"], [3.9, "3,9+ (very high)"], [3.8, "3,8+"], [3.7, "3,7+"]].map(([v, t]) => opt(v, t, f.wellbeing)).join("")}</select></label>
      <label class="fl check"><input type="checkbox" data-sf="bike" ${f.bike ? "checked" : ""}> Both of you can bike to work in ${S.help?.BIKEABLE || 25} min</label>
      <label class="fl check"><input type="checkbox" data-sf="sfo" ${f.sfo ? "checked" : ""}> Has SFO</label>
      <label class="fl check"><input type="checkbox" data-sf="pool" ${f.pool ? "checked" : ""}> Pool or sports hall nearby</label>
      <div class="fl wide fbtns"><button class="link-btn" data-sfreset style="color:var(--mute)">Clear school filters</button><button class="btn" data-sfopen>Done</button></div>
    </div>` : ""}`;
}

// ---------- view ----------
export function renderSchools(target, listings, h, rerender) {
  S.help = h;
  if (S.err) { target.innerHTML = `<p class="err center pad">${h.esc(S.err)}</p>`; return; }
  if (!S.schools || !window.L) {
    target.innerHTML = '<p class="muted center pad">Loading schools…</p>';
    Promise.all([loadSchools(), loadLeaflet()]).then(rerender, () => { S.err = "Could not load the map."; rerender(); });
    return;
  }
  if (!S.areasDone && h.all?.length) {
    // Area names people use (Valby, Værløse, Kongens Lyngby...): the post town of the nearest house we know of.
    for (const sc of S.schools) {
      if (sc.area) continue;
      let best = null;
      for (const x of h.all) { if (!x.lat) continue; const m = metres(sc.lat, sc.lon, x.lat, x.lon); if (!best || m < best.m) best = { m, city: x.city }; }
      if (best && best.m < 2000) sc.areaName = best.city;
    }
    S.areasDone = true;
  }
  const rows = ranked(listings);
  const sel = S.selected && S.byId[S.selected];
  const hasGrades = S.schools.some((s) => s.grades);
  // Came from a house card: show that school's full card straight away, above the map and list.
  let focus = "";
  if (S.focus && sel?.public) {
    const i = rows.findIndex((r) => r.s.osm === sel.osm);
    const r = i >= 0 ? rows[i] : { s: sel, houses: housesIn(sel, listings) };
    focus = `<div class="focus-school">${h.back ? '<button class="g-back dark" data-back>← Back to the house</button>' : ""}${schoolCard(r, overallRank(sel) || i + 1, h, true)}</div>`;
  } else if (S.focus && sel) focus = `<div class="focus-school">${h.back ? '<button class="g-back dark" data-back>← Back to the house</button>' : ""}${privateCard(sel, h)}</div>`;
  // Tapped a school or its district on the map: show that school's card right under the map, even if filters hide it from the list.
  let mapCard = "";
  if (S.mapPick && sel && !S.focus) {
    const i = rows.findIndex((r) => r.s.osm === sel.osm);
    const card = sel.public ? schoolCard(i >= 0 ? rows[i] : { s: sel, houses: housesIn(sel, listings) }, overallRank(sel) || i + 1, h, true) : privateCard(sel, h);
    mapCard = `<div class="map-pick" id="mappick"><button class="mp-x" data-mpclose aria-label="Close">×</button>${card}</div>`;
  }
  target.innerHTML = `${focus}
    <div class="filters">
      <button class="chip" data-scope="ours" aria-pressed="${S.scope === "ours"}">Where we search</button>
      <button class="chip" data-scope="all" aria-pressed="${S.scope === "all"}">All of greater Copenhagen</button>
    </div>
    ${schoolFilters()}
    <div id="mapslot" class="map"></div>
    <div class="legend"><span>Public school, exam average:</span><span><i class="dot" style="background:#166534"></i>8+</span><span><i class="dot" style="background:#4d7c0f"></i>7–8</span><span><i class="dot" style="background:#a16207"></i>6–7</span><span><i class="dot" style="background:#b91c1c"></i>under 6</span><span><i class="dot priv"></i>Private</span><span><i class="dot house"></i>House that fits</span></div>
    <p class="count">${rows.length} ${rows.length === 1 ? "school" : "schools"}</p>
    ${hasGrades ? "" : '<p class="note">Exam grades, national rank and pupil numbers appear here once the uddannelsesstatistik.dk key is added. Until then schools are sorted by how many fitting houses are in their district.</p>'}
    ${mapCard}
    ${sel && !sel.public && !S.focus && !S.mapPick ? privateCard(sel, h) : ""}
    <main class="schools">${rows.map((r, i) => schoolCard(r, i + 1, h, !S.focus && !S.mapPick && r.s.osm === S.selected)).join("") || '<p class="muted center pad">No schools found.</p>'}</main>`;
  target.querySelectorAll("[data-back]").forEach((b) => (b.onclick = () => { S.focus = false; h.back(); }));
  const mapPick = (id) => { S.focus = false; S.mapPick = true; S.selected = id; S.fitted = S.fitted && (id + S.scope); rerender(); requestAnimationFrame(() => { const el = document.getElementById("mappick"); if (el) window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - 120, behavior: "smooth" }); }); };
  target.querySelectorAll("[data-mpclose]").forEach((b) => (b.onclick = () => { S.mapPick = false; S.selected = null; S.fitted = null; rerender(); }));
  const pick = (id) => { S.focus = false; S.mapPick = false; S.selected = S.selected === id ? null : id; S.fitted = null; rerender(); if (S.selected) document.querySelector(`[data-school-card="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); };
  drawMap(rows, listings, (id, fromMap) => (fromMap ? mapPick(id) : pick(id)));
  target.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => pick(b.dataset.pick)));
  target.querySelectorAll("[data-scope]").forEach((b) => (b.onclick = () => { S.scope = b.dataset.scope; S.fitted = null; rerender(); }));
  target.querySelectorAll("[data-sf]").forEach((el) => (el.onchange = () => { S.f[el.dataset.sf] = el.type === "checkbox" ? el.checked : isNaN(+el.value) || el.value === "" ? el.value : +el.value; saveF(); S.fitted = null; rerender(); }));
  target.querySelectorAll("[data-sfopen]").forEach((b) => (b.onclick = () => { S.showF = !S.showF; rerender(); }));
  target.querySelectorAll("[data-sfreset]").forEach((b) => (b.onclick = () => { S.f = { ...DEFAULT_F }; saveF(); S.fitted = null; rerender(); }));
}
