// Reads the shapes a name can arrive in: "Name (TICKER)", "Name (NYSE: TICKER)", "NYSE: TICKER", a CIK or LEI in
// brackets, names in capitals, names with a legal ending spelled out. Rule based only, no figures.

const EXCH = '(?:nyse\\s+american|nyse\\s+arca|nyse\\s+mkt|nyse|nasdaq(?:\\s*(?:gs|gm|cm|global\\s+select(?:\\s+market)?|global\\s+market|capital\\s+market))?|amex|cboe|bats|otc(?:\\s*(?:qx|qb|bb|pink))?|asx|new\\s+york\\s+stock\\s+exchange|tsx|lse)';
const TICK = '[A-Za-z]{1,6}(?:[.\\-][A-Za-z]{1,2})?';
const RX_EXCH_TICK = new RegExp(`^(?:(?:ticker|symbol|stock)\\s*(?:symbol)?\\s*[:\\-]?\\s*)?(${EXCH})\\s*[:\\-\\u2013]\\s*\\$?(${TICK}(?:\\s*[,/&]\\s*${TICK})*)$`, 'i');
const RX_ONLY_TICK = /^(?:(?:ticker|symbol|stock)(?:\s+symbol)?\s*[:\-]?\s*)?\$?([A-Z][A-Z0-9]{0,5}(?:[.\-][A-Z]{1,2})?)$/;
const RX_TICK_LABELLED = /^(?:ticker|symbol|stock\s+symbol)\s*[:\-]?\s*\$?([A-Za-z]{1,6}(?:[.\-][A-Za-z]{1,2})?)$/i;
const RX_CIK = /^(?:cik|central\s+index\s+key)\s*(?:no\.?|number|#|:)?\s*0*(\d{3,10})$/i;
const RX_ID_ONLY = /^(?:lei|isin|cusip|sedol|ein|duns)\s*[:#]?\s*[A-Z0-9]{6,24}$/i;

const exchName = (e) => {
  const x = String(e || '').toLowerCase().replace(/\s+/g, ' ');
  if (/^asx$/.test(x)) return 'ASX';
  if (/^nasdaq/.test(x)) return 'NASDAQ';
  if (/^(?:nyse american|nyse mkt|amex)$/.test(x)) return 'NYSE American';
  if (/^(?:nyse|new york stock exchange)$/.test(x)) return 'NYSE';
  if (/^nyse arca$/.test(x)) return 'NYSE Arca';
  if (/^(?:tsx|lse)$/.test(x)) return x.toUpperCase();
  return x.toUpperCase();
};
const splitTickers = (s) => s.split(/\s*[,/&]\s*/).map((x) => x.trim()).filter(Boolean);

function readBracket(inner, out) {
  const s = inner.trim();
  let m;
  if ((m = s.match(RX_CIK))) { out.cik = +m[1]; return true; }
  if (RX_ID_ONLY.test(s)) return true; // an id we do not use; drop it from the name
  if ((m = s.match(RX_EXCH_TICK))) { const l = splitTickers(m[2]); out.exch = exchName(m[1]); out.ticker = out.ticker || l[0]; out.more = (out.more || []).concat(l.slice(1)); return true; }
  if ((m = s.match(RX_TICK_LABELLED))) { out.ticker = out.ticker || m[1]; return true; }
  if ((m = s.match(RX_ONLY_TICK)) && /[A-Z]/.test(m[1])) { out.ticker = out.ticker || m[1]; return true; }
  return false;
}

// -> { name, bare, ticker, more, exch, cik }
// name: the text with the brackets we understood taken out. bare: the text with every bracket taken out.
export function parseAsset(text) {
  let t = String(text || '').replace(/\s+/g, ' ').trim();
  const out = { name: '', bare: '', ticker: null, more: [], exch: null, cik: null };
  // Whole text is "NYSE: IBM" or "ticker: IBM".
  let m = t.match(RX_EXCH_TICK);
  if (m) { const l = splitTickers(m[2]); out.exch = exchName(m[1]); out.ticker = l[0]; out.more = l.slice(1); return out; }
  t = t.replace(/[(\[]([^()\[\]]{1,70})[)\]]/g, (all, inner) => (readBracket(inner, out) ? ' ' : all));
  // Without brackets: "IBM, NYSE: IBM" or "International Business Machines - NYSE: IBM".
  const tail = t.match(new RegExp(`[\\s,;\\-\\u2013]+(${EXCH})\\s*[:]\\s*\\$?(${TICK})\\s*$`, 'i'));
  if (tail && !out.ticker) { out.exch = exchName(tail[1]); out.ticker = tail[2]; t = t.slice(0, tail.index); }
  const tl = t.match(/[\s,;\-\u2013]+(?:ticker|symbol)\s*[:\-]?\s*\$?([A-Za-z]{1,6}(?:[.\-][A-Za-z]{1,2})?)\s*$/i);
  if (tl && !out.ticker) { out.ticker = tl[1]; t = t.slice(0, tl.index); }
  out.name = t.replace(/\s+/g, ' ').replace(/^[\s,;\-\u2013]+|[\s,;\-\u2013]+$/g, '').trim();
  out.bare = out.name.replace(/[(\[][^()\[\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim();
  if (out.ticker && /\.AX$/i.test(out.ticker)) { out.exch = 'ASX'; out.ticker = out.ticker.slice(0, -3); }
  if (out.ticker) out.ticker = out.ticker.toUpperCase();
  return out;
}

// ---- name comparison ----
export const SUFFIX = new Set(['inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'com', 'ltd', 'limited', 'plc', 'holdings', 'holding', 'group', 'the', 'and', 'sa', 'nv', 'ag', 'llc', 'lp', 'de', 'new', 'class', 'common', 'stock', 'shares', 'ordinary', 'adr', 'ads', 'trust', 'token', 'coin', 'protocol', 'network', 'foundation', 'labs']);
export const words = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/['\u2019`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
export const core = (s) => words(s).filter((w) => !SUFFIX.has(w));

// Loose agreement of two names: same letters, one inside the other, or a shared word (spelling slack on the tail).
export function agrees(a, b) {
  const wa = core(a), wb = core(b);
  if (!wa.length || !wb.length) return false;
  const ja = wa.join(''), jb = wb.join('');
  if (ja === jb) return true;
  if (ja.length >= 3 && jb.length >= 3 && (ja.startsWith(jb) || jb.startsWith(ja) || ja.includes(jb) || jb.includes(ja))) return true;
  for (const x of wa) for (const y of wb) {
    if (x.length >= 3 && y.length >= 3 && (x === y || (x.length >= 4 && y.length >= 4 && x.slice(0, 4) === y.slice(0, 4)))) return true;
  }
  return false;
}
