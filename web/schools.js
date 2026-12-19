// "Best schools" view: school first, then the houses in its district that fit our criteria.
// Data comes from data/schools.json + data/school_districts.geojson (built monthly by scripts/build_schools.py).

const SEARCH_MUNIS = ["Gentofte", "Lyngby-Taarbæk", "Gladsaxe", "Rudersdal", "Furesø", "Hørsholm", "Allerød"];
const TILES = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}";
const LABELS = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}";
const TILE_CREDIT = 'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors';

const S = { schools: null, districts: null, byId: {}, err: null, selected: null, scope: "ours", map: null, mapEl: null, layers: null, fitted: null };

// ---------- data ----------
export async function loadSchools() {
  if (S.schools || S.err) return;
  try {
    const [a, b] = await Promise.all([fetch("data/schools.json").then((r) => r.json()), fetch("data/school_districts.geojson").then((r) => r.json())]);
    S.schools = a.schools;
    S.districts = b.features;
    S.schools.forEach((s) => (S.byId[s.osm] = s));
  } catch (e) {
    S.err = "Could not load the school data.";
  }
}

export function getSchool(id) { return S.byId[id] || null; }

export function selectSchool(id) { S.selected = id; S.fitted = null; }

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
  return listings.filter((h) => h.lat && ds.some((d) => inGeom(h.lon, h.lat, d.geometry)));
}
const metres = (a, b, c, d) => {
  const r = 6371000, p1 = (a * Math.PI) / 180, p2 = (c * Math.PI) / 180, dp = p2 - p1, dl = ((d - b) * Math.PI) / 180;
  return 2 * r * Math.asin(Math.sqrt(Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2));
};

function ranked(listings) {
  const pub = S.schools.filter((s) => s.public && s.district_ids?.length);
  const rows = pub.map((s) => ({ s, houses: housesIn(s, listings) }));
  const inScope = S.scope === "all" ? rows : rows.filter((r) => SEARCH_MUNIS.includes(r.s.municipality) || r.houses.length);
  return inScope.sort((a, b) =>
    (b.s.grades?.avg ?? -1) - (a.s.grades?.avg ?? -1) || b.houses.length - a.houses.length || a.s.name.localeCompare(b.s.name, "da"));
}

// ---------- map ----------
function loadLeaflet() {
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
    }).on("click", () => schools[0] && onPick(schools[0].osm)).addTo(g);
  }
  for (const s of S.schools) {
    const isSel = s.osm === S.selected;
    const m = L.circleMarker([s.lat, s.lon], {
      radius: isSel ? 10 : s.public ? 6 : 3.5, weight: isSel ? 3 : s.public ? 1.5 : 1, color: s.public ? (isSel ? "#1c1917" : "#fff") : "#78716c",
      fillColor: s.public ? gradeColor(s.grades?.avg) : "#f5f5f4", fillOpacity: 1,
    }).addTo(g);
    m.bindTooltip(`${s.name}${s.public ? "" : " (private)"}${s.grades?.avg ? " · " + s.grades.avg.toFixed(1) : ""}`, { direction: "top", offset: [0, -6] });
    m.on("click", () => onPick(s.osm));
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
  const facts = [
    g?.avg != null ? `<b>${g.avg.toFixed(1)}</b> 9th-grade exam average (${esc(g.year)})${g.rank ? ` · <b>#${g.rank}</b> of ${g.of} public schools in Denmark` : ""}${g.avg3 ? ` · 3-year avg ${g.avg3.toFixed(1)}` : ""}` : '<span class="muted">Exam grades: coming soon</span>',
    s.pupils ? `${s.pupils.toLocaleString("da-DK")} pupils` : '<span class="muted">Pupils: coming soon</span>',
    s.web?.sfo ? "SFO (after-school care)" : s.web && Object.keys(s.web).length ? '<span class="muted">SFO: not mentioned on website</span>' : '<span class="muted">SFO: unknown</span>',
  ];
  const pills = [...(s.web?.highlights || []).map((x) => `<span class="pill hi">${esc(x)}</span>`),
    ...(s.facilities || []).map((f) => `<span class="pill">${esc(f.type)} · ${f.m < 1000 ? f.m + " m" : km(f.m)}</span>`)];
  const site = s.web?.url || s.website;
  const sorted = houses.slice().sort((a, b) => metres(a.lat, a.lon, s.lat, s.lon) - metres(b.lat, b.lon, s.lat, s.lon));
  return `<article class="school${open ? " open" : ""}" data-school-card="${esc(s.osm)}">
    <button class="sc-hd" data-pick="${esc(s.osm)}" aria-expanded="${open}">
      <span class="rank">${rank}</span>
      <span class="t"><span class="addr">${esc(s.name)}</span><span class="sub">${esc(s.municipality || "")}${g?.avg != null ? " · avg " + g.avg.toFixed(1) : ""} · ${houses.length} ${houses.length === 1 ? "house" : "houses"}</span></span>
      ${topBadge(g?.rank)}
    </button>
    ${open ? `
      ${pics.length ? `<div class="sc-pics">${pics.map((p) => `<figure><img src="${esc(p.url)}" alt="${esc(s.name)}" loading="lazy" referrerpolicy="no-referrer"><figcaption>${p.page ? `<a href="${esc(p.page)}" target="_blank" rel="noopener">${esc(p.credit)}</a>` : esc(p.credit)}</figcaption></figure>`).join("")}</div>` : '<div class="sc-nopic muted">No photos found for this school yet.</div>'}
      <div class="body">
        ${s.web?.description ? `<p class="desc">${esc(s.web.description)}</p>` : ""}
        <div class="kv">${facts.join("<br>")}</div>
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

// ---------- view ----------
export function renderSchools(target, listings, h, rerender) {
  if (S.err) { target.innerHTML = `<p class="err center pad">${h.esc(S.err)}</p>`; return; }
  if (!S.schools || !window.L) {
    target.innerHTML = '<p class="muted center pad">Loading schools…</p>';
    Promise.all([loadSchools(), loadLeaflet()]).then(rerender, () => { S.err = "Could not load the map."; rerender(); });
    return;
  }
  const rows = ranked(listings);
  const sel = S.selected && S.byId[S.selected];
  const hasGrades = S.schools.some((s) => s.grades);
  target.innerHTML = `
    <div class="filters">
      <button class="chip" data-scope="ours" aria-pressed="${S.scope === "ours"}">Where we search</button>
      <button class="chip" data-scope="all" aria-pressed="${S.scope === "all"}">All of greater Copenhagen</button>
    </div>
    <div id="mapslot" class="map"></div>
    <div class="legend"><span>Public school, exam average:</span><span><i class="dot" style="background:#166534"></i>8+</span><span><i class="dot" style="background:#4d7c0f"></i>7–8</span><span><i class="dot" style="background:#a16207"></i>6–7</span><span><i class="dot" style="background:#b91c1c"></i>under 6</span><span><i class="dot priv"></i>Private</span><span><i class="dot house"></i>House that fits</span></div>
    ${hasGrades ? "" : '<p class="note">Exam grades, national rank and pupil numbers appear here once the uddannelsesstatistik.dk key is added. Until then schools are sorted by how many fitting houses are in their district.</p>'}
    ${sel && !sel.public ? privateCard(sel, h) : ""}
    <main class="schools">${rows.map((r, i) => schoolCard(r, i + 1, h, r.s.osm === S.selected)).join("") || '<p class="muted center pad">No schools found.</p>'}</main>`;
  const pick = (id) => { S.selected = S.selected === id ? null : id; S.fitted = null; rerender(); if (S.selected) document.querySelector(`[data-school-card="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); };
  drawMap(rows, listings, pick);
  target.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => pick(b.dataset.pick)));
  target.querySelectorAll("[data-scope]").forEach((b) => (b.onclick = () => { S.scope = b.dataset.scope; S.fitted = null; rerender(); }));
}
