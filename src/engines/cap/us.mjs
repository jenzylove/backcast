// Companies listed in the US: share count from the company's latest SEC filing times a public share price.
// The share count is read from the cover page data of the latest annual or quarterly report (10-K or 10-Q),
// where every class of stock carries its own count and, if listed, its own trading symbol.
// Each listed class is priced at its own price. A class with no trading symbol has no price of its own: it is
// returned as untraded, with its count, and the answer counts it at the traded price and says so.
import { fetchJson, fetchJsonFast, fetchTextUntil, Cache, DAY, sideSource, within } from './net.mjs';
import { bookCount } from './book.mjs';

const EFTS_URL = (q) => `https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(q)}`;
const SUB_URL = (cik) => `https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`;
const CONCEPT_URL = (cik) => `https://data.sec.gov/api/xbrl/companyconcept/CIK${String(cik).padStart(10, '0')}/dei/EntityCommonStockSharesOutstanding.json`;
export const FILING_URL = (cik, acc, file) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${acc.replace(/-/g, '')}/${file}`;
export const PRICE_URL = (sym) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1d`;
const NASDAQ_URL = (sym) => `https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/info?assetclass=stocks`;
export const NASDAQ_SUMMARY_URL = (sym) => `https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/summary?assetclass=stocks`;
export const MAX_SHARE_AGE_DAYS = 200;
const CHECK_GRACE = 600;
// A foreign filer's figure rests on reading its cover page right (which line is the US share, how many shares a
// depositary share stands for, a share count the filer may have tagged wrong). Nasdaq's own market value is waited
// for a little longer there, and a figure that is out by a factor of two or more is not given at all.
const CHECK_GRACE_FOREIGN = 2500;
const WILDLY_OFF = 2;
const wildlyOff = (ours, theirs) => theirs > 0 && (ours / theirs >= WILDLY_OFF || theirs / ours >= WILDLY_OFF);
// How long an answer waits for a company's own filing when the SEC's bulk file already holds its single share count.
const COVER_WAIT = 2500;

import { words, core, agrees, SUFFIX } from './names.mjs';
const normSym = (s) => String(s || '').toUpperCase().replace(/[.\/ ]/g, '-');

// ---- entity lookup ----
// The SEC type ahead matches the start of an entity name and writes "Corp" for "Corporation", so "Dover Corporation"
// finds nothing while "Dover" finds DOVER Corp. Names are therefore asked for without their legal ending, then with
// the usual endings, shortest first.
const eftsMemo = new Cache(800, DAY);
const eftsInflight = new Map();
// -> hits, or null when the SEC answered with an error for this query (some long queries get an error reply)
async function efts(q) {
  const k = q.toLowerCase();
  const hit = eftsMemo.get(k);
  if (hit) return hit;
  if (eftsInflight.has(k)) return eftsInflight.get(k);
  const p = (async () => {
    let r;
    try { r = await fetchJsonFast(EFTS_URL(q), 5000); } catch { throw Object.assign(new Error('efts down'), { unreachable: true }); }
    const { status, json } = r;
    if (status === 429 || status === 403) throw Object.assign(new Error('efts ' + status), { unreachable: true });
    // The SEC answers some queries it cannot read with a plain server error. That is a query with no result, not an outage.
    if (status >= 500 || (status === 200 && json && !json.hits)) return [];
    if (status !== 200 || !json) return null;
    const hits = (json.hits.hits || []).map((h) => ({ cik: +h._id, entity: String(h._source.entity || ''), tickers: String(h._source.tickers || '').split(',').map((x) => normSym(x.trim())).filter(Boolean) }));
    return eftsMemo.set(k, hits);
  })();
  eftsInflight.set(k, p);
  try { return await p; } finally { eftsInflight.delete(k); }
}
const entityCore = (e) => core(String(e).replace(/\([^)]*\)\s*$/, ''));
function pick(hits, qWords) {
  const listed = (hits || []).filter((h) => h.tickers.length);
  const qj = qWords.join('');
  if (qj.length < 2) return null;
  let best = null;
  for (const h of listed) {
    const ec = entityCore(h.entity);
    const ej = ec.join('');
    let score = 0;
    if (ej === qj) score = 3;
    else if (qj.length >= 3 && ej.startsWith(qj)) score = 2;
    else if (qWords.length >= 2 && qWords.every((w) => ec.includes(w))) score = 1;
    if (score > (best ? best.score : 0)) best = { ...h, score };
  }
  return best;
}
const tickHit = (hits, sym) => (hits || []).filter((h) => h.tickers.length).find((h) => h.tickers.includes(normSym(sym))) || null;

// A ticker: ask for the ticker, and for the letters before a class mark ("BRK.B" asks for BRK as well).
async function lookupTicker(sym) {
  const tries = [sym];
  const base = String(sym).split(/[.\-]/)[0];
  if (base !== sym) tries.push(base);
  let any = false;
  for (const q of tries) {
    const hits = await efts(q);
    if (hits) any = true;
    const h = tickHit(hits, sym);
    if (h) return h;
  }
  return any ? null : undefined;
}
// A name. Budget of about 3.5 seconds across the tries.
async function lookupName(name) {
  const w = words(name);
  const cw = core(name);
  if (!cw.length) return null;
  const amp = (arr) => arr.map((x) => (x === 'and' ? '&' : x)).join(' ');
  const base = cw.slice(0, 5);
  // The full wording with its legal words shortened the way the SEC writes them ("Corporation" as "Corp"), cut before
  // a trailing legal word. This finds "Laboratory Corporation of America" under "LABORATORY CORP OF AMERICA".
  const short = { corporation: 'corp', incorporated: 'inc', company: 'co', limited: 'ltd' };
  const full = w.filter((x) => x !== 'the').map((x) => short[x] || x);
  const trimmed = full.slice();
  while (trimmed.length > 1 && SUFFIX.has(trimmed[trimmed.length - 1])) trimmed.pop();
  const tries = [amp(base)];
  // The text as typed, minus apostrophes and a trailing legal word ("AT&T Inc." asks for "at&t").
  const rawTokens = String(name).toLowerCase().replace(/['\u2019`]/g, '').replace(/[^a-z0-9&.\- ]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  while (rawTokens.length > 1 && SUFFIX.has(rawTokens[rawTokens.length - 1].replace(/\.$/, ''))) rawTokens.pop();
  tries.push(rawTokens.join(' ').replace(/\.$/, ''), rawTokens.join(' ').replace(/\./g, ''));
  if (full.length > 1) { tries.push(amp(trimmed.slice(0, 6))); tries.push(amp(full.slice(0, 6))); }
  const endings = ['corp', 'inc', 'co'];
  if (base.length >= 2) tries.push(base.slice(0, 2).join(' '));
  if (base[0].length >= 3) tries.push(base[0]);
  for (const e of endings) tries.push(`${amp(base)} ${e}`);
  if (w.includes('and') && base.includes('and')) tries.push(base.filter((x) => x !== 'and').join(' '));
  const seen = new Set();
  const t0 = Date.now();
  let any = false;
  for (const q of tries) {
    if (seen.has(q)) continue;
    seen.add(q);
    if (Date.now() - t0 > 3500) break;
    const hits = await efts(q);
    if (hits) any = true;
    const h = pick(hits, cw);
    if (h) return h;
  }
  return any ? null : undefined;
}

// ---- filings index ----
const subMemo = new Cache(300, 12 * 3600000);
async function submissions(cik) {
  const hit = subMemo.get(cik);
  if (hit) return hit;
  const { status, json } = await fetchJsonFast(SUB_URL(cik), 5000);
  if (status !== 200 || !json) throw Object.assign(new Error('sub ' + status), { unreachable: status !== 404 });
  const r = json.filings && json.filings.recent || { form: [] };
  let periodic = null;
  for (let i = 0; i < r.form.length; i++) {
    if (/^(10-K|10-Q|10-KT|20-F|40-F)$/.test(r.form[i])) { periodic = { form: r.form[i], acc: r.accessionNumber[i], doc: r.primaryDocument[i], report: r.reportDate[i], filed: r.filingDate[i] }; break; }
  }
  const out = { cik, name: json.name, tickers: (json.tickers || []).map(normSym), exchanges: json.exchanges || [], periodic };
  return subMemo.set(cik, out);
}

// -> { status: 'found', cik, sub, typed, notes } | { status: 'foreign', name } | { status: 'unlisted', name } | { status: 'none' }
// Throws { unreachable } when the lookup could not be made.
// `want` is { name, ticker, cik } from parseAsset. When a ticker and a name both come and the ticker's company does not
// agree with the name, the name wins and the note says so.
export async function findUSWanted(want, { allowName = true } = {}) {
  const name = String(want.name || '').trim();
  const ticker = want.ticker ? String(want.ticker).toUpperCase() : null;
  const notes = [];
  const t0 = Date.now();
  let h = null, byTicker = null, byName = null, down = false;
  if (want.cik) h = { cik: want.cik, entity: '', tickers: [] };
  else {
    const hasName = allowName && core(name).length > 0 && name.length <= 120;
    const [t, n] = await Promise.all([
      ticker ? lookupTicker(ticker).catch(() => { down = true; return undefined; }) : null,
      hasName ? lookupName(name).catch(() => { down = true; return undefined; }) : null,
    ]);
    byTicker = t || null; byName = n || null;
    if (ticker && hasName && byTicker && !want.either && !agrees(name, byTicker.entity.replace(/\([^)]*\)\s*$/, ''))) {
      if (byName) { h = byName; notes.push(`The ticker given (${ticker}) belongs to a different company, ${byTicker.entity.replace(/\s*\([^)]*\)\s*$/, '')}, so the company name was used instead.`); }
      else { h = byTicker; notes.push(`The name given did not match the ticker's company, ${byTicker.entity.replace(/\s*\([^)]*\)\s*$/, '')}, and matched no other US listed company, so the ticker was used.`); }
    } else h = byTicker || byName;
    if (!h) {
      if (down || t === undefined || n === undefined) { if (!(t || n)) throw Object.assign(new Error('efts unreachable'), { unreachable: true }); }
      return { status: 'none' };
    }
  }
  // The ticker is already known from the lookup: start the price read while the filing index is read.
  for (const t of (h.tickers || []).filter((x) => !/-P/.test(x)).slice(0, 3)) yahoo(t).catch(() => null);
  const tLook = Date.now() - t0;
  const sub = await submissions(h.cik);
  const ms = { lookup: tLook, index: Date.now() - t0 - tLook };
  if (!sub.tickers.length) return { status: 'unlisted', name: niceSec(sub.name) };
  if (!sub.periodic) return { status: 'unlisted', name: niceSec(sub.name) };
  const typedSym = ticker && sub.tickers.includes(normSym(ticker)) ? normSym(ticker) : null;
  const foreign = !/^10-/.test(sub.periodic.form);
  return { status: foreign ? 'foreignfiler' : 'found', cik: h.cik, sub, typed: typedSym, notes, name: niceSec(sub.name), form: sub.periodic.form, ms };
}
// Older call shape: one text, a ticker or a name.
export async function findUS(text, { allowName = true } = {}) {
  const t = String(text || '').trim().replace(/^(?:nasdaq|nyse|nyse american|amex)\s*:\s*/i, '');
  if (!t || t.length > 120) return { status: 'none' };
  const sym = /^[A-Za-z]{1,5}(?:[.\-][A-Za-z]{1,2})?$/.test(t) ? t : null;
  const r = await findUSWanted({ name: sym && !allowName ? '' : t, ticker: sym, either: true }, { allowName });
  if (r.status === 'foreignfiler') return { status: 'foreign', name: r.name, form: r.form };
  return r;
}

// ---- depositary shares ----
// A foreign filer's US line is often a depositary share: a receipt that stands for a fixed number of the company's
// own shares. The number is read only from the line's own title on the cover page ("American Depositary Shares, each
// representing two ordinary shares"). Anything the reader is not sure of gives no number, and the engine refuses.
const DEP_RX = /depositary|\bADSs?\b|\bADRs?\b|receipt/i;
const KIND_RX = /\b(?:ordinary|common|equity|preferred|preference)\b/i;
// A depositary line: its title names depositary shares before it names any kind of underlying share.
export function isDepositaryTitle(t) {
  const s = String(t || '');
  const d = s.search(DEP_RX);
  if (d < 0) return false;
  const k = s.search(KIND_RX);
  return k < 0 || d < k;
}
const cleanTitle = (t) => String(t || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/[\u00a0\u2000-\u200f\u2028-\u202f\u2060\ufeff]/g, ' ')
  .replace(/\s+/g, ' ').trim();
const UNITS = { zero: 0, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const DENOM = { half: 2, halves: 2, third: 3, thirds: 3, quarter: 4, quarters: 4, fourth: 4, fourths: 4, fifth: 5, fifths: 5, sixth: 6, sixths: 6, seventh: 7, sevenths: 7, eighth: 8, eighths: 8, ninth: 9, ninths: 9, tenth: 10, tenths: 10, hundredth: 100, hundredths: 100 };
const isNumWord = (w) => w in UNITS || w in TENS || w in DENOM || w === 'hundred' || w === 'thousand';
// A count in words: "two", "twenty-five", "one hundred and twenty", "one-half", "two thirds". -> number | null
function wordsValue(ws) {
  let total = 0, cur = 0, last = null, seen = false;
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (w === 'and') { if (last !== 'big' || i === ws.length - 1) return null; continue; }
    if (w in UNITS) { if (last === 'unit' || last === 'teen' || last === 'denom') return null; if (last === 'tens' && UNITS[w] >= 10) return null; if ((w === 'a' || w === 'an') && seen) return null; cur += UNITS[w]; last = UNITS[w] >= 10 ? 'teen' : 'unit'; seen = true; }
    else if (w in TENS) { if (last === 'unit' || last === 'teen' || last === 'tens' || last === 'denom') return null; cur += TENS[w]; last = 'tens'; seen = true; }
    else if (w === 'hundred') { if (last === 'denom') return null; cur = (cur || 1) * 100; last = 'big'; seen = true; }
    else if (w === 'thousand') { if (last === 'denom') return null; total += (cur || 1) * 1000; cur = 0; last = 'big'; seen = true; }
    else if (w in DENOM) { if (last === 'denom' || i !== ws.length - 1) return null; const n = total + cur || 1; return n / DENOM[w]; }
    else return null;
  }
  return seen ? total + cur : null;
}
// Reads a count at the start of s. -> { v, rest } | null
function readQty(s) {
  s = s.replace(/^\s+/, '');
  let m;
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?![\d.\/])/))) {
    const v = +m[1] / +m[2];
    return v > 0 && Number.isFinite(v) ? { v, rest: s.slice(m[0].length) } : null;
  }
  if ((m = s.match(/^(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?![\d\/]|\.\d)/))) {
    const v = Number(m[1].replace(/,/g, '') + (m[2] || ''));
    return v > 0 && Number.isFinite(v) ? { v, rest: s.slice(m[0].length) } : null;
  }
  if ((m = s.match(/^\.(\d+)(?![\d\/])/))) return { v: Number('0.' + m[1]), rest: s.slice(m[0].length) };
  // Number words, joined by spaces, hyphens or "and" after hundred.
  const ws = [];
  let rest = s;
  for (;;) {
    const w = rest.match(/^([a-z]+)(?:\s*-\s*|\s+|(?=[^a-z])|$)/);
    if (!w || !(isNumWord(w[1]) || (w[1] === 'and' && ws.length && (ws[ws.length - 1] === 'hundred' || ws[ws.length - 1] === 'thousand')))) break;
    ws.push(w[1]);
    rest = rest.slice(w[0].length);
    if (w[1] in DENOM) break;
  }
  if (!ws.length) return null;
  const v = wordsValue(ws);
  return v > 0 && Number.isFinite(v) ? { v, rest } : null;
}
// Words that may stand between the count and the word "share": what kind of share it is, nothing more.
const SHARE_WORDS = /^(?:class|series|[a-z]|ordinary|common|equity|preferred|preference|non-?voting|voting|subordinate|subordinated|registered|bearer|underlying|deposited|fully|paid|restricted|new)$/;
const ADS_NOUN = '(?:american\\s*)?(?:global\\s*)?(?:depositary\\s*(?:shares?|receipts?)|adss?|adrs?|gdss?)';
// -> underlying shares one depositary share stands for, or null when the title does not say so for certain.
export function adsRatio(title) {
  const t = cleanTitle(title).toLowerCase();
  if (!t || !DEP_RX.test(t)) return null;
  const clauses = [...t.matchAll(/represent(?:s|ing|ed|ative\s+of)?\s*(?:by\s*)?(?:the\s+right\s+to\s+receive\s+)?/g)];
  if (clauses.length !== 1) return null;
  const c = clauses[0];
  // The count of underlying shares.
  const q = readQty(t.slice(c.index + c[0].length));
  if (!q) return null;
  let v = q.v, rest = q.rest;
  // "two (2) ordinary shares": the figure in brackets must agree.
  let m = rest.match(/^\s*\(\s*([\d.,\/]+)\s*\)/);
  if (m) { const b = readQty(m[1]); if (!b || Math.abs(b.v - v) > 1e-9) return null; rest = rest.slice(m[0].length); }
  // "one half of one ordinary share", "1/3 of a share".
  m = rest.match(/^\s*of\s+/);
  if (m) { const o = readQty(rest.slice(m[0].length)); if (!o) return null; v *= o.v; rest = o.rest; }
  // Then the share it counts, with only words for the kind of share in between.
  m = rest.match(/^\s*((?:[a-z\-]+\s+){0,4}?)(?:shares?|stock)/);
  if (!m) return null;
  // Some covers lose the space after a class letter ("Class Aordinary shares").
  const kindWord = (w) => SHARE_WORDS.test(w) || /^[a-z](?:ordinary|common|equity|preferred|preference)$/.test(w);
  if (m[1].trim() && !m[1].trim().split(/\s+/).every(kindWord)) return null;
  // A bundle ("ten ordinary shares and one preferred share") has no single count.
  if (/^[a-z]*\s*(?:,\s*)?(?:and|plus|together\s+with)\s+(?:\d|(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten)\b)/.test(rest.slice(m[0].length))) return null;
  // How many depositary shares the clause speaks of: "ten ADSs representing one share" is one tenth each.
  let per = 1;
  const pre = t.slice(0, c.index).replace(/[\s,]+$/, '');
  const pm = pre.match(new RegExp(`([a-z0-9.\\/\\- ]*?)\\s*${ADS_NOUN}\\s*(?:\\([^)]*\\))?\\s*(?:each)?$`));
  if (pm && pm[1].trim()) {
    const toks = pm[1].trim().split(/[\s-]+/);
    let k = toks.length;
    while (k > 0 && (isNumWord(toks[k - 1]) || /^\d+(?:\.\d+)?$/.test(toks[k - 1]))) k--;
    const tail = toks.slice(k);
    if (tail.length) { const f = readQty(tail.join(' ')); if (!f || f.rest.trim()) return null; per = f.v; }
  }
  const ratio = v / per;
  if (!(ratio > 0) || !Number.isFinite(ratio) || ratio < 1e-4 || ratio > 1e5) return null;
  return +ratio.toPrecision(12);
}

// ---- cover page share counts ----
const COVER_FACTS = /<dei:(EntityCommonStockSharesOutstanding|TradingSymbol|Security12bTitle|SecurityExchangeName)\b[^>]*?\bcontextRef="([^"]+)"[^>]*>([^<]*)<\/dei:\1>/g;
const CLASS_AXIS = 'us-gaap:StatementClassOfStockAxis';
const ADR_AXES = new Set([CLASS_AXIS, 'ifrs-full:ClassesOfShareCapitalAxis']);
function parseCover(x) {
  const facts = [...x.matchAll(COVER_FACTS)].map((m) => ({ tag: m[1], ctx: m[2], val: m[3].trim() }));
  const ctxIds = new Set(facts.map((f) => f.ctx));
  const ctx = new Map();
  for (const m of x.matchAll(/<(?:xbrli:)?context\b[^>]*?\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:xbrli:)?context>/g)) {
    if (!ctxIds.has(m[1])) continue;
    const dims = [...m[2].matchAll(/<xbrldi:explicitMember[^>]*dimension="([^"]+)"[^>]*>([^<]+)</g)].map((d) => [d[1], d[2].trim()]);
    const inst = (m[2].match(/<(?:xbrli:)?instant>([^<]+)</) || [])[1] || null;
    ctx.set(m[1], { dims, inst });
  }
  const classes = new Map(); // member ('' when no class) -> { shares, asOf, symbol, title, exchange }
  const get = (k) => { if (!classes.has(k)) classes.set(k, {}); return classes.get(k); };
  for (const f of facts) {
    const c = ctx.get(f.ctx);
    if (!c) return { bad: 'missing context' };
    const other = c.dims.filter(([d]) => d !== CLASS_AXIS);
    if (other.length) continue; // another registrant or a breakdown we do not use
    const member = (c.dims.find(([d]) => d === CLASS_AXIS) || [])[1] || '';
    const e = get(member);
    if (f.tag === 'EntityCommonStockSharesOutstanding') {
      const v = Number(f.val.replace(/,/g, ''));
      if (v > 0 && (!e.asOf || (c.inst || '') > e.asOf)) { e.shares = v; e.asOf = c.inst; }
    } else if (f.tag === 'TradingSymbol') e.symbol = f.val;
    else if (f.tag === 'Security12bTitle') e.title = f.val.replace(/&#160;|\u00a0/g, ' ').replace(/&amp;/g, '&');
    else if (f.tag === 'SecurityExchangeName') e.exchange = f.val;
  }
  // The listing lines, one per context, so lines that carry no class are not merged into one another.
  const lines = new Map();
  for (const f of facts) {
    if (f.tag !== 'Security12bTitle' && f.tag !== 'TradingSymbol') continue;
    const l = lines.get(f.ctx) || {};
    if (f.tag === 'TradingSymbol') l.symbol = f.val; else l.title = cleanTitle(f.val);
    lines.set(f.ctx, l);
  }
  const depLines = [];
  for (const l of lines.values()) {
    if (!l.symbol || !isDepositaryTitle(l.title)) continue;
    if (!depLines.some((d) => normSym(d.symbol) === normSym(l.symbol) && d.title === l.title)) depLines.push(l);
  }
  const depositary = [...classes.values()].some((e) => DEP_RX.test(e.title || '')) || [...lines.values()].some((l) => isDepositaryTitle(l.title));
  // Exactly one depositary line, with a count read from its title: the underlying shares are the cover's counts for
  // the company's own classes. Counts per class are added up; a count with no class is used only when there are none.
  // Foreign filers often tag their classes on the IFRS class axis, so both axes are read here.
  let adr = null;
  if (depLines.length === 1) {
    const ratio = adsRatio(depLines[0].title);
    const counts = new Map(); // member -> { shares, asOf }
    const titles = new Map(); // member -> title
    for (const f of facts) {
      const c = ctx.get(f.ctx);
      if (!c || c.dims.some(([d]) => !ADR_AXES.has(d))) continue;
      const member = (c.dims.find(([d]) => ADR_AXES.has(d)) || [])[1] || '';
      if (f.tag === 'Security12bTitle') titles.set(member, cleanTitle(f.val));
      if (f.tag !== 'EntityCommonStockSharesOutstanding') continue;
      const v = Number(f.val.replace(/,/g, ''));
      const e = counts.get(member);
      if (v > 0 && (!e || (c.inst || '') > e.asOf)) counts.set(member, { shares: v, asOf: c.inst || '' });
    }
    const depMember = (k) => !!k && (/^(?:adr|ads|gds)(?=[A-Z_]|s?Member|$)|depositary/i.test(k.replace(/^[A-Za-z\-_]+:/, '')) || isDepositaryTitle(titles.get(k)));
    const own = [...counts.entries()].filter(([k]) => !depMember(k));
    const perClass = own.filter(([k]) => k);
    const used = perClass.length ? perClass : own.filter(([k]) => !k);
    const total = used.reduce((a, [, e]) => a + e.shares, 0);
    const asOf = used.map(([, e]) => e.asOf).filter(Boolean).sort()[0] || null;
    if (ratio && total > 0) adr = { symbol: normSym(depLines[0].symbol), ratio, title: depLines[0].title, shares: total, asOf, classCount: used.length };
  }
  const dep = { depositary, adr, depositaryLines: depLines.length };
  const withShares = [...classes.entries()].filter(([, e]) => e.shares);
  if (!withShares.length) return { bad: 'no share count', ...dep };
  const commonTitle = (t) => /common|ordinary|capital stock/i.test(t || '') && !/preferred|note|depositary|warrant|debenture|unit|right|bond/i.test(t || '');
  const out = [];
  const unlisted = [];
  let usedLine = false;
  for (const [member, e] of withShares) {
    let symbol = e.symbol, title = e.title, exchange = e.exchange;
    if (!member) {
      // One count with no class: the single common stock line on the cover page.
      const blank = classes.get('');
      if (blank && blank.symbol) { symbol = blank.symbol; title = blank.title; exchange = blank.exchange; }
      else {
        const commons = [...classes.values()].filter((v) => v.symbol && commonTitle(v.title));
        if (commons.length !== 1) return { bad: commons.length ? 'two common lines' : 'no listed common stock', ...dep };
        ({ symbol, title, exchange } = commons[0]);
      }
    }
    if (!symbol && member) {
      // The listing line carries no class, and the main class is tagged as plain common stock or class A: that class is the listed one.
      const line = classes.get('');
      if (line && line.symbol && !usedLine && /(?:^|:)(?:CommonStock|CommonClassA|ClassACommonStock|ClassA|CommonStockClassA)Member$/i.test(member)) { ({ symbol, title, exchange } = line); usedLine = true; }
    }
    if (!symbol) { unlisted.push({ label: member.replace(/^[a-z\-]+:/, '').replace(/Member$/, '').replace(/([a-z])([A-Z0-9])/g, '$1 $2'), shares: e.shares, asOf: e.asOf }); continue; }
    out.push({ symbol: normSym(symbol), shares: e.shares, asOf: e.asOf, title: title || null, exchange: exchange || null });
  }
  if (!out.length) return { bad: 'no listed class', unlisted, ...dep };
  return { classes: out, unlisted, ...dep };
}
export { parseCover };

const coverMemo = new Cache(300, 12 * 3600000);
async function cover(sub) {
  const p = sub.periodic;
  const key = p.acc;
  const hit = coverMemo.get(key);
  if (hit) return hit;
  // Stop reading once the cover facts have been seen and the file has moved well past them.
  const enough = (t) => {
    const last = t.lastIndexOf('<dei:');
    return t.includes('EntityCommonStockSharesOutstanding') && last > 0 && t.length - last > 200000;
  };
  let url = FILING_URL(sub.cik, p.acc, p.doc.replace(/\.htm$/i, '_htm.xml'));
  let r = await fetchTextUntil(url, enough);
  if (r.status === 404) {
    const idx = await fetchJson(FILING_URL(sub.cik, p.acc, 'index.json'), 6000);
    const items = idx.json && idx.json.directory && idx.json.directory.item || [];
    const f = items.find((i) => /_htm\.xml$/i.test(i.name)) || items.find((i) => /\.xml$/i.test(i.name) && !/FilingSummary|_(cal|def|lab|pre)\.xml$/i.test(i.name));
    if (!f) return coverMemo.set(key, { bad: 'no data file', url });
    url = FILING_URL(sub.cik, p.acc, f.name);
    r = await fetchTextUntil(url, enough);
  }
  if (r.status !== 200) throw Object.assign(new Error('cover ' + r.status), { unreachable: r.status !== 404 && r.status !== 403, status: r.status });
  const parsed = parseCover(r.text);
  return coverMemo.set(key, { ...parsed, url });
}

// Fallback when the cover data cannot be read: the dimensionless cover count, newest by end date.
async function conceptCount(cik) {
  const { status, json } = await fetchJsonFast(CONCEPT_URL(cik), 5000);
  if (status !== 200 || !json || !json.units || !json.units.shares) return null;
  const rows = json.units.shares.filter((r) => r.val > 0 && r.end).sort((a, b) => (a.end < b.end ? 1 : -1));
  return rows.length ? { shares: rows[0].val, asOf: rows[0].end, url: CONCEPT_URL(cik) } : null;
}

// ---- prices ----
// A fresh read is reused for a minute. The last good read is kept (marked old) for when the feed does not answer.
const priceMemo = new Cache(800, 60000);
const lastGood = new Map();
const priceFlight = new Map();
const PRICE_URL2 = (sym) => PRICE_URL(sym).replace('query1.', 'query2.');
async function readPrice(sym) {
  // The feed has two hosts for the same record. The second is asked when the first has not answered in a second.
  try {
    const { status, json } = await fetchJsonFast([PRICE_URL(sym), PRICE_URL2(sym)], 4000, 1000);
    const m = json && json.chart && json.chart.result && json.chart.result[0] && json.chart.result[0].meta;
    return status === 200 && m ? m : null;
  } catch { return null; }
}
export async function yahoo(sym) {
  const hit = priceMemo.get(sym);
  if (hit) return hit;
  if (priceFlight.has(sym)) return priceFlight.get(sym);
  const p = (async () => {
    const m = await readPrice(sym);
    if (!m) { const old = lastGood.get(sym); return old ? { ...old, old: true } : null; }
    if (m.currency !== 'USD' || typeof m.regularMarketPrice !== 'number' || !(m.regularMarketPrice > 0)) return { notUsd: true, currency: m.currency };
    const v = { price: m.regularMarketPrice, timeMs: m.regularMarketTime * 1000, name: m.longName || m.shortName || null, exchange: m.fullExchangeName || null };
    lastGood.set(sym, v);
    return priceMemo.set(sym, v);
  })();
  priceFlight.set(sym, p);
  try { return await p; } finally { priceFlight.delete(sym); }
}
const nasdaqCheck = sideSource();
async function nasdaq(sym) {
  return nasdaqCheck.run(async () => {
    const { status, json } = await fetchJson(NASDAQ_URL(sym), 6000);
    const p = json && json.data && json.data.primaryData;
    const v = p && Number(String(p.lastSalePrice || '').replace(/[$,]/g, ''));
    return status === 200 && v > 0 ? { price: v } : null;
  });
}
// Nasdaq's own market value for a symbol. A cross check only, never the figure.
const summaryCheck = sideSource();
function nasdaqCap(sym) {
  return summaryCheck.run(async () => {
    const { status, json } = await fetchJson(NASDAQ_SUMMARY_URL(sym.replace(/-/g, '.')), 6000);
    const v = json && json.data && json.data.summaryData && json.data.summaryData.MarketCap && json.data.summaryData.MarketCap.value;
    const n = Number(String(v || '').replace(/[$,]/g, ''));
    return status === 200 && n > 0 ? { cap: n } : null;
  });
}

const niceSec = (n) => {
  const s = String(n || '').replace(/\s*\/[A-Z]*\/?\s*$/, '').trim();
  if (s !== s.toUpperCase()) return s;
  return s.split(' ').map((w) => (/^(CORP|INC|CO|COM|LTD|PLC)$/.test(w) || w.length > 3 ? w[0] + w.slice(1).toLowerCase() : w)).join(' ');
};

export const MAX_SHARE_AGE_LABEL = 200; // beyond this the share count is labelled as old
const MAX_SHARE_AGE_HARD = 800;         // beyond this there is no honest figure

// -> { ok: true, ... } | { ok: false, reason, sentence?, internal }
export async function usFigure(found, nowMs = Date.now()) {
  const { sub } = found;
  // Start the price reads while the filing is read: the tickers are already known from the filing index.
  const guess = sub.tickers.filter((t, i) => !/-P/.test(t) && /NYSE|Nasdaq|CBOE/i.test(sub.exchanges[i] || '')).slice(0, 3);
  for (const g of guess) yahoo(g).catch(() => null);
  // The listed common stock tickers the SEC holds for the filer.
  const main = sub.tickers.filter((t, i) => !/-P/.test(t) && /NYSE|Nasdaq|CBOE/i.test(sub.exchanges[i] || ''));
  const exchOf = (sym) => sub.exchanges[sub.tickers.indexOf(sym)] || null;
  // The SEC's bulk file of cover page counts holds a company only when its cover states one count with no class split.
  // Foreign filers are never taken from it: their listed security may be a receipt, which only the filing shows.
  const bk = found.status === 'found' ? bookCount(sub.cik) : null;
  const sameFiling = !!bk && bk.accn === sub.periodic.acc;
  const fromBook = (sym) => ({ classes: [{ symbol: sym, shares: bk.shares, asOf: bk.asOf, title: null, exchange: exchOf(sym) }], unlisted: [], depositary: false });
  const tCover = Date.now();
  let cv, via = 'filing', shareNote = null;
  if (sameFiling && main.length === 1 && !coverMemo.get(sub.periodic.acc)) {
    // The count on the cover of this very report, one listed stock: no need to read the report itself.
    cv = fromBook(main[0]); via = 'bulk';
  } else {
    const reading = cover(sub).then((v) => v, (e) => ({ bad: 'cover unreadable ' + (e.status || e.message), unreachable: !!e.unreachable, failed: true }));
    cv = bk && main.length ? await Promise.race([reading, new Promise((r) => setTimeout(() => r(null), COVER_WAIT))]) : await reading;
    if (!cv || cv.failed) {
      if (bk && main.length) {
        // The report did not arrive in time or could not be read. The single count the company reports is used with
        // its common stock ticker: the only one, or the shortest when preferred shares or notes are listed beside it.
        const sym = main.length === 1 ? main[0] : main.slice().sort((a, b) => a.length - b.length)[0];
        const why = cv ? 'could not be read' : 'did not arrive in time';
        cv = fromBook(sym); via = sameFiling ? 'bulk late' : 'bulk late other filing';
        if (main.length > 1) shareNote = `The company's report ${why}, so its single reported share count is used with the price of ${sym}, its common stock ticker among ${main.join(', ')}.`;
      } else if (!cv) cv = await reading;
    }
  }
  const coverMs = Date.now() - tCover;
  const viaBook = via !== 'filing';
  const filing = { form: sub.periodic.form, filed: sub.periodic.filed, url: cv.url || FILING_URL(sub.cik, sub.periodic.acc, sub.periodic.doc) };
  let classes = cv.classes, shareSource = viaBook && !sameFiling
    ? { name: 'SEC company facts, shares outstanding from the cover page', url: CONCEPT_URL(sub.cik) }
    : { name: `SEC filing, ${sub.periodic.form} cover page`, url: filing.url };
  const untraded = cv.unlisted || [];
  // A foreign filer whose one US line is a depositary share with a stated count.
  if (found.status === 'foreignfiler' && cv.adr) return adrFigure(found, cv, { filing, shareSource, coverMs, nowMs });
  if (!classes) {
    // Single listed stock only, and only the dimensionless count from the SEC concept file.
    if (main.length !== 1 || untraded.length) return { ok: false, reason: cv.unreachable ? 'unreachable' : 'no_figure', internal: `cover: ${cv.bad}; tickers ${sub.tickers.join(' ')}` };
    let cc = bk ? { shares: bk.shares, asOf: bk.asOf, url: CONCEPT_URL(sub.cik) } : null;
    if (!cc) { try { cc = await conceptCount(sub.cik); } catch { /* none */ } }
    if (!cc) return { ok: false, reason: cv.unreachable ? 'unreachable' : 'no_figure', internal: `cover: ${cv.bad}; no concept count` };
    classes = [{ symbol: main[0], shares: cc.shares, asOf: cc.asOf, title: null, exchange: null }];
    shareSource = { name: 'SEC company facts, shares outstanding from the cover page', url: cc.url };
  }
  // A foreign filer: only a class that is itself listed in the US in dollars counts. Receipts stand for an unknown ratio.
  if (found.status === 'foreignfiler') {
    if (cv.depositary || !cv.classes) classes = [];
    if (!classes.length) return { ok: false, reason: 'foreign_listing', name: niceSec(sub.name), internal: `${sub.periodic.form}: only depositary receipts listed` };
  }
  let ageWorst = 0;
  for (const c of classes) {
    const age = (nowMs - Date.parse(c.asOf + 'T00:00:00Z')) / DAY;
    if (!c.asOf || !(age <= MAX_SHARE_AGE_HARD)) return { ok: false, reason: 'stale_shares', name: niceSec(sub.name), internal: `share count for ${c.symbol} dated ${c.asOf}` };
    ageWorst = Math.max(ageWorst, age);
  }
  const checks = classes.map((c) => (/nasdaq/i.test(c.exchange || '') ? nasdaq(c.symbol) : Promise.resolve(null)));
  // A foreign filer's own listed share: Nasdaq's market value is read beside it as a cross check.
  const capCheck = found.status === 'foreignfiler' && classes.length === 1 ? nasdaqCap(classes[0].symbol) : null;
  const tPrice = Date.now();
  let prices;
  try { prices = await Promise.all(classes.map((c) => yahoo(c.symbol))); } catch { prices = null; }
  if (!prices || prices.some((p) => !p)) return { ok: false, reason: 'price_unreachable', name: niceSec(sub.name), internal: 'price feed did not answer' };
  if (prices.some((p) => p.notUsd)) return { ok: false, reason: 'no_figure', internal: 'price not in US dollars' };
  const [cks, ckCap] = await Promise.all([Promise.all(checks.map((p) => within(p, CHECK_GRACE))), capCheck ? within(capCheck, CHECK_GRACE_FOREIGN) : null]);
  const parts = classes.map((c, i) => ({ ...c, price: prices[i].price, priceMs: prices[i].timeMs, priceOld: !!prices[i].old, check: cks[i] ? cks[i].price : null }));
  const cap = Math.round(parts.reduce((a, p) => a + p.shares * p.price, 0));
  if (ckCap && wildlyOff(cap, ckCap.cap)) return { ok: false, reason: 'foreign_listing', mismatch: true, name: niceSec(sub.name), internal: `${sub.periodic.form}: direct line figure ${cap} against exchange figure ${ckCap.cap}, out by a factor of two or more` };
  const primary = parts.find((p) => p.symbol === found.typed) || parts[0];
  const name = prices[classes.indexOf(classes.find((c) => c.symbol === primary.symbol))].name || niceSec(sub.name);
  return { ok: true, cap, parts, untraded, ageDays: Math.round(ageWorst), name: name.replace(/\s+Class [A-Z].*$/i, ''), secName: niceSec(sub.name), shareSource, filing, cik: sub.cik, foreign: found.status === 'foreignfiler', via, shareNote, capCheck: ckCap ? ckCap.cap : null, capCheckTried: !!capCheck, ms: { ...(found.ms || {}), shares: coverMs, price: Date.now() - tPrice } };
}

// The value of a foreign filer whose US line is a depositary share: the company's own shares, turned into depositary
// shares at the count its annual report states, times the depositary share's US dollar price.
async function adrFigure(found, cv, { filing, shareSource, coverMs, nowMs }) {
  const { sub } = found;
  const a = cv.adr;
  const age = (nowMs - Date.parse(a.asOf + 'T00:00:00Z')) / DAY;
  if (!a.asOf || !(age <= MAX_SHARE_AGE_HARD)) return { ok: false, reason: 'stale_shares', name: niceSec(sub.name), internal: `share count for ${a.symbol} dated ${a.asOf}` };
  const capCheck = nasdaqCap(a.symbol);
  const tPrice = Date.now();
  let p;
  try { p = await yahoo(a.symbol); } catch { p = null; }
  if (!p) return { ok: false, reason: 'price_unreachable', name: niceSec(sub.name), internal: 'price feed did not answer' };
  if (p.notUsd) return { ok: false, reason: 'no_figure', internal: 'price not in US dollars' };
  const ck = await within(capCheck, CHECK_GRACE_FOREIGN);
  const depShares = a.shares / a.ratio;
  const cap = Math.round(depShares * p.price);
  if (ck && wildlyOff(cap, ck.cap)) return { ok: false, reason: 'foreign_listing', mismatch: true, name: niceSec(sub.name), internal: `${sub.periodic.form}: adr ratio ${a.ratio} figure ${cap} against exchange figure ${ck.cap}, out by a factor of two or more` };
  const part = { symbol: a.symbol, shares: a.shares, asOf: a.asOf, title: a.title, exchange: null, price: p.price, priceMs: p.timeMs, priceOld: !!p.old, check: null };
  const name = (p.name || niceSec(sub.name)).replace(/\s+Class [A-Z].*$/i, '');
  return { ok: true, cap, parts: [part], untraded: [], ageDays: Math.round(age), name, secName: niceSec(sub.name), shareSource, filing, cik: sub.cik, foreign: true, via: 'filing', shareNote: null,
    adr: { symbol: a.symbol, ratio: a.ratio, title: a.title, classCount: a.classCount, depShares }, capCheck: ck ? ck.cap : null, capCheckTried: true,
    ms: { ...(found.ms || {}), shares: coverMs, price: Date.now() - tPrice } };
}

// Start up read: the filing and index of the common companies, so their first question is fast. Gentle on the SEC.
export async function warmCompanies(list, { pause = 150 } = {}) {
  let n = 0;
  for (const name of list) {
    try {
      const f = await findUSWanted({ name, ticker: null });
      if (f.status === 'found') { await cover(f.sub).catch(() => null); n++; }
    } catch { /* skip */ }
    await new Promise((r) => setTimeout(r, pause));
  }
  return n;
}
