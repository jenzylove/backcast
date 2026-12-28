// Reads the asset out of a request and finds the hints that choose the kind. Rule based only.
export const FIELDS = ['asset', 'question', 'query', 'prompt', 'q', 'text', 'ticker', 'symbol', 'company', 'name'];

export function pickText(q) {
  for (const k of FIELDS) {
    const v = q && q[k];
    if (typeof v === 'string' && v.trim()) return { field: k, text: v.trim().slice(0, 600) };
  }
  return { field: null, text: '' };
}

const CAP_WORDS = '(?:market\\s*cap(?:itali[sz]ation)?|mkt\\s*cap|mcap|market\\s+value|total\\s+value|valuation|size)';
// Pulls the asset out of a full question. Leaves a short asset text as it is.
export function extract(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const pats = [
    new RegExp(`\\b${CAP_WORDS}\\s+(?:of|for)\\s+(.+)$`, 'i'),
    /\bhow\s+(?:big|large|much|valuable)\s+is\s+(.+?)(?:\s+worth)?$/i,
    /\bwhat(?:'s|\s+is)\s+(.+?)\s+worth\b/i,
    /\b(?:value|worth)\s+of\s+(.+)$/i,
  ];
  const stripEnd = (s) => s.replace(/[?.!]+$/, '').replace(/\s+(?:in|as)\s+(?:of\s+)?(?:us\s*dollars|u\.s\.\s*dollars|usd|dollars|us\$)\b.*$/i, '')
    .replace(/\s+(?:right\s+now|today|now|currently|at\s+the\s+moment)\s*$/i, '').trim();
  t = stripEnd(t);
  for (const p of pats) { const m = t.match(p); if (m && m[1]) { t = stripEnd(m[1]); break; } }
  t = t.replace(new RegExp(`(?:'s)?\\s+${CAP_WORDS}\\s*$`, 'i'), '').replace(new RegExp(`^${CAP_WORDS}\\s+`, 'i'), '');
  t = t.replace(/^(?:the|a|an)\s+/i, '').replace(/^["'\u201c]+|["'\u201d]+$/g, '').trim();
  return t;
}

// Year asked for, if any, and the text without it.
export function takeYear(t) {
  const m = t.match(/\b(?:(?:at\s+the\s+)?end\s+of\s+|in\s+|for\s+|as\s+of\s+|year\s+)?((?:19[6-9]|20[0-4])\d)\b/i);
  if (!m) return { year: null, rest: t };
  return { year: +m[1], rest: (t.slice(0, m.index) + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').replace(/\s+(?:at|in|for)\s*$/i, '').trim() };
}

export const RX = {
  market: /\b(?:stock|share|equity|equities|securities|capital)\s+markets?\b|\bstock\s*exchanges?\b|\bsecurities\s+exchanges?\b|\blisted\s+(?:domestic\s+)?(?:companies|firms|shares|stocks|equities)\b|\blisted\s+domestic\b|\bdomestic(?:ally)?\s+listed\b|\bbourse\b|\bstock\s*market\b/i,
  exchange: /\bexchanges?\b/i,
  bigUs: /\b(?:nyse|nasdaq|new\s+york\s+stock\s+exchange|amex|nyse\s+american)\b/i,
  usPrefix: /^(?:nasdaq|nyse|nyse\s+american|amex)\s*:\s*\S+/i,
  crypto: /\b(?:crypto|cryptos|cryptocurrency|cryptocurrencies|digital\s+assets?|altcoins?)\b/i,
  token: /\b(?:coin|coins|token|tokens|crypto|cryptocurrency)\b/i,
  asx: /\.ax\b|\basx\s*[:\/]|\basx\b/i,
  company: /\b(?:inc|incorporated|corp|corporation|company|plc|ltd|limited|co)\b\.?|\b(?:shares|stock)\b(?!\s*(?:market|exchange))/i,
};

const GLOBAL_FILLER = new Set(['total', 'whole', 'entire', 'global', 'overall', 'all', 'the', 'crypto', 'cryptos', 'cryptocurrency', 'cryptocurrencies', 'market', 'markets', 'cap', 'capitalisation', 'capitalization', 'value', 'size', 'of', 'digital', 'asset', 'assets', 'coins', 'tokens', 'altcoins', 'altcoin', 'combined', 'worldwide', 'world', 'and', 'in', 'us', 'dollars', 'usd']);
export function isCryptoGlobal(t) {
  if (!RX.crypto.test(t)) return false;
  const w = t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  return w.length > 0 && w.every((x) => GLOBAL_FILLER.has(x));
}
// Words that may sit next to a country and still mean its market ("Japan market", "Kenyan equities").
export const MARKET_FILLER = new Set(['market', 'markets', 'stocks', 'equities', 'listed', 'domestic', 'companies', 'total', 'national', 'overall', 'value', 'cap', 'capitalisation', 'capitalization']);

export const stripTokenWords = (t) => t.replace(/\b(?:coin|coins|token|tokens|crypto|cryptocurrency)\b/gi, ' ').replace(/\s+/g, ' ').trim();
export const stripShareWords = (t) => t.replace(/\b(?:shares|share|stock|stocks|equity)\b(?!\s*(?:market|exchange))/gi, ' ').replace(/\s+on\s+the\s+(?:us\s+)?(?:market|exchange)\s*$/i, '').replace(/\s+/g, ' ').trim();
export const stripAsxWords = (t) => t.replace(/\s+(?:on|at|in)\s+the\s+asx\b/gi, ' ').replace(/\s+\(?asx\)?\s*$/i, '').replace(/^asx\s+(?=\w{4,})/i, '').trim();
export const symbolShaped = (t) => /^\$?[A-Za-z]{2,6}$/.test(t);
