// SEC EDGAR full text search (the JSON behind https://www.sec.gov/edgar/search/), covering 2001 onward.
//   https://efts.sec.gov/LATEST/search-index?q=PHRASE&forms=FORM&ciks=CIK10&dateRange=custom&startdt=YYYY-MM-DD&enddt=YYYY-MM-DD&from=N
// What was verified by hand (see docs/spikes/filings-sources.md):
//  - With no phrase, one hit is one filing (its first document). With a phrase, one hit is one document, so
//    a filing with exhibits can hit more than once and hits are de duplicated by accession number.
//  - `forms=F` matches the form and its amendments (F/A); `forms=F/A` matches the amendments only.
//    A comma list of forms is NOT a union (it gave wrong totals), so only one form is sent at a time.
//  - hits.total is exact up to 10,000 (relation "eq"); above that it says "gte", and the window is split.
//  - Each hit of a Form 8-K carries `items`, the item numbers the filing reports.
//  - The service answers a server error now and then for a request it answers a moment later, so reads are tried again.
//  - Every reply repeats the search it ran. Once, a reply came back for a narrower search than the one asked (an item
//    filter we never sent, on one exact address). So each reply is checked: the dates must be the ones asked and no
//    item filter may be present. A reply that fails the check is asked for again in another spelling of the same address.
import { secJson, cached, unreachableErr } from './sec.mjs';
import { Cache } from '../cap/net.mjs';

export const FTS_START = '2001-01-01';
const BASE = 'https://efts.sec.gov/LATEST/search-index';
const memo = cached(new Cache(400, 10 * 60000));

export function ftsUrl({ q, forms, ciks, start, end, from }) {
  const p = [];
  if (q) p.push('q=' + encodeURIComponent(q));
  if (ciks) p.push('ciks=' + String(ciks).padStart(10, '0'));
  if (forms) p.push('forms=' + encodeURIComponent(forms).replace(/%2F/gi, '/'));
  p.push('dateRange=custom', `startdt=${start}`, `enddt=${end}`);
  if (from) p.push('from=' + from);
  return `${BASE}?${p.join('&')}`;
}
export function pageUrl({ q, forms, start, end }) {
  const p = [];
  if (q) p.push('q=' + encodeURIComponent(q));
  p.push('dateRange=custom', `startdt=${start}`, `enddt=${end}`);
  if (forms) p.push('forms=' + encodeURIComponent(forms));
  return `https://www.sec.gov/edgar/search/#/${p.join('&')}`;
}

const cleanName = (n) => String(n || '').replace(/(\s*\([^)]*\))+\s*$/, '').replace(/\s+/g, ' ').trim();
// True when the search the service says it ran is the one asked for.
function sameSearch(j, { start, end }) {
  const f = j && j.query && j.query.query && j.query.query.bool && j.query.query.bool.filter;
  if (!Array.isArray(f)) return true; // no echo to check
  if (f.some((x) => x && x.terms && x.terms.items)) return false;
  const range = f.map((x) => x && x.range && x.range.file_date).find(Boolean);
  if (range && (String(range.gte) !== start || String(range.lte) !== end)) return false;
  return true;
}
// Other spellings of one address: the page offset written out, then the same fields in another order.
function spellings(params) {
  const url = ftsUrl(params);
  const out = [url];
  if (!params.from) out.push(url + '&from=0');
  const [base, qs] = url.split('?');
  out.push(base + '?' + qs.split('&').reverse().join('&'));
  return out;
}
// -> { total, exact, hits: [{ adsh, form, date, cik, name, items }] }
export async function ftsGet(params) {
  const url = ftsUrl(params);
  return memo(url, async () => {
    let last = 0;
    const tries = spellings(params);
    let spell = 0;
    for (let i = 0; i < 5; i++) {
      let r = null;
      try { r = await secJson(tries[spell], 7000); } catch { r = null; }
      if (r && r.status === 200 && r.json && r.json.hits && r.json.hits.total && !sameSearch(r.json, params)) {
        // A reply for another search: ask in the next spelling. No spelling left means no trusted answer.
        last = 'reply for another search';
        if (++spell >= tries.length) break;
        continue;
      }
      if (r && r.status === 200 && r.json && r.json.hits && r.json.hits.total) {
        const j = r.json;
        return {
          total: j.hits.total.value, exact: j.hits.total.relation === 'eq',
          hits: (j.hits.hits || []).map((h) => {
            const s = h._source || {};
            return { adsh: s.adsh, form: s.form || s.file_type || '', date: s.file_date, cik: String((s.ciks || [])[0] || '').replace(/^0+/, ''), name: cleanName((s.display_names || [])[0]), items: s.items || [] };
          }),
        };
      }
      last = r ? r.status : 0;
      if (r && r.status >= 400 && r.status < 500) break;
      await new Promise((res) => setTimeout(res, 300 + 300 * i));
    }
    throw unreachableErr('full text search ' + last);
  });
}

const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const tooMany = () => Object.assign(new Error('too many'), { tooMany: true });

// The exact total for a window. A window the search cannot total (over 10,000) is split in two and added up.
// budget.left counts the requests still allowed.
export async function exactTotal(base, start, end, budget) {
  if (budget.left <= 0) throw tooMany();
  budget.left--;
  const r = await ftsGet({ ...base, start, end });
  if (r.exact) return r.total;
  const span = dayDiff(start, end);
  if (span < 1) throw tooMany();
  // Four parts at once keeps the number of waits short.
  const k = Math.min(4, span + 1);
  const cuts = [];
  let from = start;
  for (let i = 1; i <= k; i++) {
    const to = i === k ? end : addDays(start, Math.floor(((span + 1) * i) / k) - 1);
    cuts.push([from, to]);
    from = addDays(to, 1);
  }
  const parts = await Promise.all(cuts.map(([s, e]) => exactTotal(base, s, e, budget)));
  return parts.reduce((t, x) => t + x, 0);
}

// Count of form F in a window. Amendments (F/A) are left out unless withAmend; a form already ending in /A is counted as is.
// -> { n, withAmend: bool (amendments are inside n) }
export async function formTotal(form, start, end, withAmend, budget, extra = {}) {
  if (withAmend || /\/A$/.test(form)) return { n: await exactTotal({ ...extra, forms: form }, start, end, budget), withAmend: withAmend && !/\/A$/.test(form) };
  const [all, amend] = await Promise.all([
    exactTotal({ ...extra, forms: form }, start, end, budget),
    exactTotal({ ...extra, forms: form + '/A' }, start, end, budget).catch((e) => { if (e && e.tooMany) throw e; return null; }),
  ]);
  if (amend === null) return { n: all, withAmend: true };
  return { n: all - amend, withAmend: false };
}

// Hits of one query, newest first, up to `max` documents. Reads pages of 100.
export async function listHits(base, start, end, max, budget, keep = null) {
  const out = [];
  let total = 0;
  // Pages are read until `max` hits that pass `keep` are in hand, at most 5 pages.
  for (let from = 0; from < 500; from += 100) {
    if (budget.left <= 0) break;
    budget.left--;
    const r = await ftsGet({ ...base, start, end, from });
    total = r.total;
    out.push(...(keep ? r.hits.filter(keep) : r.hits));
    if (out.length >= max || r.hits.length < 100 || from + 100 >= r.total) break;
  }
  return { hits: out, total };
}

// Every filing of the form in a window, read page by page and kept when its own item list holds the item. Exact.
// Used when the window holds at most `cap` filings of the form; otherwise null and the number search below is used.
// -> { filings: Map(adsh -> hit), complete: true } | null
export async function itemFilingsExact(item, form, start, end, budget, cap = 1500) {
  if (budget.left <= 0) return null;
  budget.left--;
  const first = await ftsGet({ forms: form, start, end });
  if (!first.exact || first.total > cap) return null;
  const froms = [];
  for (let from = 100; from < first.total; from += 100) froms.push(from);
  if (budget.left < froms.length) return null;
  budget.left -= froms.length;
  const more = await Promise.all(froms.map((from) => ftsGet({ forms: form, start, end, from })));
  const found = new Map();
  for (const h of [first, ...more].flatMap((r) => r.hits)) if (h.adsh && h.items.includes(item) && !found.has(h.adsh)) found.set(h.adsh, h);
  return { filings: found, complete: true };
}

// Distinct filings that carry an item (Form 8-K item numbers) in a window, found through the number as a search word.
// A window with more than 2,000 phrase hits is not read page by page (that would be too slow): complete is false.
// -> { filings: Map(adsh -> hit), complete: bool }
export async function itemFilings(item, form, start, end, budget, asPhrase = false) {
  // The bare number is searched, not the words "Item X": filings that write "Items 5.02 and 5.07" or break the phrase are found too.
  // Every hit is then checked against the filing's own item list, so only filings that report the item are counted.
  const base = { q: asPhrase ? `"Item ${item}"` : `"${item}"`, forms: form };
  const found = new Map();
  let complete = true;
  const CAP = 2000;
  async function part(s, e) {
    if (budget.left <= 0) { complete = false; return; }
    budget.left--;
    const r = await ftsGet({ ...base, start: s, end: e });
    if (!r.exact || r.total > CAP) { complete = false; return; }
    const hits = [...r.hits];
    // The other pages start together; the shared pacing keeps the starts under SEC's rate.
    const froms = [];
    for (let from = 100; from < r.total; from += 100) froms.push(from);
    if (budget.left < froms.length) { complete = false; return; }
    budget.left -= froms.length;
    for (const m of await Promise.all(froms.map((from) => ftsGet({ ...base, start: s, end: e, from })))) hits.push(...m.hits);
    for (const h of hits) if (h.adsh && h.items.includes(item) && !found.has(h.adsh)) found.set(h.adsh, h);
  }
  await part(start, end);
  return { filings: found, complete };
}
