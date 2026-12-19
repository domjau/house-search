import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY, NOISE_LIMIT_DB } from "./config.js";
import { renderSchools, selectSchool } from "./schools.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById("app");

const state = {
  user: null, me: null, members: [], listings: [], votes: [], comments: [], lastRun: null,
  tab: "new", view: "feed", mode: "houses", onlyQuiet: true, onlyWalkSchool: false, toast: null,
  open: new Set(), replyTo: {},   // open comment threads, and which comment a reply box answers
};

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
  if (tab === "talk") return commentsOf(h.id).length > 0;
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
  const [l, v, m, r, c] = await Promise.all([
    sb.from("listings").select("*").order("first_seen", { ascending: false }).limit(2000),
    sb.from("votes").select("*"),
    sb.from("members").select("*").order("invited_at"),
    sb.from("scan_runs").select("*").not("finished_at", "is", null).order("id", { ascending: false }).limit(1),
    sb.from("comments").select("*").order("created_at").limit(5000),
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
  if (state.mode === "schools") return renderSchoolsPage();
  renderFeed();
}

function renderLogin(msg = "") {
  app.innerHTML = `<div class="wrap page">
    <div><img src="logo.svg" alt="" width="56" height="56" style="display:block;margin-bottom:16px"><h2>House finder</h2><p>Sign in with the email you were invited with. We'll send you a sign-in link.</p></div>
    <form class="form" id="login"><label for="em">Email</label>
      <div class="line"><input id="em" type="email" required autocomplete="email" placeholder="name@example.com"><button class="btn">Send link</button></div>
      <span class="${msg.startsWith("Check") ? "muted" : "err"}" role="status">${esc(msg)}</span></form></div>`;
  document.getElementById("login").onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById("em").value.trim();
    const { error } = await sb.functions.invoke("login", { body: { email, redirectTo: location.origin + location.pathname } });
    if (!error) return renderLogin("Check your inbox for the sign-in link.");
    const status = error.context?.status;
    renderLogin(status === 403 ? "That email hasn't been invited. Ask the owner for access." : "Could not send the link. Try again in a minute.");
  };
}

function renderNoAccess() {
  app.innerHTML = `<div class="wrap page"><div><h2>No access yet</h2><p>${esc(state.me)} isn't on the invite list. Ask the owner to invite you.</p></div><button class="btn" id="out">Sign out</button></div>`;
  document.getElementById("out").onclick = () => sb.auth.signOut();
}

function header() {
  const tabs = [["new", "New"], ["all", "All"], ["liked", "Liked"], ["talk", "Discussed"], ["sold", "Sold"], ["hidden", "Hidden"]];
  const run = state.lastRun ? new Date(state.lastRun.finished_at).toLocaleString("da-DK", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "not yet";
  return `<div class="top"><div class="wrap">
    <div class="row"><h1><img src="logo.svg" alt="" width="26" height="26">House finder</h1><div class="meta"><span>Scanned ${esc(run)}</span>
      <button data-go="access">Access</button></div></div>
    <div class="mode" role="group" aria-label="View"><button data-mode="houses" aria-pressed="${state.mode === "houses"}">Houses</button><button data-mode="schools" aria-pressed="${state.mode === "schools"}">Best schools</button></div>
    ${state.mode === "schools" ? "" : `<nav class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" aria-pressed="${state.tab === k}">${l} <span class="n">${state.listings.filter((h) => inTab(h, k)).length}</span></button>`).join("")}</nav>`}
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
  const school = h.school_name
    ? `<button class="linkish" data-school="${esc(h.school_id || "")}">${esc(h.school_name)}</button>${h.school_grade ? " · avg " + esc(h.school_grade) : ""}${h.school_walk_m ? ` · <span class="${h.school_walk_m <= 1500 ? "ok" : ""}">${km(h.school_walk_m)} walk${h.school_walk_m <= 1500 ? ", kids can walk" : ""}</span>` : ""}`
    : '<span class="muted">not found</span>';
  const sold = isSold(h);
  const no = noes(h.id);
  const whoText = [who.length ? `Yes: ${who.map(nameOf).join(", ")}` : "", no.length ? `No: ${no.map(nameOf).join(", ")}` : ""].filter(Boolean).join(" · ");
  const talk = commentsOf(h.id);
  return `<article class="post${sold ? " sold" : ""}" data-id="${esc(h.id)}">
    <div class="hd"><div class="t"><div class="addr">${esc(h.address)}</div><div class="sub">${esc(h.zip)} ${esc(h.city)} · ${esc(KIND[h.kind] || h.kind)}</div></div>
      ${both && !no.length ? '<span class="badge ok">ALL YES</span>' : ""}${who.length && no.length ? '<span class="badge">DEBATE</span>' : ""}${isNew(h) ? '<span class="badge">NEW</span>' : ""}${sold ? '<span class="badge dark">SOLD</span>' : ""}</div>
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
      <div class="facts">${esc(h.living_area)} m² · ${esc(h.rooms)} rooms${h.lot_area ? ` · ${esc(h.lot_area)} m² lot` : ""}${h.year_built ? ` · built ${esc(h.year_built)}` : ""}${h.energy_label ? ` · energy ${esc(h.energy_label)}` : ""}${h.monthly_expense ? ` · ejerudgift ${kr(h.monthly_expense)}/md` : ""}</div>
      <div class="kv">S-train: ${esc(h.station_name)} St. ${km(h.station_m || 0)}<br>Road noise: <span class="${noiseCls}">${noise}</span><br>School: ${school}</div>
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
  let list = state.listings.filter((h) => inTab(h, state.tab));
  if (state.tab === "talk") list = list.sort((a, b) => lastComment(b.id).localeCompare(lastComment(a.id)));
  const showFilters = !["hidden", "sold", "liked", "talk"].includes(state.tab);
  app.innerHTML = `${header()}<div class="wrap">
    ${showFilters ? `<div class="filters">
      <button class="chip" data-f="onlyQuiet" aria-pressed="${state.onlyQuiet}">Noise under ${NOISE_LIMIT_DB} dB</button>
      <button class="chip" data-f="onlyWalkSchool" aria-pressed="${state.onlyWalkSchool}">Kids can walk to school</button>
      <span class="chip" aria-hidden="true">≤ 8 M · 100 m²+ · 3+ bedrooms · S-train ≤ 1,5 km</span></div>` : ""}
    ${state.error ? `<p class="err center">${esc(state.error)}</p>` : ""}
    <main class="feed">${list.map(post).join("") || '<p class="muted center pad">Nothing here yet.</p>'}</main></div>
    ${state.toast ? '<div class="toast" role="status"><span>House hidden</span><button data-undo>Undo</button></div>' : ""}`;
}

function renderSchoolsPage() {
  app.innerHTML = `${header()}<div class="wrap wide" id="schools"></div>`;
  const live = state.listings.filter((h) => h.matches && !isSold(h) && myVote(h.id) !== -1);
  renderSchools(document.getElementById("schools"), live, { esc, kr, km }, () => state.mode === "schools" && render());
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
  if (t.dataset.mode) { state.mode = t.dataset.mode; render(); window.scrollTo(0, 0); }
  else if ("school" in t.dataset) { if (t.dataset.school) selectSchool(t.dataset.school); state.mode = "schools"; render(); window.scrollTo(0, 0); }
  else if (t.dataset.tab) { state.tab = t.dataset.tab; state.toast = null; render(); window.scrollTo(0, 0); }
  else if (t.dataset.f) { state[t.dataset.f] = !state[t.dataset.f]; render(); }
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
  else if (t.dataset.go) { state.view = t.dataset.go; render(); window.scrollTo(0, 0); }
  else if (t.dataset.remove) {
    if (!confirm(`Remove ${t.dataset.remove}? They will no longer be able to sign in.`)) return;
    const { error } = await sb.functions.invoke("invite", { body: { action: "remove", email: t.dataset.remove } });
    if (error) alertBar("Could not remove: " + error.message);
    await load(); renderAccess();
  }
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
