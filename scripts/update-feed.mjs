// Build data/feed.json from the Muse Space dashboard export.
//
// How to refresh (Muse runs this; the feed is NOT live on its own):
//   1. Call the personal-dashboard Space action "getdashboard" (its daily
//      8:23am PT refresh already fetched deals + stocks).
//   2. Save that JSON OUTSIDE this repo, e.g. /tmp/space-dashboard.json.
//      It contains rentals/phone numbers, so it must never be committed.
//   3. node scripts/update-feed.mjs /tmp/space-dashboard.json
//   4. Deploy data/feed.json with the site.
//
// Safety: allowlist only. This script reads deals + stocks and copies just
// the public listing fields below. Rentals, phone numbers, personal deal
// thresholds and secrets cannot pass through, even if the export has them.
import { readFileSync, writeFileSync } from "node:fs";

const input = process.argv[2];
if (!input) { console.error("Usage: node scripts/update-feed.mjs /tmp/space-dashboard.json"); process.exit(1); }
const raw = JSON.parse(readFileSync(input, "utf8"));
const data = raw.data ?? raw;

const text = (v, max) => String(v ?? "").slice(0, max);
const cents = (v) => (Number.isFinite(Number(v)) && v !== null ? Number(v) / 100 : null);
function cleanUrl(u) {
  try {
    const x = new URL(String(u));
    if (x.protocol !== "https:" || x.username || x.password) return "";
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|fs$|ref$|aff)/.test(k)) x.searchParams.delete(k);
    return x.href;
  } catch { return ""; }
}
const deal = (d) => ({
  title: text(d.title, 200), price: cents(d.priceCents), originalPrice: cents(d.originalCents),
  discountPct: Number.isFinite(Number(d.discountPct)) && d.discountPct !== null ? Math.round(Number(d.discountPct)) : null,
  source: text(d.source, 80), status: text(d.status, 40), url: cleanUrl(d.sourceUrl),
  note: text(d.note, 500), createdAt: text(d.foundAt, 40), updatedAt: text(d.foundAt, 40),
});
const seen = new Set();
const deals = [], slowDeals = [];
for (const d of Array.isArray(data.deals) ? data.deals : []) {
  const key = `${d.kind}|${String(d.title).toLowerCase().replace(/[^a-z0-9]/g, "")}|${d.priceCents}`;
  const urlKey = `${d.kind}|${cleanUrl(d.sourceUrl)}|${d.priceCents}`;
  if (seen.has(key) || seen.has(urlKey)) continue;
  seen.add(key); seen.add(urlKey);
  (d.kind === "slow" ? slowDeals : deals).push(deal(d));
}
/* The Space export has no P/E, so carry the ratio already checked into the
   current feed forward by symbol instead of wiping it on every refresh.
   A fresh peRatio in the export wins when one ever appears. */
const previousPe = new Map();
try {
  const previous = JSON.parse(readFileSync(new URL("../data/feed.json", import.meta.url), "utf8"));
  for (const s of Array.isArray(previous.stockSnapshots) ? previous.stockSnapshots : []) {
    if (Number.isFinite(Number(s.peRatio)) && Number(s.peRatio) > 0) {
      previousPe.set(String(s.symbol || "").toUpperCase(), {
        peRatio: Number(s.peRatio), peSource: text(s.peSource, 80), peAsOf: text(s.peAsOf, 40),
      });
    }
  }
} catch { /* first run or unreadable feed: no P/E to carry forward */ }
const stockSnapshots = (Array.isArray(data.stocks) ? data.stocks : []).filter((s) => !s.error).map((s) => {
  const series = (s.history || []).map((h) => Number(h.close)).filter(Number.isFinite);
  if (Number.isFinite(Number(s.price))) series.push(Number(s.price));
  const changePct = Number.isFinite(Number(s.changePercent)) ? Number(s.changePercent) : null;
  const pe = Number.isFinite(Number(s.peRatio)) && Number(s.peRatio) > 0
    ? { peRatio: Number(s.peRatio), peSource: text(s.peSource, 80), peAsOf: text(s.peAsOf, 40) }
    : previousPe.get(String(s.symbol || "").toUpperCase()) || {};
  return {
    symbol: text(s.symbol, 12), name: text(s.name, 80), price: Number(s.price) || null,
    changePct, trend: changePct >= 0 ? "up" : "down",
    sentiment: changePct >= 0 ? "Bullish" : "Bearish",
    series: series.slice(-60), ...pe, source: "Finnhub", note: text(s.name, 120),
    createdAt: text(s.asOf, 40), updatedAt: text(s.fetchedAt || s.asOf, 40),
  };
});
const feed = {
  updatedAt: data.dealsStatus?.asOf || new Date().toISOString(),
  deals, slowDeals, stockSnapshots,
};
const out = new URL("../data/feed.json", import.meta.url);
writeFileSync(out, JSON.stringify(feed, null, 2) + "\n");
console.log(`feed.json: ${deals.length} deals, ${slowDeals.length} slow deals, ${stockSnapshots.length} stocks, updatedAt ${feed.updatedAt}`);
