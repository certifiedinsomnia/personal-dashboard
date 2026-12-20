import { firebaseConfig, ownerEmails, isPlaceholderConfig } from "./firebase-config.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? "—" : "$" + Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const safeUrl = (u) => { try { const x = new URL(String(u)); return x.protocol === "https:" && !x.username && !x.password ? x.href : ""; } catch { return ""; } };
const toDate = (v) => {
  if (!v) return null;
  if (typeof v.toDate === "function") return v.toDate();
  // Date-only strings (yyyy-mm-dd, how rented/due dates are stored) must
  // parse as local dates: new Date("2026-12-20") is UTC midnight, which
  // displays as the previous day in California.
  const m = typeof v === "string" && v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d;
};
const localDateStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fmtDate = (v) => { const d = toDate(v); return d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—"; };
const fmtTime = (v) => { const d = toDate(v); return d ? d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—"; };
const daysUntil = (v) => {
  const d = toDate(v); if (!d) return null;
  const a = new Date(); a.setHours(0, 0, 0, 0);
  const b = new Date(d); b.setHours(0, 0, 0, 0);
  return Math.round((b - a) / 86400000);
};
let toastTimer;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

const TITLES = {
  home: ["Overview", "What needs attention today"],
  loans: ["Rentals", "Who has your gear right now"],
  deals: ["Deals", "Fast-moving deals worth a look"],
  slow: ["Slow Deals", "Slow watches, only deep prices"],
  stock: ["Stocks", "Trend and market sentiment"],
  more: ["More", "Subscriptions, packages, Marketplace, and settings"],
};

const state = { items: [], loans: [], deals: [], slowDeals: [], stocks: [], packages: [], marketplace: [], stuck: null, subs: null, user: null, role: null, myRentals: [],
  feed: { deals: [], slowDeals: [], stocks: [] }, feedUpdatedAt: null, feedFromCache: false,
  firestoreFromCache: false, hasPendingWrites: false, lastSyncAt: null };
/* Public feed fallback: data/feed.json ships with the static site and is
   world-readable, so it may only ever carry public deal/stock listings,
   never lending, phone, or personal thresholds. Firestore stays the
   source of truth: the feed only fills a tab whose collection is empty. */
const dealsList = () => (state.deals.length ? state.deals : state.feed.deals);
const slowDealsList = () => (state.slowDeals.length ? state.slowDeals : state.feed.slowDeals);
/* Firestore snapshots do not carry P/E yet, so borrow it from the public
   feed by symbol rather than dropping the ratio when Firestore has data. */
const stocksList = () => {
  if (!state.stocks.length) return state.feed.stocks;
  const feedBySymbol = new Map(state.feed.stocks.map((s) => [String(s.symbol || "").toUpperCase(), s]));
  return state.stocks.map((s) => {
    const feed = feedBySymbol.get(String(s.symbol || "").toUpperCase());
    return feed && (s.peRatio === undefined || s.peRatio === null)
      ? { ...s, peRatio: feed.peRatio, peSource: feed.peSource, peAsOf: feed.peAsOf } : s;
  });
};
const feedText = (v, max) => String(v ?? "").slice(0, max);
const feedNum = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);
function sanitizeFeed(raw) {
  const deal = (d, i) => ({
    id: `feed-${i}`, title: feedText(d?.title, 200), price: feedNum(d?.price),
    originalPrice: feedNum(d?.originalPrice), discountPct: feedNum(d?.discountPct),
    source: feedText(d?.source, 80), status: feedText(d?.status, 40),
    url: safeUrl(d?.url), note: feedText(d?.note, 500),
    createdAt: feedText(d?.createdAt, 40), updatedAt: feedText(d?.updatedAt, 40),
    lastSeenAt: feedText(d?.lastSeenAt, 40), expiresAt: feedText(d?.expiresAt, 40),
  });
  const stock = (s, i) => ({
    id: `feed-stock-${i}`, symbol: feedText(s?.symbol, 12), name: feedText(s?.name, 80),
    price: feedNum(s?.price), changePct: feedNum(s?.changePct),
    trend: feedText(s?.trend, 10), sentiment: feedText(s?.sentiment, 20),
    series: (Array.isArray(s?.series) ? s.series : []).slice(0, 60).map(Number).filter(Number.isFinite),
    peRatio: feedNum(s?.peRatio), peSource: feedText(s?.peSource, 80), peAsOf: feedText(s?.peAsOf, 40),
    source: feedText(s?.source, 80), note: feedText(s?.note, 500),
    createdAt: feedText(s?.createdAt, 40), updatedAt: feedText(s?.updatedAt, 40),
  });
  const list = (v, fn) => (Array.isArray(v) ? v.slice(0, 100).map(fn).filter((x) => x.title || x.symbol) : []);
  return { deals: list(raw?.deals, deal), slowDeals: list(raw?.slowDeals, deal), stocks: list(raw?.stockSnapshots, stock) };
}
/* The public feed is also kept on this device (localStorage + the service
   worker cache), so Deals / Slow Deals / Stocks still show the most recent
   copy when the connection drops instead of going blank. Only the sanitized
   public listings are stored here, never rentals or phone numbers. */
const FEED_CACHE_KEY = "pd_public_feed_v1";
function applyFeed(raw, fromCache) {
  state.feed = sanitizeFeed(raw);
  state.feedUpdatedAt = typeof raw?.updatedAt === "string" ? raw.updatedAt : null;
  state.feedFromCache = Boolean(fromCache);
}
function loadCachedFeed() {
  try {
    const raw = JSON.parse(localStorage.getItem(FEED_CACHE_KEY) || "null");
    if (raw) applyFeed(raw, true);
  } catch { /* corrupt cache: the network copy will replace it */ }
}
let feedLoaded = false;
async function loadFeed() {
  if (feedLoaded) return;
  feedLoaded = true;
  loadCachedFeed(); // instant paint from this device, online or not
  try {
    const res = await fetch("data/feed.json", { cache: "no-store" });
    if (!res.ok) throw new Error("feed unavailable");
    const raw = await res.json();
    applyFeed(raw, false);
    try { localStorage.setItem(FEED_CACHE_KEY, JSON.stringify(raw)); } catch { /* storage full: SW cache still has it */ }
  } catch { /* offline: keep the saved copy loaded above */ }
  if (state.role === "owner" && unlocked) renderAll();
  updateConnectionBar();
}
/* ---------- Offline status ---------- */
function isOffline() { return !navigator.onLine || state.firestoreFromCache; }
function updateConnectionBar() {
  const bar = $("#offlineBar");
  if (!bar) return;
  const parts = [];
  if (isOffline()) parts.push("Offline · Showing saved data on this device");
  if (state.hasPendingWrites) parts.push("Changes will sync when you reconnect");
  if (isOffline() && dataUpdatedAt()) parts.push(`Deals & stocks last updated ${fmtTime(dataUpdatedAt())}`);
  bar.textContent = parts.join(" · ");
  bar.hidden = parts.length === 0;
}
window.addEventListener("online", () => { feedLoaded = false; if (state.role === "owner") loadFeed(); updateConnectionBar(); });
window.addEventListener("offline", updateConnectionBar);
/* Firestore is synced daily by the backend and wins over the static feed,
   so the timestamp must come from whichever copy is actually on screen. */
function dataUpdatedAt() {
  const synced = [...state.deals, ...state.slowDeals, ...state.stocks]
    .map((x) => x.syncedAt || x.feedUpdatedAt).filter(Boolean).sort();
  return synced.length ? synced[synced.length - 1] : state.feedUpdatedAt;
}
const feedUpdatedNote = () => dataUpdatedAt()
  ? `<p class="note mt6-10">${isOffline() ? "Offline copy · " : ""}Last updated ${esc(fmtTime(dataUpdatedAt()))}</p>` : "";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cleanEmail = (v) => String(v || "").trim().toLowerCase();
let db = null, fs = null; // firestore module

/* ---------- Gate screens ---------- */
const brandHead = (title = "Personal Dashboard") => `<div class="brand-head"><h1>${esc(title)}</h1></div>`;
function showGate(html) { $("#gate").innerHTML = `<div class="gate-card">${html}</div>`; $("#gate").hidden = false; $("#app").hidden = true; }
function showSetup() {
  showGate(`
    ${brandHead()}
    <div class="gate-body">
    <p class="muted">The app is ready. It just needs your Firebase connection.</p>
    <div class="stack">
      <p>1. Create a Firebase project with your personal Gmail.</p>
      <p>2. Add a Web app, copy <code>firebaseConfig</code>.</p>
      <p>3. Paste it into <code>js/firebase-config.js</code> and add your email to <code>ownerEmails</code>.</p>
      <p>4. Enable Google sign-in and Firestore, then paste the rules from <code>firestore.rules</code>.</p>
      <p class="note">Step-by-step details are in README.md. Until the config is filled in, the app stays on this screen and shows no data.</p>
    </div>
    </div>`);
}
function showSignIn(handlers, error = "", busy = false, notice = "", emailOverride = "") {
  const onGoogle = typeof handlers === "function" ? handlers : handlers?.google;
  const onEmailLink = typeof handlers === "function" ? null : handlers?.emailLink;
  const onPasteLink = typeof handlers === "function" ? null : handlers?.pasteLink;
  const savedEmail = cleanEmail(emailOverride || localStorage.getItem("pd_email_for_signin") || "");
  showGate(`
    ${brandHead()}
    <div class="gate-body">
    <p class="muted">Owner sign-in opens the full dashboard. Renters sign in with the email on their rental to see only their own rentals.</p>
    <div class="stack">
      <button id="signInBtn" class="btn btn-primary btn-block" type="button" ${busy ? "disabled" : ""}>${busy ? "Signing in..." : "Sign in with Google"}</button>
      ${onEmailLink ? `<form id="emailLinkForm" class="form-grid">
        <label>Email for sign-in link<input id="emailLinkInput" type="email" inputmode="email" autocomplete="email" maxlength="160" value="${esc(savedEmail)}" placeholder="you@example.com" required></label>
        <button class="btn btn-block" type="submit" ${busy ? "disabled" : ""}>Send sign-in link</button>
        <p class="note">No password. We email you a one-time sign-in link.</p>
      </form>` : ""}
      ${onPasteLink ? `<form id="pasteLinkForm" class="form-grid">
        <label>Paste sign-in link<input id="pasteLinkInput" type="text" inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="4096" placeholder="Paste the full link from your email" required></label>
        <button class="btn btn-block" type="submit" ${busy ? "disabled" : ""}>Complete sign-in</button>
        <p class="note">In the Home Screen app, request a sign-in link, copy it from your email, paste it here.</p>
      </form>` : ""}
      ${notice ? `<p class="note">${esc(notice)}</p>` : ""}
      ${error ? `<p class="note down">${esc(error)}</p>` : ""}
    </div>
    </div>`);
  $("#signInBtn").addEventListener("click", onGoogle);
  $("#emailLinkForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    onEmailLink(cleanEmail($("#emailLinkInput").value));
  });
  $("#pasteLinkForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    // The pasted link is passed straight to the auth handler. It is never
    // rendered back into the page, logged, or stored.
    onPasteLink(cleanEmail($("#emailLinkInput")?.value || ""), $("#pasteLinkInput").value);
  });
}
const authErrorText = (err) => {
  const code = String(err?.code || "auth/unknown");
  const msg = String(err?.message || "Sign-in failed.").replace(/^Firebase:\s*/, "").slice(0, 240);
  return `Sign-in failed (${code}). ${msg}`;
};
const PASTED_LINK_ERROR = "That does not look like a Personal Dashboard sign-in link. Copy the full link from the email and paste it again.";
function parsePastedSignInLink(raw) {
  const text = String(raw || "").trim();
  const match = text.match(/https:\/\/[^\s<>"']+/i);
  if (!match) return null;
  let url;
  try { url = new URL(match[0].replace(/[.,;:!?)\]}]+$/, "")); } catch { return null; }
  const authDomain = String(firebaseConfig.authDomain || "").toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.username || url.password ||
    (url.port && url.port !== "443") ||
    url.hostname.toLowerCase() !== authDomain ||
    url.pathname !== "/__/auth/action" ||
    url.searchParams.get("mode") !== "signIn" ||
    !url.searchParams.get("oobCode")
  ) return null;
  const apiKey = url.searchParams.get("apiKey");
  if (apiKey && apiKey !== firebaseConfig.apiKey) return null;
  const continueUrl = url.searchParams.get("continueUrl");
  if (continueUrl) {
    let target;
    try { target = new URL(continueUrl); } catch { return null; }
    if (
      target.protocol !== "https:" ||
      target.hostname !== "certifiedinsomnia.github.io" ||
      target.pathname !== "/personal-dashboard/"
    ) return null;
  }
  return url;
}
const pastedLinkErrorText = (err) => {
  const code = String(err?.code || "");
  if (/invalid-action-code|expired-action-code/.test(code)) {
    return "This sign-in link has expired or was already used. Request a new sign-in link, then copy the newest link from your email and paste it here. Do not tap the link first.";
  }
  if (/invalid-email|missing-email/.test(code)) {
    return "Enter the same email the sign-in link was sent to, then paste the link again.";
  }
  if (/operation-not-allowed/.test(code)) {
    return "Email link sign-in is not enabled yet in Firebase Authentication.";
  }
  if (/network-request-failed|too-many-requests/.test(code)) {
    return `Sign-in could not reach Firebase (${code}). Check your connection, wait a moment, and try the same link again.`;
  }
  return authErrorText(err);
};
const isMobileDevice = () =>
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent)) ||
  window.matchMedia?.("(display-mode: standalone)").matches;
function showDenied(email, onSignOut) {
  showGate(`
    ${brandHead()}
    <div class="gate-body">
    <h2>Access denied</h2>
    <p class="muted">The account ${esc(email)} is not verified, so it cannot open the dashboard or a renter portal yet.</p>
    <div class="stack"><button id="deniedOut" class="btn btn-block" type="button">Sign out</button></div>
    </div>`);
  $("#deniedOut").addEventListener("click", onSignOut);
}


/* ---------- App Lock: Face ID (WebAuthn) / PIN, device-local only ----------
   Biometrics never leave the device: only the public credential ID is stored.
   The PIN is stored only as a salted PBKDF2-SHA256 hash. This is a device
   lock on top of Google sign-in; Firestore rules remain the real boundary. */
const LOCK_KEY = "pd_app_lock_v1";
const LOCK_DISMISS_KEY = "pd_app_lock_dismissed";
const PIN_ITERATIONS = 310000;
let unlocked = false;
let hiddenAt = 0;
let enterAppFn = null;
let stopDataFn = null;

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
const b64url = (buf) => b64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (str) => unb64(str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - str.length % 4) % 4));

function loadLock() {
  try { const v = JSON.parse(localStorage.getItem(LOCK_KEY) || "null"); return v && v.v === 1 ? v : null; }
  catch { return null; }
}
function saveLock(cfg) {
  if (cfg) localStorage.setItem(LOCK_KEY, JSON.stringify(cfg));
  else localStorage.removeItem(LOCK_KEY);
}
const lockEnabled = () => { const c = loadLock(); return !!(c && (c.pin || c.webauthn)); };

async function pinHash(pin, saltBytes, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations }, key, 256);
  return new Uint8Array(bits);
}
async function makePinRecord(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: b64(salt), hash: b64(await pinHash(pin, salt, PIN_ITERATIONS)), iter: PIN_ITERATIONS };
}
async function verifyPin(pin) {
  const cfg = loadLock();
  if (!cfg?.pin) return false;
  const got = await pinHash(pin, unb64(cfg.pin.salt), cfg.pin.iter || PIN_ITERATIONS);
  const want = unb64(cfg.pin.hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}
const WEAK_PINS = new Set(["000000","111111","123456","654321","121212","112233","123123","666666","888888","999999","012345","123321"]);
function pinProblem(pin) {
  if (!/^\d{6}$/.test(pin)) return "PIN must be exactly 6 digits.";
  if (WEAK_PINS.has(pin) || /^(\d)\1{5}$/.test(pin)) return "That PIN is too easy to guess. Pick another one.";
  return "";
}

const webauthnAvailable = () => !!(window.PublicKeyCredential && navigator.credentials?.create && navigator.credentials?.get);
async function registerFaceId() {
  if (!webauthnAvailable()) throw new Error("unsupported");
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rp: { name: "Personal Dashboard" },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "owner", displayName: "Owner" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
    attestation: "none",
    timeout: 60000,
  }});
  if (!cred?.rawId) throw new Error("no-credential");
  return b64url(cred.rawId);
}
async function verifyFaceId() {
  const cfg = loadLock();
  if (!cfg?.webauthn?.credId || !webauthnAvailable()) return false;
  const assertion = await navigator.credentials.get({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    allowCredentials: [{ type: "public-key", id: unb64url(cfg.webauthn.credId) }],
    userVerification: "required",
    timeout: 60000,
  }});
  return !!assertion;
}

function clearSensitiveDom() {
  for (const k of ["items","loans","deals","slowDeals","stocks","packages","marketplace","myRentals"]) state[k] = [];
  state.feed = { deals: [], slowDeals: [], stocks: [] }; feedLoaded = false; state.stuck = null;
  $$(".tab-page").forEach((el) => { el.innerHTML = ""; });
  const dlg = $("#sheet"); if (dlg.open) dlg.close();
}
function relock() {
  if (!lockEnabled() || !state.user) return;
  unlocked = false;
  if (stopDataFn) stopDataFn();
  clearSensitiveDom();
  showLockScreen();
}
function showLockScreen(error = "") {
  const cfg = loadLock() || {};
  const waitMs = Math.max(0, (cfg.lockUntil || 0) - Date.now());
  showGate(`
    ${brandHead()}
    <div class="gate-body">
    <h2>Locked</h2>
    <p class="muted">Unlock to view your dashboard.</p>
    <div class="stack">
      ${cfg.webauthn ? `<button id="lockFaceBtn" class="btn btn-primary btn-block" type="button">Unlock with Face ID</button>` : ""}
      ${cfg.pin ? `<form id="lockPinForm" class="form-grid">
        <label>6-digit PIN<input id="lockPinInput" class="pin-input" type="password" inputmode="numeric" autocomplete="off"
          pattern="[0-9]{6}" maxlength="6" ${waitMs ? "disabled" : ""}></label>
        <button class="btn ${cfg.webauthn ? "" : "btn-primary"} btn-block" type="submit" ${waitMs ? "disabled" : ""}>Unlock with PIN</button>
      </form>` : ""}
      ${waitMs ? `<p class="note down">Too many wrong tries. Try again in ${Math.ceil(waitMs / 1000)}s, or use Face ID.</p>` : ""}
      ${error ? `<p class="note down">${esc(error)}</p>` : ""}
      <button id="lockEscapeBtn" class="btn btn-ghost btn-block" type="button">Sign out and use Google sign-in</button>
      <p class="note">Signing out removes the app lock on this device. Your data stays in your account.</p>
    </div>
    </div>`);
  const unlock = () => {
    const c = loadLock(); if (c) { c.fails = 0; c.lockUntil = 0; saveLock(c); }
    unlocked = true;
    if (enterAppFn) enterAppFn();
  };
  $("#lockFaceBtn")?.addEventListener("click", async () => {
    try { if (await verifyFaceId()) unlock(); else showLockScreen("Face ID did not verify. Try again or use your PIN."); }
    catch { showLockScreen("Face ID was cancelled or unavailable. Use your PIN, or sign out and use Google sign-in."); }
  });
  $("#lockPinForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pin = $("#lockPinInput").value.trim();
    const c = loadLock() || {};
    if ((c.lockUntil || 0) > Date.now()) { showLockScreen(); return; }
    if (await verifyPin(pin)) { unlock(); return; }
    c.fails = (c.fails || 0) + 1;
    if (c.fails >= 5) c.lockUntil = Date.now() + Math.min(30 * 2 ** (c.fails - 5), 900) * 1000;
    saveLock(c);
    const delay = Math.min(1000 * 2 ** Math.min(c.fails, 4), 16000);
    showLockScreen(`Wrong PIN.${c.fails >= 5 ? "" : ` ${5 - c.fails} tries before a temporary lock.`}`);
    const input = $("#lockPinInput"), form = $("#lockPinForm");
    if (input && form) {
      input.disabled = true;
      form.querySelector("button[type=submit]").disabled = true;
      setTimeout(() => { if (!unlocked) showLockScreen(); }, delay);
    }
  });
  $("#lockEscapeBtn").addEventListener("click", async () => {
    saveLock(null); unlocked = false;
    if (window.__pdSignOut) await window.__pdSignOut();
  });
  if (cfg.webauthn && !error) {
    verifyFaceId().then((ok) => { if (ok && !unlocked) unlock(); }).catch(() => {});
  }
}
function checkRelock() {
  if (unlocked && lockEnabled() && hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000) relock();
  hiddenAt = 0;
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  checkRelock();
});
window.addEventListener("pagehide", () => { hiddenAt = Date.now(); });
// iOS Home Screen apps do not always fire visibilitychange on resume.
window.addEventListener("pageshow", checkRelock);
window.addEventListener("focus", checkRelock);

function appLockCard() {
  const cfg = loadLock();
  const on = lockEnabled();
  const dismissed = localStorage.getItem(LOCK_DISMISS_KEY) === "1";
  if (!on && dismissed) return `
    <div class="section-head"><h2>App Lock</h2></div>
    <article class="card"><p class="note">App Lock is off. Google sign-in stays on this device.</p>
      <div class="row-actions"><button class="btn" type="button" data-lock="show">Set up App Lock</button></div></article>`;
  const methods = [cfg?.webauthn ? "Face ID" : "", cfg?.pin ? "PIN" : ""].filter(Boolean).join(" + ");
  return `
    <div class="section-head"><h2>App Lock</h2>${on ? `<span class="badge brand">On · ${esc(methods)}</span>` : ""}</div>
    <article class="card">
      <p>${on ? "Opening the app asks for Face ID or your PIN first."
               : "Add Face ID or a PIN so opening the app asks you first, without signing in to Google again."}</p>
      <p class="note group mt6">The lock lives only on this device. Biometrics never leave your phone, and the PIN is stored only as a salted hash.</p>
      <div class="row-actions">
        ${webauthnAvailable() ? `<button class="btn ${cfg?.webauthn ? "" : "btn-primary"}" type="button" data-lock="faceid">${cfg?.webauthn ? "Re-register Face ID" : "Enable Face ID"}</button>` : ""}
        <button class="btn ${!cfg?.pin && !webauthnAvailable() ? "btn-primary" : ""}" type="button" data-lock="pin">${cfg?.pin ? "Change PIN" : "Set PIN"}</button>
        ${on ? `<button class="btn" type="button" data-lock="now">Lock now</button>
                <button class="btn btn-danger" type="button" data-lock="off">Turn off</button>`
             : `<button class="btn btn-ghost" type="button" data-lock="dismiss">Not now</button>`}
      </div>
    </article>`;
}
function pinSheet({ title, current = false, onDone }) {
  const dlg = openSheet(title, `
    <form id="pinSheetForm" class="form-grid">
      ${current ? `<label>Current PIN<input name="currentPin" class="pin-input" type="password" inputmode="numeric" autocomplete="off" pattern="[0-9]{6}" maxlength="6" required></label>` : ""}
      ${onDone ? `<label>New 6-digit PIN<input name="newPin" class="pin-input" type="password" inputmode="numeric" autocomplete="new-password" pattern="[0-9]{6}" maxlength="6" required></label>
      <label>Confirm new PIN<input name="confirmPin" class="pin-input" type="password" inputmode="numeric" autocomplete="new-password" pattern="[0-9]{6}" maxlength="6" required></label>` : ""}
      <p class="note down" id="pinSheetError" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">${onDone ? "Save PIN" : "Confirm"}</button>
    </form>`);
  $("#pinSheetForm", dlg).addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const err = (m) => { const el = $("#pinSheetError", dlg); el.textContent = m; el.hidden = false; };
    if (current && !(await verifyPin(String(fd.get("currentPin") || "")))) { err("Current PIN is wrong."); return; }
    if (onDone) {
      const pin = String(fd.get("newPin") || "");
      const problem = pinProblem(pin);
      if (problem) { err(problem); return; }
      if (pin !== String(fd.get("confirmPin") || "")) { err("PINs do not match."); return; }
      await onDone(pin);
    }
    dlg.close(); renderAll();
  });
}
async function confirmUnlock(actionLabel) {
  const cfg = loadLock() || {};
  if (cfg.webauthn) {
    try { if (await verifyFaceId()) return true; } catch { /* fall through to PIN */ }
  }
  if (cfg.pin) {
    return new Promise((resolve) => {
      const dlg = openSheet(actionLabel, `
        <form id="confirmPinForm" class="form-grid">
          <label>Enter your PIN to continue<input name="pin" class="pin-input" type="password" inputmode="numeric" autocomplete="off" pattern="[0-9]{6}" maxlength="6" required></label>
          <p class="note down" id="confirmPinError" hidden>Wrong PIN.</p>
          <button class="btn btn-primary btn-block" type="submit">Confirm</button>
        </form>`);
      dlg.addEventListener("close", () => resolve(false), { once: true });
      $("#confirmPinForm", dlg).addEventListener("submit", async (e) => {
        e.preventDefault();
        if (await verifyPin(String(new FormData(e.target).get("pin") || ""))) { dlg.close(); resolve(true); }
        else $("#confirmPinError", dlg).hidden = false;
      });
    });
  }
  return false;
}
async function handleLockAction(action) {
  if (action === "dismiss") { localStorage.setItem(LOCK_DISMISS_KEY, "1"); renderAll(); return; }
  if (action === "show") { localStorage.removeItem(LOCK_DISMISS_KEY); renderAll(); return; }
  if (action === "now") { relock(); return; }
  if (action === "faceid") {
    if (loadLock()?.webauthn && !(await confirmUnlock("Confirm to re-register Face ID"))) return;
    try {
      const credId = await registerFaceId();
      const cfg = loadLock() || { v: 1, fails: 0, lockUntil: 0 };
      cfg.webauthn = { credId }; saveLock(cfg);
      localStorage.removeItem(LOCK_DISMISS_KEY);
      toast("Face ID lock is on"); renderAll();
    } catch { toast("Face ID setup was cancelled or is not available on this device."); }
    return;
  }
  if (action === "pin") {
    const hasPin = !!loadLock()?.pin;
    pinSheet({ title: hasPin ? "Change PIN" : "Set PIN", current: hasPin, onDone: async (pin) => {
      const cfg = loadLock() || { v: 1, fails: 0, lockUntil: 0 };
      cfg.pin = await makePinRecord(pin); cfg.fails = 0; cfg.lockUntil = 0; saveLock(cfg);
      localStorage.removeItem(LOCK_DISMISS_KEY);
      toast("PIN lock is on");
    }});
    return;
  }
  if (action === "off") {
    if (!(await confirmUnlock("Confirm to turn off App Lock"))) { toast("App Lock is still on."); return; }
    saveLock(null); toast("App Lock is off"); renderAll();
  }
}

/* ---------- Rendering helpers ---------- */
function emptyBox(text) { return `<div class="empty"><p>${esc(text)}</p></div>`; }
function loanStatus(loan) {
  if (loan.returnedAt || loan.status === "returned") return { key: "returned", label: "Returned", cls: "" };
  const d = daysUntil(loan.dueDate);
  if (d !== null && d < 0) return { key: "overdue", label: `Overdue ${Math.abs(d)}d`, cls: "down" };
  if (d === 0) return { key: "due", label: "Due today", cls: "warn" };
  if (d !== null) return { key: "active", label: `Due in ${d}d`, cls: d <= 2 ? "warn" : "brand" };
  return { key: "active", label: "Rented out", cls: "brand" };
}
function itemName(id) { return state.items.find((i) => i.id === id)?.name || "Item"; }
function activeLoanFor(itemId) { return state.loans.find((l) => l.itemId === itemId && !l.returnedAt && l.status !== "returned"); }

/* Anchor ids let an Overview row jump to the exact card in its own tab
   instead of dropping Duy at the top of a long tab. Each card renders in
   exactly one tab now, so the ids stay unique in the document. */
const loanAnchor = (loan) => `loan-${loan.id}`;
const stockAnchor = (s) => `stock-${String(s.id || s.symbol || "").replace(/[^A-Za-z0-9_-]/g, "-")}`;
function loanCard(loan) {
  const st = loanStatus(loan);
  const phone = String(loan.phone || "").replace(/[^\d+]/g, "");
  return `<article class="card" id="${esc(loanAnchor(loan))}">
    <div class="row"><h3>${esc(loan.itemName || itemName(loan.itemId))}</h3><span class="badge ${st.cls}">${esc(st.label)}</span></div>
    <div class="group mt6">
      <p>${esc(loan.borrowerName || "No name saved")}${loan.phone ? ` · <span class="num">${esc(loan.phone)}</span>` : ""}</p>
      ${loan.renterEmail ? `<p class="note">Renter portal: ${esc(loan.renterEmail)}</p>` : ""}
      <p class="note">Rented out ${fmtDate(loan.borrowedDate)} · Due ${fmtDate(loan.dueDate)}${loan.returnedAt ? ` · Returned ${fmtDate(loan.returnedAt)}` : ""}</p>
      ${(loan.deposit || loan.rentalFee) ? `<p class="note">Deposit ${money(loan.deposit)} · Rental fee ${money(loan.rentalFee)}</p>` : ""}
      ${loan.note ? `<p class="note">${esc(loan.note)}</p>` : ""}
    </div>
    <div class="row-actions">
      ${phone ? `<a class="btn" href="tel:${esc(phone)}">Call</a>` : ""}
      ${st.key !== "returned" ? `<button class="btn btn-primary" type="button" data-action="return-loan" data-id="${esc(loan.id)}">Mark returned</button>` : ""}
      <button class="btn" type="button" data-action="edit-loan" data-id="${esc(loan.id)}">Edit</button>
      <button class="btn btn-danger" type="button" data-action="delete-loan" data-id="${esc(loan.id)}">Delete</button>
    </div>
  </article>`;
}

function renterCard(loan) {
  const st = loanStatus(loan);
  return `<article class="card">
    <div class="row"><h3>${esc(loan.itemName || "Rental item")}</h3><span class="badge ${st.cls}">${esc(st.label)}</span></div>
    <div class="group mt6">
      <p class="note">Rented ${fmtDate(loan.borrowedDate)} · Due ${fmtDate(loan.dueDate)}${loan.returnedAt ? ` · Returned ${fmtDate(loan.returnedAt)}` : ""}</p>
      ${(loan.deposit || loan.rentalFee) ? `<p class="note">Deposit ${money(loan.deposit)} · Rental fee ${money(loan.rentalFee)}</p>` : ""}
    </div>
  </article>`;
}
function renderRenterPortal() {
  const active = state.myRentals.filter((l) => !l.returnedAt && l.status !== "returned");
  const history = state.myRentals.filter((l) => l.returnedAt || l.status === "returned");
  return `
    <div class="card"><p class="note">Signed in as</p><p>${esc(state.user?.email || "")}</p>
      <p class="note">You only see rentals linked to this email.</p></div>
    <div class="section-head"><h2>Currently rented</h2></div>
    ${active.length ? active.map(renterCard).join("") : emptyBox("Nothing is currently rented under this email.")}
    <div class="section-head"><h2>History</h2></div>
    ${history.length ? history.map(renterCard).join("") : emptyBox("No returned rentals yet.")}`;
}

/* ---------- Deal savings, sorting, expiry ----------
   Deals stay on the dashboard until something says they expired: the sync
   merges instead of replacing, so a deal missing from one day's scan is
   still here. The card therefore says when the price was last seen, and
   anything carrying an expired status or a past expiry date never
   renders, even from the static fallback feed. */
const dealNum = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const EXPIRED_STATUS = /\b(expired|deal (has )?ended|ended|sold out|out of stock|no longer available|unavailable)\b/i;
/* A date-only expiry ("valid through December 27") means the deal is good
   through the end of that day in California, since the seller almost
   never states a timezone. A stated time is honoured as stated, with
   California assumed when it carries no offset. */
function laInstant(y, mo, d, h = 0, mi = 0, se = 0) {
  let guess = Date.UTC(y, mo - 1, d, h, mi, se);
  for (let i = 0; i < 2; i++) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles", hour12: false, year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(guess)).map((p) => [p.type, Number(p.value)]));
    const seen = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second);
    guess += Date.UTC(y, mo - 1, d, h, mi, se) - seen;
  }
  return guess;
}
function expiryTime(v) {
  const s = String(v || "").trim(); if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return laInstant(+m[1], +m[2], +m[3], 23, 59, 59);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) return laInstant(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0));
  const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d.getTime();
}
function dealExpired(d, now = Date.now()) {
  if (EXPIRED_STATUS.test(String(d?.status || ""))) return true;
  const end = expiryTime(d?.expiresAt);
  return end !== null && end < now;
}
const expiryLabel = (d) => !d.expiresAt ? ""
  : `Expires ${/^\d{4}-\d{2}-\d{2}$/.test(d.expiresAt) ? fmtDate(d.expiresAt) : fmtTime(new Date(expiryTime(d.expiresAt)))}`;
const liveDeals = (list) => (Array.isArray(list) ? list.filter((d) => !dealExpired(d)) : []);
/* Saving % trusts discountPct first, then the two prices. Saving $ is
   original minus sale, derived from the percent only when the original
   price is missing. Zero, negative and self-contradicting values count
   as no saving at all, which sends the deal to the end of a sorted tab
   instead of letting junk data win the top spot. */
function dealSavings(d) {
  const price = dealNum(d?.price), orig = dealNum(d?.originalPrice), rawPct = dealNum(d?.discountPct);
  if (price === null || price <= 0) return { pct: null, dollars: null };
  const pctValid = rawPct !== null && rawPct > 0 && rawPct < 100 ? rawPct : null;
  const pct = pctValid ?? (orig !== null && orig > price ? (1 - price / orig) * 100 : null);
  const dollars = orig !== null && orig > price ? orig - price
    : orig === null && pctValid !== null ? price * pctValid / (100 - pctValid) : null;
  return { pct, dollars };
}
/* Sorting never touches the arrays in state: Overview keeps its own
   latest-first order no matter how a tab is sorted. Deals without a
   computable saving keep their relative order at the end, and ties keep
   theirs too, because the original index breaks every tie. */
function sortedDeals(list, mode) {
  const items = [...list];
  if (mode !== "pct" && mode !== "dollars") return items;
  return items
    .map((d, i) => ({ d, i, v: dealSavings(d)[mode] }))
    .sort((a, b) => (a.v === null && b.v === null ? a.i - b.i
      : a.v === null ? 1 : b.v === null ? -1 : b.v - a.v || a.i - b.i))
    .map((x) => x.d);
}
/* Each tab remembers its own sort on this device. It's a UI preference,
   not personal data, so localStorage is the right home for it. */
const SORT_KEYS = { deals: "pd_sort_deals", slow: "pd_sort_slow" };
const dealSort = (tab) => {
  try { const v = localStorage.getItem(SORT_KEYS[tab]); return v === "pct" || v === "dollars" ? v : ""; }
  catch { return ""; }
};
function setDealSort(tab, mode) {
  try {
    if (dealSort(tab) === mode) localStorage.removeItem(SORT_KEYS[tab]);
    else localStorage.setItem(SORT_KEYS[tab], mode);
  } catch { /* private mode: the sort simply won't stick */ }
}
function sortRow(tab) {
  const active = dealSort(tab);
  const btn = (mode, label) => `<button class="btn sort-btn${active === mode ? " btn-primary" : ""}" type="button"
      data-sort-tab="${tab}" data-sort-mode="${mode}" aria-pressed="${active === mode}">${label}</button>`;
  return `<div class="sort-row" role="group" aria-label="Sort deals">
    ${btn("pct", "Biggest Saving by %")}${btn("dollars", "Biggest Saving by $")}
  </div>${active ? `<p class="note mt6-10">Sorted by biggest saving ${active === "pct" ? "percent" : "in dollars"} first. Tap the button again for the usual order.</p>` : ""}`;
}
function dealCard(d) {
  const orig = dealNum(d.originalPrice);
  const { pct, dollars } = dealSavings(d);
  const url = safeUrl(d.url);
  const seen = d.lastSeenAt || d.updatedAt || d.createdAt;
  return `<article class="card">
    <div class="row"><h3>${esc(d.title || "Deal")}</h3>${pct ? `<span class="badge up">-${esc(Math.round(pct))}%</span>` : ""}</div>
    <div class="group mt6">
      <p><span class="price num">${money(d.price)}</span>${orig ? ` <span class="was num">${money(orig)}</span>` : ""}${dollars ? ` <span class="saving num">Save ${money(Math.round(dollars * 100) / 100)}</span>` : ""}</p>
      <p class="note">${esc(d.source || "")}${d.status ? ` · ${esc(d.status)}` : ""}</p>
      <p class="note">Price last seen ${fmtTime(seen)}${d.expiresAt ? ` · ${esc(expiryLabel(d))}` : ""}</p>
      ${d.note ? `<p class="note">${esc(d.note)}</p>` : ""}
    </div>
    ${url ? `<div class="row-actions"><a class="btn btn-primary" href="${esc(url)}" target="_blank" rel="noopener noreferrer">View deal</a></div>` : ""}
  </article>`;
}

function sparkline(series) {
  const nums = (Array.isArray(series) ? series : []).map(Number).filter((n) => Number.isFinite(n));
  if (nums.length < 2) return "";
  const min = Math.min(...nums), max = Math.max(...nums), span = max - min || 1;
  const pts = nums.map((n, i) => `${(i / (nums.length - 1)) * 100},${40 - ((n - min) / span) * 36}`).join(" ");
  const up = nums[nums.length - 1] >= nums[0];
  return `<svg class="spark" viewBox="0 0 100 44" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${up ? "#12733a" : "#cd0505"}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
/* Weekly / monthly change comes from the close series the feed already
   carries (last point is the current price): 5 sessions back is the week,
   21 back is roughly a trading month. No new field, no new source. */
function seriesChange(series, back) {
  const nums = (Array.isArray(series) ? series : []).map(Number).filter(Number.isFinite);
  if (nums.length <= back) return null;
  const then = nums[nums.length - 1 - back], now = nums[nums.length - 1];
  if (!then) return null;
  return (now / then - 1) * 100;
}
const pctSpan = (v) => `<span class="${v >= 0 ? "up" : "down"} num">${v >= 0 ? "+" : ""}${v.toFixed(2)}%</span>`;
function stockCard(s) {
  const chg = Number(s.changePct);
  const pe = Number(s.peRatio);
  const hasPe = Number.isFinite(pe) && pe > 0;
  const up = Number.isFinite(chg) ? chg >= 0 : String(s.trend || "").toLowerCase() === "up";
  const week = seriesChange(s.series, 5), month = seriesChange(s.series, 21);
  /* createdAt is the market date the snapshot is as of (the Space export's
     asOf); updatedAt is only when it was fetched, which made a Saturday
     fetch look like Saturday prices. Label the close date instead. */
  const asOf = s.createdAt || s.updatedAt;
  return `<article class="card" id="${esc(stockAnchor(s))}">
    <div class="row"><h3>${esc(s.symbol || s.name || "Stock")}</h3></div>
    <div class="group mt6">
      <p><span class="price num">${money(s.price)}</span>${Number.isFinite(chg) ? ` ${pctSpan(chg)}` : ""}${hasPe ? ` <span class="pe num">P/E ${pe.toFixed(1)}x</span>` : ""}</p>
      ${week !== null || month !== null ? `<p class="note">Last week ${week !== null ? pctSpan(week) : "—"} · Last month ${month !== null ? pctSpan(month) : "—"}</p>` : ""}
      ${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}
      <p class="note">${esc(s.source || "Source not listed")}${asOf ? ` · As of ${esc(fmtDate(asOf))} close` : ""}</p>
      ${hasPe && (s.peSource || s.peAsOf) ? `<p class="note">Trailing P/E: ${esc(s.peSource || "Source not listed")}${s.peAsOf ? ` · Checked ${esc(fmtDate(s.peAsOf))}` : ""}</p>` : ""}
    </div>
    ${sparkline(s.series)}
    ${Array.isArray(s.series) && s.series.length >= 2 ? `<p class="note">Last 60 trading days</p>` : ""}
  </article>`;
}
/* Static reference content, read once and then folded away: it ships in
   the app shell, starts collapsed, and data-fold keeps it in whatever
   state Duy left it across re-renders. The old "Top 10 investment
   houses" ranking (Dealogic IB fees, stale Oct 2026) was removed
   20/12/2026: no decision of Duy's ever depended on it. */
function stockReference() {
  return `
    <details class="ref-fold" data-fold="stock-ref">
      <summary><span class="ref-fold-label">How to read this</span></summary>
      <article class="card"><div class="group">
        <p><strong>P/E:</strong> price compared with earnings. A P/E of 20x means investors pay about $20 for each $1 of yearly earnings. Higher usually means the market expects more growth, so it is pricier; lower is cheaper, but it can also signal slower growth or more risk.</p>
        <p class="note">For an ETF, P/E is a weighted average of the companies inside it. Providers calculate it slightly differently, so the number can vary by source. This is background only, not investment advice.</p>
      </div></article>
    </details>`;
}

/* ---------- Stuck tasks (Overview) ----------
   Muse writes this summary to Firestore stuckSummary/main; it never ships
   in the shell or the public feed. Owner-only in the rules, so the renter
   portal cannot read it. Routine watches that are running fine don't
   belong here: only work waiting on Duy, waiting on someone else, or
   actually stuck. */
const STUCK_GROUPS = [
  ["needsYou", "Needs you", "warn"],
  ["waiting", "Waiting on someone else", "brand"],
  ["failed", "Stuck or failed", "down"],
];
function stuckItems(key) {
  const list = state.stuck && Array.isArray(state.stuck[key]) ? state.stuck[key] : [];
  return list.filter((x) => x && x.title).slice(0, 30);
}
/* Overview stays a screen or two (Duy, 18/12/2026), so a stuck task is
   one title row here and the why / unblocks-it detail opens in place on
   tap. Nothing moves to another tab: this summary only lives on Overview,
   and the full text is still one tap away. What needs Duy and what failed
   keep their titles visible; waiting on someone else is not actionable
   today, so that whole group starts folded. Long groups fold their tail
   too, which keeps Overview short even on a bad week. */
const STUCK_VISIBLE = { needsYou: 5, failed: 3 };
function stuckItem(x) {
  const meta = [x.chat, x.since ? `since ${fmtDate(x.since)}` : ""].filter(Boolean).join(" · ");
  return `<details class="stuck-item" data-fold="${esc(`task:${x.title}|${x.chat || ""}`)}">
    <summary><span class="stuck-title">${esc(x.title)}${x.chat ? ` <span class="note">· ${esc(x.chat)}</span>` : ""}</span></summary>
    <div class="stuck-body group">
      ${x.why ? `<p>${esc(x.why)}</p>` : ""}
      ${x.unblock ? `<p class="stuck-unblock"><strong>Unblocks it:</strong> ${esc(x.unblock)}</p>` : ""}
      ${meta ? `<p class="note">${esc(meta)}</p>` : ""}
    </div>
  </details>`;
}
function stuckGroup(key, label, badge) {
  const items = stuckItems(key);
  if (!items.length) return "";
  if (key === "waiting") return `
    <details class="card stuck-waiting" data-fold="waiting">
      <summary><span class="stuck-group-title">${label}</span><span class="badge ${badge}">${items.length}</span></summary>
      <div class="stuck-waiting-body">${items.map(stuckItem).join("")}</div>
    </details>`;
  const visible = items.slice(0, STUCK_VISIBLE[key] || items.length);
  const rest = items.slice(visible.length);
  return `
    <div class="section-head sub-head"><h2>${label}</h2><span class="badge ${badge}">${items.length}</span></div>
    <article class="card jump-list">${visible.map(stuckItem).join("")}
      ${rest.length ? `<details class="stuck-more" data-fold="more:${key}"><summary><span class="stuck-more-label">Show ${rest.length} more</span></summary>${rest.map(stuckItem).join("")}</details>` : ""}
    </article>`;
}
function renderStuck() {
  if (!state.stuck) return emptyBox("Muse hasn't written the stuck-task summary yet.");
  const total = STUCK_GROUPS.reduce((n, [k]) => n + stuckItems(k).length, 0);
  if (!total) return emptyBox("Nothing is stuck right now. Muse's watches are running and nothing needs you.");
  // Actionable first, waiting last and folded.
  return [["needsYou", "Needs you", "warn"], ["failed", "Stuck or failed", "down"],
    ["waiting", "Waiting on someone else", "brand"]]
    .map(([k, label, badge]) => stuckGroup(k, label, badge)).join("");
}

/* ---------- Pages ---------- */
/* Overview doesn't repeat a section that already lives in another tab
   (Duy, 18/12/2026). Rentals and Stocks keep their full cards, phone
   numbers, actions and sparklines in their own tabs; here each one is a
   short title row whose button jumps to the exact card, not the top of
   the tab. What stays on Overview is the glance, the due countdowns and
   Muse's stuck tasks, which don't live anywhere else. */
function jumpButton(tab, anchor, label = "View", extra = "") {
  return `<button class="btn btn-ghost jump-btn" type="button" data-goto="${esc(tab)}"${anchor ? ` data-anchor="${esc(anchor)}"` : ""}${extra}>${esc(label)}</button>`;
}
/* The whole row is the button (Duy, 18/12/2026: a box that looks tappable
   must be tappable across its whole area). The chevron replaces the old
   small "View" pill so the row reads as one target, not two. */
function jumpRow(title, metaHtml, tab, anchor, badgeHtml = "", extra = "") {
  return `<button class="jump-row" type="button" data-goto="${esc(tab)}"${anchor ? ` data-anchor="${esc(anchor)}"` : ""}${extra}>
    <span class="group jump-text"><span class="jump-title"><h3>${esc(title)}</h3>${badgeHtml}</span>${metaHtml ? `<span class="jump-meta">${metaHtml}</span>` : ""}</span>
    <span class="jump-chevron" aria-hidden="true">›</span>
  </button>`;
}
function homeRentals(active, urgent) {
  const head = `<div class="section-head"><h2>Rentals</h2>${jumpButton("loans", active.length ? "rentals-out" : "rentals-items", "All rentals", ` data-loans-filter="all"`)}</div>`;
  if (!urgent.length) {
    const next = active.filter((l) => daysUntil(l.dueDate) !== null)
      .sort((a, b) => daysUntil(a.dueDate) - daysUntil(b.dueDate))[0];
    const row = active.length
      ? jumpRow("Nothing due soon",
          `<span class="note">${active.length} item${active.length === 1 ? "" : "s"} out${next ? ` · next due in ${daysUntil(next.dueDate)}d (${fmtDate(next.dueDate)})` : ""}</span>`,
          "loans", "rentals-out", "", ` data-loans-filter="all"`)
      : jumpRow("Nothing is rented out right now",
          `<span class="note">${state.items.length ? `${state.items.length} item${state.items.length === 1 ? "" : "s"} available` : "No items logged yet"}</span>`,
          "loans", "rentals-items", "", ` data-loans-filter="all"`);
    return head + `<article class="card jump-list">${row}</article>`;
  }
  const shown = urgent.slice(0, 4);
  const rows = shown.map((loan) => {
    const st = loanStatus(loan);
    return jumpRow(loan.itemName || itemName(loan.itemId),
      `<span class="note">${esc(loan.borrowerName || "No name saved")} · Due ${fmtDate(loan.dueDate)}</span>`,
      "loans", loanAnchor(loan), `<span class="badge ${st.cls}">${esc(st.label)}</span>`, ` data-loans-filter="urgent"`);
  }).join("");
  const more = urgent.length > shown.length
    ? jumpRow(`${urgent.length - shown.length} more due soon or overdue`, "", "loans", "rentals-urgent", "", ` data-loans-filter="urgent"`) : "";
  return head + `<article class="card jump-list">${rows}${more}</article>`;
}
function renderHome() {
  const active = state.loans.filter((l) => !l.returnedAt && l.status !== "returned");
  const urgent = active.filter((l) => { const d = daysUntil(l.dueDate); return d !== null && d <= 2; })
    .sort((a, b) => daysUntil(a.dueDate) - daysUntil(b.dueDate));
  const [needs, waiting, failed] = STUCK_GROUPS.map(([k]) => stuckItems(k).length);
  const tasks = !state.stuck ? "<strong>Tasks not summarized yet</strong>"
    : needs + waiting + failed === 0 ? "<strong>Nothing is stuck</strong>"
    : `<strong>${needs} task${needs === 1 ? " needs" : "s need"} you</strong> · ${waiting} waiting · ${failed} stuck`;
  const updated = state.stuck?.updatedAt ? ` · Tasks updated ${esc(fmtTime(state.stuck.updatedAt))}` : "";
  /* Both glance lines are full-area buttons: the counts on them must open
     exactly what they count. Tasks scroll to the stuck list below (it
     lives only on Overview); rentals open the Rentals tab filtered to
     the same due-soon/overdue set the line counts. The old "Top movers"
     block was removed 20/12/2026: it only repeated the Stocks tab. */
  return `
    <article class="card jump-list glance">
      <button class="jump-row" type="button" data-goto="home" data-anchor="stuck-section">
        <span class="group jump-text"><span class="glance-line">${tasks}</span></span>
        <span class="jump-chevron" aria-hidden="true">›</span>
      </button>
      <button class="jump-row" type="button" data-goto="loans" data-anchor="${urgent.length ? "rentals-urgent" : "rentals-out"}" data-loans-filter="${urgent.length ? "urgent" : "all"}">
        <span class="group jump-text"><span class="note"><span class="num">${active.length}</span> item${active.length === 1 ? "" : "s"} out · ${urgent.length ? `${urgent.length} due soon or overdue` : "nothing due soon"}${updated}</span></span>
        <span class="jump-chevron" aria-hidden="true">›</span>
      </button>
    </article>
    ${homeRentals(active, urgent)}
    <div class="section-head" id="stuck-section"><h2>Muse tasks that are stuck</h2></div>
    ${renderStuck()}
    ${homeSubs()}`;
}
function renderLoans() {
  if (loansFilter === "urgent") {
    const urgent = state.loans.filter((l) => !l.returnedAt && l.status !== "returned")
      .filter((l) => { const d = daysUntil(l.dueDate); return d !== null && d <= 2; })
      .sort((a, b) => daysUntil(a.dueDate) - daysUntil(b.dueDate));
    return `
    <div class="section-head" id="rentals-urgent"><h2>Due soon or overdue</h2><span class="badge warn">${urgent.length}</span></div>
    <p class="note mt6-10">Only rentals due within 2 days or already overdue: the same set the Overview counts.</p>
    ${urgent.length ? urgent.map(loanCard).join("") : emptyBox("Nothing is due soon or overdue right now.")}
    <div class="row-actions"><button class="btn" type="button" data-loans-filter="all">Show all rentals</button></div>`;
  }
  const active = state.loans.filter((l) => !l.returnedAt && l.status !== "returned");
  const history = state.loans.filter((l) => l.returnedAt || l.status === "returned");
  const items = state.items.map((item) => {
    const loan = activeLoanFor(item.id);
    return `<article class="card">
      <div class="row"><h3>${esc(item.name)}</h3><span class="badge ${loan ? "warn" : "brand"}">${loan ? "Rented out" : "Available"}</span></div>
      ${item.note ? `<p class="note group mt6">${esc(item.note)}</p>` : ""}
      <div class="row-actions">
        ${loan ? "" : `<button class="btn btn-primary" type="button" data-action="lend" data-id="${esc(item.id)}">Rent out</button>`}
        <button class="btn" type="button" data-action="edit-item" data-id="${esc(item.id)}">Edit</button>
        <button class="btn btn-danger" type="button" data-action="delete-item" data-id="${esc(item.id)}">Delete</button>
      </div></article>`;
  }).join("");
  return `
    <div class="section-head" id="rentals-items"><h2>Your items</h2><button class="btn btn-primary" type="button" data-action="add-item">Add item</button></div>
    ${state.items.length ? items : emptyBox("No items yet. Tap Add item to log your first one.")}
    <div class="section-head" id="rentals-out"><h2>Rented out</h2></div>
    ${active.length ? active.map(loanCard).join("") : emptyBox("Nothing is rented out right now.")}
    <div class="section-head" id="rentals-history"><h2>History</h2></div>
    ${history.length ? history.map(loanCard).join("") : emptyBox("No returns logged yet.")}`;
}
function renderDeals(tab, list, emptyText) {
  const live = liveDeals(list);
  if (!live.length) return feedUpdatedNote() + emptyBox(emptyText);
  return feedUpdatedNote() + sortRow(tab) + sortedDeals(live, dealSort(tab)).map(dealCard).join("");
}
function renderStock() {
  const head = feedUpdatedNote();
  const stocks = stocksList();
  /* Duy's own settled plan, stated once as context (20/12/2026). It is a
     fact about his account, not advice, and it never changes with the
     market numbers around it. */
  const plan = `<article class="card"><p class="note">Roth IRA plan: $140/week, Tue + Thu. Target 86% stocks/REIT, 14% bonds.</p></article>`;
  return head + plan + (stocks.length ? stocks.map(stockCard).join("") : emptyBox("No stock data yet. Snapshots will appear here once updated.")) + stockReference();
}

/* ---------- Subscriptions ----------
   Duy asked for this on 19/12/2026 right after buying fal.ai Standard,
   because auto-renewal is the whole risk. The list lives in Firestore
   subscriptions/main, owner-only, never in the public shell. Unknown
   price or renewal stays visibly unknown: a guessed renewal day is worse
   than a blank, since Duy would trust it and still get charged. */
let subsFilter = "all";
/* Set by the Overview rows that count due-soon/overdue rentals, so the
   tab opens showing exactly the set those rows counted. "all" is the
   normal full tab. */
let loansFilter = "all";
const subsList = () => (Array.isArray(state.subs?.subscriptions) ? state.subs.subscriptions.filter((s) => s && s.name) : []);
const subsPlanned = () => (Array.isArray(state.subs?.planned) ? state.subs.planned.filter((s) => s && s.name) : []);
const monthlyOf = (s) => (typeof s.price === "number" && s.price > 0
  ? (s.cycle === "month" ? s.price : s.cycle === "year" ? s.price / 12 : 0) : 0);
const subsUnknown = (s) => !["lifetime", "free"].includes(s.status) && (typeof s.price !== "number" || !s.renews);
const subsSoon = (s) => { const d = daysUntil(s.renews); return d !== null && d >= 0 && d <= 30; };
const SUB_STATUS = { active: ["Active", "brand"], review: ["Consider canceling", "warn"],
  lifetime: ["Lifetime", "up"], free: ["Free", "up"], planned: ["Not bought yet", ""] };
function subsFiltered() {
  const all = subsList();
  if (subsFilter === "soon") return all.filter(subsSoon);
  if (subsFilter === "review") return all.filter((s) => s.status === "review");
  if (subsFilter === "unknown") return all.filter(subsUnknown);
  if (subsFilter === "paid") return all.filter((s) => monthlyOf(s) > 0);
  return all;
}
function subCard(s) {
  const [label, cls] = SUB_STATUS[s.status] || ["Active", "brand"];
  const price = s.cycle === "lifetime" ? "Lifetime, no renewal"
    : s.status === "free" || s.price === 0 ? "Free"
    : typeof s.price === "number" ? `${money(s.price)}/${s.cycle || "month"}` : "Price not recorded yet";
  const d = daysUntil(s.renews);
  const renews = s.renews
    ? `Renews ${fmtDate(s.renews)}${s.renewalEstimated ? " (estimated from the purchase day)" : ""}${d !== null ? ` · ${d === 0 ? "today" : d > 0 ? `in ${d} day${d === 1 ? "" : "s"}` : `${-d} day${d === -1 ? "" : "s"} ago`}` : ""}`
    : ["lifetime", "free"].includes(s.status) ? "Nothing to cancel" : "Renewal day not recorded yet";
  const url = safeUrl(s.manageUrl);
  return `<article class="card" id="sub-${esc(s.id || s.name)}">
    <div class="row"><h3>${esc(s.name)}</h3><span class="badge ${cls}">${label}</span></div>
    <p class="sub-price num">${esc(price)}</p>
    <div class="group">
      <p class="${s.status === "review" ? "sub-renew-warn" : "note"}">${esc(renews)}</p>
      ${s.started ? `<p class="note">Started ${fmtDate(s.started)}</p>` : ""}
      ${s.purpose ? `<p>${esc(s.purpose)}</p>` : ""}
      ${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}
    </div>
    ${url ? `<div class="row-actions"><a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${s.status === "planned" ? "See pricing" : "Manage or cancel"}</a></div>` : ""}
  </article>`;
}
function renderSubs() {
  if (!state.subs) return emptyBox("Muse hasn't written the subscription list yet.");
  const all = subsList();
  const paid = all.filter((s) => monthlyOf(s) > 0);
  const monthly = paid.reduce((n, s) => n + monthlyOf(s), 0);
  const soon = all.filter(subsSoon), review = all.filter((s) => s.status === "review"), unknown = all.filter(subsUnknown);
  const tile = (key, value, label, sub) => `<button type="button" class="sub-tile${subsFilter === key ? " is-active" : ""}" data-subs-filter="${key}">
      <span class="sub-tile-num num">${value}</span><span class="sub-tile-label">${label}</span><span class="note">${sub}</span></button>`;
  const list = subsFiltered();
  const titles = { all: "All subscriptions", paid: "Paid, price known", soon: "Renewing in 30 days",
    review: "Consider canceling", unknown: "Details still unknown" };
  return `
    <div class="sub-tiles">
      ${tile("paid", money(Math.round(monthly * 100) / 100) + "/mo", "Known monthly total", `${paid.length} of ${all.length} have a price`)}
      ${tile("soon", soon.length, "Renewing in 30 days", soon.length ? soon.map((s) => esc(s.name)).join(", ") : "Nothing due soon")}
      ${tile("review", review.length, "Consider canceling", review.length ? review.map((s) => esc(s.name)).join(", ") : "Nothing flagged")}
      ${tile("unknown", unknown.length, "Details unknown", "Price or renewal missing")}
    </div>
    <div class="section-head"><h2>${titles[subsFilter]}</h2>${subsFilter !== "all" ? `<button class="btn btn-ghost jump-btn" type="button" data-subs-filter="all">Show all</button>` : ""}</div>
    ${list.length ? list.map(subCard).join("") : emptyBox("Nothing in this group right now.")}
    ${subsFilter === "all" && subsPlanned().length ? `<div class="section-head"><h2>Planned, not bought yet</h2></div>${subsPlanned().map(subCard).join("")}` : ""}`;
}
function homeSubs() {
  const all = subsList();
  if (!all.length) return "";
  const soon = all.filter(subsSoon).sort((x, y) => daysUntil(x.renews) - daysUntil(y.renews));
  const review = all.filter((s) => s.status === "review");
  /* Subscriptions live in the More tab since 20/12/2026 (no separate Subs
     tab). The row must open More with the "soon" filter already applied,
     so the cards it lands on are exactly the renewals it counts. */
  const row = soon.length
    ? jumpRow(`${soon[0].name} renews ${fmtDate(soon[0].renews)}`,
        `<span class="note">${typeof soon[0].price === "number" ? `${money(soon[0].price)}/${soon[0].cycle || "month"} · ` : ""}${soon.length} renewing in 30 days${review.length ? ` · ${review.length} to consider canceling` : ""}</span>`,
        "more", `sub-${soon[0].id || soon[0].name}`,
        soon[0].status === "review" ? `<span class="badge warn">Consider canceling</span>` : "",
        ` data-subs-filter="soon"`)
    : jumpRow("Nothing renews in the next 30 days",
        `<span class="note">${all.length} subscriptions tracked${review.length ? ` · ${review.length} to consider canceling` : ""}</span>`, "more", "more-subs", "", ` data-subs-filter="all"`);
  return `<div class="section-head"><h2>Subscriptions</h2>${jumpButton("more", "more-subs", "All subscriptions", ` data-subs-filter="all"`)}</div>
    <article class="card jump-list">${row}</article>`;
}
function renderMore() {
  const pkg = state.packages.map((p) => `<article class="card"><div class="row"><h3>${esc(p.title || p.tracking || "Packages")}</h3><span class="badge">${esc(p.status || "")}</span></div>
    <p class="note group mt6">${esc(p.carrier || "")} ${esc(p.tracking || "")} · ${fmtTime(p.updatedAt || p.createdAt)}</p></article>`).join("");
  const mkt = state.marketplace.map((m) => { const url = safeUrl(m.url); return `<article class="card"><div class="row"><h3>${esc(m.title || "Listing")}</h3><span class="badge">${esc(m.status || "")}</span></div>
    <p class="note group mt6">${money(m.price)} · ${fmtTime(m.updatedAt || m.createdAt)}</p>
    ${url ? `<div class="row-actions"><a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open listing</a></div>` : ""}</article>`; }).join("");
  return `
    <div class="section-head" id="more-subs"><h2>Subscriptions</h2></div>
    ${renderSubs()}
    <div class="section-head"><h2>Packages</h2></div>
    ${state.packages.length ? pkg : emptyBox("No packages posted yet.")}
    <div class="section-head"><h2>Marketplace</h2></div>
    ${state.marketplace.length ? mkt : emptyBox("No Marketplace listings posted yet.")}
    ${appLockCard()}`;
}
function renderAll() {
  if (state.role === "renter") {
    $$(".tab-page").forEach((el) => { el.innerHTML = ""; el.hidden = el.dataset.page !== "home"; });
    $('[data-page="home"]').innerHTML = renderRenterPortal();
    return;
  }
  const pages = { home: renderHome, loans: renderLoans, deals: () => renderDeals("deals", dealsList(), "No fast deals right now. New deals will appear here when they are worth a look."),
    slow: () => renderDeals("slow", slowDealsList(), "No slow deals right now. They only show up at a deep enough price."), stock: renderStock, more: renderMore };
  // A Firestore snapshot re-renders every tab, and that must not fold a
  // stuck task Duy is in the middle of reading.
  const openFolds = new Set($$('details[data-fold][open]').map((el) => el.dataset.fold));
  for (const [key, fn] of Object.entries(pages)) $(`[data-page="${key}"]`).innerHTML = fn();
  if (openFolds.size) $$('details[data-fold]').forEach((el) => { el.open = openFolds.has(el.dataset.fold); });
}
let jumpTimer;
function switchTab(tab, anchor = "") {
  if (state.role === "renter") tab = "home";
  $$(".nav-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === tab));
  $$(".tab-page").forEach((p) => { p.hidden = p.dataset.page !== tab; });
  $("#pageTitle").textContent = state.role === "renter" ? "My Rentals" : TITLES[tab][0];
  $("#pageSub").textContent = state.role === "renter" ? "Rentals linked to your email" : TITLES[tab][1];
  window.scrollTo({ top: 0 });
  if (!anchor || state.role === "renter") return;
  // The target tab was hidden until just now, so wait a frame before
  // measuring it. scroll-margin-top in the CSS keeps the card clear of
  // the sticky header, and a short outline shows which card was asked for.
  requestAnimationFrame(() => {
    const el = document.getElementById(anchor);
    if (!el || el.closest(".tab-page")?.dataset.page !== tab) return;
    el.scrollIntoView({ block: "start" });
    $$(".is-jumped").forEach((x) => x.classList.remove("is-jumped"));
    if (el.classList.contains("card")) {
      el.classList.add("is-jumped");
      clearTimeout(jumpTimer);
      jumpTimer = setTimeout(() => el.classList.remove("is-jumped"), 1800);
    }
  });
}

/* ---------- Sheets / forms ---------- */
function openSheet(title, bodyHtml) {
  const dlg = $("#sheet");
  dlg.innerHTML = `<div class="sheet-inner">
    <div class="sheet-head"><h2>${esc(title)}</h2><button class="btn btn-ghost" type="button" data-close>Close</button></div>
    ${bodyHtml}</div>`;
  dlg.showModal();
  $("[data-close]", dlg).addEventListener("click", () => dlg.close());
  return dlg;
}
const field = (label, name, attrs = "", value = "") =>
  `<label>${esc(label)}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const dateVal = (v) => { const d = toDate(v); return d ? localDateStr(d) : ""; };

function itemForm(item = {}) {
  const dlg = openSheet(item.id ? "Edit item" : "Add item", `
    <form id="itemForm" class="form-grid">
      ${field("Item name", "name", "required maxlength=120 placeholder='e.g. C-stand'", item.name || "")}
      <label>Notes<textarea name="note" maxlength="500">${esc(item.note || "")}</textarea></label>
      <button class="btn btn-primary btn-block" type="submit">Save</button>
    </form>`);
  $("#itemForm", dlg).addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const data = { name: String(fd.get("name")).trim(), note: String(fd.get("note") || "").trim(), updatedAt: fs.serverTimestamp() };
    try {
      if (item.id) await fs.updateDoc(fs.doc(db, "items", item.id), data);
      else await fs.addDoc(fs.collection(db, "items"), { ...data, createdAt: fs.serverTimestamp() });
      dlg.close(); toast("Item saved");
    } catch { toast("Could not save. Please try again."); }
  });
}
/* The renter portal reads portalRentals, never the private loans
   collection. Every rental create/edit/return/delete syncs a same-id
   portal copy in the same writeBatch, so the two can't drift apart
   (offline too: the batch queues as one commit). The copy carries only
   what a renter may see; phone, notes and the Facebook name stay in
   loans, and firestore.rules rejects a portal doc that contains them.
   No renter email means no portal doc. */
function portalDataFor(loan) {
  const renterEmail = cleanEmail(loan.renterEmail);
  if (!renterEmail) return null;
  const returnedAt = loan.returnedAt ?? null;
  return {
    itemName: String(loan.itemName || itemName(loan.itemId) || "Item"),
    renterEmail,
    borrowedDate: String(loan.borrowedDate || ""),
    dueDate: String(loan.dueDate || ""),
    returnedAt,
    status: returnedAt || loan.status === "returned" ? "returned" : "active",
    deposit: loan.deposit ?? null,
    rentalFee: loan.rentalFee ?? null,
    // A Timestamp or string is kept; a pending serverTimestamp (null in
    // the local snapshot) or a brand-new loan gets a fresh one.
    createdAt: loan.createdAt && (typeof loan.createdAt === "string" || typeof loan.createdAt.toDate === "function")
      ? loan.createdAt : fs.serverTimestamp(),
    updatedAt: fs.serverTimestamp(),
  };
}
function syncPortalDoc(batch, id, loan) {
  const ref = fs.doc(db, "portalRentals", id);
  const portal = portalDataFor(loan);
  // Full set, not merge: clearing the email or a field can't leave a
  // stale portal copy behind. Deleting a doc that never existed is fine.
  if (portal) batch.set(ref, portal);
  else batch.delete(ref);
}
function loanForm(loan = {}, presetItemId = "") {
  const today = localDateStr();
  const options = state.items.map((i) => `<option value="${esc(i.id)}" ${(loan.itemId || presetItemId) === i.id ? "selected" : ""}>${esc(i.name)}</option>`).join("");
  const dlg = openSheet(loan.id ? "Edit rental" : "Rent out", `
    <form id="loanForm" class="form-grid">
      <label>Item<select name="itemId" required>${options}</select></label>
      ${field("Renter Facebook name", "borrowerName", "required maxlength=120", loan.borrowerName || "")}
      ${field("Renter email (for portal)", "renterEmail", "type=email inputmode=email autocomplete=email maxlength=160 placeholder='renter@example.com'", loan.renterEmail || "")}
      <p class="note">Optional. The renter signs in with this email to see only this rental.</p>
      ${field("Phone", "phone", "type=tel inputmode=tel maxlength=30", loan.phone || "")}
      <div class="two">
        ${field("Rented date", "borrowedDate", "type=date required", dateVal(loan.borrowedDate) || today)}
        ${field("Due date", "dueDate", "type=date required", dateVal(loan.dueDate))}
      </div>
      <div class="two">
        ${field("Deposit ($)", "deposit", "type=number min=0 step=0.01 inputmode=decimal", loan.deposit ?? "")}
        ${field("Rental fee ($)", "rentalFee", "type=number min=0 step=0.01 inputmode=decimal", loan.rentalFee ?? "")}
      </div>
      <label>Notes<textarea name="note" maxlength="500">${esc(loan.note || "")}</textarea></label>
      <button class="btn btn-primary btn-block" type="submit">Save rental</button>
    </form>`);
  $("#loanForm", dlg).addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const num = (n) => { const v = fd.get(n); return v === "" || v === null ? null : Number(v); };
    const renterEmail = cleanEmail(fd.get("renterEmail"));
    if (renterEmail && !EMAIL_RE.test(renterEmail)) { toast("Renter email looks invalid. Check it and save again."); return; }
    const itemId = String(fd.get("itemId"));
    const data = {
      itemId, itemName: itemName(itemId), borrowerName: String(fd.get("borrowerName")).trim(), renterEmail,
      phone: String(fd.get("phone") || "").trim(),
      borrowedDate: String(fd.get("borrowedDate")), dueDate: String(fd.get("dueDate")),
      deposit: num("deposit"), rentalFee: num("rentalFee"),
      note: String(fd.get("note") || "").trim(), updatedAt: fs.serverTimestamp(),
    };
    if (!loan.id) { data.status = "active"; data.returnedAt = null; }
    try {
      const batch = fs.writeBatch(db);
      if (loan.id) {
        batch.update(fs.doc(db, "loans", loan.id), data);
        syncPortalDoc(batch, loan.id, { ...loan, ...data });
      } else {
        const ref = fs.doc(fs.collection(db, "loans"));
        batch.set(ref, { ...data, createdAt: fs.serverTimestamp() });
        syncPortalDoc(batch, ref.id, data);
      }
      await batch.commit();
      dlg.close(); toast("Rental saved");
    } catch { toast("Could not save. Please try again."); }
  });
}

/* ---------- Actions ---------- */
document.addEventListener("click", async (e) => {
  const sortBtn = e.target.closest("[data-sort-tab]");
  if (sortBtn) { setDealSort(sortBtn.dataset.sortTab, sortBtn.dataset.sortMode); renderAll(); return; }
  const subFilter = e.target.closest("[data-subs-filter]");
  if (subFilter) {
    subsFilter = subFilter.dataset.subsFilter; renderAll();
    // An Overview row carries both a filter and a destination: apply the
    // filter first, then land on the filtered card in the More tab.
    if (subFilter.dataset.goto) switchTab(subFilter.dataset.goto, subFilter.dataset.anchor || "");
    return;
  }
  const loanFilterBtn = e.target.closest("[data-loans-filter]:not([data-goto])");
  if (loanFilterBtn) { loansFilter = loanFilterBtn.dataset.loansFilter; renderAll(); return; }
  const goto = e.target.closest("[data-goto]");
  if (goto) {
    if (goto.dataset.loansFilter) { loansFilter = goto.dataset.loansFilter; renderAll(); }
    switchTab(goto.dataset.goto, goto.dataset.anchor || "");
    return;
  }
  const nav = e.target.closest(".nav-btn");
  if (nav) {
    // A direct tap on the Rentals tab means the whole tab, not a filter
    // an Overview row left behind.
    if (nav.dataset.tab === "loans" && loansFilter !== "all") { loansFilter = "all"; renderAll(); }
    switchTab(nav.dataset.tab); return;
  }
  const lockBtn = e.target.closest("[data-lock]");
  if (lockBtn) { if (state.role === "owner") await handleLockAction(lockBtn.dataset.lock); return; }
  const btn = e.target.closest("[data-action]");
  if (!btn || !db || state.role !== "owner") return;
  const { action, id } = btn.dataset;
  try {
    if (action === "add-item") itemForm();
    else if (action === "edit-item") itemForm(state.items.find((i) => i.id === id) || {});
    else if (action === "delete-item") { if (confirm("Delete this item?")) { await fs.deleteDoc(fs.doc(db, "items", id)); toast("Item deleted"); } }
    else if (action === "lend") loanForm({}, id);
    else if (action === "edit-loan") loanForm(state.loans.find((l) => l.id === id) || {});
    else if (action === "delete-loan") {
      if (confirm("Delete this rental?")) {
        const batch = fs.writeBatch(db);
        batch.delete(fs.doc(db, "loans", id));
        batch.delete(fs.doc(db, "portalRentals", id));
        await batch.commit();
        toast("Rental deleted");
      }
    }
    else if (action === "return-loan") {
      const loan = state.loans.find((l) => l.id === id);
      const batch = fs.writeBatch(db);
      batch.update(fs.doc(db, "loans", id), { status: "returned", returnedAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() });
      // The rendered loan should always be in state; if it somehow isn't,
      // leave the portal copy alone rather than guessing its contents.
      if (loan) syncPortalDoc(batch, id, { ...loan, status: "returned", returnedAt: fs.serverTimestamp() });
      await batch.commit();
      toast("Marked as returned");
    }
  } catch { toast("That did not go through. Please try again."); }
});

/* ---------- Data ---------- */
function listen(collectionName, key, orderField = "createdAt", max = 100) {
  const q = fs.query(fs.collection(db, collectionName), fs.orderBy(orderField, "desc"), fs.limit(max));
  return fs.onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    state[key] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    state.firestoreFromCache = snap.metadata.fromCache;
    state.hasPendingWrites = snap.metadata.hasPendingWrites || state.hasPendingWrites && snap.metadata.fromCache;
    if (!snap.metadata.fromCache) { state.hasPendingWrites = snap.metadata.hasPendingWrites; state.lastSyncAt = new Date().toISOString(); }
    renderAll(); updateConnectionBar();
  }, () => { if (navigator.onLine) toast("Could not load data. Check the Firestore rules."); updateConnectionBar(); });
}

function listenSubs() {
  return fs.onSnapshot(fs.doc(db, "subscriptions", "main"), (snap) => {
    try { state.subs = snap.exists() ? JSON.parse(snap.data().payload || "null") : null; }
    catch { state.subs = null; }
    renderAll();
  }, () => { state.subs = null; });
}
function listenStuck() {
  return fs.onSnapshot(fs.doc(db, "stuckSummary", "main"), (snap) => {
    try { state.stuck = snap.exists() ? JSON.parse(snap.data().payload || "null") : null; }
    catch { state.stuck = null; }
    renderAll();
  }, () => { state.stuck = null; });
}

/* ---------- Boot ---------- */
async function boot() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  if (isPlaceholderConfig) { showSetup(); return; }

  const [{ initializeApp }, authMod, fsMod] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js"),
    import("https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js"),
  ]);
  fs = fsMod;
  const app = initializeApp(firebaseConfig);
  const auth = authMod.getAuth(app);
  // Offline persistence (IndexedDB on this device): rentals already loaded
  // stay readable with no connection, and writes made offline queue up and
  // sync by themselves when the network returns. This cache only exists on
  // a signed-in device; App Lock still gates the UI before any data shows,
  // and signing out wipes the cache (see signOutAndClear below).
  try {
    db = fsMod.initializeFirestore(app, {
      localCache: fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() }),
    });
  } catch {
    db = fsMod.getFirestore(app); // private mode / old browser: online-only
  }
  const provider = new authMod.GoogleAuthProvider();
  // No hd/login_hint restriction: renters may sign in with any Google
  // account; Firestore rules decide what each verified email can read.
  let unsubs = [];
  let pendingAuthError = "";
  // Complete an email-link sign-in when returning from the emailed link.
  if (authMod.isSignInWithEmailLink(auth, window.location.href)) {
    const saved = cleanEmail(localStorage.getItem("pd_email_for_signin") || "");
    if (saved) {
      try {
        await authMod.signInWithEmailLink(auth, saved, window.location.href);
        localStorage.removeItem("pd_email_for_signin");
        history.replaceState(null, "", window.location.pathname);
      } catch (err) { pendingAuthError = authErrorText(err); }
    } else {
      pendingAuthError = "Enter the same email the sign-in link was sent to, then tap Send sign-in link to finish. In the Home Screen app, copy the link from your email and paste it below instead of tapping it.";
    }
  }
  // Complete a redirect sign-in (mobile flow) and surface the real error.
  try { await authMod.getRedirectResult(auth); }
  catch (err) { pendingAuthError = pendingAuthError || authErrorText(err); }

  const signInHandlers = {
    google: () => startSignIn(),
    emailLink: (email) => startEmailLink(email),
    pasteLink: (email, link) => completePastedSignInLink(email, link),
  };
  async function completePastedSignInLink(emailInput, rawLink) {
    const email = cleanEmail(emailInput || localStorage.getItem("pd_email_for_signin") || "");
    if (!EMAIL_RE.test(email)) {
      showSignIn(signInHandlers, "Enter the same email the sign-in link was sent to, then paste the link again.", false, "", emailInput);
      return;
    }
    const link = parsePastedSignInLink(rawLink);
    if (!link || !authMod.isSignInWithEmailLink(auth, link.href)) {
      showSignIn(signInHandlers, PASTED_LINK_ERROR, false, "", email);
      return;
    }
    showSignIn(signInHandlers, "", true, "", email);
    try {
      await authMod.signInWithEmailLink(auth, email, link.href);
      localStorage.removeItem("pd_email_for_signin");
      // onAuthStateChanged takes over from here: owner dashboard (with App
      // Lock if enabled) or the renter portal, inside this same PWA.
    } catch (err) {
      showSignIn(signInHandlers, pastedLinkErrorText(err), false, "", email);
    }
  }
  async function startEmailLink(email) {
    if (!EMAIL_RE.test(email)) { showSignIn(signInHandlers, "Enter a valid email address.", false, "", email); return; }
    showSignIn(signInHandlers, "", true);
    try {
      if (authMod.isSignInWithEmailLink(auth, window.location.href)) {
        await authMod.signInWithEmailLink(auth, email, window.location.href);
        localStorage.removeItem("pd_email_for_signin");
        history.replaceState(null, "", window.location.pathname);
        return;
      }
      await authMod.sendSignInLinkToEmail(auth, email, {
        url: "https://certifiedinsomnia.github.io/personal-dashboard/",
        handleCodeInApp: true,
      });
      localStorage.setItem("pd_email_for_signin", email);
      showSignIn(signInHandlers, "", false, `Sign-in link sent to ${email}. In the Home Screen app, copy the link from your email and paste it below. Do not tap the link first, or it will open in Chrome and be used up.`, email);
    } catch (err) {
      const code = String(err?.code || "");
      const hint = /operation-not-allowed|unauthorized-continue-uri|invalid-continue-uri/.test(code)
        ? " Email link sign-in may not be enabled yet in Firebase Authentication."
        : "";
      showSignIn(signInHandlers, authErrorText(err) + hint, false, "", email);
    }
  }
  async function startSignIn() {
    showSignIn(signInHandlers, "", true);
    try {
      // iOS Safari/Chrome and installed PWAs block or break the auth popup
      // before the account chooser appears, so mobile goes straight to
      // redirect. Desktop keeps popup, with redirect as fallback.
      if (isMobileDevice()) { await authMod.signInWithRedirect(auth, provider); return; }
      await authMod.signInWithPopup(auth, provider);
    } catch (err) {
      const code = String(err?.code || "");
      if (/popup|operation-not-supported|web-storage-unsupported|internal-error/.test(code)) {
        try { await authMod.signInWithRedirect(auth, provider); return; }
        catch (err2) { showSignIn(signInHandlers, authErrorText(err2)); return; }
      }
      showSignIn(signInHandlers, authErrorText(err));
    }
  }

  async function signOutAndClear() {
    if (state.hasPendingWrites && !confirm("Some changes have not synced yet. Signing out now will erase them from this device. Sign out anyway?")) return;
    if (stopDataFn) stopDataFn();
    clearSensitiveDom();
    // Charlotte shares this origin and this Firebase Auth session, so
    // signing out here signs out there too. Its cached trip copy and both
    // apps' pending sign-in emails have to go with the session, or private
    // trip data would stay on a device that is no longer signed in.
    for (const key of ["charlotte_trip_data_cache_v1", "pd_email_for_signin", "charlotte_email_for_signin"]) {
      try { localStorage.removeItem(key); } catch { /* storage unavailable */ }
    }
    try { await authMod.signOut(auth); } catch { /* still wipe the local cache */ }
    // Wipe the Firestore IndexedDB cache so rentals/phone numbers do not
    // stay on a device that is no longer signed in, then reload to start
    // Firestore fresh. The public deals/stocks feed cache can stay.
    try { await fsMod.terminate(db); await fsMod.clearIndexedDbPersistence(db); } catch { /* another tab may hold it; reload still signs out */ }
    location.reload();
  }
  window.__pdSignOut = signOutAndClear;
  $("#signOutBtn").addEventListener("click", () => { if (state.role === "owner") saveLock(null); unlocked = false; signOutAndClear(); });

  authMod.onAuthStateChanged(auth, (user) => {
    unsubs.forEach((u) => u()); unsubs = [];
    state.user = user;
    if (!user) {
      unlocked = false; enterAppFn = null; stopDataFn = null; state.role = null; clearSensitiveDom();
      $(".bottom-nav").hidden = false;
      showSignIn(signInHandlers, pendingAuthError);
      pendingAuthError = "";
      return;
    }
    const email = cleanEmail(user.email);
    if (!user.emailVerified || !email) {
      state.role = null;
      showDenied(user.email || "", signOutAndClear);
      return;
    }
    if (!ownerEmails.map((x) => x.toLowerCase()).includes(email)) {
      // Renter portal: read-only, only portalRentals docs whose renterEmail
      // matches the verified sign-in email. The private loans collection is
      // never queried here, and Firestore rules enforce the same boundary
      // server-side (loans is owner-only, with no renter exception).
      state.role = "renter"; unlocked = false; enterAppFn = null;
      clearSensitiveDom();
      $("#gate").hidden = true; $("#app").hidden = false;
      $(".bottom-nav").hidden = true;
      renderAll(); switchTab("home");
      const q = fs.query(fs.collection(db, "portalRentals"), fs.where("renterEmail", "==", email), fs.limit(100));
      unsubs = [fs.onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
        state.myRentals = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => String(b.borrowedDate || "").localeCompare(String(a.borrowedDate || "")));
        state.firestoreFromCache = snap.metadata.fromCache;
        renderAll(); updateConnectionBar();
      }, () => { if (navigator.onLine) toast("Could not load your rentals. Ask the owner to check the renter email on your rental."); updateConnectionBar(); })];
      stopDataFn = () => { unsubs.forEach((u) => u()); unsubs = []; };
      return;
    }
    state.role = "owner";
    $(".bottom-nav").hidden = false;
    enterAppFn = () => {
      $("#gate").hidden = true; $("#app").hidden = false;
      renderAll(); switchTab("home");
      loadFeed();
      unsubs.forEach((u) => u());
      unsubs = [
        listen("items", "items"), listen("loans", "loans"), listen("deals", "deals", "createdAt", 300),
        listen("slowDeals", "slowDeals", "createdAt", 300), listen("stockSnapshots", "stocks", "updatedAt"),
        listen("packages", "packages"), listen("marketplace", "marketplace"), listenStuck(), listenSubs(),
      ];
    };
    stopDataFn = () => { unsubs.forEach((u) => u()); unsubs = []; };
    if (lockEnabled() && !unlocked) { clearSensitiveDom(); showLockScreen(); }
    else { unlocked = true; enterAppFn(); }
  });
}
boot().catch((err) => showSignIn(() => location.reload(), authErrorText(err)));
