// Coins and tokens. The figure comes from CoinPaprika. A second public source is read only as a cross check,
// never averaged. The whole crypto market comes from CoinPaprika's global figure.
import { getText } from '../../lib/http.mjs';
import { fetchJson, Cache, DAY, sideSource, within } from './net.mjs';

const LIST_URL = 'https://api.coinpaprika.com/v1/coins';
export const TICKER_URL = (id) => `https://api.coinpaprika.com/v1/tickers/${encodeURIComponent(id)}`;
export const PAGE_URL = (id) => `https://coinpaprika.com/coin/${encodeURIComponent(id)}/`;
export const GLOBAL_URL = 'https://api.coinpaprika.com/v1/global';
const SEARCH_URL = (q) => `https://api.coinpaprika.com/v1/search/?q=${encodeURIComponent(q)}&c=currencies&limit=10`;
export const CHECK_URL = (sym) => `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&symbols=${encodeURIComponent(sym.toLowerCase())}`;
const CHECK_GRACE = 1500;

// Trimmed coin list: active, ranked coins only, four fields each.
let coins = null, byName = null, byNorm = null, bySym = null, symList = null, symCount = null, listP = null;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
async function loadList() {
  const { text } = await getText(LIST_URL, { ttlMs: DAY, timeoutMs: 25000 });
  let arr = JSON.parse(text);
  const keep = [];
  for (const c of arr) if (c && c.is_active && c.rank > 0) keep.push({ id: c.id, name: c.name, symbol: String(c.symbol || '').toUpperCase(), rank: c.rank });
  arr = null;
  if (keep.length < 1000) throw new Error('short list');
  keep.sort((a, b) => a.rank - b.rank);
  byName = new Map(); byNorm = new Map(); bySym = new Map(); symList = new Map(); symCount = new Map();
  for (const c of keep) {
    const n = c.name.toLowerCase();
    if (!byName.has(n)) byName.set(n, c);
    const k = norm(c.name);
    if (k && !byNorm.has(k)) byNorm.set(k, c);
    if (!bySym.has(c.symbol)) bySym.set(c.symbol, c);
    if (!symList.has(c.symbol)) symList.set(c.symbol, []);
    symList.get(c.symbol).push(c);
    symCount.set(c.symbol, (symCount.get(c.symbol) || 0) + 1);
  }
  coins = keep;
  return true;
}
export function warmTokens() { if (!listP) listP = loadList().catch((e) => { listP = null; throw e; }); return listP; }
export const tokensReady = () => !!coins;
// How many listed coins share a ticker. Null when the list is not loaded.
export const tickerUsers = (sym) => (symCount ? symCount.get(String(sym).toUpperCase()) || 0 : null);

const search = new Cache(300, DAY);
// Used only when the coin list could not be loaded. -> { byName, bySym } for this one query
async function searchCoins(q) {
  const hit = search.get(q);
  if (hit) return hit;
  const { status, json } = await fetchJson(SEARCH_URL(q), 6000);
  if (status !== 200 || !json) throw Object.assign(new Error('search ' + status), { unreachable: true });
  const list = (json.currencies || []).filter((c) => c.is_active && c.rank > 0).sort((a, b) => a.rank - b.rank)
    .map((c) => ({ id: c.id, name: c.name, symbol: String(c.symbol || '').toUpperCase(), rank: c.rank }));
  return search.set(q, list);
}

// kind: 'name' (exact coin name) or 'symbol'. -> coin | null
export async function findCoin(text, kind) {
  const t = String(text || '').trim();
  if (!t || t.length > 60) return null;
  if (coins) {
    if (kind === 'name') {
      const k = norm(t);
      // Exact name, then the same letters ignoring spaces and marks ("Shiba-Inu"), then with a trailing "coin" or "token" taken off.
      return byName.get(t.toLowerCase()) || byNorm.get(k) || byNorm.get(k.replace(/(?:coin|token)$/, '')) || null;
    }
    return bySym.get(t.toUpperCase()) || null;
  }
  const list = await searchCoins(t);
  return list.find((c) => (kind === 'name' ? c.name.toLowerCase() === t.toLowerCase() : c.symbol === t.toUpperCase())) || null;
}

// Every listed coin that uses a ticker, best rank first. Empty when the list is not loaded or the ticker is unused.
export const coinsWithSymbol = (sym) => (symList ? symList.get(String(sym).toUpperCase()) || [] : []);

const tickers = new Cache(500, 60000);
const check = sideSource();
async function crossCheck(coin) {
  return check.run(async () => {
    const { status, json } = await fetchJson(CHECK_URL(coin.symbol), 6000);
    if (status !== 200 || !Array.isArray(json)) return null;
    const same = json.filter((x) => String(x.name || '').toLowerCase() === coin.name.toLowerCase() && typeof x.market_cap === 'number' && x.market_cap > 0);
    if (same.length !== 1) return { none: true };
    return { cap: same[0].market_cap, at: same[0].last_updated || null };
  });
}

// -> { ok: true, t: ticker json, ck } | { ok: false, reason }
export async function coinTicker(coin) {
  const key = coin.id;
  const hit = tickers.get(key);
  if (hit) return hit;
  const ckP = crossCheck(coin);
  let r;
  try { r = await fetchJson(TICKER_URL(coin.id), 6000); } catch { return { ok: false, reason: 'unreachable' }; }
  if (r.status === 404) return { ok: false, reason: 'no_figure' };
  if (r.status !== 200 || !r.json || !r.json.quotes) return { ok: false, reason: 'unreachable' };
  const ck = await within(ckP, CHECK_GRACE);
  const out = { ok: true, t: r.json, ck: ck && !ck.none ? ck : null };
  return tickers.set(key, out);
}

export async function cryptoGlobal() {
  try {
    const { status, json } = await fetchJson(GLOBAL_URL, 6000);
    if (status !== 200 || !json || typeof json.market_cap_usd !== 'number') return { ok: false, reason: 'unreachable' };
    return { ok: true, g: json };
  } catch { return { ok: false, reason: 'unreachable' }; }
}
