// Turns the words a caller used into national currency codes. Codes in any case, plain names
// ("Canadian dollar", "krona", "yen", "pound sterling"), and whole questions.
// Currency names come from the runtime's own ISO 4217 name list, so the set follows the standard.
const CODES = new Set(Intl.supportedValuesOf('currency'));
const dn = new Intl.DisplayNames('en', { type: 'currency' });

// Currencies the euro replaced. They have no live rate any more.
export const RETIRED = new Set('ATS BEF CYP DEM EEK ESP FIM FRF GRD HRK IEP ITL LTL LUF LVL MTL NLG PTE SIT SKK'.split(' '));
export const METALS = new Set(['XAU', 'XAG', 'XPT', 'XPD', 'XDR']);
export const CRYPTO = new Set('BTC ETH USDT USDC SOL XRP DOGE BNB ADA LTC DOT AVAX TRX MATIC SHIB XMR BCH XLM LINK DAI TON'.split(' '));
const NATIONAL_X = new Set(['XAF', 'XCD', 'XOF', 'XPF', 'XCG']);
// Lower case words that are also three letter currency codes. They count as codes only in capitals.
const WORDLIKE = new Set('all try top mad pen cup sos cop mop bob can won pad sat lot ton dot ada link dai'.split(' '));
// Words that name more than one currency.
const AMBIGUOUS = new Set(['peso', 'rupee', 'dinar', 'riyal', 'rial', 'franc', 'dirham', 'shilling', 'krone', 'guilder', 'pula', 'dobra']);
// Words risky in a sentence, so they count only when they are the whole input.
const LONE_ONLY = new Set(['real', 'won', 'mark', 'sol', 'kip', 'lat', 'lev', 'leu', 'lek', 'som']);

const ALIASES = {
  dollar: 'USD', buck: 'USD', usd: 'USD', krona: 'SEK', kronor: 'SEK', pound: 'GBP', sterling: 'GBP', 'pound sterling': 'GBP',
  yuan: 'CNY', renminbi: 'CNY', rmb: 'CNY', won: 'KRW', ruble: 'RUB', rouble: 'RUB', lira: 'TRY', real: 'BRL', rand: 'ZAR',
  'korean won': 'KRW', 'united states dollar': 'USD', 'american dollar': 'USD', 'uae dirham': 'AED', 'emirati dirham': 'AED', 'aussie dollar': 'AUD',
  'kiwi dollar': 'NZD', 'swiss franc': 'CHF', 'canadian': 'CAD', 'euro': 'EUR', 'euros': 'EUR',
  bitcoin: 'BTC', ethereum: 'ETH', ether: 'ETH', tether: 'USDT', dogecoin: 'DOGE', solana: 'SOL', ripple: 'XRP',
  gold: 'XAU', silver: 'XAG', platinum: 'XPT', palladium: 'XPD', 'deutsche mark': 'DEM', 'german mark': 'DEM', 'french franc': 'FRF', 'italian lira': 'ITL', 'spanish peseta': 'ESP', peseta: 'ESP', drachma: 'GRD', kuna: 'HRK',
};

const NAMED = [...CODES].filter((c) => !/^X/.test(c) || NATIONAL_X.has(c));
const sing = (t) => (t === 'kronor' ? 'krona' : t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).map(sing);

const NAMES = new Map(); // phrase -> { code, loose, ambiguous }
let maxLen = 1;
function add(phrase, code, flags = {}) {
  const k = words(phrase).join(' ');
  if (!k || NAMES.has(k)) return;
  NAMES.set(k, { code, ...flags });
  maxLen = Math.max(maxLen, k.split(' ').length);
}
const NOTED = new Set(['krona', 'kronor', 'won', 'lira', 'real']);
for (const [k, v] of Object.entries(ALIASES)) add(k, v, { noted: NOTED.has(k), lone: LONE_ONLY.has(k) });
for (const w of AMBIGUOUS) add(w, null, { ambiguous: true });
for (const code of NAMED) {
  const name = dn.of(code);
  if (!name || name === code) continue;
  add(name, code);
  const t = words(name);
  if (t.length >= 3) add(t.slice(1).join(' '), code);
}
// A last word that only one currency uses (naira, yen, zloty) names that currency.
const lastCount = new Map();
for (const code of NAMED) { const name = dn.of(code); if (!name || name === code) continue; const l = words(name).at(-1); lastCount.set(l, (lastCount.get(l) || 0) + 1); }
for (const code of NAMED) {
  const name = dn.of(code); if (!name || name === code) continue;
  const l = words(name).at(-1);
  if (lastCount.get(l) === 1 && !AMBIGUOUS.has(l)) add(l, code, { lone: LONE_ONLY.has(l) });
}

const isCode = (u) => CODES.has(u) || RETIRED.has(u) || METALS.has(u) || CRYPTO.has(u);

export function classify(code) {
  if (RETIRED.has(code)) return 'retired';
  if (METALS.has(code) || CRYPTO.has(code)) return 'not_national';
  if (/^X/.test(code) && !NATIONAL_X.has(code)) return 'not_national';
  return CODES.has(code) ? 'ok' : 'unknown';
}

// Finds every currency mentioned in a text, in order.
// -> { mentions: [{ code, ambiguous, note, start, end }], tokens }
export function scan(text) {
  const raw = String(text ?? '').slice(0, 400).split(/[^A-Za-z0-9]+/).filter(Boolean);
  const tokens = raw.map((t) => sing(t.toLowerCase()));
  const only = raw.length <= 2;
  const mentions = [];
  let i = 0;
  while (i < raw.length) {
    let hit = null;
    for (let len = Math.min(maxLen, raw.length - i); len >= 2 && !hit; len--) {
      const e = NAMES.get(tokens.slice(i, i + len).join(' '));
      if (e) hit = { e, len };
    }
    if (!hit && /^[A-Za-z]{3}$/.test(raw[i])) {
      const u = raw[i].toUpperCase();
      if (isCode(u) && (raw[i] === u || !WORDLIKE.has(raw[i].toLowerCase()))) hit = { e: { code: u }, len: 1, isCode: true };
    }
    if (!hit) {
      const e = NAMES.get(tokens[i]);
      if (e && !(e.lone && !only && !/^[0-9]+$/.test(raw[i - 1] || ''))) hit = { e, len: 1 };
    }
    if (hit) {
      const { e, len } = hit;
      const alias = !hit.isCode && e.noted && e.code;
      mentions.push({ code: e.code, ambiguous: !!e.ambiguous, word: e.ambiguous ? tokens[i] : null, alias: alias ? tokens[i] : null, start: i, end: i + len });
      i += len;
    } else i++;
  }
  return { mentions, tokens };
}

export const currencyName = (code, n = 2) => {
  const v = new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: 'name', maximumFractionDigits: 0 }).formatToParts(n === 1 ? 1 : 2);
  return v.find((p) => p.type === 'currency')?.value || code;
};
export const fractionDigits = (code) => new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits;
export const knownCurrency = (code) => CODES.has(code);
