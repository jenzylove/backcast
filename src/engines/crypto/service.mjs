// Current price of a crypto asset in US dollars.
// Main source: the public Coinbase spot price (the source most of the best scoring miners on this topic read).
// Cross check, read at the same moment: the last trade on the Kraken public ticker, published as check_price.
// When Coinbase has no USD price for the asset, Kraken answers, then the CoinPaprika ticker, each labelled as such.
// Never averaged, never estimated.
import { fetchJson, fetchJsonFast, within } from '../cap/net.mjs';
import { resolveAsset, assetFromQuestion, coinbaseList } from './assets.mjs';
import { isoZ } from '../../lib/time.mjs';

export const COINBASE_SPOT_URL = (sym) => `https://api.coinbase.com/v2/prices/${encodeURIComponent(sym)}-USD/spot`;
export const KRAKEN_URL = (sym) => `https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(sym)}USD`;
export const PAPRIKA_TICKER_URL = (id) => `https://api.coinpaprika.com/v1/tickers/${encodeURIComponent(id)}?quotes=USD`;
const COINBASE_PAGE = (sym, name) => `https://www.coinbase.com/price/${encodeURIComponent(String(name || sym).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''))}`;
const KRAKEN_PAGE = (sym) => `https://pro.kraken.com/app/trade/${sym.toLowerCase()}-usd`;
const PAPRIKA_PAGE = (id) => `https://coinpaprika.com/coin/${id}/`;
// Kraken writes a few symbols its own way. It also accepts the common symbol for most pairs.
const KRAKEN_SYM = { BTC: 'XBT', DOGE: 'XDG' };

const REFUSAL = {
  missing: [400, 'Name a cryptocurrency to get its price, for example Bitcoin, ETH or Solana.'],
  unknown: [404, 'No cryptocurrency matched that name or symbol, so there is no price to give.'],
  fiat: [404, 'That is a national currency or a metal, not a cryptocurrency, so this service does not price it.'],
  no_price: [404, 'No public market quotes that asset in US dollars right now, so there is no price to give.'],
  unreachable: [503, 'The crypto price sources did not respond. Please try again shortly.'],
};
export const refusal = (reason) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason } }; };

const pad = (n) => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const sigRound = (v, s) => { if (!(v > 0)) return v; const d = Math.max(0, s - 1 - Math.floor(Math.log10(v))); return Math.round(v * 10 ** d) / 10 ** d; };
// 94215.32 -> "94,215.32" ; 0.048787 -> "0.048787" ; 0.0000123 -> "0.0000123"
export function fmtUsd(v) {
  if (v >= 1) return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: v >= 1000 ? 2 : 4 }).replace(/(\.\d\d\d*?)0+$/, '$1');
  const r = sigRound(v, 5);
  return r.toFixed(Math.max(2, 4 - Math.floor(Math.log10(r)))).replace(/0+$/, '').replace(/\.$/, '');
}
const say = (s) => String(s).replace(/(?<=[A-Za-z0-9])[-\u2010-\u2015](?=[A-Za-z0-9])/g, ' ');

// -> { kind: 'ok', price } | { kind: 'none' } | { kind: 'down' }
async function coinbase(sym) {
  let g;
  try { g = await fetchJsonFast(COINBASE_SPOT_URL(sym), 5000, 900); } catch { return { kind: 'down' }; }
  const a = g.json && g.json.data && Number(g.json.data.amount);
  if (g.status === 200 && a > 0 && String(g.json.data.currency).toUpperCase() === 'USD') return { kind: 'ok', price: a };
  if (g.status === 404 || g.status === 400) return { kind: 'none' };
  return { kind: 'down' };
}
async function kraken(sym) {
  const ks = KRAKEN_SYM[sym] || sym;
  let g;
  try { g = await fetchJson(KRAKEN_URL(ks), 5000); } catch { return { kind: 'down' }; }
  const r = g.json && g.json.result;
  if (r && typeof r === 'object') {
    const k = Object.keys(r)[0];
    const last = k && r[k].c && Number(r[k].c[0]);
    if (last > 0) return { kind: 'ok', price: last, pair: k };
  }
  if (g.json && Array.isArray(g.json.error) && g.json.error.some((e) => /Unknown asset pair/i.test(e))) return { kind: 'none' };
  return { kind: 'down' };
}
async function paprikaTicker(id) {
  let g;
  try { g = await fetchJson(PAPRIKA_TICKER_URL(id), 5000); } catch { return { kind: 'down' }; }
  const p = g.json && g.json.quotes && g.json.quotes.USD && Number(g.json.quotes.USD.price);
  if (g.status === 200 && p > 0) return { kind: 'ok', price: p, at: Date.parse(g.json.last_updated) || null };
  return g.status === 404 ? { kind: 'none' } : { kind: 'down' };
}

// A price is shared for 10 seconds between callers asking at the same moment.
const cache = new Map();
function quotes(sym) {
  const hit = cache.get(sym);
  if (hit && Date.now() - hit.t < 10000) return hit.p;
  const krP = kraken(sym);
  const p = coinbase(sym).then(async (cb) => {
    const kr = cb.kind === 'ok' ? await within(krP, 1200) : await krP;
    return { cb, kr: kr || null, fetchedMs: Date.now() };
  });
  cache.set(sym, { t: Date.now(), p });
  p.then((v) => { if (v.cb.kind !== 'ok') cache.delete(sym); if (cache.size > 500) cache.delete(cache.keys().next().value); }, () => cache.delete(sym));
  return p;
}

// q: { asset, question }. asset may be a symbol or a name; question is the whole request as asked.
export async function cryptoPrice(q) {
  q = q || {};
  const assetIn = String(q.asset || q.symbol || q.coin || '').slice(0, 120).trim();
  const question = String(q.question || '').slice(0, 600).trim();
  let r = null;
  try {
    if (assetIn) r = await resolveAsset(assetIn);
    if ((!r || r.refuse === 'unknown' || r.refuse === 'missing') && question) {
      const t = await assetFromQuestion(question);
      if (t) { const r2 = await resolveAsset(t); if (!r2.refuse || !r || r.refuse === 'missing') r = r2; }
    }
  } catch { return { ...refusal('unreachable'), internal: 'asset lookup threw' }; }
  if (!r) return { ...refusal('missing'), internal: 'nothing named' };
  if (r.down) return { ...refusal('unreachable'), internal: 'asset lists down' };
  if (r.refuse) return { ...refusal(r.refuse), internal: `resolve: ${r.refuse} for ${assetIn || question}` };

  const { sym, name } = r;
  let got;
  try { got = await quotes(sym); } catch { return { ...refusal('unreachable'), internal: 'quote threw' }; }
  const { cb, kr } = got;
  const limitations = [];
  if (r.note) limitations.push(r.note);
  let price, source, url, confidence, checkPrice = null, gap = null, asOfMs = got.fetchedMs, fallback = null;

  if (cb.kind === 'ok') {
    price = cb.price; source = 'Coinbase'; url = COINBASE_PAGE(sym, name);
    if (kr && kr.kind === 'ok') {
      checkPrice = kr.price;
      gap = Math.round((Math.abs(price - checkPrice) / price) * 10000) / 100;
    }
    confidence = gap == null ? 0.93 : gap <= 0.5 ? 0.97 : gap <= 2 ? 0.9 : 0.8;
    if (gap != null && gap > 0.5) limitations.push(`The last Kraken trade is ${gap} percent away from the Coinbase price. The figure given is the Coinbase price.`);
  } else if (kr && kr.kind === 'ok') {
    price = kr.price; source = 'Kraken'; url = KRAKEN_PAGE(sym); confidence = 0.85; fallback = 'Kraken';
    limitations.push(cb.kind === 'none' ? 'Coinbase does not quote this asset in US dollars, so this is the last trade on Kraken.' : 'Coinbase did not answer, so this is the last trade on Kraken.');
  } else {
    let id = r.paprikaId;
    if (!id) {
      // Look the coin up once on CoinPaprika so it can be priced from there.
      try { const { json } = await fetchJson(`https://api.coinpaprika.com/v1/search/?q=${encodeURIComponent(sym)}&c=currencies&limit=10`, 5000); const hit = (json && json.currencies || []).filter((c) => String(c.symbol).toUpperCase() === sym && c.rank > 0).sort((a, b) => a.rank - b.rank)[0]; id = hit && hit.id; } catch { /* none */ }
    }
    const pk = id ? await paprikaTicker(id) : { kind: 'none' };
    if (pk.kind !== 'ok') {
      const down = cb.kind === 'down' && (!kr || kr.kind === 'down') && pk.kind !== 'none';
      return { ...refusal(down ? 'unreachable' : 'no_price'), internal: `cb ${cb.kind} kr ${kr && kr.kind} pk ${pk.kind} for ${sym}` };
    }
    price = pk.price; source = 'CoinPaprika'; url = PAPRIKA_PAGE(id); confidence = 0.8; fallback = 'CoinPaprika';
    if (pk.at) asOfMs = pk.at;
    limitations.push('Neither Coinbase nor Kraken quotes this asset in US dollars, so this is the CoinPaprika average across markets, updated every few minutes.');
  }
  if (/^(USDT|USDC|DAI|PYUSD|FDUSD|USDE|USDS|TUSD|GUSD|USDP)$/.test(sym)) limitations.push('This is a stablecoin meant to hold one US dollar. The figure is its market price, which can sit a little above or below one dollar.');
  if (/^(WBTC|WETH|CBBTC|WSOL|STETH|CBETH)$/.test(sym)) limitations.push('This is a wrapped or staked token. It is priced as itself, not as the asset it tracks.');

  const t = new Date(asOfMs);
  const when = `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())} UTC on ${t.getUTCDate()} ${MON[t.getUTCMonth()]} ${t.getUTCFullYear()}`;
  const answer = `${say(name)} (${sym}) is ${fmtUsd(price)} US dollars, as of ${when}, from ${source}.${fallback ? ` Coinbase has no US dollar price for it right now, so the price is from ${fallback}.` : ''}`;
  return {
    status: 200,
    body: {
      answer,
      verdict: answer.split(/(?<=\.)\s/)[0],
      // confidence by a fixed rule: 0.97 Coinbase with Kraken within 0.5 percent, 0.93 Coinbase with no Kraken reading,
      // 0.9 Kraken 0.5 to 2 percent away, 0.8 further away; 0.85 Kraken alone; 0.8 CoinPaprika alone.
      confidence,
      price_usd: price,
      asset: sym,
      symbol: sym,
      name,
      currency: 'USD',
      as_of: isoZ(asOfMs),
      check_price: checkPrice,
      check_source: checkPrice != null ? 'Kraken last trade' : null,
      check_gap_percent: gap,
      source_name: source === 'Coinbase' ? 'Coinbase public spot price' : source === 'Kraken' ? 'Kraken public ticker, last trade' : 'CoinPaprika public ticker',
      source_url: url,
      fetched_at: isoZ(got.fetchedMs),
      limitations,
    },
  };
}

export async function warm() { await coinbaseList(); }
