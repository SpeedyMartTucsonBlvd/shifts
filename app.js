/* Speedy Mart Shift App */
"use strict";
const CFG = window.SHIFT_APP_CONFIG || {};
const API = CFG.apiUrl || "";
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const n = v => { const x = parseFloat(v); return isNaN(x) ? 0 : x; };
const r2 = v => Math.round(v * 100) / 100;
const money = v => (v < -0.004 ? "−" : "") + "$" + Math.abs(v).toFixed(2);
const signed = v => (v > 0.004 ? "+" : "") + money(v);
const pad3 = t => String(t).padStart(3, "0");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};

// ---------- Fixed lists ----------
const COINS = [["pennies", "Pennies", 0.01, 50], ["nickels", "Nickels", 0.05, 40], ["dimes", "Dimes", 0.10, 50], ["quarters", "Quarters", 0.25, 40]];
const BILLS = [["ones", "Ones", 1], ["twos", "$2 bills", 2], ["fives", "Fives", 5], ["tens", "Tens", 10], ["twenties", "Twenties", 20], ["fifties", "$50 bills", 50], ["hundreds", "$100 bills", 100], ["halves", "Half dollars", 0.5], ["dollarCoins", "Dollar coins", 1]];
const AMOUNTS = []; // older drafts may still carry "mixed"/"big" dollar amounts; they're no longer used
// Safe bundles add to these bill counts for the POS.
const SAFE_BILL = { r5: ["ones", 20], r7: ["fives", 10], r8: ["twenties", 3] };
const SAFE = [["r5", "Row 5 ($1)", "bundles of 20 × $1", 20], ["r7", "Row 7 ($5)", "bundles of 10 × $5", 50], ["r8", "Row 8 ($20)", "bundles of 3 × $20", 60]];
const POS_FIELDS = [["expected", "Expected cash"], ["posScratch", "Scratcher sales<small>POS line: Online Lottery</small>"], ["posDraw", "Draw game sales<small>POS line: Lotto Sales</small>"], ["posPayout", "Lottery payouts<small>POS lines: Lotto Payout + Online Payout</small>"], ["drops", "Cash drops (total)"]];
const SHIFT_LOTTO = [["loaded", "Tickets loaded"]];
const EOD_LOTTO = [["termDraw", "Draw game gross sales"], ["cashes", "Draw total cashes"], ["validations", "Scratcher validations"]];
const reportFields = () => POS_FIELDS.concat(SHIFT_LOTTO, D && D.last ? EOD_LOTTO : []);
const PRICES = [1, 2, 3, 5, 10, 20, 30, 50];
const STEPS = ["Count", "Reports", "Lottery", "Photos", "Review"];

// ---------- State ----------
let B = store.get("sm_boot", null);       // data from the sheet
let U = null;                              // signed-in person {name, pin, role, verified}
let S = { screen: "home", step: 0, shift: 1, date: null, name: "" };
let D = null;                              // the shift being closed or opened
let online = navigator.onLine;

function newCounts() {
  const c = {}; COINS.forEach(([k]) => { c[k + "_r"] = ""; c[k + "_l"] = ""; });
  BILLS.forEach(([k]) => c[k] = ""); AMOUNTS.forEach(([k]) => c[k] = ""); SAFE.forEach(([k]) => c[k] = "");
  return c;
}
function newDraft(kind) {
  return { kind, id: uuid(), counts: newCounts(), slots: {}, newGames: {}, reports: {}, photos: { pos: null, lotto: null, extra: [] }, last: false, note: "" };
}
const coinVal = (c, k) => { const [, , v, per] = COINS.find(x => x[0] === k); return (n(c[k + "_r"]) * per + n(c[k + "_l"])) * v; };
const regTotal = c => r2(COINS.reduce((a, [k]) => a + coinVal(c, k), 0) + BILLS.reduce((a, [k, , v]) => a + n(c[k]) * v, 0) + AMOUNTS.reduce((a, [k]) => a + n(c[k]), 0));
const safeTotal = c => r2(SAFE.reduce((a, [k, , , m]) => a + n(c[k]) * m, 0));

// ---------- Dates ----------
function businessDate() {
  const h = B ? Number(B.dayStartHour) || 0 : 4;
  const d = new Date(Date.now() - h * 3600000);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function niceDate(k) { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }); }

// ---------- Talking to the sheet ----------
async function apiGet() {
  const res = await fetch(API + "?action=bootstrap", { redirect: "follow" });
  return res.json();
}
async function apiPost(body) {
  const res = await fetch(API, { method: "POST", redirect: "follow", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) });
  return res.json();
}
async function refresh() {
  if (!API || /PASTE_/.test(API)) return;
  try { const b = await apiGet(); if (b && b.ok) { B = b; store.set("sm_boot", b); online = true; } }
  catch (e) { online = false; }
}

// Outbox: anything sent is saved on the device first, then sent. Survives no-signal and app restarts.
const DB = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((ok, no) => {
      const r = indexedDB.open("sm-shifts", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("outbox", { keyPath: "id" });
      r.onsuccess = () => { this.db = r.result; ok(this.db); };
      r.onerror = () => no(r.error);
    });
  },
  async tx(mode, fn) { const db = await this.open(); return new Promise((ok, no) => { const t = db.transaction("outbox", mode); const s = t.objectStore("outbox"); const out = fn(s); t.oncomplete = () => ok(out && out.result !== undefined ? out.result : out); t.onerror = () => no(t.error); }); },
  put(item) { return this.tx("readwrite", s => s.put(item)); },
  del(id) { return this.tx("readwrite", s => s.delete(id)); },
  all() { return this.tx("readonly", s => s.getAll()); }
};
let flushing = false;
async function flush() {
  if (flushing || !API || /PASTE_/.test(API)) return [];
  flushing = true; const results = [];
  try {
    const items = (await DB.all()).sort((a, b) => a.created - b.created);
    for (const it of items) {
      if (it.state === "held") continue;
      let res;
      try { res = await apiPost(it.body); online = true; }
      catch (e) { online = false; break; }
      if (res.ok) { await DB.del(it.id); results.push({ id: it.id, res }); }
      else { it.state = "held"; it.error = res.error || "The sheet didn't accept this."; it.res = res; await DB.put(it); results.push({ id: it.id, res }); }
    }
  } finally { flushing = false; await updateSync(); }
  return results;
}
async function updateSync() {
  let items = [];
  try { items = await DB.all(); } catch (e) {}
  const el = $("#sync");
  const held = items.filter(i => i.state === "held").length, waiting = items.length - held;
  if (!items.length && online) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = held ? held + " needs attention" : waiting ? waiting + " waiting to send" : "Offline";
  el.style.background = held ? "var(--bad-soft)" : ""; el.style.color = held ? "var(--bad)" : "";
}
window.addEventListener("online", () => { online = true; flush().then(refresh).then(render); });
window.addEventListener("offline", () => { online = false; updateSync(); });
setInterval(() => { flush(); }, 60000);

// ---------- Rendering ----------
function setBar(t, s, back) { $("#barTitle").textContent = t; $("#barSub").textContent = s; $("#backBtn").hidden = !back; }
function stepsBar() {
  const el = $("#steps");
  if (S.screen !== "close") { el.hidden = true; return; }
  el.hidden = false; el.innerHTML = STEPS.map((_, i) => `<span class="${i <= S.step ? "on" : ""}"></span>`).join("");
}
function render() {
  const sc = $("#screen"); stepsBar(); if (S.screen !== "home") armBack();
  if (S.screen === "close" || S.screen === "open") saveDraft();
  const fn = SCREENS[S.screen] || SCREENS.home;
  sc.innerHTML = fn();
  (BINDS[S.screen] || (() => {}))();
  bindCommon();
}
let tt;
function toast(msg, ms) {
  let t = $(".toast"); if (!t) { t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; clearTimeout(tt); tt = setTimeout(() => t.remove(), ms || 4200);
}
function nav(nextLabel, nextDisabled) {
  return `<div class="btnrow"><button class="btn ghost" type="button" id="prev">Back</button><button class="btn" type="button" id="next" ${nextDisabled ? "disabled" : ""}>${nextLabel || "Next"}</button></div>`;
}
function bindCommon() {
  const p = $("#prev"); if (p) p.onclick = goBack;
  const nx = $("#next"); if (nx && S.screen === "close") nx.onclick = () => { S.step++; saveDraft(); render(); window.scrollTo(0, 0); };
  $$("input.amt").forEach(inp => inp.oninput = () => onAmt(inp));
  const fr = $("#fresh"); if (fr) fr.onclick = () => { if (!fr.dataset.confirm) { fr.dataset.confirm = "1"; fr.textContent = "Tap again to throw away the unfinished one"; return; } startFresh(); };
}
function goBack() {
  saveDraft();
  if (S.screen === "resume") S.resume = null;
  if (S.screen === "edit") { S.screen = "hist"; render(); return; }
  if (S.screen === "close" && S.step > 0) { S.step--; render(); window.scrollTo(0, 0); return; }
  S.screen = "home"; render();
}
$("#backBtn").onclick = goBack;

const SCREENS = {}, BINDS = {};

// ---------- Home ----------
SCREENS.home = () => {
  setBar(B ? B.store : "Speedy Mart", "Shift app", false);
  if (!API || /PASTE_/.test(API)) return `<h2>Almost ready</h2><p class="hint">This app isn't connected to your Google Sheet yet. Open <b>config.js</b> and paste the web app URL from the setup guide.</p>`;
  if (!B) return `<h2>Can't reach the sheet</h2><p class="hint">Check the internet connection, then try again.</p><button class="btn" id="retry">Try again</button>`;
  if (!S.dateManual || !S.date) S.date = businessDate();
  const staff = B.staff || [];
  const me = staff.find(s => s.name === S.name);
  const firstTime = me && !me.hasPin;
  const isToday = S.date === B.today;
  const doneShifts = isToday ? (B.todayShifts || []) : [];
  const opened = isToday ? (B.todayOpens || []) : [];
  const rows = [1, 2, 3].map(i => {
    const d = doneShifts.find(x => x.shift === i);
    const o = opened.find(x => x.shift === i);
    return `<div class="li"><span>Shift ${i}${d ? " · " + esc(d.cashier) : ""}</span>${d ? `<span class="pill ${Math.abs(d.total) > (B.limit || 6) ? "bad" : "good"}">Sent ${esc(d.at)} · ${signed(d.total)}${d.last ? " · last" : ""}</span>` : o ? `<span class="pill info">Opening counted</span>` : `<span class="pill warn">Not sent</span>`}</div>`;
  }).join("");
  const drafts = openDrafts();
  const resume = drafts.length ? `<div class="resume">${drafts.slice(0, 3).map((d, i) => `<div><span><b>Unfinished ${d.kind === "open" ? "opening" : "close"}</b> · ${esc(d.name)} · Shift ${d.S.shift} · ${d.kind === "open" ? "step " + (d.S.step + 1) + " of 2" : "step " + (d.S.step + 1) + " of 5"}</span>
    <span class="stack" style="gap:4px;align-items:center"><button class="chip" type="button" data-r="${i}">Pick it up</button>
    <button class="link" type="button" data-x="${i}" style="font-size:13px">Remove</button></span></div>`).join("")}</div>` : "";
  return `<h2>Hi! Who's working?</h2>${resume}
  <div class="field"><label for="who">Name</label><select id="who"><option value="">Pick your name</option>${staff.map(s => `<option ${s.name === S.name ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></div>
  <div class="field"><label for="pin">${firstTime ? "Pick a 4-digit PIN" : "PIN"}</label><input class="pin" id="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off">
    ${firstTime ? `<p class="hint">First time signing in. Choose 4 digits you'll remember. You'll use them every shift.</p>` : ""}</div>
  <div class="field"><label>Shift</label><div class="seg" id="seg">${[1, 2, 3].map(i => `<button type="button" aria-pressed="${i === S.shift}" data-s="${i}">Shift ${i}</button>`).join("")}</div></div>
  <div class="field"><label>${niceDate(S.date)}${isToday ? " · today" : ""} <button class="link" id="chDate" type="button">change</button></label>
    <input type="date" id="dateIn" value="${S.date}" hidden>
    <div class="card">${rows}</div></div>
  <p class="hint bad" id="homeErr" hidden></p>
  <div class="stack" style="margin-top:auto">
    <button class="btn ghost" id="goOpen" type="button">${opened.find(x => x.shift === S.shift) ? `Shift ${S.shift} opened ✓ · update it` : "Open my shift (count drawer · scan lottery)"}</button>
    <button class="btn" id="goClose" type="button">Close my shift</button>
    ${me && /owner/i.test(me.role) ? `<button class="chip" id="goDrops" type="button">Count safe drops (owners)</button><button class="chip" id="goHist" type="button">Review & fix (owners)</button>` : ""}
    <button class="chip" id="goTest" type="button">Test the scanner</button>
    <button class="chip" id="goOutbox" type="button" hidden>Unsent shifts</button>
  </div>`;
};
BINDS.home = () => {
  const r = $("#retry"); if (r) r.onclick = async () => { await refresh(); render(); };
  if (!B) return;
  $("#who").onchange = e => { S.name = e.target.value; render(); };
  const drafts = openDrafts();
  // Remove an unfinished one that's no longer needed (already sent another way, or started by mistake). Tap twice.
  $$(".resume [data-x]").forEach(b => b.onclick = () => {
    const d = drafts[+b.dataset.x];
    if (!b.dataset.confirm) { b.dataset.confirm = "1"; b.textContent = "Tap again to remove"; return; }
    clearDraft(d.kind, d.name); render(); toast(`Removed ${d.name}'s unfinished ${d.kind === "open" ? "opening" : "close"}.`);
  });
  $$(".resume [data-r]").forEach(b => b.onclick = () => {
    const d = drafts[+b.dataset.r]; S.resume = { name: d.name, kind: d.kind, shift: d.S.shift, date: d.S.date, step: d.S.step, at: d.at };
    S.name = d.name; S.screen = "resume"; render(); const p = $("#pin"); if (p) p.focus();
  });
  $$("#seg button").forEach(b => b.onclick = () => { S.shift = +b.dataset.s; const pin = $("#pin").value; render(); $("#pin").value = pin; });
  $("#chDate").onclick = () => { $("#dateIn").hidden = false; $("#dateIn").focus(); };
  $("#dateIn").onchange = e => { if (e.target.value) { S.date = e.target.value; S.dateManual = S.date !== businessDate(); render(); } };
  const go = (screen) => async () => {
    if (!S.dateManual) S.date = businessDate();
    const ok = await signIn(); if (!ok) return;
    if (screen === "close") startClose();
    else if (screen === "open") startOpen();
    else if (screen === "drops") { S.screen = "drops"; render(); loadDrops(); }
    else if (screen === "hist") { S.screen = "hist"; HIST = null; render(); loadHist(); }
  };
  $("#goClose").onclick = go("close"); $("#goOpen").onclick = go("open");
  const gd = $("#goDrops"); if (gd) gd.onclick = go("drops");
  const gh = $("#goHist"); if (gh) gh.onclick = go("hist");
  $("#goTest").onclick = () => { S.screen = "test"; render(); };
  DB.all().then(items => { const b = $("#goOutbox"); if (b && items.length) { b.hidden = false; b.textContent = `Unsent shifts (${items.length})`; b.onclick = () => { S.screen = "outbox"; render(); }; } }).catch(() => {});
};
// "Pick it up": just the PIN, then straight back to the step they were on.
SCREENS.resume = () => {
  const r = S.resume || {};
  setBar("Pick it up", r.name || "", true);
  const t = r.at ? new Date(r.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  return `<h2>Pick up where you left off</h2>
  <div class="card"><div class="li"><span><b>${esc(r.name)}'s ${r.kind === "open" ? "opening" : "close"}</b> · Shift ${r.shift}<br>
    <span class="hint">${r.date ? niceDate(r.date) : ""} · started ${esc(t)} · was on step ${(r.step || 0) + 1} of ${r.kind === "open" ? 2 : 5}</span></span></div></div>
  <div class="field"><label for="pin">${esc(r.name)}'s PIN</label><input class="pin" id="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off"></div>
  <p class="hint bad" id="homeErr" hidden></p>
  <div class="stack" style="margin-top:auto"><button class="btn" id="goResume" type="button">Continue</button>
  <button class="btn ghost" id="prev" type="button">Cancel</button></div>`;
};
BINDS.resume = () => {
  const go = async () => {
    const r = S.resume; if (!r) return;
    const btn = $("#goResume"); if (btn.disabled) return;
    S.name = r.name; btn.disabled = true; btn.textContent = "Checking…";
    const ok = await signIn(); if (!ok) { btn.disabled = false; btn.textContent = "Continue"; return; }
    S.resume = null;
    if (r.kind === "open") startOpen(); else startClose();
  };
  $("#goResume").onclick = go;
  $("#pin").onkeydown = e => { if (e.key === "Enter") go(); };
  $("#pin").oninput = e => { if (/^\d{4}$/.test(e.target.value)) go(); };
};
async function signIn() {
  const err = $("#homeErr"); err.hidden = true;
  const pin = $("#pin").value.trim();
  if (!S.name) { err.textContent = "Pick your name first."; err.hidden = false; return false; }
  if (!/^\d{4}$/.test(pin)) { err.textContent = "Enter your 4-digit PIN."; err.hidden = false; return false; }
  const me = (B.staff || []).find(s => s.name === S.name) || {};
  try {
    const res = await apiPost({ action: "login", name: S.name, pin });
    if (!res.ok) { err.textContent = res.error || "That didn't work. Try again."; err.hidden = false; return false; }
    U = { name: S.name, pin, role: res.role, verified: true, lastClose: res.lastClose || null };
    if (res.firstTime) { toast("PIN saved. Use it every time you sign in."); refresh(); }
  } catch (e) {
    online = false;
    if (!me.hasPin) { err.textContent = "You need internet the first time you sign in, to set your PIN."; err.hidden = false; return false; }
    U = { name: S.name, pin, role: me.role, verified: false };
    toast("No internet. You can keep going; your PIN is checked when it sends.");
  }
  return true;
}
function signOut() { U = null; D = null; S.step = 0; S.screen = "home"; S.dateManual = false; S.date = businessDate(); }

// ---------- Drafts: an opening or close in progress is kept on the device, photos too ----------
// If someone leaves the app, it gets closed, or the tablet restarts, they sign in again and pick up where they left off.
const DRAFT_HOURS = 12;
const draftKey = (kind, name) => (kind === "open" ? "sm_odraft_" : "sm_draft_") + name;
const PDB = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((ok, no) => {
      const r = indexedDB.open("sm-drafts", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("photos");
      r.onsuccess = () => { this.db = r.result; ok(this.db); };
      r.onerror = () => no(r.error);
    });
  },
  async run(mode, fn) { const db = await this.open(); return new Promise((ok, no) => { const t = db.transaction("photos", mode); const out = fn(t.objectStore("photos")); t.oncomplete = () => ok(out && out.result); t.onerror = () => no(t.error); }); },
  set(k, v) { return this.run("readwrite", s => s.put(v, k)).catch(() => {}); },
  get(k) { return this.run("readonly", s => s.get(k)).catch(() => null); },
  del(k) { return this.run("readwrite", s => s.delete(k)).catch(() => {}); }
};
// Only real work is kept: just looking at a screen (or an opening reopened to check it) leaves nothing to pick up.
function hasWork(d) {
  if (!d) return false;
  const filled = o => Object.values(o || {}).some(v => v !== "" && v !== null && v !== undefined && v !== false);
  return filled(d.counts) || filled(d.reports) || Object.values(d.slots || {}).some(x => x && x.end !== null && x.end !== undefined && x.end !== "")
    || !!(d.note && String(d.note).trim()) || !!(d.photos && (d.photos.pos || d.photos.lotto || (d.photos.extra || []).length));
}
function saveDraft() {
  if (!D || !U || (D.kind !== "close" && D.kind !== "open")) return;
  if (!hasWork(D)) { store.del(draftKey(D.kind, U.name)); return; }
  store.set(draftKey(D.kind, U.name), { D: { ...D, photos: { pos: null, lotto: null, extra: [] } },
    S: { shift: S.shift, date: S.date, step: D.kind === "open" ? (S.ostep || 0) : S.step }, at: Date.now(), name: U.name, kind: D.kind });
}
function savePhotos() { if (D && U && D.kind === "close") PDB.set(draftKey("close", U.name), D.photos); }
function clearDraft(kind, name) { store.del(draftKey(kind, name)); if (kind === "close") PDB.del(draftKey("close", name)); }
// A person's unfinished work is theirs to pick up even if the Shift buttons or the date moved since (wrong shift tapped,
// past the day's start hour, tablet restarted). It comes back with the shift and date it was started under.
function loadDraft(kind) {
  const saved = store.get(draftKey(kind, U.name), null);
  return saved && saved.D && saved.S && Date.now() - saved.at < DRAFT_HOURS * 3600000 ? saved : null;
}
function adoptDraft(saved) {
  S.shift = saved.S.shift; S.date = saved.S.date || S.date; S.dateManual = S.date !== businessDate();
  const t = new Date(saved.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  toast(`Picked up your Shift ${S.shift} ${saved.kind === "open" ? "opening" : "close"} from ${t}.`, 5000);
}
function openDrafts() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i); if (!/^sm_o?draft_/.test(k)) continue;
      const d = store.get(k, null);
      if (d && d.name && d.S && Date.now() - d.at < DRAFT_HOURS * 3600000 && hasWork(d.D)) out.push(d);
      else if (d && d.D && !hasWork(d.D)) { localStorage.removeItem(k); i--; }   // nothing entered: not worth picking up
    }
  } catch (e) {}
  return out.sort((a, b) => b.at - a.at);
}
async function startClose() {
  const saved = loadDraft("close");
  if (saved) {
    D = saved.D; S.step = saved.S.step || 0;
    D.photos = { pos: null, lotto: null, extra: [] };
    const ph = await PDB.get(draftKey("close", U.name));
    if (ph && ph.extra) D.photos = ph;
    adoptDraft(saved); S.resumed = true;
  } else { D = newDraft("close"); S.step = 0; S.resumed = false; }
  S.screen = "close"; render();
}
function startOpen() {
  const saved = loadDraft("open");
  if (saved) { D = saved.D; S.ostep = saved.S.step || 0; adoptDraft(saved); S.resumed = true; }
  else { D = newDraft("open"); S.ostep = 0; S.resumed = false; }
  S.screen = "open"; render();
}
// "Start over" on a picked-up close or opening: throws away the unfinished one.
function startFresh() {
  clearDraft(D.kind, U.name); const kind = D.kind;
  S.dateManual = false; S.date = businessDate(); S.resumed = false;
  D = newDraft(kind); S.step = 0; S.ostep = 0; render(); toast("Started a new " + (kind === "open" ? "opening." : "close."));
}
// Save before the page goes away (app switched, closed, tablet sleeping).
window.addEventListener("pagehide", () => saveDraft());
window.addEventListener("beforeunload", () => saveDraft());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { saveDraft(); return; }
  // Tablet left on overnight: pick up today's date and the latest numbers when someone comes back to it.
  if (S.screen === "home") { if (!S.dateManual) S.date = businessDate(); refresh().then(() => { if (S.screen === "home") render(); }); }
});
setInterval(() => { if (S.screen === "home" && !S.dateManual && S.date !== businessDate()) { S.date = businessDate(); refresh().then(render); } }, 5 * 60000);

// ---------- The phone's Back button / swipe goes back one step instead of leaving the app ----------
let camClose = null;
function armBack() { if (!(history.state && history.state.smGuard)) history.pushState({ smGuard: 1 }, ""); }
window.addEventListener("popstate", () => {
  if (camClose) { camClose(null); armBack(); return; }
  if (S.screen !== "home" && S.screen !== "done") { goBack(); armBack(); }
});

// ---------- Counting ----------
function countBlock(c) {
  return `<div class="group"><h3><span>Coins</span><span>count them</span></h3>
  <div class="colhead" style="grid-template-columns:minmax(0,1fr) 62px 70px 78px"><span></span><span># rolls</span><span># loose</span><span>$</span></div>
  ${COINS.map(([k, l, , per]) => `<div class="row coin"><div class="lbl">${l}<small>roll = ${per}</small></div>
    <input class="amt" id="c-${k}_r" inputmode="numeric" value="${esc(c[k + "_r"])}" placeholder="0" aria-label="${l} rolls">
    <input class="amt" id="c-${k}_l" inputmode="numeric" value="${esc(c[k + "_l"])}" placeholder="0" aria-label="${l} loose">
    <div class="val num" id="v-${k}">${money(coinVal(c, k))}</div></div>`).join("")}</div>
  <div class="group"><h3><span>Bills</span><span># of bills</span></h3>
  ${BILLS.map(([k, l, v]) => `<div class="row"><div class="lbl">${l}</div><input class="amt" id="c-${k}" inputmode="numeric" value="${esc(c[k])}" placeholder="0" aria-label="${l} count"><div class="val num" id="v-${k}">${money(n(c[k]) * v)}</div></div>`).join("")}
  ${AMOUNTS.map(([k, l]) => `<div class="row"><div class="lbl">${l}<small>$ amount</small></div><input class="amt" id="c-${k}" inputmode="decimal" value="${esc(c[k])}" placeholder="0.00" aria-label="${l} dollar amount"><div class="val num" id="v-${k}">${money(n(c[k]))}</div></div>`).join("")}
  <div class="total"><span>Register total</span><span class="num" id="regT">${money(regTotal(c))}</span></div></div>
  <div class="group"><h3><span>For the POS</span><span>number of each</span></h3><div id="posSum">${posSummary(c)}</div></div>
  <div class="group"><h3><span>Safe</span><span># of bundles</span></h3>
  ${SAFE.map(([k, l, h, m]) => `<div class="row"><div class="lbl">${l}<small>${h}</small></div><input class="amt" id="c-${k}" inputmode="numeric" value="${esc(c[k])}" placeholder="0" aria-label="${l} bundles"><div class="val num" id="v-${k}">${money(n(c[k]) * m)}</div></div>`).join("")}
  <div class="total"><span>Safe total</span><span class="num" id="safeT">${money(safeTotal(c))}</span></div></div>`;
}
function posSummary(c) {
  const line = (l, r, sub) => `<div class="row two"><div class="lbl">${l}${sub ? `<small>${sub}</small>` : ""}</div><div class="val num">${r}</div></div>`;
  let h = "";
  COINS.forEach(([k, l, v, per]) => {
    const rolls = n(c[k + "_r"]), loose = n(c[k + "_l"]), total = rolls * per + loose;
    if (total > 0) h += line(l, total, rolls ? `${rolls} roll${rolls === 1 ? "" : "s"} × ${per} + ${loose} loose` : "");
  });
  BILLS.forEach(([k, l]) => {
    const drawer = n(c[k]);
    const fromSafe = Object.entries(SAFE_BILL).filter(([, [bk]]) => bk === k).reduce((a, [sk, [, per]]) => a + n(c[sk]) * per, 0);
    if (drawer + fromSafe > 0) h += line(l, drawer + fromSafe, fromSafe ? `${drawer} in drawer + ${fromSafe} in safe` : "");
  });
  return lastCloseLine() + (h || line("Nothing counted yet", "")) + line("<b>Total (drawer + safe)</b>", money(regTotal(c) + safeTotal(c)));
}
// The last shift's closing count, to enter in the POS too. It's what this shift started with, so it's how the POS knows what to expect.
function lastCloseLine() {
  const lc = U && U.lastClose;
  if (!lc) return U && !U.verified ? `<div class="lastclose"><span>Last shift's close<small>Not available without internet</small></span></div>` : "";
  const who = `Shift ${lc.shift}${lc.date && lc.date !== S.date ? " (" + niceDate(lc.date) + ")" : ""} · ${esc(lc.cashier)}`;
  return `<div class="lastclose"><span>Last shift's close<small>${who} · drawer ${money(lc.register)} + safe ${money(lc.safe)}</small></span><b class="num">${money(r2(lc.register + lc.safe))}</b></div>`;
}
function onAmt(inp) {
  const [g, k] = inp.id.split("-");
  if (g === "c" && D) {
    D.counts[k] = inp.value;
    const base = k.replace(/_[rl]$/, ""), c = D.counts;
    const coin = COINS.find(x => x[0] === base), bill = BILLS.find(x => x[0] === base), safe = SAFE.find(x => x[0] === base);
    const v = coin ? coinVal(c, base) : bill ? n(c[base]) * bill[2] : safe ? n(c[base]) * safe[3] : n(c[base]);
    const el = $("#v-" + base); if (el) el.textContent = money(v);
    $("#regT").textContent = money(regTotal(c)); $("#safeT").textContent = money(safeTotal(c));
    const ps = $("#posSum"); if (ps) ps.innerHTML = posSummary(c);
    if (S.screen === "open" && $("#cmp")) $("#cmp").innerHTML = openCompare();
  }
  if (g === "r" && D) { D.reports[k] = inp.value; if (S.screen === "close" && S.step === 1) updateReportsWarn(); }
  saveDraft();
}

// ---------- Opening count ----------
function openCompare() {
  const lc = U && U.lastClose;
  if (!lc) return `<div><span>${U && !U.verified ? "No internet, so this can't be compared with the last close right now. It will still be saved." : "No earlier close to compare with yet."}</span></div>`;
  const dr = regTotal(D.counts) - lc.register, ds = safeTotal(D.counts) - lc.safe;
  const row = (l, v, last) => `<div><span>${l}<br><span class="hint">${esc(lc.cashier)} closed with ${money(last)}</span></span><span class="pill ${Math.abs(v) < 0.005 ? "good" : "bad"}">${Math.abs(v) < 0.005 ? "Matches" : signed(v)}</span></div>`;
  return row("Register vs last close", dr, lc.register) + row("Safe vs last close", ds, lc.safe);
}
SCREENS.open = () => {
  const first = S.shift === 1;
  if (S.ostep === 1) {
    setBar(`Open Shift ${S.shift}`, `${U.name} · Step 2 of 2 · Lottery`, true);
    return `<h2>Scan the scratchers</h2><p class="hint">Scan the next ticket in each slot. This sets today's starting numbers and checks them against last night's close.</p>
    ${lotteryList(true)}
    <div class="btnrow"><button class="btn ghost" type="button" id="oBack">Back</button><button class="btn" type="button" id="saveOpen">Save opening</button></div>`;
  }
  setBar(`Open Shift ${S.shift}`, `${U.name} · Step 1 of 2 · Count`, true);
  return `<h2>Opening count</h2><p class="hint">${first ? "Count the drawer, then scan the lottery to start the day." : "Optional. Count when it's quiet. The app checks your count against the last close."}</p>
  ${countBlock(D.counts)}<div class="sum" id="cmp">${openCompare()}</div>
  <div class="btnrow"><button class="btn ghost" type="button" id="prev">Back</button><button class="btn" type="button" id="oNext">Next: scan lottery</button></div>
  ${first ? "" : `<button class="link" type="button" id="saveOpen" style="align-self:center">Save without scanning the lottery</button>`}${freshLink()}`;
};
BINDS.open = () => {
  const nx = $("#oNext"); if (nx) nx.onclick = () => { S.ostep = 1; saveDraft(); render(); window.scrollTo(0, 0); };
  const bk = $("#oBack"); if (bk) bk.onclick = () => { S.ostep = 0; saveDraft(); render(); window.scrollTo(0, 0); };
  if (S.ostep === 1) bindLottery();
  const sv = $("#saveOpen"); if (sv) sv.onclick = async () => {
    const slots = S.ostep === 1 ? (B.slots || []).map(st => { const d = D.slots[st.slot]; return d && d.end !== null && d.end !== undefined && d.end !== "" && (d.game || st.game) && (d.pack || st.pack) ? { slot: st.slot, game: d.game || st.game, pack: d.pack || st.pack, end: d.end, price: (gameInfo(d.game || st.game) || {}).price, pulled: !!d.pulled } : null; }).filter(Boolean) : [];
    const body = { action: "open", id: D.id, name: U.name, pin: U.pin, date: S.date, shift: S.shift,
      registerTotal: regTotal(D.counts), safeTotal: safeTotal(D.counts), counts: D.counts, slots,
      newGames: Object.entries(D.newGames).map(([game, price]) => ({ game, price })) };
    await DB.put({ id: D.id, kind: "open", created: Date.now(), body, label: `Opening count · Shift ${S.shift} · ${U.name}` });
    clearDraft("open", U.name);
    $("#saveOpen").disabled = true; $("#saveOpen").textContent = "Sending…";
    const res = (await flush()).find(x => x.id === D.id);
    signOut(); await refresh(); render();
    if (!res) toast("Saved on this device. It will send when the internet is back.");
    else if (res.res.ok) {
      const lg = res.res.lottery;
      const rd = res.res.registerDiff, hasRd = rd !== "" && rd !== undefined && rd !== null;
      toast((res.res.merged ? "This shift was already opened, so the opening was updated (not added twice)." : "Opening saved.") + (!hasRd ? "" : Math.abs(rd) > 0.004 ? ` Register is ${signed(rd)} vs last close.` : " Register matches last close.")
        + (lg ? (lg.tickets ? ` Lottery: ${lg.tickets} ticket${lg.tickets === 1 ? "" : "s"} (${money(lg.gap)}) different from last close.` : " Lottery starting numbers saved, no differences.") : ""), 7000);
    }
    else toast(res.res.error || "The sheet didn't accept it.");
  };
};

// ---------- Close: step 1 count ----------
const freshLink = () => S.resumed ? `<button class="link" type="button" id="fresh" style="align-self:center">Wrong shift? Start a new ${D.kind === "open" ? "opening" : "close"} instead</button>` : "";
function stepCount() {
  return `<h2>Count the drawer</h2><p class="hint">Count coins by roll and loose, bills by number. Totals add up as you type.</p>${countBlock(D.counts)}${nav()}${freshLink()}`;
}

// ---------- Close: step 2 lottery ----------
function gameInfo(g) {
  if (!g) return null;
  const k = String(g);
  if (B.games && B.games[k]) return { price: B.games[k].price, per: B.games[k].per || B.packSizes[B.games[k].price] };
  if (D && D.newGames[k]) return { price: D.newGames[k], per: B.packSizes[D.newGames[k]] };
  return null;
}
// Packs are followed wherever they go: a pack moved to another slot keeps counting from its last number.
const hasEnd = d => !!d && d.end !== null && d.end !== undefined && d.end !== "";
function prevPacks() { const m = {}; (B.slots || []).forEach(o => { if (o.pack && o.ticket !== null && o.ticket !== undefined) m[o.pack] = o; }); return m; }
const packNow = o => { const d = D.slots[o.slot]; return hasEnd(d) ? (d.pack || o.pack) : null; };
function slotCalc(st) {
  const d = D.slots[st.slot];
  if (!hasEnd(d) || !(d.game || st.game) || !(d.pack || st.pack)) return { state: "todo" };
  const gEnd = gameInfo(d.game || st.game);
  if (!gEnd) return { state: "price" };
  const pk = d.pack || st.pack;
  // d.force = the cashier confirmed the number really is right (a wrong earlier count, a pack size off). Nothing ever stops them for good.
  if (gEnd.per && d.end >= gEnd.per && !d.force) return { state: "toobig", d, per: gEnd.per };
  // The same pack entered in two slots right now: one of them is wrong.
  const other = (B.slots || []).find(o => o.slot !== st.slot && packNow(o) === pk);
  if (other && !d.force) return { state: "dupe", d, other: other.slot };
  const from = prevPacks()[pk];
  let sold, dollars, start, isNew = false, moved = null, left = 0, pulled = false;
  if (from) {
    start = from.ticket; sold = d.end - start; dollars = sold * gEnd.price;
    if (from.slot !== st.slot) moved = from.slot;
  } else if (st.ticket === null || st.ticket === undefined || !st.pack) {
    return { state: "first", d };
  } else { isNew = true; start = 0; sold = d.end; dollars = d.end * gEnd.price; }
  // The slot had a different pack before. If that pack isn't in another slot now, it was sold out (its leftover counts as sold)
  // or pulled out (the cashier says so, nothing extra sold).
  if (pk !== st.pack && st.pack && st.ticket !== null && st.ticket !== undefined) {
    const oldMovedTo = (B.slots || []).find(o => o.slot !== st.slot && packNow(o) === st.pack);
    if (!oldMovedTo) {
      const gOld = gameInfo(st.game) || gEnd;
      pulled = !!d.pulled;
      left = pulled ? 0 : Math.max(0, (gOld.per || 0) - st.ticket);
      sold += left; dollars += left * gOld.price;
    }
  }
  if (sold < 0 && !d.force) return { state: "backwards", sold, d, start };
  const big = sold > BIG_TICKETS || dollars > BIG_DOLLARS;
  // Moved here from a slot that hasn't been scanned yet: ask, in case it's really that slot's ticket.
  const movedAsk = moved !== null && !hasEnd(D.slots[moved]);
  return { state: (big || movedAsk) && !d.ok && !d.force ? "check" : "ok", sold, dollars: r2(dollars), isNew, moved, movedAsk, d, price: gEnd.price, big,
    left, pulled, start, forced: !!d.force };
}
// One slot selling more than this in one shift gets a "double-check" before it counts.
const BIG_TICKETS = 30, BIG_DOLLARS = 150;
const LOTTO_BAD = ["toobig", "dupe", "backwards", "check"];
function lottoProblems() { return (B.slots || []).filter(st => LOTTO_BAD.includes(slotCalc(st).state)).length; }
function lotteryDollars() { return r2((B.slots || []).reduce((a, st) => { const c = slotCalc(st); return a + (c.state === "ok" ? c.dollars : 0); }, 0)); }
function stepLottery() {
  return `<h2>Scan the scratchers</h2>
  <p class="hint">${lottoMode() === "type" ? "Type the number of the next ticket in each slot (3 digits, like 024). If a slot has a new pack, tap <b>New pack</b>." : "For each slot, tap <b>Scan</b> and take a photo of the long barcode on the back of the next ticket. If it won't read, tap <b>Type it</b>."}</p>
  ${lotteryList(false)}
  ${(() => { const np = (B.slots || []).map(slotCalc).filter(c => c.isNew).length; return np ? `<p class="hint">You entered ${np} new pack${np > 1 ? "s" : ""}. Tickets loaded on the lottery report (${money(n(D.reports.loaded))}) should include ${np > 1 ? "them" : "it"}.</p>` : ""; })()}
  ${nav()}`;
}
// Scan barcodes or type ticket numbers. Remembered on this device.
const lottoMode = () => store.get("sm_lotto_mode", "scan");
function lotteryList(opening) {
  const slots = B.slots || [], typing = lottoMode() === "type";
  const done = slots.filter(st => ["ok", "first"].includes(slotCalc(st).state)).length;
  const prevPk = prevPacks();
  return `<div class="seg lmode" role="group" aria-label="How to enter tickets"><button type="button" data-m="scan" aria-pressed="${!typing}">Scan barcodes</button><button type="button" data-m="type" aria-pressed="${typing}">Type ticket numbers</button></div>
  <div class="group"><h3><span>Slots</span><span>${done} of ${slots.length} done</span></h3><div class="slots">
  ${slots.map(st => {
    const c = slotCalc(st), d = D.slots[st.slot] || {}, g = gameInfo(d.game || st.game);
    const priceTag = g ? "$" + g.price : "";
    const pk = d.pack || st.pack, game = d.game || st.game;
    let main, meta = `Game ${esc(game || "?")} · Pack ${esc(pk || "?")}`;
    if (c.state === "todo") main = st.ticket === null ? "No starting number yet" : `Was showing ${pad3(st.ticket)}`;
    else if (c.state === "first") main = `Starting number ${pad3(d.end)} saved`;
    else if (c.state === "price") main = `New game ${esc(d.game)}. What's the ticket price?`;
    else if (c.state === "backwards") main = `${pad3(c.start)} → ${pad3(d.end)}: number went down. Rescan, or type the ticket number.`;
    else if (c.state === "toobig") main = `Ticket ${pad3(d.end)} can't be right. This pack only has ${c.per} tickets (000–${pad3(c.per - 1)}). Rescan or retype.`;
    else if (c.state === "dupe") main = `Slot ${c.other} has this same pack. Check the ticket in slot ${st.slot}.`;
    else if (c.state === "check" && c.left > 0 && !c.movedAsk) main = `${c.isNew ? "New pack. " : ""}Slot ${st.slot}'s old pack (game ${esc(st.game)}) isn't in any slot now. Last count said it still had ${c.left} tickets (${money(c.left * ((gameInfo(st.game) || {}).price || 0))}). Were they all sold?`;
    else if (c.state === "check" && c.movedAsk) main = `This pack was in slot ${c.moved}. Did you move it here? (If so, slot ${c.moved} has a different pack now. Enter that one too.)`;
    else if (c.state === "check") main = c.isNew && c.left > 0
      ? `New pack. Last count said the old pack still had ${c.left} tickets (${money(c.left * ((gameInfo(st.game) || {}).price || 0))}). Were they all sold?`
      : `${pad3(c.start)} → ${pad3(d.end)} · ${c.sold} tickets (${money(c.dollars)}) in one shift. Is that right?`;
    else if (c.forced && c.sold < 0) main = `${pad3(c.start)} → ${pad3(d.end)} · number went down ${-c.sold}. You confirmed ${pad3(d.end)} is right, so the last count was off.`;
    else if (opening && c.sold === 0) main = `${pad3(d.end)} · matches last close`;
    else if (opening) main = `${pad3(c.start)} → ${pad3(d.end)} · ${c.sold} gone since last close · ${money(c.dollars)}`;
    else main = `${pad3(c.start)} → ${pad3(d.end)} · ${c.sold} sold · ${money(c.dollars)}`;
    const pills = (c.isNew ? `<span class="pill info">New pack</span>` : "") + (c.moved ? `<span class="pill info">Moved from slot ${c.moved}</span>` : "")
      + (c.pulled ? `<span class="pill info">Old pack pulled</span>` : "")
      + (["backwards", "toobig", "dupe"].includes(c.state) ? `<span class="pill bad">Fix</span>` : "") + (c.state === "check" ? `<span class="pill warn">Double-check</span>` : "") + (c.state === "first" ? `<span class="pill info">First count</span>` : "") + (c.forced ? `<span class="pill info">Confirmed</span>` : "");
    let checkBtns = "";
    if (c.state === "check") {
      const yes = c.movedAsk ? "Yes, I moved it" : c.left > 0 ? "Yes, all sold" : "Yes, that's right";
      checkBtns = `<div class="extra"><button type="button" class="chip okbig" data-n="${st.slot}">${yes}</button>`
        + (c.left > 0 && !c.movedAsk ? `<button type="button" class="chip pull" data-n="${st.slot}">No, it was pulled out</button>` : "")
        + (typing ? "" : `<button type="button" class="chip retry" data-n="${st.slot}">Rescan</button>`) + `</div>`;
    }
    if (["backwards", "toobig", "dupe"].includes(c.state)) checkBtns = `<div class="extra">${typing ? "" : `<button type="button" class="chip retry" data-n="${st.slot}">Rescan</button>`}<button type="button" class="chip forceok" data-n="${st.slot}">It's right, keep going</button></div>`;
    if (c.state === "ok" && c.forced) checkBtns = `<div class="extra"><button type="button" class="link unforce" data-n="${st.slot}">Undo "it's right"</button></div>`;
    if (c.state === "ok" && c.pulled) checkBtns = `<div class="extra"><button type="button" class="link unpull" data-n="${st.slot}">Undo "pulled out"</button></div>`;
    const showPackBoxes = typing ? (!!d.newPack || !st.pack) : !!d.manual;
    const packBoxes = showPackBoxes ? `<div class="extra">
          <input class="tgm" data-n="${st.slot}" inputmode="numeric" maxlength="4" placeholder="Game #" aria-label="Slot ${st.slot} game number" value="${esc(d.game || st.game || "")}">
          ${typing ? "" : `<input class="tix" data-n="${st.slot}" inputmode="numeric" maxlength="3" placeholder="Ticket # showing" aria-label="Slot ${st.slot} ticket number" value="${d.end ?? ""}">`}
          <input class="tpk" data-n="${st.slot}" inputmode="numeric" maxlength="6" placeholder="${st.pack ? "New pack #" : "Pack #"}" aria-label="Slot ${st.slot} pack number" value="${d.pack && d.pack !== st.pack ? esc(d.pack) : ""}">
          ${typing ? `<button type="button" class="chip scan" data-n="${st.slot}">Scan it</button>${st.pack ? `<button type="button" class="link nopack" data-n="${st.slot}">Same pack</button>` : ""}` : ""}</div>` : "";
    const extra = checkBtns + (c.state === "price" ? `<div class="extra">${PRICES.map(p => `<button type="button" class="chip pr" data-n="${st.slot}" data-p="${p}">$${p}</button>`).join("")}</div>` : packBoxes);
    const doneBtn = ["ok", "first"].includes(c.state);
    const right = typing
      ? `<input class="tix tixbox" data-n="${st.slot}" inputmode="numeric" pattern="[0-9]*" maxlength="3" placeholder="###" aria-label="Slot ${st.slot} ticket number" value="${hasEnd(d) ? pad3(d.end) : ""}">
         ${d.newPack || !st.pack ? "" : `<button type="button" class="link newpk" data-n="${st.slot}" style="font-size:13px">New pack</button>`}`
      : `<button type="button" class="chip scan ${doneBtn ? "done" : ""}" data-n="${st.slot}">${doneBtn ? "✓ " + pad3(d.end) : "Scan"}</button>
         ${d.manual ? "" : `<button type="button" class="link type" data-n="${st.slot}" style="font-size:13px">Type it</button>`}`;
    return `<div class="slot"><div class="no">${st.slot}<small>${priceTag}</small></div>
      <div style="min-width:0"><div class="main">${main}</div><div class="meta">${meta} ${pills}</div></div>
      <div class="stack" style="gap:6px;align-items:center">${right}</div>${extra}</div>`;
  }).join("")}</div>
  <div class="total"><span>${opening ? "Difference from last close" : "Scratcher sales scanned"}</span><span class="num">${money(lotteryDollars())}</span></div></div>
  ${lottoProblems() ? `<p class="hint bad">Check the slot${lottoProblems() > 1 ? "s" : ""} marked Fix or Double-check. Rescan or retype, or tap the button under it if the number is right.</p>` : ""}
  ${done < slots.length ? `<p class="hint warn">${slots.length - done} slot${slots.length - done > 1 ? "s" : ""} not done.${opening ? "" : " Slots left blank count toward the next shift instead."}</p>` : ""}`;
}
function setTicket(k, raw) {
  const st = B.slots.find(s => s.slot === k), d = D.slots[k] || {};
  const v = String(raw).replace(/\D/g, "");
  d.end = v === "" ? null : parseInt(v, 10); d.ok = false; d.force = false; d.game = d.game || st.game; d.pack = d.pack || st.pack; D.slots[k] = d; saveDraft();
}
function focusTix(k) { const i = $(`.tix[data-n="${k}"]`); if (i) { i.focus(); try { i.select(); } catch (e) {} } }
function bindLottery() {
  $$(".lmode button").forEach(b => b.onclick = () => { store.set("sm_lotto_mode", b.dataset.m); render(); });
  $$(".scan").forEach(b => b.onclick = () => pickBarcode(+b.dataset.n));
  $$(".type").forEach(b => b.onclick = () => { const k = +b.dataset.n; D.slots[k] = { ...(D.slots[k] || {}), manual: true }; render(); focusTix(k); });
  const typing = lottoMode() === "type", order = (B.slots || []).map(s => s.slot);
  const nextSlot = k => order[order.indexOf(k) + 1];
  $$(".tix").forEach(i => {
    const k = +i.dataset.n;
    i.onchange = () => { setTicket(k, i.value); render(); };
    if (typing) {
      // 3 digits typed: save it and jump to the next slot, so the whole dispenser goes quickly.
      i.oninput = () => { const v = i.value.replace(/\D/g, ""); if (v.length >= 3) { i.onchange = null; setTicket(k, v); render(); const nx = nextSlot(k); if (nx) focusTix(nx); } };
      i.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); i.onchange = null; setTicket(k, i.value); render(); const nx = nextSlot(k); if (nx) focusTix(nx); } };
    }
  });
  $$(".newpk").forEach(b => b.onclick = () => { const k = +b.dataset.n; D.slots[k] = { ...(D.slots[k] || {}), newPack: true }; saveDraft(); render(); const t = $(`.tpk[data-n="${k}"]`); if (t) t.focus(); });
  $$(".nopack").forEach(b => b.onclick = () => { const k = +b.dataset.n, st = B.slots.find(s => s.slot === k), d = D.slots[k] || {}; d.newPack = false; d.pack = st.pack; d.game = st.game; d.pulled = false; D.slots[k] = d; saveDraft(); render(); });
  $$(".tgm").forEach(i => i.onchange = () => {
    const k = +i.dataset.n, d = D.slots[k] || {}, v = i.value.replace(/\D/g, "");
    d.game = v ? v.padStart(4, "0") : ""; D.slots[k] = d; saveDraft(); render();
  });
  $$(".tpk").forEach(i => i.onchange = () => {
    const k = +i.dataset.n, st = B.slots.find(s => s.slot === k), d = D.slots[k] || {};
    d.pack = i.value.replace(/\D/g, "") ? i.value.replace(/\D/g, "").padStart(6, "0") : st.pack; d.game = d.game || st.game; d.ok = false; d.force = false; D.slots[k] = d; saveDraft(); render();
    if (typing && !hasEnd(d)) focusTix(k);
  });
  $$(".pr").forEach(b => b.onclick = () => { const k = +b.dataset.n, d = D.slots[k]; D.newGames[d.game] = +b.dataset.p; saveDraft(); render(); });
  $$(".forceok").forEach(b => b.onclick = () => { const k = +b.dataset.n; D.slots[k].force = true; saveDraft(); render(); });
  $$(".unforce").forEach(b => b.onclick = () => { const k = +b.dataset.n; D.slots[k].force = false; saveDraft(); render(); });
  $$(".okbig").forEach(b => b.onclick = () => { const k = +b.dataset.n; D.slots[k].ok = true; saveDraft(); render(); });
  $$(".pull").forEach(b => b.onclick = () => { const k = +b.dataset.n; D.slots[k].pulled = true; D.slots[k].ok = false; saveDraft(); render(); });
  $$(".unpull").forEach(b => b.onclick = () => { const k = +b.dataset.n; D.slots[k].pulled = false; D.slots[k].ok = false; saveDraft(); render(); });
  $$(".retry").forEach(b => b.onclick = () => pickBarcode(+b.dataset.n));
  const bad = lottoProblems();
  const nx = $("#next"); if (nx && S.screen === "close") nx.disabled = !!bad;
  const so = $("#saveOpen"); if (so) so.disabled = !!bad;
}

// ---------- Barcode reading ----------
let pending = null;
const cam = $("#camIn");
async function pickBarcode(slot) {
  pending = slot;
  const f = await snap(slot ? `Slot ${slot}: the long barcode on the back of the next ticket` : "The long barcode on the back of a ticket", cam, true);
  if (f) readTicketPhoto(f, slot);
}
async function readTicketPhoto(f, slot) {
  const btn = slot ? $(`.scan[data-n="${slot}"]`) : $("#testBtn");
  if (btn) { btn.textContent = "Reading…"; btn.classList.add("reading"); }
  const t0 = performance.now(); let res = null, err = "";
  try { res = await readBarcode(f); } catch (e) { err = (e && e.message) || String(e); }
  const ms = Math.round(performance.now() - t0), parsed = res ? parseTicket(res.text) : null;
  if (slot === null || S.screen === "test") { TESTS.unshift({ res, parsed, ms, err, img: URL.createObjectURL(f) }); render(); return; }
  const st = B.slots.find(s => s.slot === slot);
  if (!parsed) { D.slots[slot] = { ...(D.slots[slot] || {}), manual: true }; render(); toast(`Couldn't read slot ${slot}. Try again closer and flatter, or type the ticket number.`); return; }
  D.slots[slot] = { end: parsed.ticket, game: parsed.game, pack: parsed.pack };
  saveDraft(); render();
  const was = prevPacks()[parsed.pack];
  if (was && was.slot !== slot) toast(`Slot ${slot}: this pack was in slot ${was.slot}. Counting from its last number, ${pad3(was.ticket)}.`);
  else if (st.game && parsed.game !== st.game) toast(`Slot ${slot} now has game ${parsed.game} (was ${st.game}). Counted as a new pack.`);
  else if (st.pack && parsed.pack !== st.pack) toast(`Slot ${slot}: new pack ${parsed.pack}. The old pack's leftover tickets count as sold.`);
}
function parseTicket(text) {
  const d = String(text || "").replace(/\D/g, ""); if (d.length < 13) return null;
  return { raw: d, game: d.slice(0, 4), pack: d.slice(4, 10), ticket: parseInt(d.slice(10, 13), 10) };
}
async function loadImg(file) { const img = new Image(); img.src = URL.createObjectURL(file); await img.decode(); return img; }
function canvasFrom(img, max, rot) {
  const sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * sc), h = Math.round(img.naturalHeight * sc);
  const c = document.createElement("canvas"); c.width = rot ? h : w; c.height = rot ? w : h;
  const x = c.getContext("2d", { willReadFrequently: true });
  if (rot) { x.translate(h / 2, w / 2); x.rotate(Math.PI / 2); x.drawImage(img, -w / 2, -h / 2, w, h); } else x.drawImage(img, 0, 0, w, h);
  return c;
}
async function readBarcode(file) {
  const img = await loadImg(file), tried = [];
  const good = t => String(t || "").replace(/\D/g, "").length >= 13;
  // 1. The phone's built-in reader (Android Chrome).
  if ("BarcodeDetector" in window) {
    try {
      const det = new BarcodeDetector({ formats: ["itf", "code_128"] });
      const found = (await det.detect(img)).sort((a, b) => b.rawValue.length - a.rawValue.length)[0];
      if (found && good(found.rawValue)) return { text: found.rawValue, format: found.format, engine: "phone" };
      tried.push("phone: none");
    } catch (e) { tried.push("phone: error"); }
  }
  // 2. zxing-cpp (WebAssembly). Strongest reader, works on iPhone.
  if (window.ZXingWASM && window.ZXingWASM.readBarcodes) {
    try {
      const res = await window.ZXingWASM.readBarcodes(file, { formats: ["ITF", "Code128"], tryHarder: true, tryRotate: true, tryInvert: false, tryDownscale: true, maxNumberOfSymbols: 4 });
      const hit = (res || []).filter(r => r.isValid !== false && good(r.text)).sort((a, b) => b.text.length - a.text.length)[0];
      if (hit) return { text: hit.text, format: hit.format, engine: "wasm" };
      tried.push("wasm: " + ((res || []).length ? (res || []).map(r => r.format + ":" + (r.text || "").length).join(",") : "none"));
    } catch (e) { tried.push("wasm: error " + ((e && e.message) || "").slice(0, 40)); }
  } else tried.push("wasm: not loaded");
  // 3. ZXing JavaScript, on the whole photo and on horizontal strips of it.
  if (window.ZXing) {
    const Z = window.ZXing, hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.ITF, Z.BarcodeFormat.CODE_128]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const reader = new Z.MultiFormatReader(); reader.setHints(hints);
    const attempt = (c) => {
      const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const lum = new Uint8ClampedArray(c.width * c.height);
      for (let i = 0, j = 0; i < lum.length; i++, j += 4) lum[i] = (data[j] * 306 + data[j + 1] * 601 + data[j + 2] * 117) >> 10;
      const src = new Z.RGBLuminanceSource(lum, c.width, c.height);
      for (const Bin of [Z.HybridBinarizer, Z.GlobalHistogramBinarizer]) {
        try { const r = reader.decode(new Z.BinaryBitmap(new Bin(src)), hints); if (good(r.getText())) return r; } catch (e) {}
      }
      return null;
    };
    for (const [max, rot] of [[2000, false], [2000, true], [1200, false], [1200, true], [3000, false]]) {
      const full = canvasFrom(img, max, rot);
      let r = attempt(full);
      // Strips: each a third of the height, overlapping, so the ticket's barcode fills more of the picture.
      for (let k = 0; !r && k < 5; k++) {
        const h = Math.round(full.height / 3), y = Math.round(k * full.height / 6);
        const strip = document.createElement("canvas"); strip.width = full.width; strip.height = Math.min(h, full.height - y);
        strip.getContext("2d", { willReadFrequently: true }).drawImage(full, 0, y, full.width, strip.height, 0, 0, full.width, strip.height);
        r = attempt(strip);
      }
      if (r) return { text: r.getText(), format: Z.BarcodeFormat[r.getBarcodeFormat()], engine: "js" };
    }
    tried.push("js: none");
  } else tried.push("js: not loaded");
  throw new Error("No barcode found (" + tried.join("; ") + ")");
}

// ---------- Close: step 3 reports ----------
function stepReports() {
  const np = (B.slots || []).map(slotCalc).filter(c => c.isNew).length;
  return `<h2>Numbers from the printouts</h2><p class="hint">Copy these from the POS shift report and the lottery machine's report. You'll take photos of both next.</p>
  ${[["POS shift report", POS_FIELDS], ["Lottery machine report", SHIFT_LOTTO]].map(([h, fs]) => fieldGroup(h, fs)).join("")}
  <label class="check"><input type="checkbox" id="lastR" ${D.last ? "checked" : ""}><span><b>Last shift of the day</b><br><span class="hint">Check this if you're closing out the day. You'll add the end-of-day lottery numbers.</span></span></label>
  ${D.last ? fieldGroup("Lottery report · end of day", EOD_LOTTO) : ""}
  <div id="rWarn">${reportsWarnHtml()}</div>

  ${nav()}`;
}

function fieldGroup(h, fs) {
  return `<div class="group"><h3><span>${h}</span></h3>${fs.map(([k, l]) => `<div class="row two"><div class="lbl">${l}</div><input class="amt" id="r-${k}" inputmode="decimal" value="${esc(D.reports[k] ?? "")}" placeholder="0.00" aria-label="${l.replace(/<[^>]*>.*$/, "")}"></div>`).join("")}</div>`;
}
// Draw total cashes is usually $0. The same number as draw sales means Total Sales was copied by mistake (Dec 3 and Dec 4).
function cashesLooksCopied() {
  if (!D || !D.last) return false;
  const c = n(D.reports.cashes), t = n(D.reports.termDraw);
  return c > 0 && Math.abs(c - t) < 0.005 && D.cashesOk !== c;
}
// Payouts check (last close): draw total cashes + validations from the lottery report should equal the day's POS payouts
// (Lotto Payout + Online Payout on every shift's receipt). Catches Total Sales or Net Draw typed as cashes, and validations left at 0.
const PAYOUT_TOL = 5;
function payoutCheck() {
  if (!D || !D.last) return null;
  const others = S.date === B.today ? (B.todayShifts || []).filter(x => x.shift !== S.shift) : [];
  const earlier = r2(others.reduce((a, x) => a + (Number(x.posPayout) || 0), 0));
  const mine = n(D.reports.posPayout), lot = r2(n(D.reports.cashes) + n(D.reports.validations)), pos = r2(mine + earlier);
  const diff = r2(lot - pos);
  return { lot, pos, mine, earlier, diff, off: Math.abs(diff) > PAYOUT_TOL, key: lot + "|" + pos };
}
// Scratcher sales (POS Online Lottery) are always whole dollars. Cents mean another line was copied,
// like Cash Counted (Mike, Dec 9: $1,551.70 instead of $198).
function scratchCents() {
  if (!D) return false;
  const v = n(D.reports.posScratch);
  return v > 0 && Math.abs(v - Math.round(v)) > 0.004 && D.scrCentsOk !== v;
}
// Review: POS scratchers far from what was scanned usually means a wrong POS line or a mis-scanned slot.
const SCRATCH_TOL = 50;
function scratchGap() {
  if (!D) return null;
  const pos = n(D.reports.posScratch), lot = lotteryDollars(), diff = r2(pos - lot), key = pos + "|" + lot;
  return { pos, lot, diff, off: Math.abs(diff) > SCRATCH_TOL && D.scrGapOk !== key, key };
}
const scratchBlocked = () => { const g = scratchGap(); return !!g && g.off; };
// Expected cash should be close to what was counted. A big gap (or $0 / negative) almost always means the POS shift
// wasn't started with Last shift's close, or was started with something added (Victor Dec 10: +$150; Jojo Dec 14: no start, -$125.50).
const EXPECT_TOL = 100;
function expectedCheck() {
  if (!D || D.reports.expected === undefined || D.reports.expected === "") return null;
  const exp = n(D.reports.expected), counted = r2(regTotal(D.counts) + safeTotal(D.counts));
  if (!counted) return null;
  const diff = r2(counted - exp), key = exp + "|" + counted;
  return { exp, counted, diff, off: (exp <= 0 || Math.abs(diff) > EXPECT_TOL) && D.expOk !== key, key };
}
const expectedBlocked = () => { const c = expectedCheck(); return !!c && c.off; };
// Net Draw typed as draw cashes (Dec 11, 12, 14, 15): when payouts are off and cashes equals draw sales minus the cashes
// the POS implies, it is Net Draw for certain. Says so plainly; "I checked" still lets them go on (Emily: every check needs a way through).
function netDrawEntered() {
  const c = payoutCheck(); if (!c || !c.off || D.payoutOk === c.key) return null;
  const trueCashes = r2(c.pos - n(D.reports.validations)), e = n(D.reports.cashes);
  return trueCashes >= 0 && e > 0 && Math.abs(e - r2(n(D.reports.termDraw) - trueCashes)) < 0.01 ? { e, trueCashes } : null;
}
const payoutsBlocked = () => { const c = payoutCheck(); return !!c && c.off && D.payoutOk !== c.key; };
function reportsWarnHtml() {
  const box = inner => `<div style="padding:12px 14px;border:1px solid var(--bad);border-radius:10px;background:var(--bad-soft)">${inner}</div>`;
  if (scratchCents()) return box(`<p style="margin:0 0 8px"><b>Check scratcher sales.</b> Scratcher sales are always whole dollars, so ${money(n(D.reports.posScratch))} is probably another line of the POS report (like Cash Counted or Expected Cash). Use the <b>Online Lottery</b> line.</p>
    <button class="link" type="button" id="scrCentsOk">The Online Lottery line really says ${money(n(D.reports.posScratch))}</button>`);
  const ec = expectedCheck();
  if (ec && ec.off) {
    const lc = U && U.lastClose && (U.lastClose.register + U.lastClose.safe) > 0 ? r2(U.lastClose.register + U.lastClose.safe) : null;
    return box(`<p style="margin:0 0 6px"><b>Check expected cash.</b> The POS expects <b>${money(ec.exp)}</b>, but you counted <b>${money(ec.counted)}</b> (${money(Math.abs(ec.diff))} apart).</p>
    <p style="margin:0 0 8px">${ec.exp <= 0 ? "A $0 or negative Expected Cash means the POS shift was started without a starting amount. " : ""}The POS shift should start with exactly <b>Last shift's close</b>${lc !== null ? ` (${money(lc)})` : ""}, with nothing added for drops. Fix the starting amount in the POS, print the report again and enter the new Expected Cash.</p>
    <button class="link" type="button" id="expOk">I checked: the POS really says ${money(ec.exp)}</button>`);
  }
  const nd = netDrawEntered();
  if (nd) return box(`<p style="margin:0 0 6px"><b>That's Net Draw, not draw total cashes.</b> ${money(nd.e)} is the <b>Net Draw</b> line (draw sales minus cashes). Draw total cashes is the <b>GROSS</b> line under <b>TOTAL CASHES</b>, a few lines above it on the lottery report.</p>
    <p style="margin:0 0 8px">It should be <b>${money(nd.trueCashes)}</b>${nd.trueCashes === 0 ? " (no draw winners paid today)" : ""}.</p>
    <button class="link" type="button" id="payoutOk">I checked: the Total Cashes GROSS line really says ${money(nd.e)}</button>`);
  if (cashesLooksCopied()) return box(`<p style="margin:0 0 8px"><b>Check draw total cashes.</b> It matches draw sales, which almost never happens. ${money(n(D.reports.cashes))} is the Total Sales number. Draw total cashes is the <b>Total Cashes</b> line on the lottery report, usually $0.00.</p>
    <button class="link" type="button" id="cashesOk">The Total Cashes line really says ${money(n(D.reports.cashes))}</button>`);
  const c = payoutCheck();
  if (!c || !c.off || D.payoutOk === c.key) return "";
  return box(`<p style="margin:0 0 6px"><b>Payouts don't match the POS.</b> Lottery report: draw total cashes ${money(n(D.reports.cashes))} + scratcher validations ${money(n(D.reports.validations))} = <b>${money(c.lot)}</b>.
    Today's POS payouts: <b>${money(c.pos)}</b>${c.earlier ? ` (your shift ${money(c.mine)} + earlier shifts ${money(c.earlier)})` : ""}.</p>
    <p style="margin:0 0 8px">On the lottery report, use the <b>Total Cashes</b> line (gross, not Net Draw) and the <b>Validations</b> line under Instant.</p>
    <button class="link" type="button" id="payoutOk">I checked: the lottery report really says this</button>`);
}
function updateReportsWarn() {
  const w = $("#rWarn"); if (w) w.innerHTML = reportsWarnHtml();
  const nx = $("#next"); if (nx && S.screen === "close" && S.step === 1) nx.disabled = scratchCents() || expectedBlocked() || !!netDrawEntered() || cashesLooksCopied() || payoutsBlocked();
  const ok = $("#cashesOk"); if (ok) ok.onclick = () => { D.cashesOk = n(D.reports.cashes); saveDraft(); updateReportsWarn(); };
  const so = $("#scrCentsOk"); if (so) so.onclick = () => { D.scrCentsOk = n(D.reports.posScratch); saveDraft(); updateReportsWarn(); };
  const eo = $("#expOk"); if (eo) eo.onclick = () => { D.expOk = expectedCheck().key; saveDraft(); updateReportsWarn(); };
  const po = $("#payoutOk"); if (po) po.onclick = () => { D.payoutOk = payoutCheck().key; saveDraft(); updateReportsWarn(); };
}
function bindReports() { $("#lastR").onchange = e => { D.last = e.target.checked; saveDraft(); render(); }; updateReportsWarn(); }

// ---------- Close: step 4 photos ----------
const PH = $("#photoIn"); let photoTarget = null;
const camIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>`;
function stepPhotos() {
  const tile = (k, l) => D.photos[k] ? `<button type="button" class="shot has" data-k="${k}"><img src="${D.photos[k]}" alt=""><span class="ok">✓ ${l} · tap to retake</span></button>`
    : `<button type="button" class="shot" data-k="${k}">${camIcon}${l}</button>`;
  return `<h2>Snap the paperwork</h2><p class="hint">Tap a box to take a photo. They're saved to the shift photos folder in Google Drive.</p>
  <div class="shots">${tile("pos", "POS shift report")}${tile("lotto", "Lottery machine report")}
  <button type="button" class="shot wide" data-k="extra">${camIcon}Anything else (optional), like scratcher activation slips</button></div>
  ${D.photos.extra.length ? `<div class="thumbs">${D.photos.extra.map(src => `<img src="${src}" alt="Extra photo">`).join("")}</div><button class="link" id="clrExtra" type="button">Remove the extra photos</button>` : ""}
  <p class="hint">The POS report and lottery report photos are required.</p>
  ${nav()}`;
}
function bindPhotos() {
  const names = { pos: "POS shift report", lotto: "Lottery machine report", extra: "Anything else, like activation slips" };
  $$(".shot").forEach(b => b.onclick = async () => {
    const k = b.dataset.k, f = await snap(names[k], PH, false); if (!f || !D) return;
    const data = await shrink(f);
    if (k === "extra") D.photos.extra.push(data); else D.photos[k] = data;
    savePhotos(); render();
  });
  const c = $("#clrExtra"); if (c) c.onclick = () => { D.photos.extra = []; savePhotos(); render(); };
}

// ---------- In-app camera: big shutter button in the bottom-right corner ----------
// Stays inside the app (opening the separate camera app can make Android close this one). Falls back to the camera app.
function viaInput(inp) { return new Promise(ok => { inp.value = ""; inp.onchange = () => ok(inp.files[0] || null); inp.click(); }); }
async function snap(title, input, barcode) {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return viaInput(input);
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  } catch (e) { return viaInput(input); }
  const ov = document.createElement("div"); ov.className = "camov";
  ov.innerHTML = `<video playsinline muted autoplay></video>
    <div class="camtop"><span>${esc(title)}</span><button type="button" class="camalt">Use camera app</button></div>
    ${barcode ? `<div class="camaim" aria-hidden="true"></div>` : ""}
    <button type="button" class="camx">Cancel</button>
    <button type="button" class="camshut" aria-label="Take photo"><span></span></button>`;
  document.body.appendChild(ov);
  const v = ov.querySelector("video"); v.srcObject = stream;
  try { await v.play(); } catch (e) {}
  const track = stream.getVideoTracks()[0];
  try { const caps = track.getCapabilities ? track.getCapabilities() : {}; if (caps.focusMode && caps.focusMode.includes("continuous")) await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch (e) {}
  return new Promise(done => {
    let finished = false;
    const close = val => { if (finished) return; finished = true; camClose = null; stream.getTracks().forEach(t => t.stop()); ov.remove(); done(val); };
    camClose = close;
    ov.querySelector(".camx").onclick = () => close(null);
    ov.querySelector(".camalt").onclick = () => { finished = true; camClose = null; stream.getTracks().forEach(t => t.stop()); ov.remove(); viaInput(input).then(done); };
    ov.querySelector(".camshut").onclick = () => {
      if (!v.videoWidth) return;
      const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      ov.classList.add("flash");
      c.toBlob(b => close(b), "image/jpeg", 0.92);
    };
  });
}
async function shrink(file) {
  const img = await loadImg(file), max = 1600, sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * sc); c.height = Math.round(img.naturalHeight * sc);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.72);
}

// ---------- Close: step 5 review ----------
function calc() {
  const r = D.reports, lot = lotteryDollars();
  const others = S.date === B.today ? (B.todayShifts || []).filter(x => x.shift !== S.shift) : [];
  const sum = k => others.reduce((a, x) => a + (Number(x[k]) || 0), 0);
  const lines = [
    ["Scratchers (POS − scanned)", r2(n(r.posScratch) - lot), `POS ${money(n(r.posScratch))} · scanned ${money(lot)}`],
    ["Cash (drawer + safe − expected)", r2(regTotal(D.counts) + safeTotal(D.counts) - n(r.expected)), `Counted ${money(regTotal(D.counts) + safeTotal(D.counts))} · POS expected ${money(n(r.expected))}`]
  ];
  const inv = null;
  if (D.last) {
    // Draw games and payouts come from the lottery report once a day, so they're checked for the whole day.
    lines.push(["Draw games (day's POS − lottery report)", r2(n(r.posDraw) + sum("posDraw") - n(r.termDraw)), `POS ${money(n(r.posDraw) + sum("posDraw"))} · lottery ${money(n(r.termDraw))}`]);
    lines.push(["Payouts (lottery report − day's POS)", r2(n(r.cashes) + n(r.validations) - n(r.posPayout) - sum("posPayout")), `Lottery ${money(n(r.cashes) + n(r.validations))} · POS ${money(n(r.posPayout) + sum("posPayout"))}`]);
  }
  const total = r2(lines.reduce((a, l) => a + l[1], 0));
  return { lines, total, day: r2(total + others.reduce((a, x) => a + x.total, 0)), inv, lot };
}
function stepReview() {
  const c = calc(), limit = B.limit || 6, off = Math.abs(c.day) > limit;
  const missing = [!D.photos.pos && "POS report photo", !D.photos.lotto && "lottery report photo"].filter(Boolean);
  const notDone = (B.slots || []).filter(st => !["ok", "first"].includes(slotCalc(st).state)).length;
  const blank = reportFields().filter(([k]) => D.reports[k] === undefined || D.reports[k] === "").map(x => x[1]);
  return `<h2>Check and send</h2>
  <div class="sum">${c.lines.map(([l, v, d]) => `<div><span>${l}${d ? `<br><span class="hint">${d}</span>` : ""}</span><span class="num ${v < -0.004 ? "neg" : v > 0.004 ? "pos" : ""}">${signed(v)}</span></div>`).join("")}
  <div style="font-weight:700"><span>Shift ${S.shift} over / short</span><span class="num">${signed(c.total)}</span></div></div>
  <div class="sum">${D.last ? "" : `<div><span>Draw games and payouts</span><span class="pill info">Checked at end of day</span></div>`}
  <div><span>Register / safe counted</span><span class="num">${money(regTotal(D.counts))} / ${money(safeTotal(D.counts))}</span></div></div>
  ${missing.length || notDone || blank.length ? `<div class="verdict info"><b>Before you send</b><span>${[missing.length ? "Missing: " + missing.join(", ") + "." : "", notDone ? notDone + " lottery slot" + (notDone > 1 ? "s" : "") + " not scanned." : "", blank.length ? "Blank: " + blank.join(", ") + "." : ""].filter(Boolean).join(" ")}</span></div>` : ""}
  <label class="check"><input type="checkbox" id="last" ${D.last ? "checked" : ""}><span><b>Last shift of the day</b><br><span class="hint">Closes out ${niceDate(S.date)}. ${D.last ? "End-of-day lottery numbers are on the Reports step." : "Some days that's Shift 2, some days Shift 3."}</span></span></label>
  <div class="verdict ${off ? "flag" : "ok"}"><b>${D.last ? "Day total" : "Day so far"} ${signed(c.day)}</b>
  <span>${off ? `That's more than ${money(limit)}. Recount the drawer and re-scan before sending. If it's still off, add a note.` : `Within ${money(limit)}.`}</span></div>
  <div class="field"><label for="note">Note for the owners (optional)</label><input type="text" id="note" value="${esc(D.note)}" placeholder="e.g. customer paid with a torn $20"></div>
  ${(() => { const g = scratchGap(); return g && g.off ? `<div class="verdict flag"><b>Scratchers are ${money(Math.abs(g.diff))} ${g.diff > 0 ? "over" : "short"}</b><span>The POS says ${money(g.pos)} in scratcher sales, but the slots you scanned add up to ${money(g.lot)}. Check that scratcher sales is the Online Lottery line, then re-scan any slot that looks wrong.<br><button class="link" type="button" id="scrGapOk">I checked both: they're right</button></span></div>` : ""; })()}
  ${expectedBlocked() ? `<div class="verdict flag"><b>Check expected cash</b><span>It's far from what you counted. Go back to Reports to check the POS starting amount.</span></div>` : ""}
  ${scratchCents() ? `<div class="verdict flag"><b>Check scratcher sales</b><span>It has cents, so it's probably the wrong POS line. Go back to Reports to fix it.</span></div>` : ""}
  ${D.last && (netDrawEntered() || payoutsBlocked() || cashesLooksCopied()) ? `<div class="verdict flag"><b>Check the end-of-day lottery numbers</b><span>Draw total cashes and validations don't match today's POS payouts. Go back to Reports to fix them.</span></div>` : ""}
  <div class="btnrow"><button class="btn ghost" type="button" id="prev">Back</button><button class="btn" type="button" id="send" ${scratchBlocked() || scratchCents() || expectedBlocked() || (D.last && (netDrawEntered() || payoutsBlocked() || cashesLooksCopied())) ? "disabled" : ""}>Send shift</button></div>`;
}
function bindReview() {
  $("#last").onchange = e => { D.last = e.target.checked; saveDraft(); render(); };
  $("#note").oninput = e => { D.note = e.target.value; saveDraft(); };
  $("#send").onclick = () => sendClose(false);
  const sg = $("#scrGapOk"); if (sg) sg.onclick = () => { D.scrGapOk = scratchGap().key; saveDraft(); render(); };
}
async function sendClose(correction) {
  const btn = $("#send"); if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
  const photos = [];
  if (D.photos.pos) photos.push({ label: "POS report", data: D.photos.pos });
  if (D.photos.lotto) photos.push({ label: "Lottery report", data: D.photos.lotto });
  D.photos.extra.forEach((p, i) => photos.push({ label: "Other " + (i + 1), data: p }));
  const slots = (B.slots || []).map(st => { const d = D.slots[st.slot]; return d && d.end !== null && d.end !== undefined && d.end !== "" ? { slot: st.slot, game: d.game || st.game, pack: d.pack || st.pack, end: d.end, price: (gameInfo(d.game || st.game) || {}).price, pulled: !!d.pulled } : null; }).filter(Boolean);
  const reports = {}; reportFields().forEach(([k]) => reports[k] = n(D.reports[k]));
  const body = { action: "close", id: D.id, name: U.name, pin: U.pin, date: S.date, shift: S.shift, last: D.last, correction,
    registerTotal: regTotal(D.counts), safeTotal: safeTotal(D.counts), counts: D.counts, reports, slots,
    newGames: Object.entries(D.newGames).map(([game, price]) => ({ game, price })), note: D.note, photos };
  const local = calc();
  await DB.put({ id: D.id, kind: "close", created: Date.now(), body, label: `Shift ${S.shift} · ${niceDate(S.date)} · ${U.name}` });
  const res = (await flush()).find(x => x.id === D.id);
  if (res && !res.res.ok && res.res.alreadySent) { S.screen = "dupe"; S.dupe = res.res; render(); return; }
  clearDraft("close", U.name);
  S.result = res ? res.res : null; S.local = local; S.sentAs = { name: U.name, shift: S.shift, date: S.date };
  S.screen = "done"; U = null; render(); refresh().then(() => { if (S.screen === "done") render(); });
}

SCREENS.close = () => {
  setBar(`Close Shift ${S.shift}`, `${U.name} · ${niceDate(S.date)} · Step ${S.step + 1} of 5`, true);
  return [stepCount, stepReports, stepLottery, stepPhotos, stepReview][S.step]();
};
BINDS.close = () => { [null, bindReports, bindLottery, bindPhotos, bindReview][S.step]?.(); };

SCREENS.dupe = () => {
  setBar("Already sent", `Shift ${S.shift} · ${niceDate(S.date)}`, false);
  const d = S.dupe || {};
  return `<h2>Shift ${S.shift} was already sent</h2>
  <p class="hint">${esc(d.by || "Someone")} sent Shift ${S.shift} for ${niceDate(S.date)}${d.at ? " at " + esc(d.at) : ""}. Did you pick the wrong shift, or are you fixing a mistake?</p>
  <div class="stack" style="margin-top:auto">
    <button class="btn" id="asCorr" type="button">Send mine as a correction</button>
    <button class="btn ghost" id="pickShift" type="button">I picked the wrong shift</button></div>`;
};
BINDS.dupe = () => {
  $("#asCorr").onclick = async () => { await DB.del(D.id); D.id = uuid(); S.screen = "close"; S.step = 4; render(); sendClose(true); };
  $("#pickShift").onclick = async () => { await DB.del(D.id); D.id = uuid(); S.screen = "shiftpick"; render(); };
};
SCREENS.shiftpick = () => {
  setBar("Pick your shift", U ? U.name : "", false);
  return `<h2>Which shift are you closing?</h2><div class="seg" id="seg2">${[1, 2, 3].map(i => `<button type="button" aria-pressed="${i === S.shift}" data-s="${i}">Shift ${i}</button>`).join("")}</div>
  <div class="btnrow"><button class="btn ghost" type="button" id="cancelPick">Cancel</button><button class="btn" type="button" id="resend">Send shift</button></div>`;
};
BINDS.shiftpick = () => {
  $$("#seg2 button").forEach(b => b.onclick = () => { S.shift = +b.dataset.s; render(); });
  $("#cancelPick").onclick = () => { S.screen = "close"; S.step = 4; render(); };
  $("#resend").onclick = () => { S.screen = "close"; S.step = 4; render(); sendClose(false); };
};

SCREENS.done = () => {
  setBar("Shift sent", "Thanks!", false);
  const r = S.result, a = S.sentAs || {};
  if (!r) return `<div class="center"><div class="big-ok" style="background:var(--warn-soft);color:var(--warn)">↻</div>
    <h2>Saved on this device</h2><p class="hint">There's no internet right now. Shift ${a.shift} will send by itself when the connection is back. Don't close the shift again.</p></div>
    <button class="btn" id="home" type="button">Done</button>`;
  if (!r.ok) return `<div class="center"><div class="big-ok" style="background:var(--bad-soft);color:var(--bad)">!</div>
    <h2>The sheet didn't accept it</h2><p class="hint">${esc(r.error || "")}</p><p class="hint">It's saved on this device under "Unsent shifts." An owner can retry it from there.</p></div>
    <button class="btn" id="home" type="button">Done</button>`;
  const res = r.result || {};
  const off = res.limit !== undefined && Math.abs(res.dayTotal) > res.limit;
  return `<div class="center"><div class="big-ok" style="background:var(--good-soft);color:var(--good)">✓</div>
    <h2>Shift ${a.shift} sent${r.replaced ? " (correction)" : ""}</h2>
    <p class="hint">Your shift: <b>${signed(res.total || 0)}</b>. Day so far: <b>${signed(res.dayTotal || 0)}</b>${off ? ". That's over the limit, so the owners will see it." : "."}</p>
    <p class="hint">You've been signed out.</p></div>
    <button class="btn" id="home" type="button">Done</button>`;
};
BINDS.done = () => { $("#home").onclick = () => { signOut(); render(); }; };

// ---------- Safe drops (owners) ----------
let DROPS = null;
async function loadDrops() {
  DROPS = null;
  try { const r = await apiPost({ action: "drops", name: U.name, pin: U.pin }); DROPS = r.ok ? r.drops : { error: r.error }; }
  catch (e) { DROPS = { error: "Counting drops needs the internet. Try again when you're connected." }; }
  if (S.screen === "drops") render();
}
SCREENS.drops = () => {
  setBar("Safe drops", "Owners · " + (U ? U.name : ""), true);
  if (!DROPS) return `<h2>Count the safe drops</h2><p class="hint">Loading the last three weeks…</p>`;
  if (DROPS.error) return `<h2>Count the safe drops</h2><p class="hint bad">${esc(DROPS.error)}</p><div style="margin-top:auto"><button class="btn ghost" id="prev" type="button">Back</button></div>`;
  const byDay = {}; DROPS.forEach(x => (byDay[x.date] = byDay[x.date] || []).push(x));
  const days = Object.keys(byDay).sort().reverse();
  return `<h2>Count the safe drops</h2>
  <p class="hint">Count each shift's drop bag on its own and enter it on that shift's line. Saved as soon as you leave the box.</p>
  ${days.length ? days.map(day => {
    const list = byDay[day].sort((a, b) => a.shift - b.shift), counted = list.filter(x => x.counted !== null);
    const diff = r2(counted.reduce((a, x) => a + x.counted - x.pos, 0));
    const head = !counted.length ? "Not counted" : counted.length < list.length ? "Partly counted" : Math.abs(diff) < 0.005 ? "✓ Day matches" : "Day " + signed(diff);
    return `<div class="group"><h3><span>${niceDate(day)}</span><span>${head}</span></h3>
    <div class="colhead" style="grid-template-columns:minmax(0,1fr) 84px 100px"><span></span><span>POS</span><span>Counted</span></div>
    ${list.map(x => { const df = x.counted === null ? null : r2(x.counted - x.pos);
      return `<div class="row"><div class="lbl">Shift ${x.shift} · ${esc(x.cashier)}<small>${df === null ? "Not counted yet" : Math.abs(df) < 0.005 ? "✓ Matches" : `<span class="neg">${signed(df)}</span>`}</small></div>
      <div class="val num">${money(x.pos)}</div><input class="dc" data-id="${esc(x.id)}" inputmode="decimal" value="${x.counted ?? ""}" placeholder="Counted" aria-label="${niceDate(day)} shift ${x.shift} drops counted" style="text-align:right;min-height:42px;padding:8px 10px"></div>`; }).join("")}</div>`;
  }).join("") : `<p class="hint">No drops from the last three weeks yet.</p>`}
  <p class="hint">Any difference is added to that day's over/short.</p>
  <div style="margin-top:auto"><button class="btn ghost" id="prev" type="button">Back</button></div>`;
};
BINDS.drops = () => {
  $$("input.dc").forEach(i => i.onchange = async () => {
    const x = DROPS.find(d => d.id === i.dataset.id); if (!x) return;
    const val = i.value.trim() === "" ? "" : n(i.value);
    try {
      const r = await apiPost({ action: "countDrop", name: U.name, pin: U.pin, shiftId: x.id, counted: val });
      if (!r.ok) { toast(r.error || "Didn't save."); return; }
      x.counted = val === "" ? null : val; render(); toast("Saved.");
    } catch (e) { toast("No internet. That count didn't save."); }
  });
};

// ---------- Review & fix (owners) ----------
let HIST = null, EDIT = null;
const EDIT_FIELDS = [["register", "Register counted"], ["safe", "Safe counted"], ["expected", "Expected cash"], ["posScratch", "Scratcher sales (Online Lottery)"],
  ["posDraw", "Draw game sales (Lotto Sales)"], ["posPayout", "Lottery payouts"], ["drops", "Cash drops (total)"], ["loaded", "Tickets loaded"]];
const EDIT_EOD = [["termDraw", "Draw game gross sales"], ["cashes", "Draw total cashes"], ["validations", "Scratcher validations"]];
async function loadHist() {
  try { const r = await apiPost({ action: "history", name: U.name, pin: U.pin }); HIST = r.ok ? r.days : { error: r.error }; }
  catch (e) { HIST = { error: "Review & fix needs the internet. Try again when you're connected." }; }
  if (S.screen === "hist") render();
}
SCREENS.hist = () => {
  setBar("Review & fix", "Owners · " + (U ? U.name : ""), true);
  if (!HIST) return `<h2>Review & fix</h2><p class="hint">Loading the last two weeks…</p>`;
  if (HIST.error) return `<h2>Review & fix</h2><p class="hint bad">${esc(HIST.error)}</p><div style="margin-top:auto"><button class="btn ghost" id="prev" type="button">Back</button></div>`;
  return `<h2>Review & fix</h2><p class="hint">Tap a close to check or fix its numbers. The app redoes the math and the day total. Every change is noted on the shift in the sheet.</p>
  ${HIST.length ? HIST.map(d => `<div class="group"><h3><span>${niceDate(d.date)}</span><span>${d.total === undefined ? "" : "Day " + signed(d.total)}</span></h3>
    ${d.opens.sort((a, b) => a.shift - b.shift).map(o => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto"><div class="lbl">Opening · Shift ${o.shift} · ${esc(o.cashier)}<small>${esc(o.at)} · register ${money(o.register)} · safe ${money(o.safe)}</small></div>
      <button class="link rmopen" data-id="${esc(o.id)}" type="button">Remove</button></div>`).join("")}
    ${d.shifts.sort((a, b) => a.shift - b.shift).map(x => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto"><div class="lbl">Close · Shift ${x.shift} · ${esc(x.cashier)}${x.last ? " · last" : ""}<small>${esc(x.at)} · ${signed(x.total)}${x.note ? " · edited/noted" : ""}</small></div>
      <button class="chip edsh" data-id="${esc(x.id)}" type="button">Check / fix</button></div>`).join("")}</div>`).join("") : `<p class="hint">Nothing from the last two weeks yet.</p>`}
  <div style="margin-top:auto"><button class="btn ghost" id="prev" type="button">Back</button></div>`;
};
BINDS.hist = () => {
  $$(".rmopen").forEach(b => b.onclick = async () => {
    if (!b.dataset.confirm) { b.dataset.confirm = "1"; b.textContent = "Tap again to remove"; return; }
    try { const r = await apiPost({ action: "removeOpen", name: U.name, pin: U.pin, openId: b.dataset.id }); toast(r.ok ? "Opening removed." : r.error); }
    catch (e) { toast("No internet. Nothing was changed."); }
    HIST = null; render(); loadHist();
  });
  $$(".edsh").forEach(b => b.onclick = () => {
    for (const d of HIST) { const x = d.shifts.find(s => s.id === b.dataset.id); if (x) { EDIT = { ...x, date: d.date, f: { ...x.fields } }; break; } }
    S.screen = "edit"; render(); window.scrollTo(0, 0);
  });
};
function editCalc() {
  const f = EDIT.f, num = k => n(f[k]);
  const day = HIST.find(d => d.date === EDIT.date), others = day.shifts.filter(s => s.id !== EDIT.id);
  const sum = k => others.reduce((a, s) => a + n(s.fields[k]), 0);
  const lines = [["Scratchers (POS − scanned)", r2(num("posScratch") - EDIT.scanned), `POS ${money(num("posScratch"))} · scanned ${money(EDIT.scanned)}`],
    ["Cash (drawer + safe − expected)", r2(num("register") + num("safe") - num("expected")), `Counted ${money(num("register") + num("safe"))} · expected ${money(num("expected"))}`]];
  if (EDIT.last) {
    lines.push(["Draw games (day's POS − lottery report)", r2(num("posDraw") + sum("posDraw") - num("termDraw")), `POS ${money(num("posDraw") + sum("posDraw"))} · lottery ${money(num("termDraw"))}`]);
    lines.push(["Payouts (lottery report − day's POS)", r2(num("cashes") + num("validations") - num("posPayout") - sum("posPayout")), `Lottery ${money(num("cashes") + num("validations"))} · POS ${money(num("posPayout") + sum("posPayout"))}`]);
  }
  return { lines, total: r2(lines.reduce((a, l) => a + l[1], 0)) };
}
SCREENS.edit = () => {
  setBar(`Fix Shift ${EDIT.shift}`, `${niceDate(EDIT.date)} · ${EDIT.cashier}`, false);
  const c = editCalc(), photos = EDIT.photos.split("\n").filter(Boolean).map(p => { const i = p.indexOf(": "); return `<a href="${esc(p.slice(i + 2))}" target="_blank" rel="noopener">${esc(p.slice(0, i))} photo</a>`; }).join(" · ");
  const fld = ([k, l]) => `<div class="row two"><div class="lbl">${l}</div><input class="num ef" style="text-align:right;min-height:42px;padding:8px 10px" data-k="${k}" inputmode="decimal" value="${EDIT.f[k] === "" || EDIT.f[k] === undefined ? "" : EDIT.f[k]}" aria-label="${l}"></div>`;
  return `<h2>Check Shift ${EDIT.shift}</h2>
  ${photos ? `<p class="hint">Compare with the ${photos}.</p>` : ""}
  <div class="group"><h3><span>Numbers sent</span><span>edit if wrong</span></h3>${EDIT_FIELDS.map(fld).join("")}${EDIT.last ? EDIT_EOD.map(fld).join("") : ""}</div>
  <div class="sum" id="editSum">${editSum(c)}</div>
  ${EDIT.note ? `<p class="hint">Note: ${esc(EDIT.note)}</p>` : ""}
  <div class="btnrow"><button class="btn ghost" type="button" id="edBack">Back</button><button class="btn" type="button" id="edSave">Save changes</button></div>`;
};
function editSum(c) {
  return c.lines.map(([l, v, d]) => `<div><span>${l}<br><span class="hint">${d}</span></span><span class="num ${v < -0.004 ? "neg" : v > 0.004 ? "pos" : ""}">${signed(v)}</span></div>`).join("")
    + `<div style="font-weight:700"><span>Shift ${EDIT.shift} over / short</span><span class="num">${signed(c.total)}</span></div>`;
}
BINDS.edit = () => {
  $$("input.ef").forEach(i => i.oninput = () => { EDIT.f[i.dataset.k] = i.value === "" ? "" : n(i.value); $("#editSum").innerHTML = editSum(editCalc()); });
  $("#edBack").onclick = () => { S.screen = "hist"; render(); };
  $("#edSave").onclick = async () => {
    const btn = $("#edSave"); btn.disabled = true; btn.textContent = "Saving…";
    try {
      const r = await apiPost({ action: "editShift", name: U.name, pin: U.pin, shiftId: EDIT.id, fields: EDIT.f });
      if (!r.ok) { toast(r.error || "Didn't save."); btn.disabled = false; btn.textContent = "Save changes"; return; }
      toast(r.unchanged ? "Nothing changed." : `Saved. ${niceDate(EDIT.date)} is now ${signed(r.dayTotal)}.`, 5000);
      S.screen = "hist"; HIST = null; render(); loadHist();
    } catch (e) { toast("No internet. Nothing was saved."); btn.disabled = false; btn.textContent = "Save changes"; }
  };
};

// ---------- Unsent shifts ----------
SCREENS.outbox = () => {
  setBar("Unsent shifts", "Saved on this device", true);
  return `<h2>Unsent shifts</h2><p class="hint">These are saved on this device. Ones waiting for internet send by themselves.</p><div id="obList" class="stack"><p class="hint">Loading…</p></div>
  <div class="stack" style="margin-top:auto"><button class="btn" id="obRetry" type="button">Try sending now</button><button class="btn ghost" id="prev" type="button">Back</button></div>`;
};
BINDS.outbox = async () => {
  const items = await DB.all();
  $("#obList").innerHTML = items.length ? items.map(i => `<div class="card"><div class="li"><span><b>${esc(i.label)}</b><br><span class="hint ${i.state === "held" ? "bad" : ""}">${i.state === "held" ? esc(i.error) : "Waiting for internet"}</span></span>
    ${i.state === "held" ? `<span class="stack" style="gap:4px"><button class="chip ob-retry" data-id="${i.id}" type="button">Retry</button><button class="link ob-del" data-id="${i.id}" type="button">Delete</button></span>` : ""}</div></div>`).join("") : `<p class="hint">Nothing waiting. Everything has been sent.</p>`;
  $$(".ob-retry").forEach(b => b.onclick = async () => { const it = items.find(x => x.id === b.dataset.id); it.state = ""; await DB.put(it); await flush(); render(); });
  $$(".ob-del").forEach(b => {
    b.onclick = async () => {
      if (b.dataset.confirm) { await DB.del(b.dataset.id); await updateSync(); render(); }
      else { b.dataset.confirm = "1"; b.textContent = "Tap again to delete"; }
    };
  });
  $("#obRetry").onclick = async () => { for (const it of items) { if (it.state === "held") { it.state = ""; await DB.put(it); } } await flush(); render(); };
};

// ---------- Scanner test ----------
const TESTS = [];
SCREENS.test = () => {
  setBar("Scanner test", "Try it on real tickets", true);
  return `<h2>Scanner test</h2>
  <p class="hint">Take a photo of the long barcode on the back of a ticket. Fill most of the screen with it, keep it flat, and use good light.</p>
  <button class="btn" id="testBtn" type="button">Take a photo of a barcode</button>
  ${TESTS.length ? `<div class="group"><h3><span>Results</span><span>${TESTS.filter(t => t.parsed).length} of ${TESTS.length} read</span></h3>
  ${TESTS.map(t => `<div class="slot" style="grid-template-columns:56px minmax(0,1fr)"><img src="${t.img}" alt="" style="width:56px;height:56px;object-fit:cover;border-radius:8px">
   <div style="min-width:0">${t.parsed ? `<div class="main">Game ${t.parsed.game} · Pack ${t.parsed.pack} · Ticket ${pad3(t.parsed.ticket)}</div>
   <div class="meta" style="word-break:break-all">Raw: ${t.parsed.raw} · ${esc(t.res.format)} · ${esc(t.res.engine || "")} · ${t.ms} ms</div>`
    : `<div class="main neg">Couldn't read it</div><div class="meta" style="word-break:break-all">${t.res ? `Read "${esc(t.res.text)}" but it's too short` : esc(t.err)} · ${t.ms} ms</div>`}</div></div>`).join("")}</div>
  <p class="hint">Check each result against the number printed under the barcode, like 1530-107551-027.</p>` : ""}
  <div style="margin-top:auto"><button class="btn ghost" id="prev" type="button">Back</button></div>`;
};
BINDS.test = () => { $("#testBtn").onclick = () => pickBarcode(null); };

// ---------- Start ----------
(async function start() {
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
  render();
  await refresh();
  render();
  await flush();
  await updateSync();
})();
