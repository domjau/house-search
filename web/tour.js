// Welcome tour (shown once, replayable) and the feature guide page.
const TOUR_KEY = "hf-tour-v1";
export const tourSeen = () => !!localStorage.getItem(TOUR_KEY);

const ICON = {
  up: '<svg viewBox="0 0 24 24"><path d="M7 10v11H4V10h3zM7 10l4-7c1.7 0 2.6 1.2 2.2 2.8L12.5 9h5.9a2 2 0 0 1 2 2.3l-1.3 7.6a2 2 0 0 1-2 1.7H7"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M17 14V3h3v11h-3zM17 14l-4 7c-1.7 0-2.6-1.2-2.2-2.8L11.5 15H5.6a2 2 0 0 1-2-2.3l1.3-7.6A2 2 0 0 1 6.9 3.4H17"/></svg>',
  talk: '<svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>',
};

// ---------- slides: each has a live illustration made of real UI pieces ----------
function slides(c) {
  const you = c.first || "you";
  return [
    {
      k: "hello", tint: "#0f172a,#14532d",
      art: `<div class="tv-logo"><img src="logo.svg" alt=""><span class="ring r1"></span><span class="ring r2"></span><span class="ring r3"></span></div>`,
      kick: "Welcome", title: `Hi ${you}. Let's find your home.`,
      text: "House finder looks for houses north of Copenhagen that fit your family: a great school, the S-train close by, quiet streets, and a short bike ride to work.",
    },
    {
      k: "scan", tint: "#0c4a6e,#0f172a",
      art: `<div class="tv-radar"><span class="sweep"></span><i style="--x:28%;--y:34%;--d:.2s"></i><i style="--x:64%;--y:24%;--d:.9s"></i><i style="--x:72%;--y:66%;--d:1.6s"></i><i style="--x:36%;--y:72%;--d:2.2s"></i><b>${c.scanned || "360+"}<small>houses checked</small></b></div>`,
      kick: "Every morning at 06:00", title: "We scan the market while you sleep",
      text: "Every listing on Boligsiden in your areas is checked against your criteria. New houses, price drops and sold prices land on the site and in a short morning email.",
    },
    {
      k: "vote", tint: "#3f1d0b,#0f172a",
      art: `<div class="tv-card"><div class="tv-photo"><span></span><span></span><span></span></div>
        <div class="tv-acts"><span class="tv-up">${ICON.up}</span><span>${ICON.down}</span><span>${ICON.talk}</span></div>
        <div class="tv-both">♥ You both like this</div></div>`,
      kick: "Decide together", title: "Thumbs up, thumbs down, talk it through",
      text: "Swipe through photos and the floor plan. A thumbs up saves it, a thumbs down hides it. When you both like a house it lands in Both like, and comments update live for everyone.",
    },
    {
      k: "school", tint: "#14532d,#0f172a",
      art: `<div class="tv-school"><div class="tv-rank">#5<small>in Denmark</small></div>
        ${[["Exams", 78], ["Well-being", 66], ["Calm in class", 61]].map(([l, x], i) => `<div class="tv-dot" style="--i:${i}"><span>${l}</span><div><em></em><i style="--x:${x}%"></i></div></div>`).join("")}</div>`,
      kick: "School first", title: "Know exactly how good the school is",
      text: "Every house shows its district school's national rank. Tap Best schools to browse schools on a map: exam results, well-being, absence and teachers, each set against the Danish average.",
    },
    {
      k: "bike", tint: "#1e1b4b,#0f172a",
      art: `<div class="tv-bike"><svg viewBox="0 0 300 170"><path class="route a" d="M40 140 C 90 120, 110 70, 170 60"/><path class="route b" d="M40 140 C 120 140, 200 120, 250 50"/>
        <circle cx="40" cy="140" r="9" class="home"/><circle cx="170" cy="60" r="7" class="work"/><circle cx="250" cy="50" r="7" class="work"/></svg>
        <span class="lab l1">${c.w1 || "NNE"} · 4 min</span><span class="lab l2">${c.w2 || "Novonesis"} · 11 min</span>
        <div class="tv-legend"><span class="g">≤ 15 min perfect</span><span class="a">≤ 30 min OK</span><span class="r">longer</span></div></div>`,
      kick: "Bike to work", title: "15 minutes is perfect, 30 is OK",
      text: "Each house shows how long each of you would bike to work: green up to 15 minutes is perfect, amber up to 30 is OK, red is too far. The S-train walk and road noise sit right next to it.",
    },
    {
      k: "match", tint: "#422006,#0f172a",
      art: `<div class="tv-match"><span class="tv-chip">★ Perfect match</span><div class="tv-count"><b>${c.perfect ?? "11"}</b><small>houses today</small></div>
        <div class="tv-tags"><span>Top 25 school</span><span>S-train ≤ 1,5 km</span><span>Both bike ≤ 30 min</span></div></div>`,
      kick: "One tap", title: "Perfect match brings it all together",
      text: "Tap ★ Perfect match to see only houses that tick every box. You can change any filter, sort by Best overall, or loosen the rules when you want to explore.",
    },
  ];
}

export function openTour(c = {}) {
  document.querySelector(".tour")?.remove();
  const S = slides(c);
  const el = document.createElement("div");
  el.className = "tour";
  el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", "Welcome tour");
  el.innerHTML = `<div class="tour-bg"></div>
    <button class="tour-skip" data-tclose>Skip</button>
    <div class="tour-track">${S.map((s, i) => `<section class="tslide" data-i="${i}" style="--tint:linear-gradient(160deg,${s.tint})">
      <div class="tart tv-${s.k}">${s.art}</div>
      <div class="ttext"><span class="tkick">${s.kick}</span><h2>${s.title}</h2><p>${s.text}</p></div></section>`).join("")}</div>
    <div class="tour-foot"><div class="tdots">${S.map((_, i) => `<i data-tdot="${i}"></i>`).join("")}</div>
      <button class="tnext" data-tnext>Next</button></div>`;
  document.body.appendChild(el);
  document.documentElement.classList.add("no-scroll");
  const track = el.querySelector(".tour-track"), bg = el.querySelector(".tour-bg"), next = el.querySelector("[data-tnext]");
  let cur = -1;
  const show = (i) => {
    if (i === cur) return; cur = i;
    el.querySelectorAll(".tslide").forEach((s, j) => s.classList.toggle("on", j === i));
    el.querySelectorAll("[data-tdot]").forEach((d, j) => d.classList.toggle("on", j === i));
    bg.style.background = `linear-gradient(160deg,${S[i].tint})`;
    next.textContent = i === S.length - 1 ? "Start exploring" : "Next";
  };
  const go = (i) => track.scrollTo({ left: i * track.clientWidth, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  track.addEventListener("scroll", () => show(Math.round(track.scrollLeft / track.clientWidth)), { passive: true });
  const close = () => { localStorage.setItem(TOUR_KEY, new Date().toISOString()); el.classList.add("bye"); document.documentElement.classList.remove("no-scroll"); setTimeout(() => el.remove(), 350); c.onClose?.(); };
  el.addEventListener("click", (e) => {
    const t = e.target.closest("button,[data-tdot]"); if (!t) return;
    if ("tclose" in t.dataset) close();
    else if ("tnext" in t.dataset) cur >= S.length - 1 ? close() : go(cur + 1);
    else if (t.dataset.tdot) go(+t.dataset.tdot);
  });
  el.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); if (e.key === "ArrowRight") go(Math.min(S.length - 1, cur + 1)); if (e.key === "ArrowLeft") go(Math.max(0, cur - 1)); });
  show(0); requestAnimationFrame(() => { el.classList.add("in"); next.focus(); });
}

// ---------- guide page ----------
const CHAPTERS = [
  { id: "start", n: "01", t: "Get set up", s: "Two minutes, once", items: [
    ["Sign in with an email link", "Type your email and tap the link we send you. You stay signed in on that browser for weeks."],
    ["Add it to your Home Screen", "In Chrome on iPhone tap Share, then Add to Home Screen. It opens full screen like an app."],
    ["Set your name", "Tap Access, then Your name, so likes and comments say who you are."],
  ] },
  { id: "browse", n: "02", t: "Browse houses", s: "A feed you can scroll like Instagram", items: [
    ["Swipe the photos", "Every card has the listing photos and the floor plan. Swipe sideways to see them all."],
    ["Read the facts at a glance", "Under each house: school rank, S-train walk, train time to Nørreport, both bike times, road noise and price per m² against the area, each as a dot on a green / amber / red line."],
    ["Tabs", "New (last 3 days), All, Liked, Both like, Discussed, Sold (with the sold price) and Hidden."],
    ["Score badge", "The number by the address is 0 to 100: school 45%, S-train 30%, bike to work 25%."],
  ] },
  { id: "filter", n: "03", t: "Filter and sort", s: "Your criteria, but adjustable", items: [
    ["★ Perfect match", "One tap: top-25 school, S-train within 1,5 km, and both of you bike to work in 30 minutes or less."],
    ["Quick chips", "Both bike ≤ 30 min, Bike ≤ 15 min, Top 25 school, Kids can walk to school, Has floor plan."],
    ["Filters panel", "Price, size, bedrooms, S-train distance, train time to Nørreport, road noise, school rank, bike time and areas. Saved on your phone."],
    ["Sort", "Newest, Best overall, Shortest bike, School rank, Closest S-train, Fastest to Nørreport, Price or Price per m²."],
  ] },
  { id: "together", n: "04", t: "Decide together", s: "Built for two, or a whole group", items: [
    ["Thumbs up and down", "Up saves a house. Down hides it from your feed, and you can undo it in Hidden."],
    ["Both like", "When everyone invited likes the same house, it gets a ♥ and its own tab."],
    ["Comments", "Debate a house right on the card. New comments show up live for everyone."],
  ] },
  { id: "schools", n: "05", t: "Best schools", s: "Start from the school, then find the house", items: [
    ["Map of greater Copenhagen", "Schools are coloured by exam average and houses that fit show as green dots. Tap a school or its district to open that school right under the map."],
    ["Rank in Denmark", "Overall rank combines exam results (70%) and pupil well-being (30%) across all 817 Danish public schools."],
    ["School vs Danish average", "Each measure is a dot against a grey tick for the Danish average. Green is better, orange is worse."],
    ["Filter schools", "By town or bydel, S-train station, rank, well-being, SFO, pools, and whether you can both bike to work."],
  ] },
  { id: "data", n: "—", t: "Where the numbers come from", s: "Open data, credited", items: [
    ["Bike times", "Real bike routes on OpenStreetMap roads and cycle paths, calculated with the open-source OSRM router (FOSSGIS server), at 16 km/h. Map data © OpenStreetMap contributors."],
    ["Schools", "Exam results, well-being, absence and teachers from uddannelsesstatistik.dk (Ministry of Children and Education). Districts from GeoFA."],
    ["Noise and S-train", "Road noise from Miljøstyrelsen's noise maps (Lden). S-train stations from OpenStreetMap. Time to Nørreport = walk to the nearest station + about 5 min wait + the typical timetable train time (an estimate, not live times)."],
  ] },
  { id: "insights", n: "★", t: "Insights", s: "What moves the price", items: [
    ["Price model", "A statistical model on all scanned houses shows how much a better school, a shorter S-train walk and a faster trip to Nørreport add to the price per m²."],
    ["Heatmap and curves", "School rank × S-train distance heatmap, price by S-train distance, price by minutes to Nørreport, and a scatter of every house you can explore."],
    ["Good value map", "Houses priced below what the model expects show green on the map, with a list of the best-value ones near top-200 schools."],
  ] },
  { id: "email", n: "06", t: "Morning email", s: "Only the houses worth your coffee", items: [
    ["Every day at 06:00", "New houses, price drops and sold prices, but only Perfect matches: top-25 school, S-train within 1,5 km, and both of you bike to work in 30 minutes or less."],
    ["Everything on the card", "School rank, S-train, noise and both bike times are in the email too."],
  ] },
  { id: "invite", n: "07", t: "Invite people", s: "You decide who gets in", items: [
    ["Invite only", "There's no public sign-up. Only the owner can add people, under Access."],
    ["Groups", "Invite family or friends to help. Everyone sees the same likes and comments."],
  ] },
];

export function guideHTML(c = {}) {
  return `<div class="guide">
    <header class="g-hero"><div class="g-glow"></div>
      <button class="g-back" data-go="feed">← Back</button>
      <img src="logo.svg" alt="" class="g-logo">
      <span class="tkick">The guide</span>
      <h2>Everything House finder does, in one place</h2>
      <p>From the morning scan to the house you both say yes to.</p>
      <button class="g-play" data-tour>▶ Replay the welcome tour</button>
    </header>
    <nav class="g-nav">${CHAPTERS.map((ch) => `<a href="#g-${ch.id}" data-gjump="${ch.id}">${ch.n} ${ch.t}</a>`).join("")}</nav>
    <ol class="g-journey">${CHAPTERS.map((ch) => `<li class="g-ch" id="g-${ch.id}">
      <div class="g-num">${ch.n}</div>
      <div class="g-body"><h3>${ch.t}</h3><p class="g-sub">${ch.s}</p>
        <div class="g-items">${ch.items.map(([h, p]) => `<div class="g-item"><b>${h}</b><span>${p}</span></div>`).join("")}</div></div></li>`).join("")}</ol>
    <div class="g-end"><h3>Ready?</h3><button class="tnext" data-go="feed">Open the houses</button></div>
  </div>`;
}

// Reveal guide chapters as they scroll in.
export function wireGuide(root) {
  const io = "IntersectionObserver" in window ? new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && e.target.classList.add("seen")), { threshold: 0.15 }) : null;
  root.querySelectorAll(".g-ch").forEach((el) => (io ? io.observe(el) : el.classList.add("seen")));
  root.querySelectorAll("[data-gjump]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); document.getElementById("g-" + a.dataset.gjump)?.scrollIntoView({ behavior: "smooth", block: "start" }); }));
}
