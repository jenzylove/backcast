// Sources for the US share price engine.
// Main: the public Yahoo Finance chart feed. Cross check and labelled fallback: the public Nasdaq quote feed.
// Both are the same feeds, with the same access pattern, that src/engines/cap/us.mjs already reads.
// A quote is cached for 15 seconds and shared between callers who ask at the same time (single flight).
import { fetchJson, fetchJsonFast, within, Cache } from '../cap/net.mjs';

export const YAHOO_URL = (sym) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1m`;
// The feed's second host serves the same record. It is asked when the first has not answered in 700 ms.
const YAHOO_URL2 = (sym) => YAHOO_URL(sym).replace('query1.', 'query2.');
export const NASDAQ_URL = (sym, cls = 'stocks') => `https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/info?assetclass=${cls}`;
export const QUOTE_TTL = 15000;
// ms the Nasdaq cross check may take after the main feed has answered. It was started at the same moment as the
// main read, so it has had that time as well. A check that is slower than this is left out of the answer.
const CHECK_GRACE = 300;
const nasdaqSym = (sym) => sym.replace(/-([A-Z])$/, '.$1');
export const toNasdaqSym = nasdaqSym;

// Main feed. -> { kind: 'ok', ... } | { kind: 'notfound' } | { kind: 'down' }
// 'ok' carries the raw meta fields; the service decides whether the security is one we can price.
async function yahoo(sym) {
  let got;
  try { got = await fetchJsonFast([YAHOO_URL(sym), YAHOO_URL2(sym)], 5000, 700); } catch { return { kind: 'down' }; }
  const { status, json } = got;
  const err = json && json.chart && json.chart.error;
  const m = json && json.chart && json.chart.result && json.chart.result[0] && json.chart.result[0].meta;
  if (m) return { kind: 'ok', meta: m };
  if (status === 404 || (err && /not found|no data/i.test(`${err.code} ${err.description}`))) return { kind: 'notfound' };
  return { kind: 'down' };
}

// Second source. Count only real failures (network, block, server error) toward the pause, never "no such symbol".
let misses = 0, offUntil = 0;
async function nasdaqOne(sym, cls) {
  if (Date.now() < offUntil) return { kind: 'down' };
  let got;
  try { got = await fetchJson(NASDAQ_URL(nasdaqSym(sym), cls), 6000); } catch { got = null; }
  const j = got && got.json;
  const d = j && j.data;
  if (d && d.primaryData) {
    misses = 0;
    const p = d.primaryData;
    const price = Number(String(p.lastSalePrice || '').replace(/[$,]/g, ''));
    if (!(price > 0)) return { kind: 'noprice' };
    const num = (s) => { const v = Number(String(s ?? '').replace(/[$,%+]/g, '')); return Number.isFinite(v) && String(s ?? '').trim() !== '' ? v : null; };
    return { kind: 'ok', price, netChange: num(p.netChange), changePct: num(p.percentageChange), stamp: String(p.lastTradeTimestamp || ''), status: d.marketStatus || '', company: String(d.companyName || ''), exchange: String(d.exchange || ''), cls };
  }
  if (got && j && j.status && Array.isArray(j.status.bCodeMessage) && j.status.bCodeMessage.length) { misses = 0; return { kind: 'notfound' }; }
  if (++misses >= 3) { offUntil = Date.now() + 5 * 60000; misses = 0; }
  return { kind: 'down' };
}
async function nasdaq(sym, order) {
  let last = { kind: 'notfound' };
  for (const cls of order) { last = await nasdaqOne(sym, cls); if (last.kind === 'ok' || last.kind === 'down') return last; }
  return last;
}

const cache = new Cache(1000, QUOTE_TTL * 4);
const inflight = new Map();
// -> { yh, nd, fetchedMs }. yh: main feed result. nd: Nasdaq result or null (only waited for a short moment once the main feed has answered).
export function getQuote(sym, nowMs = Date.now()) {
  const hit = cache.get(sym);
  if (hit && nowMs - hit.t < QUOTE_TTL && nowMs >= hit.t) return hit.p;
  const live = inflight.get(sym);
  if (live && nowMs - live.t < QUOTE_TTL && nowMs >= live.t) return live.p;
  const ndP = nasdaq(sym, ['stocks']);
  const p = yahoo(sym).then(async (yh) => {
    let nd;
    if (yh.kind === 'down') { nd = await ndP; if (nd && nd.kind === 'notfound') nd = await nasdaq(sym, ['etf']); } // the only price left, so wait for it
    else {
      nd = await within(ndP, CHECK_GRACE);
      const isEtf = yh.kind === 'ok' && yh.meta.instrumentType === 'ETF';
      if (isEtf && nd && nd.kind === 'notfound') nd = await within(nasdaq(sym, ['etf']), CHECK_GRACE);
    }
    return { yh, nd: nd || null, fetchedMs: Date.now() };
  });
  inflight.set(sym, { t: nowMs, p });
  p.then((v) => {
    inflight.delete(sym);
    if (v.yh.kind === 'down' && !(v.nd && v.nd.kind === 'ok')) return; // do not keep a failure
    cache.set(sym, { t: nowMs, p: Promise.resolve(v) });
  }, () => inflight.delete(sym));
  return p;
}
