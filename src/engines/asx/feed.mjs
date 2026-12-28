// Sources for the ASX engine. Exchange feed first. A second public source is used only as a cross check
// and as a labelled fallback. Quotes are cached for 20 seconds in memory.
import { getText } from '../../lib/http.mjs';
import { splitCsvLine } from '../../lib/csv.mjs';

const UA = 'backcast/0.1 (public data client)';
export const HEADER_URL = (code) => `https://asx.api.markitdigital.com/asx-research/1.0/companies/${encodeURIComponent(code)}/header`;
export const LIST_URL = 'https://www.asx.com.au/asx/research/ASXListedCompanies.csv';
const CHECK_URL = (code) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(code)}.AX?interval=1d&range=5d`;
export const QUOTE_TTL = 20000;
const CHECK_GRACE = 1500; // ms the second source may take after the exchange has answered
const CACHE_MAX = 2000;   // quotes held in memory
const DAY = 86400000;

async function getJsonQuick(url, timeoutMs) {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { status: res.status, json };
}

// Exchange feed. Returns { kind: 'ok', ... } | { kind: 'notfound' } | { kind: 'noprice' } | { kind: 'down' }
async function exchange(code) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { status, json } = await getJsonQuick(HEADER_URL(code), 5000);
      if (json && json.data && json.data.symbol) {
        const d = json.data;
        if (typeof d.priceLast !== 'number' || !(d.priceLast > 0)) return { kind: 'noprice', name: d.displayName };
        return { kind: 'ok', last: d.priceLast, change: d.priceChange, changePct: d.priceChangePercent, name: d.displayName, symbol: d.symbol, status: d.statusCode || '', volume: d.volume, raw: d };
      }
      // Only a clear "no such symbol" reply counts as not found. A block or a rate limit counts as down.
      if (status === 404 || (status === 400 && json && json.error && /not found/i.test(json.error.message || ''))) return { kind: 'notfound' };
    } catch { /* retry once */ }
  }
  return { kind: 'down' };
}

// Second source. Never required. Null when it does not answer.
// After three misses in a row it is left alone for five minutes, so a blocked second source never slows answers.
let checkMisses = 0, checkOffUntil = 0;
async function check(code) {
  if (Date.now() < checkOffUntil) return null;
  const got = await checkOnce(code);
  if (got) checkMisses = 0;
  else if (++checkMisses >= 3) { checkOffUntil = Date.now() + 5 * 60000; checkMisses = 0; }
  return got;
}
async function checkOnce(code) {
  try {
    const { json } = await getJsonQuick(CHECK_URL(code), 3500);
    const r = json && json.chart && json.chart.result && json.chart.result[0];
    if (!r || !r.meta || typeof r.meta.regularMarketPrice !== 'number' || r.meta.currency !== 'AUD') return null;
    const ts = r.timestamp || [], closes = (r.indicators && r.indicators.quote && r.indicators.quote[0] && r.indicators.quote[0].close) || [];
    let prev = null;
    const day = (t) => Math.floor((t + 39600) / 86400);
    for (let i = ts.length - 1; i >= 0; i--) if (day(ts[i]) < day(r.meta.regularMarketTime) && typeof closes[i] === 'number') { prev = closes[i]; break; }
    return { price: r.meta.regularMarketPrice, timeMs: r.meta.regularMarketTime * 1000, name: r.meta.longName || null, prev, changePct: typeof r.meta.regularMarketChangePercent === 'number' ? r.meta.regularMarketChangePercent : null };
  } catch { return null; }
}

const cache = new Map();
// -> { ex, ck } where ex is the exchange result and ck the cross check (or null)
export function getQuote(code, nowMs = Date.now()) {
  const hit = cache.get(code);
  if (hit && nowMs - hit.t < QUOTE_TTL && nowMs >= hit.t) return hit.p;
  // Both sources are asked at once. The answer waits for the exchange. The second source gets a short
  // grace period after that, unless the exchange is down, in which case it is the only price left.
  const ckP = check(code);
  const p = exchange(code).then(async (ex) => {
    const ck = ex.kind === 'down' ? await ckP : await Promise.race([ckP, new Promise((r) => setTimeout(() => r(null), CHECK_GRACE))]);
    return { ex, ck, fetchedMs: Date.now() };
  });
  cache.set(code, { t: nowMs, p });
  if (cache.size > CACHE_MAX) for (const k of cache.keys()) { if (cache.size <= CACHE_MAX / 2) break; cache.delete(k); }
  p.then((v) => { if (v.ex.kind === 'down' && !v.ck) cache.delete(code); });
  return p;
}

// Official list of listed companies, cached for a day on disk and in memory.
let listMem = null;
export async function getList() {
  if (listMem && Date.now() - listMem.t < DAY) return listMem.rows;
  try {
    const { text } = await getText(LIST_URL, { ttlMs: DAY, timeoutMs: 15000 });
    const rows = [];
    for (const line of text.split(/\r?\n/).slice(2)) {
      const c = splitCsvLine(line);
      if (c.length >= 2 && c[0] && c[1] && c[1] !== 'ASX code') rows.push({ name: c[0], code: c[1].toUpperCase() });
    }
    if (rows.length > 500) { listMem = { t: Date.now(), rows }; return rows; }
  } catch { /* use what we have */ }
  return listMem ? listMem.rows : [];
}
