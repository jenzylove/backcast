// Turns a ticker, a company name or a plain question into one US trading symbol, the way the feed spells it.
// Class shares are written with a dash on the feed: BRK.B, BRK/B, "BRK B" and BRK-B all become BRK-B.
// Names are matched against the SEC's own company list (the same lookup src/engines/cap/us.mjs uses).
// A name that fits more than one company is refused with the top matches, never guessed.
import { fetchJson, Cache, DAY } from '../cap/net.mjs';

const EFTS_URL = (q) => `https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(q)}`;
const PREFIX = /^(?:nasdaq|nyse|nysearca|nyse arca|nyse american|nysemkt|amex|arca|bats|cboe|otc|us|usa)\s*[:\/]\s*/i;
const ASX_MARK = /^(?:asx|xasx)\s*[:\/]|\.(?:ax|asx)$/i;
const FOREIGN_SUFFIX = /\.(?:TO|V|HK|SS|SZ|DE|PA|AS|MI|SW|NS|BO|KS|TW|TWO|SA|MX|ST|CO|HE|OL|SI|NZ|JK|KL|BK|VI|BR|LS|MC|IR|IS|TA|WA|AT|SG)$/i;
const STOP = new Set(['what', 'whats', 'is', 'are', 'the', 'current', 'share', 'shares', 'price', 'prices', 'of', 'on', 'in', 'us', 'usd', 'dollar', 'dollars', 'stock', 'stocks', 'for', 'a', 'an', 'at', 'how', 'much', 'does', 'do', 'cost', 'quote', 'last', 'trade', 'traded', 'please', 'tell', 'me', 'now', 'today', 'right', 'worth', 'value', 'trading', 'ticker', 'symbol', 'nasdaq', 'nyse', 'american']);
const SUFFIX = new Set(['inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'com', 'ltd', 'limited', 'plc', 'holdings', 'holding', 'group', 'the', 'and', 'sa', 'nv', 'ag', 'llc', 'lp', 'de', 'new']);
const words = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const core = (s) => words(s).filter((w) => !SUFFIX.has(w));
const normSym = (s) => String(s || '').toUpperCase().replace(/[.\/ ]/g, '-');

// Pull the security text out of a full question. Returns '' when nothing sensible is found.
export function fromQuestion(text) {
  const t = String(text || '').trim().slice(0, 600);
  if (!t) return '';
  let m = t.match(/\b(?:nasdaq|nyse|nysearca|amex|asx|xasx)\s*:\s*([A-Za-z]{1,6}(?:[.\-\/][A-Za-z]{1,2})?)(?![A-Za-z])/i);
  if (m) return t.slice(m.index, m.index + m[0].length);
  m = t.match(/\$([A-Za-z]{1,5}(?:[.\-\/][A-Za-z])?)(?![A-Za-z])/);
  if (m) return m[1];
  m = t.match(/(?:price|quote|value|worth)\s+(?:of|for)\s+(.+?)\s+(?:in|on|at|from|today|right now|now)\b/i) || t.match(/(?:price|quote|value|worth)\s+(?:of|for)\s+(.+?)[?.!]*$/i) || t.match(/how much is\s+(.+?)\s+(?:stock|share|shares|trading|worth)\b/i);
  if (m) return m[1];
  return t.split(/\s+/).filter((w) => !STOP.has(w.toLowerCase().replace(/[^a-z]/g, ''))).join(' ').replace(/[?.!]+$/, '');
}

// Sync reading of one piece of text.
// -> { kind: 'asx' | 'foreign' | 'pair' | 'index' | 'future' | 'none' }
//  | { kind: 'code', sym, caps } | { kind: 'name', name, hint }
export function classify(raw) {
  let s = String(raw || '').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/^\$/, '').trim();
  if (!s || s.length > 120) return { kind: 'none' };
  if (ASX_MARK.test(s)) return { kind: 'asx' };
  s = s.replace(PREFIX, '').replace(/\.us$/i, '').replace(/\s+(?:stock|shares?|share price|ticker|symbol)$/i, '').trim();
  if (!s) return { kind: 'none' };
  if (/^\^/.test(s) || /^(?:the\s+)?(?:s&p\s*500|dow jones(?: industrial average)?|dow|nasdaq composite|nasdaq 100|russell 2000|vix)(?:\s+index)?$/i.test(s) || (/\bindex$/i.test(s) && !/\betf\b/i.test(s))) return { kind: 'index' };
  if (/=F$/i.test(s)) return { kind: 'future' };
  if (/=X$/i.test(s) || /^[A-Za-z]{3}\s*[\/-]\s*[A-Za-z]{3}$/.test(s) || /^[A-Za-z]{6}$/.test(s) && /(?:usd|eur|gbp|jpy|chf|cad|aud|ngn)$/i.test(s) && /^(?:usd|eur|gbp|jpy|chf|cad|aud|ngn)/i.test(s)) return { kind: 'pair' };
  if (/^\d[A-Za-z0-9]*\.[A-Za-z]{1,3}$/.test(s) || (FOREIGN_SUFFIX.test(s) && /^[A-Za-z0-9]{1,6}\.[A-Za-z]{1,3}$/.test(s))) return { kind: 'foreign' };
  let m = s.match(/^([A-Za-z]{1,5})\s*[.\-\/ ]\s*([A-Za-z])$/);
  if (m && (/[.\-\/]/.test(s) || /^[A-Z]{1,5}\s[A-Z]$/.test(s))) return { kind: 'code', sym: `${m[1].toUpperCase()}-${m[2].toUpperCase()}`, caps: true };
  if (/^[A-Za-z]{1,5}$/.test(s)) return { kind: 'code', sym: s.toUpperCase(), caps: s === s.toUpperCase() };
  // A name. "class B" style words are cut off and kept as a hint.
  let hint = null;
  const h = s.match(/^(.*?)[\s,]+(?:class|cl\.?|series)\s+([A-Za-z])$/i) || s.match(/^(.*?)[\s,]+([ABC])\s+(?:shares?|stock)$/i);
  if (h) { s = h[1].trim(); hint = h[2].toUpperCase(); }
  return s ? { kind: 'name', name: s, hint } : { kind: 'none' };
}

// ---- name to symbol, on the SEC list ----
const eftsMemo = new Cache(500, DAY);
async function efts(q) {
  const k = q.toLowerCase();
  const hit = eftsMemo.get(k);
  if (hit) return hit;
  const { status, json } = await fetchJson(EFTS_URL(q), 6000);
  if (status !== 200 || !json || !json.hits) throw Object.assign(new Error('efts ' + status), { unreachable: true });
  const hits = (json.hits.hits || []).map((h) => ({ cik: +h._id, entity: String(h._source.entity || '').replace(/\s*\([A-Z0-9.,\- ]+\)\s*$/, '').trim(), tickers: String(h._source.tickers || '').split(',').map((x) => normSym(x.trim())).filter(Boolean) }));
  return eftsMemo.set(k, hits);
}
const common = (t) => !/-(?:P[A-Z]?|W[A-Z]?|U|R|WS)$/.test(t) && t.length <= 6;
const niceEntity = (n) => (n === n.toUpperCase() ? n.split(' ').map((w) => (/[&0-9]/.test(w) || (w.length <= 3 && !/[AEIOUY]/.test(w)) ? w : w[0] + w.slice(1).toLowerCase())).join(' ') : n);

function score(h, qWords) {
  const qj = qWords.join('');
  if (qj.length < 3) return 0;
  const ec = core(h.entity);
  const ej = ec.join('');
  if (ej === qj) return 3;
  if (ej.startsWith(qj)) return 2;
  if (qWords.length >= 2 && qWords.every((w) => ec.includes(w))) return 1;
  return 0;
}
// A company with more than one listed class: the class asked for, else the primary one.
function pickTicker(h, hint) {
  const ts = h.tickers.filter(common);
  if (!ts.length) return null;
  if (hint) {
    const exact = ts.find((t) => t.endsWith('-' + hint));
    if (exact) return { sym: exact, classed: true };
    if (/^alphabet\b/i.test(h.entity)) { const g = { A: 'GOOGL', C: 'GOOG' }[hint]; if (g && ts.includes(g)) return { sym: g, classed: true }; }
    return { none: true };
  }
  return { sym: ts[0], classed: false, others: ts.length > 1 };
}

// -> { sym, entity, classNote? } | { ambiguous: [..names] } | { classMissing } | { none: true } ; throws { unreachable }
export async function resolveName(name, hint) {
  const qWords = core(name);
  if (qWords.join('').length < 3) return { none: true };
  let hits = await efts(name);
  let listed = hits.filter((h) => h.tickers.some(common));
  let scored = listed.map((h) => ({ h, s: score(h, qWords) })).filter((x) => x.s > 0);
  if (!scored.length && qWords[0] && qWords[0].length >= 4) {
    hits = await efts(qWords[0]);
    listed = hits.filter((h) => h.tickers.some(common));
    scored = listed.map((h) => ({ h, s: score(h, qWords) })).filter((x) => x.s >= (qWords.length >= 2 ? 1 : 2));
  }
  if (!scored.length) return { none: true };
  const best = Math.max(...scored.map((x) => x.s));
  const top = scored.filter((x) => x.s === best);
  const ciks = new Set(top.map((x) => x.h.cik));
  if (ciks.size > 1) return { ambiguous: top.slice(0, 3).map((x) => `${niceEntity(x.h.entity)} (${x.h.tickers.filter(common)[0]})`) };
  const h = top[0].h;
  const t = pickTicker(h, hint);
  if (!t) return { none: true };
  if (t.none) return { classMissing: true };
  return { sym: t.sym, entity: niceEntity(h.entity), others: t.others ? h.tickers.filter(common).filter((x) => x !== t.sym).slice(0, 3) : [] };
}

// A short code typed in lower or mixed case may be a code or a name. The SEC list decides.
export async function isCodeOnList(sym) {
  const hits = await efts(sym);
  return hits.some((h) => h.tickers.includes(sym));
}

// -> { sym, entity?, others? } | { refuse: reason } | { ambiguous } ; plus { nameTry } when a code might also be a name
export async function resolveRequest(q) {
  const tries = [];
  if (q.ticker && String(q.ticker).trim()) tries.push(String(q.ticker));
  const asked = String(q.question || '').trim();
  if (asked) {
    if (/\b(?:asx:|xasx:)|\.ax\b|\bon the asx\b/i.test(asked) && !tries.length) return { refuse: 'asx' };
    const f = fromQuestion(asked);
    if (f) tries.push(f);
  }
  if (!tries.length) return { refuse: 'missing' };
  let firstRefuse = null;
  for (const text of tries) {
    const c = classify(text);
    if (c.kind === 'none') { firstRefuse = firstRefuse || 'missing'; continue; }
    if (['asx', 'foreign', 'pair', 'index', 'future'].includes(c.kind)) return { refuse: c.kind };
    if (c.kind === 'code') {
      if (c.caps || c.sym.includes('-')) return { sym: c.sym, nameTry: c.caps && !c.sym.includes('-') ? String(text).replace(PREFIX, '').replace(/^\$/, '').trim() : null };
      // lower or mixed case, one word: a code only when the SEC list has that code
      let onList = false;
      try { onList = await isCodeOnList(c.sym); } catch { /* fall through to the name reading */ }
      if (onList) return { sym: c.sym };
      let n;
      try { n = await resolveName(String(text).trim(), null); } catch { return { refuse: 'unreachable' }; }
      if (n.sym) return n;
      if (n.ambiguous) return n;
      return { sym: c.sym };
    }
    let n;
    try { n = await resolveName(c.name, c.hint); } catch { return { refuse: 'unreachable' }; }
    if (n.sym || n.ambiguous) return n;
    firstRefuse = n.classMissing ? 'class_missing' : (firstRefuse || 'unknown_name');
  }
  return { refuse: firstRefuse || 'missing' };
}
