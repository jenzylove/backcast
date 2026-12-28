// SEC EDGAR: find a filer and read its filing list from the public submissions files.
// Sources (keyless, client name backcast/0.1 (public data client)):
//   name or ticker lookup  https://efts.sec.gov/LATEST/search-index?keysTyped=TEXT  (SEC's own company search box)
//   filing list            https://data.sec.gov/submissions/CIK##########.json      (filings.recent, newest first)
//   older filings          https://data.sec.gov/submissions/CIK##########-submissions-NNN.json (listed in filings.files)
// SEC asks for at most 10 requests a second. Every call here waits its turn so we start at most 8 a second.
import { fetchJson, Cache, DAY } from '../cap/net.mjs';

export const SUB_URL = (cik) => `https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`;
export const FILE_URL = (name) => `https://data.sec.gov/submissions/${name}`;
const EFTS_URL = (q) => `https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(q)}`;
export const INDEX_URL = (cik, acc) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${acc.replace(/-/g, '')}/${acc}-index.htm`;
export const BROWSE_URL = (cik) => `https://www.sec.gov/edgar/browse/?CIK=${+cik}`;
export const MAX_HISTORY_FILES = 8;

// ---- polite pacing: one start every 125 ms across the whole process ----
let nextSlot = 0;
async function turn() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + 125;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}
export async function secJson(url, ms = 6000) { await turn(); return fetchJson(url, ms); }

// Single flight plus a time limited memory cache.
export function cached(cache) {
  const inflight = new Map();
  return (key, fn) => {
    const hit = cache.get(key);
    if (hit !== undefined) return Promise.resolve(hit);
    if (inflight.has(key)) return inflight.get(key);
    const p = fn().then((v) => { if (v !== undefined) cache.set(key, v); return v; }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };
}
export const unreachableErr = (what) => Object.assign(new Error(what), { unreachable: true });

// ---- name lookup ----
const SUFFIX = new Set(['inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'com', 'ltd', 'limited', 'plc', 'holdings', 'holding', 'group', 'the', 'and', 'sa', 'nv', 'ag', 'llc', 'lp', 'de', 'new', 'se', 'ab', 'asa', 'bv']);
export const words = (s) => String(s || '').toLowerCase().replace(/([a-z0-9])['’]s\b/g, '$1s').replace(/&/g, ' and ').replace(/\.com\b/g, ' com').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
export const core = (s) => words(s).filter((w) => !SUFFIX.has(w));
export const normSym = (s) => String(s || '').toUpperCase().replace(/[./ ]/g, '-');

// EDGAR ends some names with a marker of its own ("/FI", "/DE/", "/NEW/"). It is not part of the company name.
const cleanEntity = (e) => String(e || '').replace(/\s*\([^)]*\)\s*$/, '').replace(/(?:\s*\/[A-Z]{2,5}\/?)+\s*$/, '').replace(/\s+/g, ' ').trim();
const eftsCache = cached(new Cache(500, DAY));
async function efts(q) {
  return eftsCache(q.toLowerCase(), async () => {
    // The search box answers a server error now and then for a text it can answer a moment later.
    let status = 0, json = null;
    for (let i = 0; i < 3; i++) {
      try { ({ status, json } = await secJson(EFTS_URL(q))); } catch { status = 0; json = null; }
      if (status === 200 && json && json.hits) break;
      if (status >= 400 && status < 500) return [];
      if (i < 2) await new Promise((r) => setTimeout(r, 500 + 700 * i));
    }
    if (status !== 200 || !json || !json.hits) throw unreachableErr('efts ' + status);
    return (json.hits.hits || []).map((h, i) => ({
      cik: +h._id,
      entity: cleanEntity(h._source.entity),
      tickers: String(h._source.tickers || '').split(',').map((x) => normSym(x.trim())).filter(Boolean),
      rank: +h._source.rank || 0,
      pos: i,
    }));
  });
}

// Match rules (fixed):
//  1. a ticker typed in capitals, or a single short token when no name matches, that a listed filer carries;
//  2. a filer whose name, without words such as Inc, Corp or Group, equals the text (listed filers first;
//     an unlisted filer only when the text itself carries a company word such as Inc or LLC);
//  3. a listed filer whose name starts with the words of the text, or holds all of them;
//  4. when several filers fit, the best one is taken by a fixed order: it has a listed ticker, then the highest
//     EDGAR lookup rank, then the first place in the search results. The others are returned as `others`.
// -> { cik, name, how, others? } | null
function choose(hits, text, { companyWord, tickerHint, secOnly }) {
  const qc = core(text);
  const qj = qc.join('');
  const listed = hits.filter((h) => h.tickers.length);
  const sym = tickerHint || (/^[A-Z]{1,5}(?:[.-][A-Z]{1,2})?$/.test(text.trim()) ? text.trim() : null);
  if (sym) { const s = listed.find((h) => h.tickers.includes(normSym(sym))); if (s) return { ...s, how: 'ticker' }; }
  if (!qj) return null;
  // EDGAR files some names with the words turned round ("SAINSBURY J PLC" for J Sainsbury plc), so a name made of
  // the same words in another order is the same name. Only names of two words or more are matched that way.
  const sameWords = (ec) => qc.length >= 2 && ec.length === qc.length && [...ec].sort().join(' ') === [...qc].sort().join(' ');
  const straight = hits.filter((h) => core(h.entity).join('') === qj);
  const exact = straight.length ? straight : hits.filter((h) => sameWords(core(h.entity)));
  const exL = exact.filter((h) => h.tickers.length);
  const best = (list, how) => {
    const sorted = [...list].sort((a, b) => (b.tickers.length ? 1 : 0) - (a.tickers.length ? 1 : 0) || b.rank - a.rank || a.pos - b.pos);
    return { ...sorted[0], how, others: sorted.slice(1, 4).map((h) => h.entity) };
  };
  // Text typed all in lower case reads as a plain topic ("safety", "lithium") unless it names a listed
  // company in two words or more, or carries a company word, a form or a CIK.
  if (!/[A-Z]/.test(text) && !companyWord && !secOnly) return exL.length && qc.length >= 2 ? { ...exL[0], how: 'name' } : null;
  if (exL.length) return best(exL, 'name');
  // An unlisted filer needs a company word, an SEC only request, or to be a filer EDGAR users look up a lot.
  const exU = exact.filter((h) => companyWord || secOnly || h.rank >= 1e6);
  if (exU.length) return best(exU, 'name');
  const prefix = listed.filter((h) => { const ec = core(h.entity); return ec.length > qc.length && qc.every((w, i) => ec[i] === w); });
  if (prefix.length) return best(prefix, 'name start');
  // Every word of the text sits in the filer's name, in any place.
  const inside = listed.filter((h) => { const ew = core(h.entity); return qc.length >= 1 && qc.every((w) => ew.includes(w)); });
  if (inside.length && (companyWord || secOnly || /[A-Z]/.test(text))) return best(inside, 'name start');
  if (/^[A-Za-z]{1,5}$/.test(text.trim())) { const s = listed.find((h) => h.tickers.includes(normSym(text.trim()))); if (s) return { ...s, how: 'ticker' }; }
  return null;
}
// The search box shows ten results and can leave the listed company out when banks, trusts and old shells share
// its name (JPMorgan Chase, Bank of America, Morgan Stanley). SEC's full text search names the filers whose annual
// reports carry a phrase, most documents first. A listed one whose name holds every word of the text is the company.
//   https://efts.sec.gov/LATEST/search-index?q="NAME"&forms=10-K   (aggregations.entity_filter.buckets)
const ANNUAL_URL = (q) => `https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent('"' + q + '"')}&forms=10-K`;
const annualCache = cached(new Cache(300, DAY));
async function annualFilers(name) {
  return annualCache(name.toLowerCase(), async () => {
    let status = 0, json = null;
    for (let i = 0; i < 2; i++) {
      try { ({ status, json } = await secJson(ANNUAL_URL(name), 7000)); } catch { status = 0; json = null; }
      if (status === 200 && json && json.aggregations) break;
      if (status >= 400 && status < 500) return [];
      if (i < 1) await new Promise((r) => setTimeout(r, 600));
    }
    if (status !== 200 || !json || !json.aggregations) throw unreachableErr('annual filers ' + status);
    const out = [];
    for (const b of (json.aggregations.entity_filter && json.aggregations.entity_filter.buckets) || []) {
      // "MORGAN STANLEY  (MS, MS-PA)  (CIK 0000895421)": the name, the tickers when listed, the CIK.
      const m = /^(.*?)\s+(?:\(([^()]*)\)\s+)?\(CIK (\d{10})\)\s*$/.exec(String(b.key));
      if (!m) continue;
      out.push({ cik: +m[3], entity: cleanEntity(m[1]), tickers: String(m[2] || '').split(',').map((x) => normSym(x.trim())).filter(Boolean) });
    }
    return out;
  });
}
// The listed annual report filer whose name holds every word of the text, or starts with the same letters at a
// word break ("JP Morgan" and "J P MORGAN CHASE & CO"). -> { cik, entity, tickers } | null
// With sameName, the first annual report filer, listed or not, whose name is the text itself once words such as
// Inc, Corp and Holdings are set aside ("Lehman Brothers" and LEHMAN BROTHERS HOLDINGS INC).
export async function listedNamesake(text, { sameName = false } = {}) {
  const qc = core(text);
  if (!qc.length || qc.join('').length < 3) return null;
  const qj = qc.join('');
  const list = await annualFilers(String(text).replace(/"/g, ' ').replace(/\s+/g, ' ').trim());
  if (sameName) return list.find((f) => [...core(f.entity)].sort().join(' ') === [...qc].sort().join(' ')) || null;
  for (const f of list) {
    if (!f.tickers.length) continue;
    const ec = core(f.entity);
    const all = qc.every((w) => ec.includes(w));
    let lead = false;
    if (!all && qc.length >= 2) { let j = ''; for (const w of ec) { j += w; if (j === qj) { lead = true; break; } if (!qj.startsWith(j)) break; } }
    if (all || lead) return f;
  }
  return null;
}

// Names people use for a company whose SEC registrant carries another name. Language only: the name, and the
// registrant it means today. Used when the name itself finds no filer, or an old one that filed nothing asked for.
const KNOWN_AS = {
  google: 'Alphabet', facebook: 'Meta Platforms', 'deutsche bank': 'Deutsche Bank Aktiengesellschaft',
  'jp morgan': 'JPMorgan Chase', 'j p morgan': 'JPMorgan Chase', 'jp morgan chase': 'JPMorgan Chase', 'j p morgan chase': 'JPMorgan Chase',
};
export const knownAs = (text) => KNOWN_AS[core(text).join(' ')] || null;

// Looks up a company by name or ticker through SEC's own company search.
// -> { status: 'found', cik, name, how, others } | { status: 'none' }
// Throws { unreachable } when the search did not answer.
// quick: the search box only, and only a filer with listed shares or a ticker match counts.
export async function findFiler(text, { companyWord = false, tickerHint = null, secOnly = false, quick = false } = {}) {
  const t = String(text || '').trim();
  if (!t || t.length > 160) return { status: 'none' };
  const tries = [t];
  const qc = core(t);
  const plain = words(t).join(' ');
  // "McDonald's" is typed into the search box as "mcdonalds".
  if (plain && plain !== t.toLowerCase() && /['\u2019]/.test(t)) tries.push(plain);
  if (qc.length && qc.join(' ') !== plain) tries.push(qc.join(' '));
  const done = (c) => ({ status: 'found', cik: c.cik, name: c.entity, how: c.how, others: c.others || [] });
  // A company request (a company word, capitals or an SEC only question) may be checked against annual reports.
  const mayCheck = qc.length > 0 && (companyWord || secOnly || /[A-Z]/.test(t));
  const namesake = async (unlisted) => {
    if (!mayCheck) return null;
    let f; try { f = await listedNamesake(t); } catch { return null; }
    if (!f || (unlisted && f.cik === unlisted.cik)) return null;
    return { status: 'found', cik: f.cik, name: f.entity, how: 'name', others: unlisted ? [unlisted.entity] : [] };
  };
  let firstHits = null, failed = 0;
  for (const q of [...new Set(tries)]) {
    let hits;
    try { hits = await efts(q); } catch (e) { if (++failed === tries.length) throw e; continue; }
    if (!firstHits) firstHits = hits;
    const c = choose(hits, t, { companyWord, tickerHint, secOnly });
    if (!c) continue;
    // A match with listed shares, or one found by its ticker, is the company. A match with none may be an old
    // shell that shares the name of a listed company the ten results left out.
    if (c.tickers.length || c.how === 'ticker') return done(c);
    if (quick) return { status: 'none' };
    return (await namesake(c)) || done(c);
  }
  if (quick) return { status: 'none' };
  // The listed company can be pushed out of the ten results by related filers (banks, trusts, people).
  // When the results show the name is in use, ask again with the usual company words added.
  const family = (firstHits || []).some((h) => { const ec = core(h.entity); return qc.length && qc.every((w, i) => ec[i] === w); });
  if (family) {
    for (const extra of ['corp', 'inc', 'co']) {
      let hits;
      try { hits = await efts(`${qc.join(' ')} ${extra}`); } catch { continue; }
      const c = choose(hits.filter((h) => h.tickers.length), t, { companyWord, tickerHint, secOnly });
      if (c) return done(c);
    }
  }
  const n = await namesake(null);
  if (n) return n;
  const later = mayCheck ? knownAs(t) : null;
  if (later && core(later).join(' ') !== qc.join(' ')) return findFiler(later, { secOnly: true });
  return { status: 'none' };
}

// ---- filing lists ----
// Lists are kept as the columns SEC sends. Rows are built only for the filings that fall in a window, which keeps a
// filer with 26,000 listed filings fast. A copy older than 10 minutes is still served at once (up to a day) while a
// fresh one is read in the background; a failed refresh keeps the last good copy. A window that reaches today or
// yesterday never uses an older copy: it waits for the fresh read, so new filings are not missed.
const FRESH = 10 * 60000, STALE = 24 * 3600000;
const COLS = ['accessionNumber', 'filingDate', 'acceptanceDateTime', 'form', 'reportDate', 'primaryDocument', 'items'];
const colsOf = (block) => { const o = { n: (block.accessionNumber || []).length }; for (const c of COLS) o[c] = block[c] || null; return o; };
const rowAt = (b, i) => { const r = {}; for (const c of COLS) r[c] = b[c] ? b[c][i] : ''; return r; };
function swr(max) {
  const store = new Map(), inflight = new Map();
  const load = (key, fn) => {
    if (inflight.has(key)) return inflight.get(key);
    const p = fn().then((v) => { if (v !== undefined) { store.delete(key); store.set(key, { t: Date.now(), v }); while (store.size > max) store.delete(store.keys().next().value); } return v; }).finally(() => inflight.delete(key));
    inflight.set(key, p); return p;
  };
  const get = (key, fn, fresh = FRESH, olderOk = true) => {
    const e = store.get(key), age = e ? Date.now() - e.t : Infinity;
    if (e && age < fresh) return Promise.resolve(e.v);
    if (e && age < STALE && olderOk) { load(key, fn).catch(() => {}); return Promise.resolve(e.v); }
    return load(key, fn);
  };
  get.force = load;
  return get;
}
const subCache = swr(120);
const fileCache = swr(300);

// -> the submissions file, or null when SEC has no filer with that CIK.
// opts.freshOnly: never answer from a copy older than 10 minutes. opts.force: read again now.
export async function submissions(cik, { freshOnly = false, force = false } = {}) {
  const read = async () => {
    const { status, json } = await secJson(SUB_URL(cik), 8000);
    if (status === 404) return null;
    if (status !== 200 || !json || !json.filings) throw unreachableErr('submissions ' + status);
    return {
      cik: +cik, name: json.name, tickers: json.tickers || [], exchanges: json.exchanges || [], entityType: json.entityType || '',
      recent: colsOf(json.filings.recent || {}), files: json.filings.files || [],
    };
  };
  const p = force ? subCache.force(String(+cik), read) : subCache(String(+cik), read, FRESH, !freshOnly);
  return p.then((v) => (v === undefined ? null : v));
}
async function historyFile(name) {
  return fileCache(name, async () => {
    const { status, json } = await secJson(FILE_URL(name), 8000);
    if (status !== 200 || !json || !json.accessionNumber) throw unreachableErr('history ' + name + ' ' + status);
    return colsOf(json);
  }, DAY);
}

function pick(b, start, end, seen, rows) {
  const d = b.filingDate; if (!d) return;
  for (let i = 0; i < b.n; i++) {
    if (d[i] >= start && d[i] <= end && !seen.has(b.accessionNumber[i])) { seen.add(b.accessionNumber[i]); rows.push(rowAt(b, i)); }
  }
}
// Every filing of the filer with a filing date from start to end, both counted, newest first.
// Only the history files whose date range meets the window are read, all at once.
// -> { ok: true, rows, filesRead } | { ok: false, reason: 'too_many_files', needed }
export async function filingsIn(sub, start, end) {
  const recent = sub.recent;
  const oldest = recent.n ? recent.filingDate[recent.n - 1] : null;
  const rows = [], seen = new Set();
  pick(recent, start, end, seen, rows);
  const need = !oldest || start <= oldest ? sub.files.filter((f) => f.filingTo >= start && f.filingFrom <= end) : [];
  if (need.length > MAX_HISTORY_FILES) return { ok: false, reason: 'too_many_files', needed: need.length };
  if (need.length) {
    const got = await Promise.all(need.map((f) => historyFile(f.name)));
    for (const b of got) pick(b, start, end, seen, rows);
  }
  rows.sort((a, b) => (a.filingDate === b.filingDate ? (a.acceptanceDateTime < b.acceptanceDateTime ? 1 : -1) : (a.filingDate < b.filingDate ? 1 : -1)));
  return { ok: true, rows, filesRead: need.map((f) => f.name) };
}
// The newest filing in the recent list whose form is in the set (or any form when the set is null).
export function newestRow(sub, want) {
  const b = sub.recent;
  let best = null;
  for (let i = 0; i < b.n; i++) {
    if (want && !want.has(String(b.form[i]).toUpperCase())) continue;
    if (!best || b.filingDate[i] > best.filingDate || (b.filingDate[i] === best.filingDate && b.acceptanceDateTime[i] > best.acceptanceDateTime)) best = rowAt(b, i);
  }
  return best;
}

// Plain words for the forms people see most. Others show the form code alone.
const FORM_WORDS = {
  '10-K': 'annual report', '10-K405': 'annual report', '10-KT': 'transition annual report', '10-Q': 'quarterly report', '8-K': 'current report',
  '20-F': 'annual report of a foreign company', '40-F': 'annual report of a Canadian company', '6-K': 'report of a foreign company',
  '3': 'first insider holdings report', '4': 'insider trade report', '5': 'yearly insider holdings report', '144': 'notice of a planned share sale',
  'DEF 14A': 'proxy statement', 'DEFA14A': 'extra proxy material', 'PRE 14A': 'draft proxy statement', 'ARS': 'annual report to shareholders',
  'S-1': 'registration statement', 'S-3': 'registration statement', 'S-4': 'registration statement for a merger', 'S-8': 'registration of employee shares',
  'F-1': 'registration statement of a foreign company', 'F-3': 'registration statement of a foreign company',
  '424B2': 'prospectus', '424B3': 'prospectus', '424B4': 'prospectus', '424B5': 'prospectus', '424B7': 'prospectus', '424B8': 'prospectus', 'FWP': 'free writing prospectus',
  '13F-HR': 'institutional holdings report', '13F-NT': 'institutional holdings notice', 'SC 13G': 'ownership report', 'SC 13D': 'ownership report',
  'SCHEDULE 13G': 'ownership report', 'SCHEDULE 13D': 'ownership report', '11-K': 'employee plan annual report', 'SD': 'specialized disclosure report',
  'CORRESP': 'letter to the SEC', 'UPLOAD': 'letter from SEC staff', 'EFFECT': 'notice of effectiveness', 'CERT': 'exchange listing certificate',
  '8-A12B': 'registration of listed shares', 'S-1/A': 'registration statement change', 'D': 'notice of an exempt offering', 'N-CSR': 'fund shareholder report',
  'IRANNOTICE': 'notice of Iran related activity', '25-NSE': 'notice of delisting', 'NO ACT': 'no action letter',
};
export function formWords(form) {
  if (FORM_WORDS[form]) return FORM_WORDS[form];
  const base = form.replace(/\/A$/, '');
  if (base !== form && FORM_WORDS[base]) return `amended ${FORM_WORDS[base]}`;
  return null;
}
