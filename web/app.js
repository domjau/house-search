import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY, NOISE_LIMIT_DB } from "./config.js";
import { renderSchools, selectSchool, unfocusSchool, loadSchools, getSchool, schoolsReady } from "./schools.js";
import { renderInsights } from "./insights.js";
import { openTour, tourSeen, guideHTML, wireGuide } from "./tour.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById("app");

const SORTS = [["new", "Newest"], ["score", "Best overall: school, S-train, bike"], ["bike", "Shortest bike to work"], ["school", "School rank"], ["station", "Closest S-train"], ["cph", "Fastest to Nørreport"], ["price", "Price, low to high"], ["sqm", "Price per m²"]];
const DEFAULT_FILTERS = { priceMax: 8000000, minArea: 100, minRooms: 4, stationMax: 1500, noiseMax: NOISE_LIMIT_DB, schoolTop: 0, bikeMax: 0, cphMax: 0, walk: false, plan: false, areas: [] };

const state = {
  user: null, me: null, members: [], listings: [], votes: [], comments: [], lastRun: null,
  tab: "new", view: "feed", sort: localStorage.getItem("hf-sort") || "new", mode: "houses", toast: null, f: loadFilters(), showFilters: false,
  open: new Set(), replyTo: {},   // open comment threads, and which comment a reply box answers
};

// ---------- filters (saved per person, on this device) ----------
function loadFilters() {
  try { return { ...DEFAULT_FILTERS, ...JSON.parse(localStorage.getItem("hf-filters") || "{}") }; } catch { return { ...DEFAULT_FILTERS }; }
}
function saveFilters() { localStorage.setItem("hf-filters", JSON.stringify(state.f)); }
// København is split into its bydele by postcode; elsewhere the municipality.
const CPH_BYDEL = { 2100: "Østerbro", 2150: "Nordhavn", 2200: "Nørrebro", 2300: "Amager", 2400: "Nordvest", 2450: "Sydhavn", 2500: "Valby", 2700: "Brønshøj", 2720: "Vanløse", 2770: "Kastrup", 2791: "Dragør" };
const areaOf = (h) => CPH_BYDEL[h.zip] || (h.zip >= 1000 && h.zip < 2000 ? "Indre By" : null) || h.municipality || h.city;
const schoolOf = (h) => (h.school_id ? getSchool(h.school_id) : null);
const rankOf = (h) => schoolOf(h)?.grades?.score_rank ?? schoolOf(h)?.grades?.rank ?? null;
// Workplaces (approximate building positions). Bike time = straight line x 1.3 for real streets, at 16 km/h.
const WORK = [
  { who: "Cristina", place: "NNE", addr: "Bredevej 2, Virum", lat: 55.7930, lon: 12.4960 },
  { who: "Dominykas", place: "Novonesis", addr: "Biologiens Vej 2, Lyngby", lat: 55.7905, lon: 12.5190 },
];
const BIKE_KMH = 16, BIKEABLE = 30, BIKE_PERFECT = 15;
// Bike tiers: up to 15 min perfect (green), up to 30 min ok (amber), longer is red.
const bikeTier = (m) => (m <= BIKE_PERFECT ? "perfect" : m <= BIKEABLE ? "okish" : "far");
function crowM(a, b, c, d) { const R = 6371e3, r = Math.PI / 180, x = (d - b) * r * Math.cos(((a + c) / 2) * r), y = (c - a) * r; return Math.hypot(x, y) * R; }
// Real bike route from the scanner (OSRM bicycle profile on OpenStreetMap) when we have it; otherwise straight line x 1.3.
const bikeTimes = (h) => {
  if (Array.isArray(h.bike) && h.bike.length) return WORK.map((w) => h.bike.find((b) => b.who === w.who)?.min ?? null).map((m, i) => m ?? Math.max(1, Math.round((crowM(h.lat, h.lon, WORK[i].lat, WORK[i].lon) * 1.3) / 1000 / BIKE_KMH * 60)));
  return h.lat == null ? null : WORK.map((w) => Math.max(1, Math.round((crowM(h.lat, h.lon, w.lat, w.lon) * 1.3) / 1000 / BIKE_KMH * 60)));
};
const bikeKm = (h, i) => (Array.isArray(h.bike) ? h.bike.find((b) => b.who === WORK[i].who)?.m : null);
const bikeWorst = (h) => { const t = bikeTimes(h); return t ? Math.max(...t) : null; };
const PERFECT = { bikeMax: BIKEABLE, schoolTop: 25, stationMax: 1500 };
const isPerfect = (f) => Object.entries(PERFECT).every(([k, v]) => f[k] === v);
function passes(h) {
  const f = state.f;
  if ((h.price || 0) > f.priceMax) return false;
  if ((h.living_area || 0) < f.minArea) return false;
  if ((h.rooms || 0) < f.minRooms) return false;
  if (f.stationMax && (h.station_m ?? 1e9) > f.stationMax) return false;
  if (f.noiseMax && h.noise_db != null && h.noise_db >= f.noiseMax) return false;
  if (f.schoolTop && !(rankOf(h) && rankOf(h) <= f.schoolTop)) return false;
  if (f.bikeMax && !((bikeWorst(h) ?? 1e9) <= f.bikeMax)) return false;
  if (f.cphMax && !((cphMin(h) ?? 1e9) <= f.cphMax)) return false;
  if (f.walk && !(h.school_walk_m && h.school_walk_m <= 1500)) return false;
  if (f.plan && !(h.floor_plans || []).length) return false;
  if (f.areas.length && !f.areas.includes(areaOf(h))) return false;
  return true;
}
function changedFilters() { return Object.keys(DEFAULT_FILTERS).filter((k) => JSON.stringify(state.f[k]) !== JSON.stringify(DEFAULT_FILTERS[k])).length; }
const dk1 = (v) => Number(v).toFixed(1).replace(".", ",");
function topLabel(rank) { for (const n of [10, 25, 50, 100, 200]) if (rank <= n) return "Top " + n; return null; }

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const kr = (n) => (n == null ? "?" : n.toLocaleString("da-DK") + " kr");
const km = (m) => (m / 1000).toFixed(1).replace(".", ",") + " km";
const days = (iso) => (Date.now() - new Date(iso).getTime()) / 864e5;
const KIND = { villa: "Villa", "terraced house": "Terraced house" };
const ICON_UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10v11H4V10h3zM7 10l4-7c1.7 0 2.6 1.2 2.2 2.8L12.5 9h5.9a2 2 0 0 1 2 2.3l-1.3 7.6a2 2 0 0 1-2 1.7H7"/></svg>';
const ICON_DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 14V3h3v11h-3zM17 14l-4 7c-1.7 0-2.6-1.2-2.2-2.8L11.5 15H5.6a2 2 0 0 1-2-2.3l1.3-7.6A2 2 0 0 1 6.9 3.4H17"/></svg>';
const ICON_TALK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>';
function nameOf(email) {
  if (email === state.me) return "you";
  const m = state.members.find((x) => x.email.toLowerCase() === (email || "").toLowerCase());
  return m?.display_name || (email || "").split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
const Name = (email) => { const n = nameOf(email); return n === "you" ? "You" : n; };
function ago(iso) {
  const m = (Date.now() - new Date(iso).getTime()) / 6e4;
  if (m < 1) return "now"; if (m < 60) return Math.floor(m) + "m"; if (m < 1440) return Math.floor(m / 60) + "h";
  return Math.floor(m / 1440) + "d";
}

function myVote(id) { return state.votes.find((v) => v.listing_id === id && v.user_email === state.me)?.vote || 0; }
function likers(id) { return state.votes.filter((v) => v.listing_id === id && v.vote === 1).map((v) => v.user_email); }
function noes(id) { return state.votes.filter((v) => v.listing_id === id && v.vote === -1).map((v) => v.user_email); }
// Everyone on the invite list said yes (for a couple: you both like it).
function allLike(h) { const n = Math.max(2, state.members.length); return likers(h.id).length >= n && !noes(h.id).length; }
const walkMin = (m) => Math.max(1, Math.round(m / 80)); // ~4.8 km/h
// Time to Nørreport: walk to the nearest S-train station + ~5 min average wait + typical timetable train minutes.
const NPT = {}; const NPT_WAIT = 5;
async function loadNorreport() {
  try { const d = await (await fetch("data/s_tog_stations.json")).json(); for (const st of d.stations || []) if (st.norreport_min != null) NPT[st.name] = st.norreport_min; } catch { /* stats just stay hidden */ }
}
function cphTrip(h) {
  const train = NPT[h.station_name];
  if (train == null || h.station_m == null) return null;
  const walk = walkMin(h.station_m * 1.3);
  return { walk, wait: NPT_WAIT, train, total: walk + NPT_WAIT + train, station: h.station_name };
}
const cphMin = (h) => cphTrip(h)?.total ?? null;
// 0-100: 45% how good the district school is nationally, 30% how close the S-train is, 25% the longer of the two bike commutes.
function score(h) {
  const g = schoolOf(h)?.grades;
  const r = g?.score_rank ?? g?.rank;
  const sch = r ? 100 * (1 - (r - 1) / g.of) : 40;
  const walk = (h.station_m || 3000) * 1.3;
  const st = Math.max(0, 100 - Math.max(0, walk - 400) / 16); // 100 within ~5 min walk, 0 at ~25 min
  const b = bikeWorst(h);
  const bike = b == null ? 50 : Math.max(0, Math.min(100, b <= 15 ? 100 : b <= 30 ? 100 - (b - 15) * (10 / 3) : 50 - (b - 30) * 5)); // 100 up to 15 min, 50 at 30, 0 at 40
  return Math.round(0.45 * sch + 0.3 * st + 0.25 * bike);
}
function sortList(list) {
  const by = {
    score: (a, b) => score(b) - score(a),
    school: (a, b) => (rankOf(a) ?? 9999) - (rankOf(b) ?? 9999),
    station: (a, b) => (a.station_m ?? 1e9) - (b.station_m ?? 1e9),
    bike: (a, b) => (bikeWorst(a) ?? 1e9) - (bikeWorst(b) ?? 1e9),
    cph: (a, b) => (cphMin(a) ?? 1e9) - (cphMin(b) ?? 1e9),
    price: (a, b) => (a.price || 0) - (b.price || 0),
    sqm: (a, b) => a.price / (a.living_area || 1) - b.price / (b.living_area || 1),
  }[state.sort];
  return by ? list.slice().sort(by) : list;
}
function commentsOf(id) { return state.comments.filter((c) => c.listing_id === id); }
function lastComment(id) { const c = commentsOf(id); return c.length ? c[c.length - 1].created_at : null; }
function isSold(h) { return !!(h.sold_price || h.gone_at); }
// New = we first saw it in the last 3 days and it is fresh on the market (not an old listing we just started tracking).
function isNew(h) { return !isSold(h) && days(h.first_seen) <= 3 && (h.days_on_market == null || h.days_on_market <= 14); }
function noiseOk(h) { return h.noise_db == null || h.noise_db < NOISE_LIMIT_DB; }

function inTab(h, tab) {
  const v = myVote(h.id);
  if (tab === "hidden") return v === -1;
  if (v === -1) return false;
  if (tab === "liked") return likers(h.id).length > 0;
  if (tab === "both") return allLike(h);
  if (tab === "talk") return commentsOf(h.id).length > 0;
  if (tab === "sold") return isSold(h);
  if (isSold(h)) return false;
  if (!passes(h)) return false;
  if (tab === "new") return isNew(h);
  return true;
}

// ---------- data ----------
// The database returns at most 1000 rows per request, so listings are fetched in pages.
async function allListings() {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("listings").select("*").order("first_seen", { ascending: false }).order("id").range(from, from + 999);
    if (error) return { error };
    out.push(...data);
    if (data.length < 1000) return { data: out };
  }
}
async function load() {
  const [l, v, m, r, c] = await Promise.all([
    allListings(),
    sb.from("votes").select("*"),
    sb.from("members").select("*").order("invited_at"),
    sb.from("scan_runs").select("*").not("finished_at", "is", null).order("id", { ascending: false }).limit(1),
    sb.from("comments").select("*").order("created_at").limit(5000),
    loadSchools(),
    loadNorreport(),
  ]);
  state.comments = c.data || [];
  if (l.error) throw l.error;
  state.listings = l.data; state.votes = v.data || []; state.members = m.data || []; state.lastRun = (r.data || [])[0] || null;
  // Open on "All" when there is nothing new today.
  if (state.tab === "new" && !state.listings.some((h) => inTab(h, "new"))) state.tab = "all";
}

async function vote(id, value) {
  const current = myVote(id);
  const next = current === value ? 0 : value;
  state.votes = state.votes.filter((v) => !(v.listing_id === id && v.user_email === state.me));
  if (next) state.votes.push({ listing_id: id, user_email: state.me, vote: next });
  if (next === -1) state.toast = id; else if (state.toast === id) state.toast = null;
  render();
  const q = next
    ? sb.from("votes").upsert({ listing_id: id, user_email: state.me, vote: next, updated_at: new Date().toISOString() })
    : sb.from("votes").delete().match({ listing_id: id, user_email: state.me });
  const { error } = await q;
  if (error) { alertBar("Could not save your vote. Check your connection."); await load(); render(); }
}

function alertBar(msg) { state.error = msg; render(); setTimeout(() => { state.error = null; render(); }, 4000); }

// ---------- views ----------
// Live updates re-render the page, so keep what the person is doing: swipe position, typed text, focus.
function render() {
  const keep = { strips: {}, drafts: {}, focus: document.activeElement?.id, sel: document.activeElement?.selectionStart };
  app.querySelectorAll(".post").forEach((p) => {
    const s = p.querySelector("[data-strip]"); if (s) keep.strips[p.dataset.id] = s.scrollLeft;
    const i = p.querySelector("[data-cform] input"); if (i?.value) keep.drafts[i.id] = i.value;
  });
  renderInner();
  app.querySelectorAll(".post").forEach((p) => {
    const s = p.querySelector("[data-strip]"); const x = keep.strips[p.dataset.id];
    if (s && x) { s.scrollLeft = x; s.dispatchEvent(new Event("scroll")); }
  });
  for (const [id, v] of Object.entries(keep.drafts)) { const i = document.getElementById(id); if (i && !i.value) i.value = v; }
  if (keep.focus) { const f = document.getElementById(keep.focus); if (f) { f.focus(); try { f.setSelectionRange(keep.sel, keep.sel); } catch {} } }
}

function renderInner() {
  if (!state.user) return renderLogin();
  if (!state.members.some((m) => m.email.toLowerCase() === state.me)) return renderNoAccess();
  if (state.view === "access") return renderAccess();
  if (state.view === "guide") { app.innerHTML = guideHTML(); wireGuide(app); return; }
  if (!tourSeen() && !document.querySelector(".tour")) setTimeout(() => openTour(tourCtx()), 400);
  if (state.mode === "schools") return renderSchoolsPage();
  if (state.mode === "insights") return renderInsightsPage();
  renderFeed();
}

// Sign-in: we email a link AND a 6-digit code. On an iPhone Home Screen app the link opens in Safari
// (a separate sign-in), so the code can be typed right here instead.
function renderLogin(msg = "", email = "") {
  const sent = !!email;
  app.innerHTML = `<div class="wrap page">
    <div><img src="logo.svg" alt="" width="56" height="56" style="display:block;margin-bottom:16px"><h2>House finder</h2>
      <p>${sent ? `Check your inbox: we sent a sign-in link to <b>${esc(email)}</b>. Tap the link in the email and you're in.` : "Sign in with the email you were invited with. We'll email you a sign-in link."}</p></div>
    ${sent ? `<div class="form"><span class="err" role="status">${esc(msg)}</span>
      <p class="muted" style="font-size:13px;margin:0">No email after a minute? Look in spam, or send it again.</p>
      <div class="line"><button class="btn" id="again">Send the link again</button><button type="button" class="link-btn" id="back" style="color:var(--mute)">Use another email</button></div></div>`
    : `<form class="form" id="login"><label for="em">Email</label>
      <div class="line"><input id="em" type="email" required autocomplete="email" placeholder="name@example.com"><button class="btn">Send link</button></div>
      <span class="err" role="status">${esc(msg)}</span></form>`}</div>`;
  const send = async (addr) => {
    const { error } = await sb.functions.invoke("login", { body: { email: addr, redirectTo: location.origin + location.pathname } });
    if (!error) return renderLogin("", addr);
    const status = error.context?.status;
    renderLogin(status === 403 ? "That email hasn't been invited. Ask the owner for access." : status === 429 ? "Too many emails in a short time. Wait a minute and try again." : "Could not send the email. Try again in a minute.", status === 403 ? "" : email);
  };
  if (sent) {
    document.getElementById("back").onclick = () => renderLogin();
    document.getElementById("again").onclick = () => send(email);
    return;
  }
  document.getElementById("login").onsubmit = (e) => { e.preventDefault(); send(document.getElementById("em").value.trim().toLowerCase()); };
}

function renderNoAccess() {
  app.innerHTML = `<div class="wrap page"><div><h2>No access yet</h2><p>${esc(state.me)} isn't on the invite list. Ask the owner to invite you.</p></div><button class="btn" id="out">Sign out</button></div>`;
  document.getElementById("out").onclick = () => sb.auth.signOut();
}

function tourCtx() {
  const n = nameOf(state.me);
  const perfect = state.listings.filter((h) => !isSold(h) && passes({ ...h }) && (bikeWorst(h) ?? 1e9) <= BIKEABLE && rankOf(h) && rankOf(h) <= 25 && (h.station_m ?? 1e9) <= 1500 && (h.price || 0) <= DEFAULT_FILTERS.priceMax && (h.living_area || 0) >= DEFAULT_FILTERS.minArea && (h.rooms || 0) >= DEFAULT_FILTERS.minRooms).length;
  return { first: n === "you" ? (state.me || "").split("@")[0].split(/[._-]/)[0].replace(/^./, (c) => c.toUpperCase()) : n.split(" ")[0], w1: WORK[0].place, w2: WORK[1].place, perfect, scanned: state.listings.length };
}
function header() {
  const tabs = [["new", "New"], ["all", "All"], ["liked", "Liked"], ["both", state.members.length > 2 ? "Everyone likes" : "Both like"], ["talk", "Discussed"], ["sold", "Sold"], ["hidden", "Hidden"]];
  const run = state.lastRun ? new Date(state.lastRun.finished_at).toLocaleString("da-DK", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "not yet";
  return `<div class="top"><div class="wrap">
    <div class="row"><h1><img src="logo.svg" alt="" width="26" height="26">House finder</h1><div class="meta"><span>Scanned ${esc(run)}</span>
      <button data-go="guide" class="guide-btn">Guide</button><button data-go="access">Access</button></div></div>
    <div class="mode" role="group" aria-label="View"><button data-mode="houses" aria-pressed="${state.mode === "houses"}">Houses</button><button data-mode="schools" aria-pressed="${state.mode === "schools"}">Best schools</button><button data-mode="insights" aria-pressed="${state.mode === "insights"}">Insights</button></div>
    ${state.mode !== "houses" ? "" : `<nav class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" aria-pressed="${state.tab === k}">${l} <span class="n">${state.listings.filter((h) => inTab(h, k)).length}</span></button>`).join("")}</nav>`}
  </div></div>`;
}

function post(h) {
  // Every photo and floor plan we have. Floor plans go second: they matter most after the first impression.
  const photos = (h.images || []).map((u) => ({ u, plan: false }));
  const plans = (h.floor_plans || []).map((u) => ({ u, plan: true }));
  const pics = [...photos.slice(0, 1), ...plans, ...photos.slice(1)];
  const v = myVote(h.id);
  const who = likers(h.id);
  const both = who.length >= 2;
  const hist = h.price_history || [];
  const firstPrice = hist.length ? hist[0].price : h.price;
  const drop = firstPrice && h.price && h.price < firstPrice ? firstPrice - h.price : 0;
  const noise = h.noise_db == null ? "unknown" : h.noise_db === 0 ? "below 55 dB" : h.noise_db >= 75 ? "75+ dB" : `${h.noise_db}–${h.noise_db + 4} dB`;
  const noiseCls = h.noise_db >= 60 ? "warn" : "";
  const sc = schoolOf(h)?.grades;
  const school = h.school_name
    ? `<button class="linkish" data-school="${esc(h.school_id || "")}">${esc(h.school_name)}</button>${topLabel(rankOf(h)) ? ` <span class="toprank">${topLabel(rankOf(h))} in DK</span>` : ""}${rankOf(h) ? `<br><span class="sline"><b>#${rankOf(h)}</b> of ${sc?.of || "?"} public schools${sc?.avg ? " · exams " + dk1(sc.avg) : ""}${schoolOf(h)?.wellbeing?.["Generel trivsel"] ? " · well-being " + dk1(schoolOf(h).wellbeing["Generel trivsel"]) + "/5" : ""}</span>` : ""}${h.school_walk_m ? ` · <span class="${h.school_walk_m <= 1500 ? "ok" : ""}">${km(h.school_walk_m)}, ${walkMin(h.school_walk_m)} min walk${h.school_walk_m <= 1500 ? ", kids can walk" : ""}</span>` : ""}`
    : '<span class="muted">not found</span>';
  const sold = isSold(h);
  const no = noes(h.id);
  const whoText = [who.length ? `Yes: ${who.map(nameOf).join(", ")}` : "", no.length ? `No: ${no.map(nameOf).join(", ")}` : ""].filter(Boolean).join(" · ");
  const talk = commentsOf(h.id);
  return `<article class="post${sold ? " sold" : ""}" data-id="${esc(h.id)}">
    <div class="hd"><div class="t"><div class="addr">${esc(h.address)}</div><div class="sub">${esc(h.zip)} ${esc(h.city)} · ${esc(KIND[h.kind] || h.kind)}</div></div>
      <span class="badge score" title="Overall 0–100: school 45%, S-train 30%, bike to work 25%">${score(h)}</span>${who.length && no.length ? '<span class="badge">DEBATE</span>' : ""}${isNew(h) ? '<span class="badge">NEW</span>' : ""}${sold ? '<span class="badge dark">SOLD</span>' : ""}</div>
    <div class="pics"><div class="strip" data-strip>${pics.map((p, i) => `<img src="${esc(p.u)}" alt="${p.plan ? "Floor plan" : "Photo " + (i + 1)} of ${esc(h.address)}" class="${p.plan ? "plan" : ""}" loading="lazy" referrerpolicy="no-referrer">`).join("")}</div>
      <span class="count" data-count>${pics.length ? (pics[0].plan ? "Floor plan" : `1 / ${pics.length}`) : "No photos"}</span></div>
    <div class="acts">
      <button class="ib up${v === 1 ? " on" : ""}" data-vote="1" aria-label="Thumbs up, like this house" aria-pressed="${v === 1}">${ICON_UP}</button>
      <button class="ib down${v === -1 ? " on" : ""}" data-vote="-1" aria-label="Thumbs down, hide this house" aria-pressed="${v === -1}">${ICON_DOWN}</button>
      <button class="ib" data-talk aria-label="Comments (${talk.length})" aria-expanded="${state.open.has(h.id)}">${ICON_TALK}</button>
      <div class="dots" data-dots>${pics.map((p, i) => `<span class="${p.plan ? "plan" : ""}${i === 0 ? " on" : ""}"></span>`).join("")}</div>
      <a href="${esc(h.url)}" target="_blank" rel="noopener">Listing →</a></div>
    <div class="body">
      ${whoText ? `<div class="who">${esc(whoText)}</div>` : ""}
      ${sold
        ? `<div class="price"><s>Asking ${kr(h.price)}</s></div><div style="font-size:16px;font-weight:600">${h.sold_price ? "Sold for " + kr(h.sold_price) : "Off the market · sold price not registered yet"}</div>`
        : `<div class="price"><b>${kr(h.price)}</b><small>${h.days_on_market ?? Math.round(days(h.first_seen))} days on market</small>${drop ? `<span class="drop">−${kr(drop)}</span>` : ""}</div>`}
      <div class="fchips">${factChips(h)}</div>
      ${allLike(h) ? `<div class="both">♥ ${state.members.length > 2 ? "Everyone likes this" : "You both like this"}</div>` : ""}
      ${infoRows(h)}
      ${thread(h, talk)}
    </div></article>`;
}

function commentHtml(c, h) {
  const mine = c.user_email === state.me;
  return `<div class="cm${c.parent_id ? " reply" : ""}"><div><b>${esc(Name(c.user_email))}</b> ${esc(c.body)}</div>
    <div class="cm-meta"><span>${ago(c.created_at)}</span>${state.open.has(h.id) ? `<button data-reply="${c.parent_id || c.id}">Reply</button>${mine ? `<button data-delc="${c.id}">Delete</button>` : ""}` : ""}</div></div>`;
}

function thread(h, talk) {
  const open = state.open.has(h.id);
  const roots = talk.filter((c) => !c.parent_id);
  const kids = (id) => talk.filter((c) => c.parent_id === id);
  let list;
  if (open) list = roots.map((r) => commentHtml(r, h) + kids(r.id).map((k) => commentHtml(k, h)).join("")).join("");
  else list = talk.slice(-2).map((c) => commentHtml(c, h)).join("");
  const more = !open && talk.length > 2 ? `<button class="more" data-talk>View all ${talk.length} comments</button>` : "";
  const replyId = state.replyTo[h.id];
  const replyName = replyId ? Name(talk.find((c) => c.id === replyId)?.user_email) : "";
  const box = open || !talk.length ? `<form class="cbox" data-cform>
      ${replyId ? `<div class="cm-meta">Replying to ${esc(replyName)} <button type="button" data-noreply>Cancel</button></div>` : ""}
      <div class="line"><label class="sr" for="c-${esc(h.id)}">Comment</label><input id="c-${esc(h.id)}" name="body" maxlength="2000" autocomplete="off" placeholder="${replyId ? "Write a reply…" : "Add a comment…"}">
      <button class="post-btn">Post</button></div></form>` : "";
  return `<div class="talk">${more}${list}${box}</div>`;
}

function renderFeed() {
  let list = sortList(state.listings.filter((h) => inTab(h, state.tab)));
  if (state.tab === "talk") list = list.sort((a, b) => lastComment(b.id).localeCompare(lastComment(a.id)));
  const showFilters = !["hidden", "sold", "liked", "talk"].includes(state.tab);
  app.innerHTML = `${header()}<div class="wrap">
    ${showFilters ? filterBar() : ""}
    ${state.error ? `<p class="err center">${esc(state.error)}</p>` : ""}
    <main class="feed">${list.map(post).join("") || '<p class="muted center pad">Nothing here yet.</p>'}</main></div>
    ${state.toast ? '<div class="toast" role="status"><span>House hidden</span><button data-undo>Undo</button></div>' : ""}`;
}

// ---------- graphical house facts: one line per measure, dot on a zoned track (same look as school stats) ----------
const median = (a) => { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const sqmCache = new Map();
function areaSqm(h) {
  const a = areaOf(h); if (sqmCache.has(a)) return sqmCache.get(a);
  const v = median(state.listings.filter((x) => areaOf(x) === a && x.price && x.living_area && !isSold(x)).map((x) => x.price / x.living_area));
  sqmCache.set(a, v); return v;
}
// Light scale labels under a track: [[percent, text], ...]
const axisTicks = (t) => (t.length ? `<div class="zax">${t.map(([p, l], i) => `<span style="left:${p}%" class="${i === 0 ? "first" : i === t.length - 1 ? "last" : ""}">${l}</span>`).join("")}</div>` : "");
// zones: [[upTo, tier], ...] over [lo, hi]; tier = perfect | okish | far
function zrow({ label, sub, extra = "", value, v, lo, hi, zones, tick, tickLabel, cls, attrs = "", ticks = [] }) {
  const x = (n) => Math.max(1.5, Math.min(98.5, ((n - lo) / (hi - lo)) * 100));
  let from = lo;
  const segs = zones.map(([to, t]) => { const seg = `<i class="z ${t}" style="left:${x(from)}%;width:${x(Math.min(to, hi)) - x(from)}%"></i>`; from = to; return seg; }).join("");
  const tier = cls || (zones.find(([to]) => v <= to) || zones[zones.length - 1])[1];
  return `<div class="zrow"${attrs}><div class="zl"><span>${label}</span>${sub ? `<small>${sub}</small>` : ""}${extra}</div>
    <div class="ztrack">${segs}${tick != null ? `<em style="left:${x(tick)}%" title="${esc(tickLabel || "")}"></em>` : ""}<b class="zdot ${tier}" style="left:${x(v)}%"></b>${axisTicks(ticks.map(([n, t]) => [x(n), t]))}</div>
    <span class="zv ${tier}">${value}</span></div>`;
}
function infoRows(h) {
  const rows = [];
  const sc = schoolOf(h), r = rankOf(h), of = sc?.grades?.of || 817;
  if (h.school_name) {
    const pct = r ? 100 * (1 - (r - 1) / of) : null;
    const sub = `<button class="linkish" data-school="${esc(h.school_id || "")}">${esc(h.school_name)}</button>`;
    const walkSub = h.school_walk_m ? `<small class="${h.school_walk_m <= 1500 ? "zok" : ""}">${walkMin(h.school_walk_m)} min walk${h.school_walk_m <= 1500 ? " 🚶" : ""}</small>` : "";
    rows.push(pct == null ? `<div class="zrow"><div class="zl"><span>School</span><small>${sub}</small>${walkSub}</div><div class="ztrack"></div><span class="zv">no rank</span></div>`
      : zrow({ label: "School", sub, extra: walkSub, value: `#${r}${topLabel(r) ? `<small>${topLabel(r)} in DK</small>` : `<small>of ${of}</small>`}`, v: pct, lo: 0, hi: 100,
        zones: [[75, "far"], [94, "okish"], [100, "perfect"]], tick: 50, tickLabel: "Middle of Denmark",
        ticks: [[0, "#" + of], [50, "middle"], [100, "#1"]] })); // green = top ~50, amber = top ~200
  }
  if (h.station_m != null) {
    const w = walkMin(h.station_m * 1.3);
    rows.push(zrow({ label: "S-train", sub: `${esc(h.station_name)} St. · ${km(h.station_m)}`, value: `${w} min<small>walk</small>`, v: w, lo: 0, hi: 30, zones: [[10, "perfect"], [20, "okish"], [30, "far"]], ticks: [[0, "0"], [10, "10"], [20, "20"], [30, "30"]] }));
  }
  const trip = cphTrip(h);
  if (trip) rows.push(zrow({ label: "To Nørreport", sub: `train ${trip.train} min`, extra: `<small>+ walk ${trip.walk}, wait ~${trip.wait}</small>`, value: `${trip.total} min<small>door to door</small>`, v: Math.min(trip.total, 60), lo: 0, hi: 60, zones: [[30, "perfect"], [45, "okish"], [60, "far"]], ticks: [[0, "0"], [30, "30"], [45, "45"], [60, "60"]] }));
  const t = bikeTimes(h);
  if (t) WORK.forEach((wk, i) => rows.push(zrow({ label: `${esc(wk.who)} bikes`, sub: bikeKm(h, i) ? `to ${esc(wk.place)} · ${km(bikeKm(h, i))} route` : `to ${esc(wk.place)} · estimate`, value: `${t[i]} min`, v: t[i], lo: 0, hi: 40, zones: [[BIKE_PERFECT, "perfect"], [BIKEABLE, "okish"], [40, "far"]], ticks: [[0, "0"], [BIKE_PERFECT, String(BIKE_PERFECT)], [BIKEABLE, String(BIKEABLE)], [40, "40"]] })));
  if (h.noise_db != null) {
    const db = h.noise_db === 0 ? 50 : h.noise_db + 2;
    rows.push(zrow({ label: "Road noise", sub: h.noise_db === 0 ? "quiet street" : "Lden at the address", value: h.noise_db === 0 ? "< 55<small>dB</small>" : `${h.noise_db}–${h.noise_db + 4}<small>dB</small>`, v: db, lo: 45, hi: 75, zones: [[55, "perfect"], [60, "okish"], [75, "far"]], ticks: [[45, "45"], [55, "55"], [65, "65"], [75, "75"]] }));
  }
  const avg = areaSqm(h);
  if (avg && h.price && h.living_area) {
    const me = h.price / h.living_area, ratio = me / avg;
    rows.push(zrow({ label: "Price per m²", sub: `${esc(areaOf(h))} avg ${Math.round(avg / 1000)}k`, value: `${Math.round(me / 1000)}k<small>${ratio < 0.97 ? Math.round((1 - ratio) * 100) + "% below" : ratio > 1.03 ? Math.round((ratio - 1) * 100) + "% above" : "on average"}</small>`,
      v: ratio, lo: 0.6, hi: 1.4, zones: [[0.97, "perfect"], [1.1, "okish"], [1.4, "far"]], tick: 1, tickLabel: "Area average", ticks: [[0.6, "−40%"], [1, "avg"], [1.4, "+40%"]] }));
  }
  return `<div class="zrows">${rows.join("")}</div>`;
}
function factChips(h) {
  const E = { A: "#15803d", B: "#4d7c0f", C: "#a16207", D: "#c2410c", E: "#b91c1c", F: "#991b1b", G: "#7f1d1d" };
  const el = (h.energy_label || "").toUpperCase(), ec = E[el[0]];
  return [
    h.living_area && `<span><b>${esc(h.living_area)}</b> m²</span>`,
    h.rooms && `<span><b>${esc(h.rooms)}</b> rooms</span>`,
    h.lot_area && `<span><b>${esc(h.lot_area)}</b> m² lot</span>`,
    h.year_built && `<span>built <b>${esc(h.year_built)}</b></span>`,
    el && `<span class="en" style="--ec:${ec || "#78716c"}">energy <b>${esc(el)}</b></span>`,
    h.monthly_expense && `<span><b>${kr(h.monthly_expense).replace(" kr", "")}</b> kr/md</span>`,
  ].filter(Boolean).join("");
}
function bikeLine(h) {
  const t = bikeTimes(h); if (!t) return "";
  return `<br>Bike to work: ${WORK.map((w, i) => `<span class="bk ${bikeTier(t[i])}">${esc(w.who)} ${t[i]} min</span>`).join(" · ")}`;
}
function sel(key, label, opts) {
  return `<label class="fl"><span>${label}</span><select data-fsel="${key}">${opts.map(([v, t]) => `<option value="${v}"${String(state.f[key]) === String(v) ? " selected" : ""}>${t}</option>`).join("")}</select></label>`;
}
function filterBar() {
  const f = state.f, n = changedFilters();
  const areas = [...new Set(state.listings.map(areaOf).filter(Boolean))].sort((a, b) => a.localeCompare(b, "da"));
  const summary = [`≤ ${(f.priceMax / 1e6).toLocaleString("da-DK")} M`, `${f.minArea} m²+`, `${f.minRooms - 1}+ bedrooms`,
    f.stationMax ? `S-train ≤ ${km(f.stationMax)}` : "", f.noiseMax ? `noise < ${f.noiseMax} dB` : "", f.schoolTop ? `school top ${f.schoolTop}` : "", f.bikeMax ? `both bike ≤ ${f.bikeMax} min` : "", f.cphMax ? `Nørreport ≤ ${f.cphMax} min` : "",
    f.walk ? "school walkable" : "", f.plan ? "has floor plan" : "", f.areas.length ? f.areas.join(", ") : ""].filter(Boolean).join(" · ");
  return `<div class="filters">
      <button class="chip" data-fopen aria-expanded="${state.showFilters}" aria-pressed="${n > 0}">Filters${n ? " · " + n : ""}</button>
      <button class="chip star" data-fperfect aria-pressed="${isPerfect(f)}" title="Top 25 school, S-train within 1,5 km, both of you bike to work in ${BIKEABLE} min or less">★ Perfect match</button>
      <button class="chip" data-ftoggle="bikeMax" aria-pressed="${f.bikeMax === BIKEABLE}">Both bike ≤ ${BIKEABLE} min</button>
      <button class="chip" data-fbike15 aria-pressed="${f.bikeMax === BIKE_PERFECT}">Bike ≤ ${BIKE_PERFECT} min</button>
      <button class="chip" data-ftoggle="schoolTop" aria-pressed="${f.schoolTop === 25}">Top 25 school</button>
      <button class="chip" data-ftoggle="walk" aria-pressed="${f.walk}">Kids can walk</button>
      <button class="chip" data-ftoggle="plan" aria-pressed="${f.plan}">Has floor plan</button>
      <label class="chip sort"><span class="sr">Sort</span><select data-sort>${SORTS.map(([k, l]) => `<option value="${k}"${state.sort === k ? " selected" : ""}>Sort: ${l}</option>`).join("")}</select></label></div>
    ${state.showFilters ? `<div class="fpanel">
      ${sel("priceMax", "Max price", [4, 5, 6, 7, 7.5, 8].map((m) => [m * 1e6, m.toLocaleString("da-DK") + " M kr"]))}
      ${sel("minArea", "Min size", [80, 100, 120, 140, 160, 180].map((m) => [m, m + " m²"]))}
      ${sel("minRooms", "Bedrooms", [3, 4, 5, 6].map((r) => [r, `${r - 1}+`]))}
      ${sel("stationMax", "S-train within", [[500, "0,5 km"], [1000, "1 km"], [1500, "1,5 km"], [2000, "2 km"], [3000, "3 km"], [0, "Any distance"]])}
      ${sel("noiseMax", "Road noise", [[55, "Under 55 dB (quiet)"], [58, "Under 58 dB"], [65, "Under 65 dB"], [0, "Any"]])}
      ${sel("schoolTop", "District school rank", [[0, "Any"], [10, "Top 10 in Denmark"], [25, "Top 25"], [50, "Top 50"], [100, "Top 100"], [200, "Top 200"]])}
      ${sel("bikeMax", "Bike to work (both of you)", [[0, "Any"], [15, "Perfect: 15 min or less"], [20, "20 min or less"], [25, "25 min or less"], [30, "OK: 30 min or less"]])}
      ${sel("cphMax", "Train to Nørreport (door to door)", [[0, "Any"], [20, "20 min or less"], [25, "25 min or less"], [30, "30 min or less"], [40, "40 min or less"], [50, "50 min or less"]])}
      <div class="fl wide"><span>Areas</span><div class="area-chips">${areas.map((a) => `<button class="chip sm" data-farea="${esc(a)}" aria-pressed="${f.areas.includes(a)}">${esc(a)}</button>`).join("")}</div></div>
      <div class="fl wide fbtns"><button class="link-btn" data-freset style="color:var(--mute)">Reset to our criteria</button><button class="btn" data-fopen>Show houses</button></div>
    </div>` : `<p class="fsum">${esc(summary)}</p>`}`;
}

function renderInsightsPage() {
  app.innerHTML = `${header()}<div class="wrap wide" id="insights"></div>`;
  renderInsights(document.getElementById("insights"), state.listings, {
    isSold, getSchool, bikeTimes, cphTrip, schoolsReady, loadSchools,
    rerender: () => state.mode === "insights" && render(),
    openSchool: (id) => { state.backY = null; selectSchool(id, true); state.mode = "schools"; render(); window.scrollTo(0, 0); },
    goHouse: (id) => { state.mode = "houses"; state.tab = "all"; render(); requestAnimationFrame(() => { const el = document.querySelector(`.post[data-id="${CSS.escape(id)}"]`); if (el) el.scrollIntoView({ block: "start" }); else alertBar("That house is hidden by your filters."); }); },
  });
}
function renderSchoolsPage() {
  app.innerHTML = `${header()}<div class="wrap wide" id="schools"></div>`;
  const live = state.listings.filter((h) => passes(h) && !isSold(h) && myVote(h.id) !== -1);
  renderSchools(document.getElementById("schools"), live, { esc, kr, km, all: state.listings, bikeTimes, bikeTier, WORK, BIKEABLE, back: state.backY != null ? () => { const y = state.backY; state.backY = null; state.mode = "houses"; render(); requestAnimationFrame(() => window.scrollTo(0, y)); } : null }, () => state.mode === "schools" && render());
}

function renderAccess() {
  const owner = state.members.find((m) => m.email.toLowerCase() === state.me)?.role === "owner";
  app.innerHTML = `<div class="wrap page">
    <button data-go="feed" style="border:0;background:none;padding:0;min-height:44px;text-align:left;color:var(--mute)">← Back to houses</button>
    <div><h2>Who can see this</h2><p>Only invited people can sign in. Nobody can create an account on their own.</p></div>
    <form class="form" id="nm"><label for="nme">Your name (shown on comments and votes)</label>
      <div class="line"><input id="nme" maxlength="40" value="${esc(state.members.find((m) => m.email.toLowerCase() === state.me)?.display_name || "")}" placeholder="e.g. Dominykas"><button class="btn">Save</button></div></form>
    ${owner ? `<form class="form" id="inv"><label for="ie">Invite by email</label>
      <div class="line"><input id="ie" type="email" required placeholder="name@example.com"><button class="btn">Invite</button></div>
      <span class="muted" id="invmsg" role="status">They get an email with a sign-in link.</span></form>` : ""}
    <div class="card">${state.members.map((m) => `<div class="person"><div class="avatar">${esc((m.email[0] || "?").toUpperCase())}</div>
      <div class="t"><div class="e">${esc(m.email)}${m.email.toLowerCase() === state.me ? " (you)" : ""}</div><div class="sub muted" style="font-size:12px">${m.role === "owner" ? "Owner" : "Member"}</div></div>
      ${owner && m.role !== "owner" ? `<button class="link-btn" data-remove="${esc(m.email)}">Remove</button>` : ""}</div>`).join("")}</div>
    <p>Everyone on this list gets the morning email.</p>
    <button class="btn" id="out" style="background:#fff;color:var(--ink);border:1px solid var(--line)">Sign out</button></div>`;
  document.getElementById("out").onclick = () => sb.auth.signOut();
  document.getElementById("nm").onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await sb.from("members").update({ display_name: document.getElementById("nme").value.trim() || null }).eq("email", state.members.find((m) => m.email.toLowerCase() === state.me).email);
    if (error) return alertBar("Could not save your name.");
    await load(); state.view = "feed"; render();
  };
  const f = document.getElementById("inv");
  if (f) f.onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById("ie").value.trim().toLowerCase();
    const msg = document.getElementById("invmsg");
    msg.textContent = "Sending…";
    const { error } = await sb.functions.invoke("invite", { body: { action: "invite", email, redirectTo: location.origin + location.pathname } });
    if (error) { msg.textContent = "Could not invite: " + (error.message || error); msg.className = "err"; return; }
    await load(); renderAccess();
  };
}

// ---------- events (one delegated listener) ----------
app.addEventListener("click", async (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.mode) { unfocusSchool(); state.backY = null; state.mode = t.dataset.mode; render(); window.scrollTo(0, 0); }
  else if ("school" in t.dataset) { state.backY = window.scrollY; if (t.dataset.school) selectSchool(t.dataset.school, true); state.mode = "schools"; render(); window.scrollTo(0, 0); }
  else if (t.dataset.tab) { state.tab = t.dataset.tab; state.toast = null; render(); window.scrollTo(0, 0); }
  else if ("fopen" in t.dataset) { state.showFilters = !state.showFilters; render(); }
  else if (t.dataset.ftoggle) { const k = t.dataset.ftoggle; state.f[k] = k === "schoolTop" ? (state.f.schoolTop === 25 ? 0 : 25) : k === "bikeMax" ? (state.f.bikeMax === BIKEABLE ? 0 : BIKEABLE) : !state.f[k]; saveFilters(); render(); }
  else if (t.dataset.farea) { const a = t.dataset.farea, s = new Set(state.f.areas); s.has(a) ? s.delete(a) : s.add(a); state.f.areas = [...s]; saveFilters(); render(); }
  else if ("fbike15" in t.dataset) { state.f.bikeMax = state.f.bikeMax === BIKE_PERFECT ? 0 : BIKE_PERFECT; saveFilters(); render(); }
  else if ("fperfect" in t.dataset) { const on = isPerfect(state.f); for (const [k, v] of Object.entries(PERFECT)) state.f[k] = on ? DEFAULT_FILTERS[k] : v; if (!on) state.sort = "score"; saveFilters(); localStorage.setItem("hf-sort", state.sort); render(); }
  else if ("freset" in t.dataset) { state.f = { ...DEFAULT_FILTERS }; saveFilters(); render(); }
  else if (t.dataset.vote) vote(t.closest(".post").dataset.id, Number(t.dataset.vote));
  else if ("undo" in t.dataset) vote(state.toast, -1);
  else if ("talk" in t.dataset) { const id = t.closest(".post").dataset.id; state.open.has(id) ? state.open.delete(id) : state.open.add(id); render(); if (state.open.has(id)) document.getElementById("c-" + id)?.focus(); }
  else if (t.dataset.reply) { const id = t.closest(".post").dataset.id; state.replyTo[id] = Number(t.dataset.reply); render(); document.getElementById("c-" + id)?.focus(); }
  else if ("noreply" in t.dataset) { delete state.replyTo[t.closest(".post").dataset.id]; render(); }
  else if (t.dataset.delc) {
    const id = Number(t.dataset.delc);
    state.comments = state.comments.filter((c) => c.id !== id && c.parent_id !== id); render();
    const { error } = await sb.from("comments").delete().eq("id", id);
    if (error) { alertBar("Could not delete the comment."); await load(); render(); }
  }
  else if ("tour" in t.dataset) openTour(tourCtx());
  else if (t.dataset.go) { state.view = t.dataset.go; render(); window.scrollTo(0, 0); }
  else if (t.dataset.remove) {
    if (!confirm(`Remove ${t.dataset.remove}? They will no longer be able to sign in.`)) return;
    const { error } = await sb.functions.invoke("invite", { body: { action: "remove", email: t.dataset.remove } });
    if (error) alertBar("Could not remove: " + error.message);
    await load(); renderAccess();
  }
});

app.addEventListener("change", (e) => {
  if (e.target.dataset?.sort != null) { state.sort = e.target.value; localStorage.setItem("hf-sort", state.sort); render(); return; }
  const k = e.target.dataset?.fsel;
  if (!k) return;
  state.f[k] = Number(e.target.value);
  saveFilters(); render();
});

app.addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-cform]");
  if (!form) return;
  e.preventDefault();
  const id = form.closest(".post").dataset.id;
  const body = form.body.value.trim();
  if (!body) return;
  form.body.value = "";
  state.open.add(id);
  const row = { listing_id: id, user_email: state.me, body, parent_id: state.replyTo[id] || null };
  delete state.replyTo[id];
  const { data, error } = await sb.from("comments").insert(row).select().single();
  if (error) { alertBar("Could not post the comment."); form.body.value = body; return; }
  if (!state.comments.some((c) => c.id === data.id)) state.comments.push(data);
  render();
});

// Update the photo counter and dots while swiping.
app.addEventListener("scroll", (e) => {
  const strip = e.target;
  if (!strip.matches?.("[data-strip]")) return;
  const i = Math.round(strip.scrollLeft / strip.clientWidth);
  const post = strip.closest(".post");
  const imgs = strip.querySelectorAll("img");
  post.querySelector("[data-count]").textContent = imgs[i]?.classList.contains("plan") ? "Floor plan" : `${i + 1} / ${imgs.length}`;
  post.querySelectorAll("[data-dots] span").forEach((d, j) => d.classList.toggle("on", j === i));
}, true);

// ---------- live updates ----------
let live;
function subscribe() {
  live?.unsubscribe();
  live = sb.channel("house-finder")
    .on("postgres_changes", { event: "*", schema: "public", table: "comments" }, ({ eventType, new: n, old: o }) => {
      if (eventType === "INSERT" && !state.comments.some((c) => c.id === n.id)) state.comments.push(n);
      if (eventType === "DELETE") state.comments = state.comments.filter((c) => c.id !== o.id);
      render();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "votes" }, ({ eventType, new: n, old: o }) => {
      const r = eventType === "DELETE" ? o : n;
      if (r.user_email === state.me) return; // our own votes are already shown
      state.votes = state.votes.filter((v) => !(v.listing_id === r.listing_id && v.user_email === r.user_email));
      if (eventType !== "DELETE") state.votes.push(n);
      render();
    })
    .subscribe();
}

// ---------- start ----------
async function start(session) {
  state.user = session?.user || null;
  state.me = state.user?.email?.toLowerCase() || null;
  if (state.user) {
    try { await load(); subscribe(); } catch (err) { app.innerHTML = `<p class="err center pad">Could not load houses: ${esc(err.message)}</p>`; return; }
  }
  render();
}
sb.auth.onAuthStateChange((_event, session) => { if ((session?.user?.id || null) !== (state.user?.id || null)) start(session); });
sb.auth.getSession().then(({ data }) => start(data.session));
