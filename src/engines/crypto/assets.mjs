// Which crypto asset a request names. Takes a symbol (BTC, $ETH, BTC-USD, ETH/USD), a name (Bitcoin, Ether, Solana)
// or a whole question. The order: a short table of common names, then the Coinbase list of crypto assets, then the
// public CoinPaprika search, which ranks every coin by market value. When one symbol is used by more than one coin
// the coin with the largest market value is taken and the answer says so.
import { fetchJson } from '../cap/net.mjs';

export const COINBASE_LIST_URL = 'https://api.coinbase.com/v2/currencies/crypto';
export const PAPRIKA_SEARCH_URL = (q) => `https://api.coinpaprika.com/v1/search/?q=${encodeURIComponent(q)}&c=currencies&limit=10`;

const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9.$ ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Common names and old names people use. Each maps to the symbol traded today.
const ALIAS = {
  bitcoin: 'BTC', btc: 'BTC', xbt: 'BTC', sats: 'BTC',
  ethereum: 'ETH', ether: 'ETH', eth: 'ETH',
  solana: 'SOL', ripple: 'XRP', xrp: 'XRP', dogecoin: 'DOGE', doge: 'DOGE', cardano: 'ADA',
  tether: 'USDT', 'usd tether': 'USDT', 'tether usd': 'USDT', 'usd coin': 'USDC', usdc: 'USDC', 'circle usd': 'USDC',
  dai: 'DAI', 'paypal usd': 'PYUSD', 'first digital usd': 'FDUSD', 'ethena usde': 'USDE', usde: 'USDE',
  'wrapped bitcoin': 'WBTC', 'wrapped btc': 'WBTC', 'coinbase wrapped btc': 'CBBTC', 'coinbase wrapped bitcoin': 'CBBTC',
  'wrapped ether': 'WETH', 'wrapped ethereum': 'WETH', 'wrapped eth': 'WETH', 'lido staked ether': 'STETH', 'staked ether': 'STETH',
  'wrapped solana': 'WSOL',
  polkadot: 'DOT', litecoin: 'LTC', chainlink: 'LINK', avalanche: 'AVAX', polygon: 'POL', matic: 'POL', 'polygon ecosystem token': 'POL',
  'shiba inu': 'SHIB', shiba: 'SHIB', tron: 'TRX', toncoin: 'TON', 'the open network': 'TON', stellar: 'XLM', 'stellar lumens': 'XLM',
  'binance coin': 'BNB', bnb: 'BNB', 'bitcoin cash': 'BCH', 'ethereum classic': 'ETC', monero: 'XMR', cosmos: 'ATOM',
  uniswap: 'UNI', aave: 'AAVE', near: 'NEAR', 'near protocol': 'NEAR', aptos: 'APT', arbitrum: 'ARB', optimism: 'OP',
  sui: 'SUI', pepe: 'PEPE', hyperliquid: 'HYPE', filecoin: 'FIL', algorand: 'ALGO', tezos: 'XTZ', zcash: 'ZEC',
  hedera: 'HBAR', 'hedera hashgraph': 'HBAR', 'internet computer': 'ICP', render: 'RENDER', injective: 'INJ', celestia: 'TIA',
  kaspa: 'KAS', vechain: 'VET', bonk: 'BONK', 'dogwifhat': 'WIF', 'worldcoin': 'WLD', 'the graph': 'GRT', maker: 'MKR', sky: 'SKY',
  'official trump': 'TRUMP', 'trump coin': 'TRUMP', ondo: 'ONDO', jupiter: 'JUP', sei: 'SEI', stacks: 'STX', 'curve dao': 'CRV', curve: 'CRV',
};

// Fiat money and metals are not crypto assets. A request for one is refused, never priced.
const FIAT = new Set(['usd', 'eur', 'gbp', 'jpy', 'cny', 'cad', 'aud', 'chf', 'sek', 'nok', 'dkk', 'ngn', 'inr', 'krw', 'brl', 'mxn', 'zar', 'hkd', 'sgd', 'nzd', 'try', 'rub', 'xau', 'xag',
  'dollar', 'dollars', 'us dollar', 'us dollars', 'euro', 'euros', 'pound', 'pounds', 'pound sterling', 'sterling', 'yen', 'yuan', 'renminbi', 'naira', 'rupee', 'rupees', 'won', 'franc', 'swiss franc',
  'canadian dollar', 'australian dollar', 'krona', 'krone', 'peso', 'real', 'rand', 'lira', 'ruble', 'rouble', 'gold', 'silver', 'platinum', 'oil', 'crude oil']);

// The Coinbase list of crypto assets: symbol and name. Kept for six hours.
let list = null, listAt = 0, listP = null;
export async function coinbaseList() {
  if (list && Date.now() - listAt < 6 * 3600000) return list;
  if (listP) return listP;
  listP = (async () => {
    try {
      const { status, json } = await fetchJson(COINBASE_LIST_URL, 6000);
      if (status === 200 && json && Array.isArray(json.data) && json.data.length > 50) {
        const bySym = new Map(), byName = new Map();
        for (const c of json.data) {
          const code = String(c.code || '').toUpperCase();
          if (!code) continue;
          bySym.set(code, { sym: code, name: String(c.name || code) });
          const n = fold(c.name);
          if (n && !byName.has(n)) byName.set(n, code);
        }
        list = { bySym, byName }; listAt = Date.now();
      }
    } catch { /* keep the old list, or none */ }
    listP = null;
    return list;
  })();
  return listP;
}

// CoinPaprika search. -> [{ id, name, symbol, rank }] active coins, best market value first. null when the search is down.
async function paprika(q) {
  try {
    const { status, json } = await fetchJson(PAPRIKA_SEARCH_URL(q), 5000);
    if (status !== 200 || !json || !Array.isArray(json.currencies)) return null;
    return json.currencies.filter((c) => c.is_active !== false && c.rank > 0).sort((a, b) => a.rank - b.rank);
  } catch { return null; }
}

// Plain clean up of one asset string: "$ETH" "ETH-USD" "BTC/USDT" "Ethereum (ETH)" "eth price".
function cleanAsset(s) {
  let t = String(s || '').trim();
  const paren = /\(\s*\$?([A-Za-z0-9]{2,10})\s*\)/.exec(t);
  if (paren && !/^usd$/i.test(paren[1])) return { sym: paren[1].toUpperCase(), name: t.replace(paren[0], '').trim() };
  t = t.replace(/^\$/, '').replace(/(?<=\S)[\s/:-]+(?:usd|usdt|usdc|us dollars?)$/i, '').replace(/\b(?:price|token|coin|crypto)\b/gi, ' ').trim();
  return { text: t };
}

const isFiat = (t) => FIAT.has(fold(t));

// -> { sym, name, note?, paprikaId? } | { refuse: 'missing' | 'fiat' | 'unknown' } | { down: true }
export async function resolveAsset(raw) {
  const cb = await coinbaseList();
  const f0 = fold(String(raw || '').replace(/^\$/, ''));
  if (ALIAS[f0]) return named(ALIAS[f0], cb);
  if (cb && cb.byName.has(f0)) return named(cb.byName.get(f0), cb);
  // A pair written with no separator, such as BTCUSD or ETHUSDT.
  const glued = /^([a-z0-9]{2,8}?)(usdt|usdc|usd)$/i.exec(String(raw || '').trim());
  if (glued && !(cb && cb.bySym.has(String(raw).trim().toUpperCase()))) { const g = await resolveAsset(glued[1]); if (!g.refuse && !g.down) return g; }
  const c = cleanAsset(raw);
  if (c.sym) {
    const r = await bySymbol(c.sym, cb, c.name);
    if (r) return r;
    if (c.name) return resolveAsset(c.name);
    return { refuse: 'unknown' };
  }
  const t = c.text;
  if (!t) return { refuse: 'missing' };
  if (isFiat(t)) return { refuse: 'fiat' };
  const f = fold(t);
  if (ALIAS[f]) return named(ALIAS[f], cb);
  if (cb && cb.byName.has(f)) return named(cb.byName.get(f), cb);
  if (/^[a-z0-9]{2,10}$/i.test(t)) { const r = await bySymbol(t.toUpperCase(), cb); if (r) return r; }
  // A name nobody listed above: ask CoinPaprika and take the best ranked coin whose name matches.
  const hits = await paprika(t);
  if (hits === null) return cb ? { refuse: 'unknown' } : { down: true };
  const exact = hits.filter((h) => fold(h.name) === f || fold(h.symbol) === f);
  const pick = exact[0] || (hits[0] && fold(hits[0].name).startsWith(f) ? hits[0] : null);
  if (!pick) return { refuse: 'unknown' };
  const sym = String(pick.symbol).toUpperCase();
  const onCb = cb && cb.bySym.get(sym);
  return { sym, name: onCb ? onCb.name : pick.name, paprikaId: pick.id };
}

function named(sym, cb) {
  const onCb = cb && cb.bySym.get(sym);
  return { sym, name: onCb ? niceName(onCb.name, sym) : DEFAULT_NAME[sym] || sym };
}
const DEFAULT_NAME = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', XRP: 'XRP', DOGE: 'Dogecoin', ADA: 'Cardano', USDT: 'Tether', USDC: 'USD Coin', WBTC: 'Wrapped Bitcoin', WETH: 'Wrapped Ether', TRX: 'TRON', DAI: 'Dai', BNB: 'BNB' };
// Coinbase writes some names in a way people do not say. Keep a better name for the few that matter.
const niceName = (n, sym) => DEFAULT_NAME[sym] && /^[A-Z0-9 ]+$/.test(n) && n !== DEFAULT_NAME[sym] ? DEFAULT_NAME[sym] : n;

async function bySymbol(sym, cb, hintName) {
  if (FIAT.has(sym.toLowerCase())) return { refuse: 'fiat' };
  if (ALIAS[sym.toLowerCase()] && ALIAS[sym.toLowerCase()] !== sym) sym = ALIAS[sym.toLowerCase()];
  const onCb = cb && cb.bySym.get(sym);
  if (onCb) return { sym, name: niceName(onCb.name, sym) };
  if (DEFAULT_NAME[sym]) return { sym, name: DEFAULT_NAME[sym] };
  const hits = await paprika(sym);
  if (hits === null) return null;
  const same = hits.filter((h) => String(h.symbol).toUpperCase() === sym);
  if (!same.length) return null;
  let pick = same[0];
  if (hintName) { const h = same.find((x) => fold(x.name) === fold(hintName)); if (h) pick = h; }
  const note = same.length > 1 && pick === same[0]
    ? `More than one coin uses the symbol ${sym}. This is ${pick.name}, the one with the largest market value (rank ${pick.rank}).`
    : null;
  return { sym, name: pick.name, paprikaId: pick.id, ...(note ? { note } : {}) };
}

// Plain words that are also the names of small coins. Inside a sentence they are read as words, not coins.
const COMMON = new Set(['current', 'price', 'value', 'live', 'flow', 'request', 'status', 'origin', 'prime', 'spell', 'story', 'index', 'dash', 'amp', 'echo', 'time', 'today', 'right', 'what', 'much', 'worth', 'dollar', 'dollars', 'market', 'trading', 'token', 'coin', 'game', 'power', 'mask', 'function', 'moon', 'safe', 'magic', 'open', 'swell', 'zora']);

// Finds the asset inside a whole question. -> string to resolve, or null.
export async function assetFromQuestion(q) {
  const s = String(q || '').trim();
  if (!s) return null;
  const paren = /\(\s*\$?([A-Za-z0-9]{2,10})\s*\)/.exec(s);
  if (paren && !/^usd$/i.test(paren[1])) {
    const before = s.slice(0, paren.index).split(/\b(?:of|for|is|price|does)\b/i).pop().trim();
    return `${before} (${paren[1]})`.trim();
  }
  const f = ` ${fold(s)} `;
  // Longest known name or alias that appears as whole words.
  const cb = await coinbaseList();
  const byLen = (a, b) => b.length - a.length;
  for (const n of Object.keys(ALIAS).filter((n) => n.length >= 3).sort(byLen)) if (f.includes(` ${n} `)) return n;
  const cbNames = cb ? [...cb.byName.keys()].filter((n) => n.length >= 4 && !FIAT.has(n) && !COMMON.has(n)).sort(byLen) : [];
  for (const n of cbNames) if (f.includes(` ${n} `)) return n;
  const dollarSym = /\$([A-Za-z][A-Za-z0-9]{1,9})\b/.exec(s);
  if (dollarSym) return dollarSym[1];
  const caps = s.match(/\b[A-Z][A-Z0-9]{1,9}\b/g) || [];
  for (const c of caps) if (!/^(USD|US|UTC|GMT|ETF|API|NOW|THE|WHAT|IS|IN|OF|PRICE)$/.test(c) && cb && cb.bySym.has(c)) return c;
  const m = /\b(?:price|value|worth|cost)\s+(?:of|for)\s+(?:one\s+|a\s+|1\s+)?([A-Za-z0-9 .]+?)(?:\s+(?:in|to|right|now|today|currently|at)\b|[?.!,]|$)/i.exec(s)
    || /\b(?:is|does)\s+(?:one\s+|a\s+|1\s+)?([A-Za-z0-9 .]+?)\s+(?:trading|worth|cost|going|selling|priced|at)\b/i.exec(s)
    || /^(?:current\s+)?([A-Za-z0-9 .]+?)\s+price\b/i.exec(s);
  if (m) { const t = m[1].replace(/^(?:the|current|latest|live)\s+/i, '').trim(); if (t && !/^(?:(?:what|whats|is|the|a|an|current|latest|live|how|much|it|this|that|today|now|right)\s*)+$/i.test(t)) return t; }
  for (const c of caps) if (!/^(USD|US|UTC|GMT|WHAT|IS|IN|OF|THE)$/.test(c)) return c;
  return null;
}
