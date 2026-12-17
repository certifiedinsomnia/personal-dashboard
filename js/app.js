import { firebaseConfig, ownerEmails, isPlaceholderConfig } from "./firebase-config.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? "—" : "$" + Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const safeUrl = (u) => { try { const x = new URL(String(u)); return x.protocol === "https:" && !x.username && !x.password ? x.href : ""; } catch { return ""; } };
const toDate = (v) => {
  if (!v) return null;
  if (typeof v.toDate === "function") return v.toDate();
  const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d;
};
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
  loans: ["Lending", "Who has your gear right now"],
  deals: ["Deals", "Fast-moving deals worth a look"],
  slow: ["Slow Deals", "Slow watches, only deep prices"],
  stock: ["Stocks", "Trend and market sentiment"],
  more: ["More", "Packages and Marketplace"],
};

const state = { items: [], loans: [], deals: [], slowDeals: [], stocks: [], packages: [], marketplace: [], user: null };
let db = null, fs = null; // firestore module

/* ---------- Gate screens ---------- */
function showGate(html) { $("#gate").innerHTML = `<div class="gate-card">${html}</div>`; $("#gate").hidden = false; $("#app").hidden = true; }
function showSetup() {
  showGate(`
    <h1>Personal Dashboard</h1>
    <p class="muted">The app is ready. It just needs your Firebase connection.</p>
    <div class="stack">
      <p>1. Create a Firebase project with your personal Gmail.</p>
      <p>2. Add a Web app, copy <code>firebaseConfig</code>.</p>
      <p>3. Paste it into <code>js/firebase-config.js</code> and add your email to <code>ownerEmails</code>.</p>
      <p>4. Enable Google sign-in and Firestore, then paste the rules from <code>firestore.rules</code>.</p>
      <p class="note">Step-by-step details are in README.md. Until the config is filled in, the app stays on this screen and shows no data.</p>
    </div>`);
}
function showSignIn(onClick, error = "") {
  showGate(`
    <h1>Personal Dashboard</h1>
    <p class="muted">Sign in with your Gmail to continue. Only the owner email can view this data.</p>
    <div class="stack">
      <button id="signInBtn" class="btn btn-primary btn-block" type="button">Sign in with Google</button>
      ${error ? `<p class="note down">${esc(error)}</p>` : ""}
    </div>`);
  $("#signInBtn").addEventListener("click", onClick);
}
function showDenied(email, onSignOut) {
  showGate(`
    <h1>Access denied</h1>
    <p class="muted">The account ${esc(email)} is not on the owner list for this dashboard.</p>
    <div class="stack"><button id="deniedOut" class="btn btn-block" type="button">Sign out</button></div>`);
  $("#deniedOut").addEventListener("click", onSignOut);
}

/* ---------- Rendering helpers ---------- */
function emptyBox(text) { return `<div class="empty"><p>${esc(text)}</p></div>`; }
function loanStatus(loan) {
  if (loan.returnedAt || loan.status === "returned") return { key: "returned", label: "Returned", cls: "" };
  const d = daysUntil(loan.dueDate);
  if (d !== null && d < 0) return { key: "overdue", label: `Overdue ${Math.abs(d)}d`, cls: "down" };
  if (d === 0) return { key: "due", label: "Due today", cls: "warn" };
  if (d !== null) return { key: "active", label: `Due in ${d}d`, cls: d <= 2 ? "warn" : "brand" };
  return { key: "active", label: "On loan", cls: "brand" };
}
function itemName(id) { return state.items.find((i) => i.id === id)?.name || "Item"; }
function activeLoanFor(itemId) { return state.loans.find((l) => l.itemId === itemId && !l.returnedAt && l.status !== "returned"); }

function loanCard(loan) {
  const st = loanStatus(loan);
  const phone = String(loan.phone || "").replace(/[^\d+]/g, "");
  return `<article class="card">
    <div class="row"><h3>${esc(itemName(loan.itemId))}</h3><span class="badge ${st.cls}">${esc(st.label)}</span></div>
    <div class="group mt6">
      <p>${esc(loan.borrowerName || "No name saved")}${loan.phone ? ` · <span class="num">${esc(loan.phone)}</span>` : ""}</p>
      <p class="note">Lent ${fmtDate(loan.borrowedDate)} · Due ${fmtDate(loan.dueDate)}${loan.returnedAt ? ` · Returned ${fmtDate(loan.returnedAt)}` : ""}</p>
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

function dealCard(d) {
  const price = Number(d.price), orig = Number(d.originalPrice);
  const pct = d.discountPct ?? (orig > 0 && price >= 0 ? Math.round((1 - price / orig) * 100) : null);
  const url = safeUrl(d.url);
  return `<article class="card">
    <div class="row"><h3>${esc(d.title || "Deal")}</h3>${pct ? `<span class="badge up">-${esc(pct)}%</span>` : ""}</div>
    <div class="group mt6">
      <p><span class="price num">${money(d.price)}</span>${orig ? ` <span class="was num">${money(orig)}</span>` : ""}</p>
      <p class="note">${esc(d.source || "")}${d.status ? ` · ${esc(d.status)}` : ""} · ${fmtTime(d.updatedAt || d.createdAt)}</p>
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
  return `<svg class="spark" viewBox="0 0 100 44" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${up ? "#1D6B45" : "#C2341F"}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
function stockCard(s) {
  const chg = Number(s.changePct);
  const up = Number.isFinite(chg) ? chg >= 0 : String(s.trend || "").toLowerCase() === "up";
  const sentiment = String(s.sentiment || (up ? "Bullish" : "Bearish")).replace(/^Bull$/i, "Bullish").replace(/^Bear$/i, "Bearish");
  return `<article class="card">
    <div class="row"><h3>${esc(s.symbol || s.name || "Stock")}</h3><span class="badge ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${esc(sentiment)}</span></div>
    <div class="group mt6">
      <p><span class="price num">${money(s.price)}</span>${Number.isFinite(chg) ? ` <span class="${up ? "up" : "down"} num">${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%</span>` : ""}</p>
      ${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}
      <p class="note">${esc(s.source || "Source not listed")} · Updated ${fmtTime(s.updatedAt || s.createdAt)}</p>
    </div>
    ${sparkline(s.series)}
  </article>`;
}

/* ---------- Pages ---------- */
function renderHome() {
  const active = state.loans.filter((l) => !l.returnedAt && l.status !== "returned");
  const urgent = active.filter((l) => { const d = daysUntil(l.dueDate); return d !== null && d <= 2; })
    .sort((a, b) => daysUntil(a.dueDate) - daysUntil(b.dueDate));
  const latestDeals = [...state.deals, ...state.slowDeals].slice(0, 3);
  const movers = [...state.stocks].sort((a, b) => Math.abs(Number(b.changePct) || 0) - Math.abs(Number(a.changePct) || 0)).slice(0, 3);
  return `
    <div class="card"><p class="note">Items out</p><p class="hero-num num">${active.length}</p>
      <p class="note">${urgent.length ? `${urgent.length} item(s) due soon or overdue` : "Nothing due soon"}</p></div>
    <div class="section-head"><h2>Due soon / overdue</h2><button class="btn btn-ghost" type="button" data-goto="loans">Lending</button></div>
    ${urgent.length ? urgent.map(loanCard).join("") : emptyBox("Nothing is due soon.")}
    <div class="section-head"><h2>Latest deals</h2><button class="btn btn-ghost" type="button" data-goto="deals">View deal</button></div>
    ${latestDeals.length ? latestDeals.map(dealCard).join("") : emptyBox("No deals posted yet.")}
    <div class="section-head"><h2>Top movers</h2><button class="btn btn-ghost" type="button" data-goto="stock">View stocks</button></div>
    ${movers.length ? movers.map(stockCard).join("") : emptyBox("No stock data yet.")}`;
}
function renderLoans() {
  const active = state.loans.filter((l) => !l.returnedAt && l.status !== "returned");
  const history = state.loans.filter((l) => l.returnedAt || l.status === "returned");
  const items = state.items.map((item) => {
    const loan = activeLoanFor(item.id);
    return `<article class="card">
      <div class="row"><h3>${esc(item.name)}</h3><span class="badge ${loan ? "warn" : "brand"}">${loan ? "On loan" : "Available"}</span></div>
      ${item.note ? `<p class="note" class="group mt6">${esc(item.note)}</p>` : ""}
      <div class="row-actions">
        ${loan ? "" : `<button class="btn btn-primary" type="button" data-action="lend" data-id="${esc(item.id)}">Lend item</button>`}
        <button class="btn" type="button" data-action="edit-item" data-id="${esc(item.id)}">Edit</button>
        <button class="btn btn-danger" type="button" data-action="delete-item" data-id="${esc(item.id)}">Delete</button>
      </div></article>`;
  }).join("");
  return `
    <div class="section-head"><h2>Your items</h2><button class="btn btn-primary" type="button" data-action="add-item">Add item</button></div>
    ${state.items.length ? items : emptyBox("No items yet. Tap Add item to log your first one.")}
    <div class="section-head"><h2>On loan</h2></div>
    ${active.length ? active.map(loanCard).join("") : emptyBox("Nothing is out on loan right now.")}
    <div class="section-head"><h2>History</h2></div>
    ${history.length ? history.map(loanCard).join("") : emptyBox("No returns logged yet.")}`;
}
function renderDeals(list, emptyText) {
  return list.length ? list.map(dealCard).join("") : emptyBox(emptyText);
}
function renderStock() {
  const head = `<p class="note" class="mt6-10">Trend and bullish/bearish sentiment only. Not investment advice.</p>`;
  return head + (state.stocks.length ? state.stocks.map(stockCard).join("") : emptyBox("No stock data yet. Snapshots will appear here once updated."));
}
function renderMore() {
  const pkg = state.packages.map((p) => `<article class="card"><div class="row"><h3>${esc(p.title || p.tracking || "Packages")}</h3><span class="badge">${esc(p.status || "")}</span></div>
    <p class="note" class="group mt6">${esc(p.carrier || "")} ${esc(p.tracking || "")} · ${fmtTime(p.updatedAt || p.createdAt)}</p></article>`).join("");
  const mkt = state.marketplace.map((m) => { const url = safeUrl(m.url); return `<article class="card"><div class="row"><h3>${esc(m.title || "Listing")}</h3><span class="badge">${esc(m.status || "")}</span></div>
    <p class="note" class="group mt6">${money(m.price)} · ${fmtTime(m.updatedAt || m.createdAt)}</p>
    ${url ? `<div class="row-actions"><a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open listing</a></div>` : ""}</article>`; }).join("");
  return `
    <div class="section-head"><h2>Packages</h2></div>
    ${state.packages.length ? pkg : emptyBox("No packages posted yet.")}
    <div class="section-head"><h2>Marketplace</h2></div>
    ${state.marketplace.length ? mkt : emptyBox("No Marketplace listings posted yet.")}`;
}
function renderAll() {
  const pages = { home: renderHome, loans: renderLoans, deals: () => renderDeals(state.deals, "No fast deals right now. New deals will appear here when they are worth a look."),
    slow: () => renderDeals(state.slowDeals, "No slow deals right now. They only show up at a deep enough price."), stock: renderStock, more: renderMore };
  for (const [key, fn] of Object.entries(pages)) $(`[data-page="${key}"]`).innerHTML = fn();
}
function switchTab(tab) {
  $$(".nav-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === tab));
  $$(".tab-page").forEach((p) => { p.hidden = p.dataset.page !== tab; });
  $("#pageTitle").textContent = TITLES[tab][0];
  $("#pageSub").textContent = TITLES[tab][1];
  window.scrollTo({ top: 0 });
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
const dateVal = (v) => { const d = toDate(v); return d ? d.toISOString().slice(0, 10) : ""; };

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
function loanForm(loan = {}, presetItemId = "") {
  const today = new Date().toISOString().slice(0, 10);
  const options = state.items.map((i) => `<option value="${esc(i.id)}" ${(loan.itemId || presetItemId) === i.id ? "selected" : ""}>${esc(i.name)}</option>`).join("");
  const dlg = openSheet(loan.id ? "Edit loan" : "Lend / rent out", `
    <form id="loanForm" class="form-grid">
      <label>Item<select name="itemId" required>${options}</select></label>
      ${field("Borrower Facebook name", "borrowerName", "required maxlength=120", loan.borrowerName || "")}
      ${field("Phone", "phone", "type=tel inputmode=tel maxlength=30", loan.phone || "")}
      <div class="two">
        ${field("Lent date", "borrowedDate", "type=date required", dateVal(loan.borrowedDate) || today)}
        ${field("Due date", "dueDate", "type=date required", dateVal(loan.dueDate))}
      </div>
      <div class="two">
        ${field("Deposit ($)", "deposit", "type=number min=0 step=0.01 inputmode=decimal", loan.deposit ?? "")}
        ${field("Rental fee ($)", "rentalFee", "type=number min=0 step=0.01 inputmode=decimal", loan.rentalFee ?? "")}
      </div>
      <label>Notes<textarea name="note" maxlength="500">${esc(loan.note || "")}</textarea></label>
      <button class="btn btn-primary btn-block" type="submit">Save loan</button>
    </form>`);
  $("#loanForm", dlg).addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const num = (n) => { const v = fd.get(n); return v === "" || v === null ? null : Number(v); };
    const data = {
      itemId: String(fd.get("itemId")), borrowerName: String(fd.get("borrowerName")).trim(),
      phone: String(fd.get("phone") || "").trim(),
      borrowedDate: String(fd.get("borrowedDate")), dueDate: String(fd.get("dueDate")),
      deposit: num("deposit"), rentalFee: num("rentalFee"),
      note: String(fd.get("note") || "").trim(), updatedAt: fs.serverTimestamp(),
    };
    if (!loan.id) { data.status = "active"; data.returnedAt = null; }
    try {
      if (loan.id) await fs.updateDoc(fs.doc(db, "loans", loan.id), data);
      else await fs.addDoc(fs.collection(db, "loans"), { ...data, createdAt: fs.serverTimestamp() });
      dlg.close(); toast("Loan saved");
    } catch { toast("Could not save. Please try again."); }
  });
}

/* ---------- Actions ---------- */
document.addEventListener("click", async (e) => {
  const goto = e.target.closest("[data-goto]");
  if (goto) { switchTab(goto.dataset.goto); return; }
  const nav = e.target.closest(".nav-btn");
  if (nav) { switchTab(nav.dataset.tab); return; }
  const btn = e.target.closest("[data-action]");
  if (!btn || !db) return;
  const { action, id } = btn.dataset;
  try {
    if (action === "add-item") itemForm();
    else if (action === "edit-item") itemForm(state.items.find((i) => i.id === id) || {});
    else if (action === "delete-item") { if (confirm("Delete this item?")) { await fs.deleteDoc(fs.doc(db, "items", id)); toast("Item deleted"); } }
    else if (action === "lend") loanForm({}, id);
    else if (action === "edit-loan") loanForm(state.loans.find((l) => l.id === id) || {});
    else if (action === "delete-loan") { if (confirm("Delete this loan?")) { await fs.deleteDoc(fs.doc(db, "loans", id)); toast("Loan deleted"); } }
    else if (action === "return-loan") {
      await fs.updateDoc(fs.doc(db, "loans", id), { status: "returned", returnedAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() });
      toast("Marked as returned");
    }
  } catch { toast("That did not go through. Please try again."); }
});

/* ---------- Data ---------- */
function listen(collectionName, key, orderField = "createdAt") {
  const q = fs.query(fs.collection(db, collectionName), fs.orderBy(orderField, "desc"), fs.limit(100));
  return fs.onSnapshot(q, (snap) => {
    state[key] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderAll();
  }, () => toast("Could not load data. Check the Firestore rules."));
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
  db = fsMod.getFirestore(app);
  const provider = new authMod.GoogleAuthProvider();
  let unsubs = [];

  $("#signOutBtn").addEventListener("click", () => authMod.signOut(auth));

  authMod.onAuthStateChanged(auth, (user) => {
    unsubs.forEach((u) => u()); unsubs = [];
    state.user = user;
    if (!user) {
      showSignIn(async () => {
        try { await authMod.signInWithPopup(auth, provider); }
        catch (err) {
          if (String(err?.code || "").includes("popup")) await authMod.signInWithRedirect(auth, provider);
          else showSignIn(() => location.reload(), "Sign-in failed. Please try again.");
        }
      });
      return;
    }
    const email = String(user.email || "").toLowerCase();
    if (!user.emailVerified || !ownerEmails.map((x) => x.toLowerCase()).includes(email)) {
      showDenied(user.email || "", () => authMod.signOut(auth));
      return;
    }
    $("#gate").hidden = true; $("#app").hidden = false;
    renderAll(); switchTab("home");
    unsubs = [
      listen("items", "items"), listen("loans", "loans"), listen("deals", "deals"),
      listen("slowDeals", "slowDeals"), listen("stockSnapshots", "stocks", "updatedAt"),
      listen("packages", "packages"), listen("marketplace", "marketplace"),
    ];
  });
}
boot().catch(() => showSetup());
