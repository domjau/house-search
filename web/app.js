import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY, NOISE_LIMIT_DB } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById("app");

const state = {
  user: null, me: null, members: [], listings: [], votes: [], lastRun: null,
  tab: "new", view: "feed", onlyQuiet: true, onlyWalkSchool: false, toast: null,
};

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const kr = (n) => (n == null ? "?" : n.toLocaleString("da-DK") + " kr");
const km = (m) => (m / 1000).toFixed(1).replace(".", ",") + " km";
const days = (iso) => (Date.now() - new Date(iso).getTime()) / 864e5;
const KIND = { villa: "Villa", "terraced house": "Terraced house" };
const ICON_UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10v11H4V10h3zM7 10l4-7c1.7 0 2.6 1.2 2.2 2.8L12.5 9h5.9a2 2 0 0 1 2 2.3l-1.3 7.6a2 2 0 0 1-2 1.7H7"/></svg>';
const ICON_DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 14V3h3v11h-3zM17 14l-4 7c-1.7 0-2.6-1.2-2.2-2.8L11.5 15H5.6a2 2 0 0 1-2-2.3l1.3-7.6A2 2 0 0 1 6.9 3.4H17"/></svg>';
const nameOf = (email) => (email || "").split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

function myVote(id) { return state.votes.find((v) => v.listing_id === id && v.user_email === state.me)?.vote || 0; }
function likers(id) { return state.votes.filter((v) => v.listing_id === id && v.vote === 1).map((v) => v.user_email); }
function isSold(h) { return !!(h.sold_price || h.gone_at); }
// New = we first saw it in the last 3 days and it is fresh on the market (not an old listing we just started tracking).
function isNew(h) { return !isSold(h) && days(h.first_seen) <= 3 && (h.days_on_market == null || h.days_on_market <= 14); }
function noiseOk(h) { return h.noise_db == null || h.noise_db < NOISE_LIMIT_DB; }

function inTab(h, tab) {
  const v = myVote(h.id);
  if (tab === "hidden") return v === -1;
  if (v === -1) return false;
  if (tab === "liked") return likers(h.id).length > 0;
  if (tab === "sold") return isSold(h);
  if (isSold(h)) return false;
  if (!h.matches) return false;
  if (state.onlyQuiet && !noiseOk(h)) return false;
  if (state.onlyWalkSchool && !(h.school_walk_m && h.school_walk_m <= 1500)) return false;
  if (tab === "new") return isNew(h);
  return true;
}

// ---------- data ----------
async function load() {
  const [l, v, m, r] = await Promise.all([
    sb.from("listings").select("*").order("first_seen", { ascending: false }).limit(2000),
    sb.from("votes").select("*"),
    sb.from("members").select("*").order("invited_at"),
    sb.from("scan_runs").select("*").not("finished_at", "is", null).order("id", { ascending: false }).limit(1),
  ]);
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
function render() {
  if (!state.user) return renderLogin();
  if (!state.members.some((m) => m.email.toLowerCase() === state.me)) return renderNoAccess();
  if (state.view === "access") return renderAccess();
  renderFeed();
}

function renderLogin(msg = "") {
  app.innerHTML = `<div class="wrap page">
    <div><h2>House finder</h2><p>Sign in with the email you were invited with. We'll send you a sign-in link.</p></div>
    <form class="form" id="login"><label for="em">Email</label>
      <div class="line"><input id="em" type="email" required autocomplete="email" placeholder="name@example.com"><button class="btn">Send link</button></div>
      <span class="${msg.startsWith("Check") ? "muted" : "err"}" role="status">${esc(msg)}</span></form></div>`;
  document.getElementById("login").onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById("em").value.trim();
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } });
    renderLogin(error ? "That email hasn't been invited. Ask Dominykas for access." : "Check your inbox for the sign-in link.");
  };
}

function renderNoAccess() {
  app.innerHTML = `<div class="wrap page"><div><h2>No access yet</h2><p>${esc(state.me)} isn't on the invite list. Ask the owner to invite you.</p></div><button class="btn" id="out">Sign out</button></div>`;
  document.getElementById("out").onclick = () => sb.auth.signOut();
}

function header() {
  const tabs = [["new", "New"], ["all", "All"], ["liked", "Liked"], ["sold", "Sold"], ["hidden", "Hidden"]];
  const run = state.lastRun ? new Date(state.lastRun.finished_at).toLocaleString("da-DK", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "not yet";
  return `<div class="top"><div class="wrap">
    <div class="row"><h1>House finder</h1><div class="meta"><span>Scanned ${esc(run)}</span>
      <button data-go="access">Access</button></div></div>
    <nav class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" aria-pressed="${state.tab === k}">${l} <span class="n">${state.listings.filter((h) => inTab(h, k)).length}</span></button>`).join("")}</nav>
  </div></div>`;
}

function post(h) {
  const photos = (h.images || []).slice(0, 3);
  const plans = (h.floor_plans || []).slice(0, 1);
  const pics = [...photos.map((u) => ({ u, plan: false })), ...plans.map((u) => ({ u, plan: true }))];
  const v = myVote(h.id);
  const who = likers(h.id);
  const both = who.length >= 2;
  const hist = h.price_history || [];
  const firstPrice = hist.length ? hist[0].price : h.price;
  const drop = firstPrice && h.price && h.price < firstPrice ? firstPrice - h.price : 0;
  const noise = h.noise_db == null ? "unknown" : h.noise_db === 0 ? "below 55 dB" : h.noise_db >= 75 ? "75+ dB" : `${h.noise_db}–${h.noise_db + 4} dB`;
  const noiseCls = h.noise_db >= 60 ? "warn" : "";
  const school = h.school_name
    ? `${esc(h.school_name)}${h.school_grade ? " · avg " + esc(h.school_grade) : ""}${h.school_walk_m ? ` · <span class="${h.school_walk_m <= 1500 ? "ok" : ""}">${km(h.school_walk_m)} walk${h.school_walk_m <= 1500 ? ", kids can walk" : ""}</span>` : ""}`
    : '<span class="muted">coming soon</span>';
  const sold = isSold(h);
  const whoText = both ? "You both like this" : who.length ? `Liked by ${who.map((e) => (e === state.me ? "you" : nameOf(e))).join(", ")}` : "";
  return `<article class="post${sold ? " sold" : ""}" data-id="${esc(h.id)}">
    <div class="hd"><div class="t"><div class="addr">${esc(h.address)}</div><div class="sub">${esc(h.zip)} ${esc(h.city)} · ${esc(KIND[h.kind] || h.kind)}</div></div>
      ${both ? '<span class="badge ok">BOTH LIKE</span>' : ""}${isNew(h) ? '<span class="badge">NEW</span>' : ""}${sold ? '<span class="badge dark">SOLD</span>' : ""}</div>
    <div class="pics"><div class="strip" data-strip>${pics.map((p, i) => `<img src="${esc(p.u)}" alt="${p.plan ? "Floor plan" : "Photo " + (i + 1)} of ${esc(h.address)}" class="${p.plan ? "plan" : ""}" loading="lazy" referrerpolicy="no-referrer">`).join("")}</div>
      <span class="count" data-count>${pics.length ? (pics[0].plan ? "Floor plan" : `1 / ${pics.length}`) : "No photos"}</span></div>
    <div class="acts">
      <button class="ib up${v === 1 ? " on" : ""}" data-vote="1" aria-label="Thumbs up, like this house" aria-pressed="${v === 1}">${ICON_UP}</button>
      <button class="ib down${v === -1 ? " on" : ""}" data-vote="-1" aria-label="Thumbs down, hide this house" aria-pressed="${v === -1}">${ICON_DOWN}</button>
      <div class="dots" data-dots>${pics.map((p, i) => `<span class="${p.plan ? "plan" : ""}${i === 0 ? " on" : ""}"></span>`).join("")}</div>
      <a href="${esc(h.url)}" target="_blank" rel="noopener">Listing →</a></div>
    <div class="body">
      ${whoText ? `<div class="who">${esc(whoText)}</div>` : ""}
      ${sold
        ? `<div class="price"><s>Asking ${kr(h.price)}</s></div><div style="font-size:16px;font-weight:600">${h.sold_price ? "Sold for " + kr(h.sold_price) : "Off the market · sold price not registered yet"}</div>`
        : `<div class="price"><b>${kr(h.price)}</b><small>${h.days_on_market ?? Math.round(days(h.first_seen))} days on market</small>${drop ? `<span class="drop">−${kr(drop)}</span>` : ""}</div>`}
      <div class="facts">${esc(h.living_area)} m² · ${esc(h.rooms)} rooms${h.lot_area ? ` · ${esc(h.lot_area)} m² lot` : ""}${h.year_built ? ` · built ${esc(h.year_built)}` : ""}${h.energy_label ? ` · energy ${esc(h.energy_label)}` : ""}${h.monthly_expense ? ` · ejerudgift ${kr(h.monthly_expense)}/md` : ""}</div>
      <div class="kv">S-train: ${esc(h.station_name)} St. ${km(h.station_m || 0)}<br>Road noise: <span class="${noiseCls}">${noise}</span><br>School: ${school}</div>
    </div></article>`;
}

function renderFeed() {
  const list = state.listings.filter((h) => inTab(h, state.tab));
  const showFilters = !["hidden", "sold", "liked"].includes(state.tab);
  app.innerHTML = `${header()}<div class="wrap">
    ${showFilters ? `<div class="filters">
      <button class="chip" data-f="onlyQuiet" aria-pressed="${state.onlyQuiet}">Noise under ${NOISE_LIMIT_DB} dB</button>
      <button class="chip" data-f="onlyWalkSchool" aria-pressed="${state.onlyWalkSchool}">Kids can walk to school</button>
      <span class="chip" aria-hidden="true">≤ 8 M · 100 m²+ · 3+ bedrooms · S-train ≤ 1,5 km</span></div>` : ""}
    ${state.error ? `<p class="err center">${esc(state.error)}</p>` : ""}
    <main class="feed">${list.map(post).join("") || '<p class="muted center pad">Nothing here yet.</p>'}</main></div>
    ${state.toast ? '<div class="toast" role="status"><span>House hidden</span><button data-undo>Undo</button></div>' : ""}`;
}

function renderAccess() {
  const owner = state.members.find((m) => m.email.toLowerCase() === state.me)?.role === "owner";
  app.innerHTML = `<div class="wrap page">
    <button data-go="feed" style="border:0;background:none;padding:0;min-height:44px;text-align:left;color:var(--mute)">← Back to houses</button>
    <div><h2>Who can see this</h2><p>Only invited people can sign in. Nobody can create an account on their own.</p></div>
    ${owner ? `<form class="form" id="inv"><label for="ie">Invite by email</label>
      <div class="line"><input id="ie" type="email" required placeholder="name@example.com"><button class="btn">Invite</button></div>
      <span class="muted" id="invmsg" role="status">They get an email with a sign-in link.</span></form>` : ""}
    <div class="card">${state.members.map((m) => `<div class="person"><div class="avatar">${esc((m.email[0] || "?").toUpperCase())}</div>
      <div class="t"><div class="e">${esc(m.email)}${m.email.toLowerCase() === state.me ? " (you)" : ""}</div><div class="sub muted" style="font-size:12px">${m.role === "owner" ? "Owner" : "Member"}</div></div>
      ${owner && m.role !== "owner" ? `<button class="link-btn" data-remove="${esc(m.email)}">Remove</button>` : ""}</div>`).join("")}</div>
    <p>Everyone on this list gets the morning email.</p>
    <button class="btn" id="out" style="background:#fff;color:var(--ink);border:1px solid var(--line)">Sign out</button></div>`;
  document.getElementById("out").onclick = () => sb.auth.signOut();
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
  if (t.dataset.tab) { state.tab = t.dataset.tab; state.toast = null; render(); window.scrollTo(0, 0); }
  else if (t.dataset.f) { state[t.dataset.f] = !state[t.dataset.f]; render(); }
  else if (t.dataset.vote) vote(t.closest(".post").dataset.id, Number(t.dataset.vote));
  else if ("undo" in t.dataset) vote(state.toast, -1);
  else if (t.dataset.go) { state.view = t.dataset.go; render(); window.scrollTo(0, 0); }
  else if (t.dataset.remove) {
    if (!confirm(`Remove ${t.dataset.remove}? They will no longer be able to sign in.`)) return;
    const { error } = await sb.functions.invoke("invite", { body: { action: "remove", email: t.dataset.remove } });
    if (error) alertBar("Could not remove: " + error.message);
    await load(); renderAccess();
  }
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

// ---------- start ----------
async function start(session) {
  state.user = session?.user || null;
  state.me = state.user?.email?.toLowerCase() || null;
  if (state.user) {
    try { await load(); } catch (err) { app.innerHTML = `<p class="err center pad">Could not load houses: ${esc(err.message)}</p>`; return; }
  }
  render();
}
sb.auth.onAuthStateChange((_event, session) => { if ((session?.user?.id || null) !== (state.user?.id || null)) start(session); });
sb.auth.getSession().then(({ data }) => start(data.session));
