// Replays the regulatory filing count engine against the live sources.
// Run: node test/filings-replay.mjs
// Value checks: for the cases marked `raw`, the test reads the public record again by its own route
// (the SEC submissions JSON and its history files, or the Federal Register `count`) and recounts.
import { writeFileSync } from 'node:fs';
import { filingCount, warm } from '../src/engines/filings/service.mjs';

const UA = 'backcast/0.1 (public data client)';
const NOW = Date.now();
const TODAY = new Date(NOW).toISOString().slice(0, 10);
const Y = +TODAY.slice(0, 4);
const pad = (n) => String(n).padStart(2, '0');
function monthsBack(n) {
  const [y, m, d] = TODAY.split('-').map(Number);
  const t = y * 12 + (m - 1) - n; const yy = Math.floor(t / 12), mm = (t % 12) + 1;
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${pad(mm)}-${pad(Math.min(d, last))}`;
}
const daysBack = (n) => new Date(Date.parse(TODAY + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
const curQ = Math.floor((+TODAY.slice(5, 7) - 1) / 3);
const prevQ = curQ === 0 ? { y: Y - 1, q: 4 } : { y: Y, q: curQ };
const qStart = (y, q) => `${y}-${pad((q - 1) * 3 + 1)}-01`;
const qEnd = (y, q) => { const m = q * 3; return `${y}-${pad(m)}-${new Date(Date.UTC(y, m, 0)).getUTCDate()}`; };

// Raw recount by a second route.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    if (r.ok) return r.json();
    await sleep(800);
  }
  throw new Error('raw fetch failed ' + url);
}
async function rawSec(cik, start, end, forms) {
  const sub = await getJson(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`);
  const blocks = [sub.filings.recent];
  for (const f of sub.filings.files) if (f.filingTo >= start && f.filingFrom <= end) { await sleep(200); blocks.push(await getJson(`https://data.sec.gov/submissions/${f.name}`)); }
  const acc = new Set();
  for (const b of blocks) b.form.forEach((form, i) => {
    const d = b.filingDate[i];
    if (d >= start && d <= end && (!forms || forms.includes(form))) acc.add(b.accessionNumber[i]);
  });
  return { count: acc.size, url: `https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json` };
}
async function rawSecItem(cik, item, start, end) {
  const sub = await getJson(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`);
  const b = sub.filings.recent; let n = 0;
  b.form.forEach((f, i) => { if (b.filingDate[i] >= start && b.filingDate[i] <= end && f.startsWith('8-K') && String(b.items[i]).split(',').includes(item)) n++; });
  return { count: n, url: 'https://data.sec.gov/submissions/CIK' + String(cik).padStart(10, '0') + '.json' };
}
async function rawFr(term, start, end) {
  const u = `https://www.federalregister.gov/api/v1/documents.json?per_page=1&conditions%5Bterm%5D=${encodeURIComponent(term)}&conditions%5Bpublication_date%5D%5Bgte%5D=${start}&conditions%5Bpublication_date%5D%5Blte%5D=${end}`;
  const j = await getJson(u);
  return { count: j.count, url: u };
}

// Raw recount of full text search results by a second route: every hit is read page by page, one day at a time,
// and filings are counted by their own form and item list (not by the search's totals).
const days = (a, b) => { const o = []; for (let d = a; d <= b; d = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)) { const wd = new Date(d + 'T00:00:00Z').getUTCDay(); if (wd && wd < 6) o.push(d); } return o; };
async function rawHits(extra, start, end) {
  const out = new Map();
  for (const d of days(start, end)) {
    for (let from = 0; ; from += 100) {
      const j = await getJson(`https://efts.sec.gov/LATEST/search-index?${extra}&dateRange=custom&startdt=${d}&enddt=${d}&from=${from}`);
      for (const h of j.hits.hits) out.set(h._source.adsh, h._source);
      await sleep(140);
      if (from + 100 >= j.hits.total.value) break;
    }
  }
  return out;
}
const rawSecItem_ = null;
const rawFtsForm = (form, start, end) => async () => {
  const m = await rawHits('forms=' + encodeURIComponent(form), start, end);
  return { count: [...m.values()].filter((s) => s.form === form).length, url: 'https://efts.sec.gov/LATEST/search-index?forms=' + form };
};
const rawFtsItem = (item, start, end) => async () => {
  const m = await rawHits('forms=8-K', start, end);
  return { count: [...m.values()].filter((s) => (s.items || []).includes(item)).length, url: 'https://efts.sec.gov/LATEST/search-index?forms=8-K' };
};

// [group, label, query, expect]
// expect: { src: 'sec'|'fr', has, start, end, forms?, raw? } for an answer, or { refuse: reason } for a refusal.
const S = (has, start, end, more = {}) => ({ src: 'sec', has, start, end, ...more });
const F = (term, start, end, more = {}) => ({ src: 'fr', has: term, start, end, ...more });
const R = (reason) => ({ refuse: reason });
const T = (has, start, end, more = {}) => ({ src: 'fts', has, start, end, ...more });
const CASES = [
  // plain shapes
  ['sec', 'Apple, last 12 months', { entity: 'Apple', period: 'last 12 months' }, S('Apple Inc', monthsBack(12), TODAY, { raw: [320193] })],
  ['sec', 'Apple 10-K, 2024', { entity: 'Apple 10-K', period: '2024' }, S('Apple Inc', '2024-01-01', '2024-12-31', { raw: [320193, ['10-K']], exact: 1 })],
  ['sec', 'CIK 320193 10-K, 2015 to 2024 (history file)', { entity: 'CIK 320193 10-K', period: '2015 to 2024' }, S('Apple Inc', '2015-01-01', '2024-12-31', { raw: [320193, ['10-K']], exact: 10 })],
  ['sec', 'Tesla 8-K filings, Q3 2025', { entity: 'Tesla 8-K filings', period: 'Q3 2025' }, S('Tesla', '2025-07-01', '2025-09-30', { raw: [1318605, ['8-K']] })],
  ['sec', 'Bank of America, 2025-Q1 (history files)', { entity: 'Bank of America', period: '2025-Q1' }, S('Bank of America', '2025-01-01', '2025-03-31', { raw: [70858] })],
  ['sec', 'Ford Motor Company, last year', { entity: 'Ford Motor Company', period: 'last year' }, S('Ford Motor', `${Y - 1}-01-01`, `${Y - 1}-12-31`, { raw: [37996] })],
  ['sec', 'Apple 10-K including amendments, 2000 to 2010', { entity: 'Apple 10-K including amendments', period: '2000 to 2010' }, S('Apple Inc', '2000-01-01', '2010-12-31', { raw: [320193, ['10-K', '10-K/A']] })],
  ['fr', 'lithium batteries, this year', { entity: 'lithium batteries', period: String(Y) }, F('lithium batteries', `${Y}-01-01`, TODAY, { raw: true })],
  ['fr', 'PFAS, first half 2025 by ..', { entity: 'PFAS', period: '2025-01-01..2025-06-30' }, F('PFAS', '2025-01-01', '2025-06-30', { raw: true })],
  ['fr', 'Federal Register: Apple, 2025', { entity: 'Federal Register: Apple', period: '2025' }, F('Apple', '2025-01-01', '2025-12-31', { raw: true })],
  ['fr', 'Ozempic, last 12 months', { entity: 'Ozempic', period: 'last 12 months' }, F('Ozempic', monthsBack(12), TODAY)],
  ['fr', 'safety in lower case, 2024', { entity: 'safety', period: '2024' }, F('safety', '2024-01-01', '2024-12-31')],
  ['fr', 'bird flu, past 90 days', { entity: 'bird flu', period: 'past 90 days' }, F('bird flu', daysBack(90), TODAY)],
  // messy entity shapes
  ['entity', 'Apple Inc. (AAPL)', { entity: 'Apple Inc. (AAPL)', period: '2024' }, S('Apple Inc', '2024-01-01', '2024-12-31')],
  ['entity', 'NVDA', { entity: 'NVDA', period: 'from January 2024 to March 2024' }, S('Nvidia', '2024-01-01', '2024-03-31')],
  ['entity', 'NASDAQ: MSFT', { entity: 'NASDAQ: MSFT', period: '2024-Q2' }, S('Microsoft', '2024-04-01', '2024-06-30')],
  ['entity', '$TSLA', { entity: '$TSLA', period: '2025' }, S('Tesla', '2025-01-01', '2025-12-31')],
  ["entity", "Tesla's 8-K filings", { entity: "Tesla's 8-K filings", period: '2024' }, S('Tesla', '2024-01-01', '2024-12-31', { forms: ['8-K'] })],
  ['entity', 'Alphabet 10K (no hyphen)', { entity: 'Alphabet 10K', period: '2020 to 2025' }, S('Alphabet', '2020-01-01', '2025-12-31', { forms: ['10-K'], exact: 6 })],
  ['entity', 'name with CIK and LEI appended', { entity: 'Pfizer Inc. CIK 0000078003 LEI 765LHXWGK1KXCLTFYQ30', period: 'since 2026-01-01' }, S('Pfizer', '2026-01-01', TODAY)],
  ['entity', 'CIK with zeros only', { entity: '0000021344', period: '2023-Q4' }, S('Coca Cola', '2023-10-01', '2023-12-31')],
  ['entity', 'Meta (name start)', { entity: 'Meta', period: 'this quarter' }, S('Meta Platforms', qStart(Y, curQ + 1), TODAY)],
  ['entity', 'Berkshire (name start)', { entity: 'Berkshire', period: '2024' }, S('Berkshire Hathaway', '2024-01-01', '2024-12-31')],
  ['entity', 'Toyota (foreign filer)', { entity: 'Toyota', period: '2025' }, S('Toyota Motor', '2025-01-01', '2025-12-31')],
  ['entity', 'Exxon Mobil annual reports', { entity: 'Exxon Mobil annual reports', period: 'last 5 years' }, S('Exxon Mobil', monthsBack(60), TODAY, { forms: ['10-K', '20-F', '40-F'] })],
  ['entity', 'Goldman Sachs 13F', { entity: 'Goldman Sachs 13F', period: '2024' }, S('Goldman Sachs Group', '2024-01-01', '2024-12-31', { forms: ['13F-HR'] })],
  ['entity', 'Apple 10-K/A only', { entity: 'Apple 10-K/A', period: '2000 to 2010' }, S('Apple Inc', '2000-01-01', '2010-12-31', { forms: ['10-K/A'] })],
  ['entity', 'Apple Form 4', { entity: 'Apple Form 4', period: 'last 30 days' }, S('Apple Inc', daysBack(30), TODAY, { forms: ['4'] })],
  ['entity', 'Amazon.com, Inc.', { entity: 'Amazon.com, Inc.', period: '2025' }, S('Amazon', '2025-01-01', '2025-12-31')],
  ['entity', 'JPMorgan Chase, last 18 months (many history files)', { entity: 'JPMorgan Chase', period: 'last 18 months' }, S('Chase', monthsBack(18), TODAY)],
  ['entity', 'coca cola in lower case', { entity: 'coca cola', period: '2025' }, S('Coca Cola', '2025-01-01', '2025-12-31')],
  // period shapes and edge dates
  ['period', 'single leap day', { entity: 'Apple', period: '2024-02-29' }, S('Apple Inc', '2024-02-29', '2024-02-29')],
  ['period', 'last 1 day', { entity: 'Apple', period: 'last 1 day' }, S('Apple Inc', daysBack(1), TODAY)],
  ['period', 'since today', { entity: 'Apple', period: `since ${TODAY}` }, S('Apple Inc', TODAY, TODAY)],
  ['period', 'end in the future is cut to today', { entity: 'Apple', period: `${Y}-12-01 to ${Y + 1}-03-01` }, S('Apple Inc', `${Y}-12-01`, TODAY, { note: /counted to today/ })],
  ['period', 'current quarter written as Qn YYYY', { entity: 'Apple', period: `Q${curQ + 1} ${Y}` }, S('Apple Inc', qStart(Y, curQ + 1), TODAY)],
  ['period', 'last quarter', { entity: 'Apple', period: 'last quarter' }, S('Apple Inc', qStart(prevQ.y, prevQ.q), qEnd(prevQ.y, prevQ.q))],
  ['period', 'year to date', { entity: 'Apple', period: 'year to date' }, S('Apple Inc', `${Y}-01-01`, TODAY)],
  ['period', 'past year', { entity: 'Apple', period: 'past year' }, S('Apple Inc', monthsBack(12), TODAY)],
  ['period', 'between ... and ...', { entity: 'Apple', period: 'between 2024-01-01 and 2024-01-31' }, S('Apple Inc', '2024-01-01', '2024-01-31')],
  ['period', '2023-2024', { entity: 'Apple', period: '2023-2024' }, S('Apple Inc', '2023-01-01', '2024-12-31')],
  ['period', 'US dates', { entity: 'Apple', period: '12/01/2025 to 12/31/2025' }, S('Apple Inc', '2025-12-01', '2025-12-31')],
  ['period', 'H1 2025', { entity: 'Apple', period: 'H1 2025' }, S('Apple Inc', '2025-01-01', '2025-06-30')],
  ['period', 'first quarter of 2024', { entity: 'Apple', period: 'first quarter of 2024' }, S('Apple Inc', '2024-01-01', '2024-03-31')],
  ['period', 'fiscal 2022 read as calendar', { entity: 'Apple', period: 'fiscal 2022' }, S('Apple Inc', '2022-01-01', '2022-12-31', { note: /fiscal/i })],
  ['period', 'last week', { entity: 'Apple', period: 'last week' }, S('Apple Inc', daysBack(7), TODAY)],
  ['period', 'period inside the entity', { entity: 'Apple 10-K filings in 2022' }, S('Apple Inc', '2022-01-01', '2022-12-31', { forms: ['10-K'] })],
  // the whole request in question
  ['question', 'Microsoft 10-Q in 2024', { question: 'How many 10-Q filings did Microsoft make in 2024?' }, S('Microsoft', '2024-01-01', '2024-12-31', { raw: [789019, ['10-Q']], exact: 3 })],
  ['question', 'Nvidia 8-K since a date', { question: 'Count Nvidia 8-K filings since 2025-06-01' }, S('Nvidia', '2025-06-01', TODAY, { forms: ['8-K'] })],
  ['question', 'Federal Register mentions', { question: 'How many documents mentioning bird flu did the Federal Register publish in the last 90 days?' }, F('bird flu', daysBack(90), TODAY)],
  ['question', 'bad params, good question', { entity: 'zzqqx', period: 'whenever', question: 'How many SEC filings did Apple make in 2024?' }, S('Apple Inc', '2024-01-01', '2024-12-31')],
  // refusals
  ['refuse', '(nothing)', {}, R('missing_entity')],
  ['period', 'no period: last 12 months by default', { entity: 'Apple' }, S('Apple Inc', monthsBack(12), TODAY, { note: /No period was given/, maxConf: 0.9 })],
  ['period', 'unreadable period: last 12 months by default', { entity: 'Apple', period: 'whenever it suits' }, S('Apple Inc', monthsBack(12), TODAY, { note: /could not be read/, maxConf: 0.9 })],
  ['period', 'future period counts zero', { entity: 'Apple', period: String(Y + 2) }, S('Apple Inc', `${Y + 2}-01-01`, `${Y + 2}-12-31`, { exact: 0, note: /not started/ })],
  ['period', 'starts before 1994, counted from 1994', { entity: 'Apple', period: '1990 to 1995' }, S('Apple Inc', '1994-01-01', '1995-12-31', { note: /start in 1994/ })],
  ['refuse', 'all before 1994', { entity: 'Apple', period: '1980 to 1990' }, R('too_early')],
  ['period', 'dates the wrong way round are swapped', { entity: 'Apple', period: '2025-05-01 to 2025-01-01' }, S('Apple Inc', '2025-01-01', '2025-05-01', { note: /wrong way round/ })],
  // EDGAR files some names with the words turned round and a marker of its own at the end.
  ['entity', 'words in another order than EDGAR files them', { entity: 'Tesco PLC', period: '2024' }, S('Tesco', '2024-01-01', '2024-12-31', { raw: [885834] })],
  ['entity', 'words in another order, a US name', { entity: 'Hathaway Berkshire Inc', period: '2025' }, S('Berkshire Hathaway', '2025-01-01', '2025-12-31', { raw: [1067983] })],
  ['refuse', 'unknown company with Inc', { entity: 'Zzqqx Widgets Inc', period: '2025' }, R('unknown_filer')],
  ['refuse', 'unknown CIK', { entity: 'CIK 9999999999', period: '2025' }, R('unknown_cik')],
  ['refuse', 'form with no filer', { entity: 'Zzqqx 10-K', period: '2025' }, R('unknown_filer')],
  ['entity', 'name that fits several filers: best one answers', { entity: 'Coca', period: '2024' }, S('Coca', '2024-01-01', '2024-12-31', { note: /fits several/, maxConf: 0.8 })],
  ['period', 'five years of a big filer (full text search by CIK)', { entity: 'JPMorgan Chase', period: 'last 5 years' }, T('Chase', monthsBack(60), TODAY, { raw: [19617], srcName: 'SEC EDGAR full text search', note: /full text search by CIK/, rawTol: 5 })],
  ['refuse', 'Federal Register past its count ceiling', { entity: 'safety', period: '2015 to 2025' }, R('too_many_matches')],
  ['refuse', 'Federal Register with an SEC form', { entity: 'Federal Register: Apple 10-K', period: '2025' }, R('unknown_filer')],
  ['refuse', 'entity too long', { entity: 'x'.repeat(300), period: '2025' }, R('missing_entity')],
  // latest style periods: newest filing first, count for the last 12 months, lower confidence
  ...['latest', 'most recent', 'newest', 'current', 'recent', 'now', 'today', 'Latest filing'].map((w) => ['latest', `period "${w}"`, { entity: 'Intel Corporation', period: w }, S('Intel', monthsBack(12), TODAY, { latest: true, maxConf: 0.9 })]),
  ['latest', 'empty period with a company', { entity: 'Walmart Inc.', period: '' }, S('Walmart', monthsBack(12), TODAY, { maxConf: 0.9 })],
  ['latest', 'latest asked in the question only', { question: 'What is the latest SEC filing from Netflix?' }, S('Netflix', monthsBack(12), TODAY, { latest: true, maxConf: 0.9 })],
  ['latest', 'latest for a CIK with a form', { entity: 'CIK 1318605 10-K', period: 'latest' }, S('Tesla', monthsBack(12), TODAY, { latest: true, forms: ['10-K'] })],
  ['latest', 'latest for a form across all filers', { entity: 'Form 10-K', period: 'latest' }, T('Form 10-K', monthsBack(12), TODAY, { latest: true, maxConf: 0.9, noList: 1 })],
  // messy entity shapes with other companies
  ['messy', 'name, CIK and LEI in brackets', { entity: 'Tesla, Inc. (CIK 0001318605, LEI 54930043XZGB27CTOV49)', period: '2025-Q3' }, S('Tesla', '2025-07-01', '2025-09-30', { raw: [1318605] })],
  ['messy', 'name in capitals with a ticker', { entity: 'NVIDIA CORP (NVDA)', period: '2025-Q3' }, S('Nvidia', '2025-07-01', '2025-09-30')],
  ['messy', 'exchange, ticker and CIK in one bracket', { entity: 'WALMART INC. (NYSE: WMT; CIK 104169)', period: '2025-Q3' }, S('Walmart', '2025-07-01', '2025-09-30')],
  ['messy', 'conformed name with /DE/', { entity: 'FORD MOTOR CO /DE/', period: '2025-Q3' }, S('Ford Motor', '2025-07-01', '2025-09-30')],
  ['messy', 'conformed name with /NEW', { entity: 'CISCO SYSTEMS INC /NEW (CSCO)', period: '2025-Q3' }, S('Cisco', '2025-07-01', '2025-09-30')],
  ['messy', 'conformed name with state after a slash', { entity: 'WELLS FARGO & COMPANY/MN', period: '2025-Q3' }, S('Wells Fargo', '2025-07-01', '2025-09-30')],
  ['messy', 'ticker alone', { entity: 'NFLX', period: '2025-Q3' }, S('Netflix', '2025-07-01', '2025-09-30')],
  ['messy', 'CIK alone with the word CIK', { entity: 'CIK 1018724', period: '2025-Q3' }, S('Amazon', '2025-07-01', '2025-09-30')],
  ['messy', 'CIK with colon and zeros', { entity: 'CIK: 0000050863', period: '2025-Q3' }, S('Intel', '2025-07-01', '2025-09-30')],
  ['messy', 'a CIK in the text wins over the name', { entity: 'Microsoft Corporation (CIK 0000066740)', period: '2025-Q3' }, S('3M', '2025-07-01', '2025-09-30')],
  ['messy', 'lower case name with a ticker bracket', { entity: 'coca cola company (KO)', period: '2025-Q3' }, S('Coca Cola', '2025-07-01', '2025-09-30')],
  ['messy', 'whole question in plain words', { question: 'How many filings did Netflix (NFLX) make with the SEC in 2025-Q3?' }, S('Netflix', '2025-07-01', '2025-09-30')],
  // all filers: a bare form, an item of Form 8-K, a topic with the SEC named
  ['market', 'Form 8-K, three days, counted by the hits themselves', { entity: 'Form 8-K filings', period: '2024-02-06 to 2024-02-08' }, T('Form 8-K', '2024-02-06', '2024-02-08', { rawFn: rawFtsForm('8-K', '2024-02-06', '2024-02-08') })],
  ['market', 'Form 8-K, whole month, no amendments', { entity: 'every Form 8-K at the SEC', period: 'Feb 2024' }, T('Form 8-K', '2024-02-01', '2024-02-29', { exact: 6145 })],
  ['market', 'Form 8-K with amendments', { entity: 'Form 8-K filings including amendments', period: 'Feb 2024' }, T('Form 8-K', '2024-02-01', '2024-02-29', { exact: 6309 })],
  ['market', 'S-1 filings last month', { entity: 'S-1 filings', period: 'last month' }, T('Form S-1', '', '', { rawFnLastMonth: 'S-1' })],
  ['market', 'Form 10-K in a year', { entity: 'Form 10-K filings', period: '2024' }, T('Form 10-K', '2024-01-01', '2024-12-31')],
  ['market', 'Form 10-K/A only', { entity: 'Form 10-K/A', period: '2024' }, T('Form 10-K/A', '2024-01-01', '2024-12-31')],
  ['market', 'annual reports across filers in one week', { entity: 'annual reports of all companies', period: '2024-03-04 to 2024-03-08' }, T('Form', '2024-03-04', '2024-03-08', { noList: 1 })],
  ['market', 'item of Form 8-K named with the SEC, one week read in full', { entity: 'Form 8-K Item 3.01 at the SEC', period: '2024-03-11 to 2024-03-15' }, T('Item 3.01', '2024-03-11', '2024-03-15', { rawFn: rawFtsItem('3.01', '2024-03-11', '2024-03-15'), note: /Every Form 8-K filing in the window was read/ })],
  ['market', 'item 5.02 for a week, counted by the hits themselves', { entity: '8-K item 5.02', period: '2024-05-13 to 2024-05-17' }, T('Item 5.02', '2024-05-13', '2024-05-17', { rawFn: rawFtsItem('5.02', '2024-05-13', '2024-05-17') })],
  ['market', 'item written in a question', { question: 'How many Form 8-K filings reported Item 4.02 in 2023?' }, T('Item 4.02', '2023-01-01', '2023-12-31', { note: /exact words/ })],
  ['market', 'item with no form named is read as Form 8-K', { entity: 'Item 2.05', period: 'Q4 2023' }, T('Item 2.05', '2023-10-01', '2023-12-31', { note: /belongs to Form 8-K/ })],
  ['market', 'item for one company', { entity: 'Apple Item 5.02', period: '2024' }, S('Apple Inc', '2024-01-01', '2024-12-31', { rawFn: () => rawSecItem(320193, '5.02', '2024-01-01', '2024-12-31') })],
  ['market', 'topic with the SEC named', { entity: 'ransomware SEC filings', period: '2024-Q1' }, T('ransomware', '2024-01-01', '2024-03-31', { noList: 1 })],
  ['market', 'topic named in the question with the SEC', { question: 'How many SEC filings mention the phrase "supply chain disruption" in January 2024?' }, T('supply chain disruption', '2024-01-01', '2024-01-31', { noList: 1 })],
  ['market', 'topic with no SEC wording still goes to the Federal Register', { entity: 'ransomware', period: '2024-Q1' }, F('ransomware', '2024-01-01', '2024-03-31')],
  // well known names: the SEC search box shows ten results and can hide the listed company behind old namesakes,
  // so the count is checked against the filing list of the company meant (its CIK), read a second way.
  ['names', 'largest bank, a form asked (an old namesake leads the search box)', { question: 'How many 10-Q filings did JPMorgan Chase file in 2024?' }, T('JPMorgan Chase & Co', '2024-01-01', '2024-12-31', { exact: 3 })],
  ['names', 'the same bank by its everyday name', { question: 'How many 10-Q filings did JP Morgan file in 2024?' }, T('Chase & Co', '2024-01-01', '2024-12-31', { exact: 3 })],
  ['names', 'second largest bank, a form asked', { question: 'How many 10-Q filings did Bank of America file in 2024?' }, S('Bank of America Corp', '2024-01-01', '2024-12-31', { raw: [70858, ['10-Q']], exact: 3 })],
  ['names', 'a bank whose own name is missing from the search box', { question: 'How many 10-K filings did Morgan Stanley file in 2023?' }, S('Morgan Stanley', '2023-01-01', '2023-12-31', { raw: [895421, ['10-K']], exact: 1 })],
  ['names', 'card bank behind an unlisted namesake', { question: 'How many 10-Q filings did Capital One file in 2024?' }, S('Capital One Financial Corp', '2024-01-01', '2024-12-31', { raw: [927628, ['10-Q']], exact: 3 })],
  ['names', 'broker filed under its words turned round', { question: 'How many 10-Q filings did Charles Schwab file in 2024?' }, S('Schwab', '2024-01-01', '2024-12-31', { raw: [316709, ['10-Q']], exact: 3 })],
  ['names', 'retailer behind an older company of the same name', { question: 'How many 10-Q filings did Costco file in 2024?' }, S('Costco Wholesale', '2024-01-01', '2024-12-31', { raw: [909832, ['10-Q']], exact: 3 })],
  ['names', 'a name with its own apostrophe s', { question: "How many 10-Q filings did McDonald's file in 2024?" }, S('McDonalds Corp', '2024-01-01', '2024-12-31', { raw: [63908, ['10-Q']], exact: 3 })],
  ['names', 'another name with its own apostrophe s', { entity: "Macy's 10-K", period: '2024' }, S('Macy', '2024-01-01', '2024-12-31', { raw: [794367, ['10-K']], exact: 1 })],
  ['names', 'an apostrophe s that is not part of the name', { entity: "Apple's 10-K filings", period: '2024' }, S('Apple Inc', '2024-01-01', '2024-12-31', { raw: [320193, ['10-K']], exact: 1 })],
  ['names', 'an everyday name for a registrant that took over', { question: 'How many 10-Q filings did Google file in 2024?' }, S('Alphabet', '2024-01-01', '2024-12-31', { raw: [1652044, ['10-Q']], exact: 3, note: /reports under that name today/ })],
  ['names', 'the same name in the years the old registrant filed', { question: 'How many 10-K filings did Google file in 2012?' }, S('Google', '2012-01-01', '2012-12-31', { raw: [1288776, ['10-K']], exact: 1 })],
  ['names', 'a former company name', { question: 'How many 8-K filings did Facebook file in 2023?' }, S('Meta Platforms', '2023-01-01', '2023-12-31', { raw: [1326801, ['8-K']] })],
  ['names', 'a foreign bank behind an old shell', { question: 'How many 20-F filings did Deutsche Bank file in 2024?' }, S('Deutsche Bank Aktiengesellschaft', '2024-01-01', '2024-12-31', { raw: [1159508, ['20-F']], exact: 1 })],
  ['names', 'a failed bank: the filer of its annual reports', { question: 'How many 10-K filings did Lehman Brothers file in 2007?' }, S('Lehman Brothers Holdings', '2007-01-01', '2007-12-31', { raw: [806085, ['10-K']], exact: 1, note: /annual reports under that name/ })],
  ['names', 'the bank unit stays the bank unit', { question: 'How many 10-Q filings did JPMorgan Chase Bank file in 2024?' }, S('Chase Bank', '2024-01-01', '2024-12-31', { exact: 0 })],
  // speed: a one month window of the largest filers, after the start up read
  ['speed', 'a large filer, one month, name and CIK', { entity: 'Goldman Sachs Group, Inc. (CIK 0000886982)', period: 'September 2025' }, S('Goldman Sachs', '2025-09-01', '2025-09-30', { maxSecs: 1.5 })],
  ['speed', 'second largest filer, one month, by ticker', { entity: 'BAC', period: 'November 2025' }, S('Bank of America', '2025-11-01', '2025-11-30', { maxSecs: 1.5 })],
];

const words = (s) => s.trim().split(/\s+/).length;
const rows = [];
let pass = 0, rawChecks = 0;
const t00 = Date.now();
const tw = Date.now(); await warm(); console.log(`start up read of the big filers took ${((Date.now() - tw) / 1000).toFixed(1)}s`);
for (const [group, label, q, exp] of CASES) {
  const t0 = Date.now();
  const r = await filingCount(q, { nowMs: NOW });
  const secs = (Date.now() - t0) / 1000;
  const b = r.body;
  const why = [];
  let raw = null;
  if (exp.refuse) {
    if (r.status === 200) why.push(`answered but should refuse: ${b.answer}`);
    else if (b.reason !== exp.refuse) why.push(`reason ${b.reason}, wanted ${exp.refuse}`);
    if (r.status !== 200 && (!b.error || /\b(error|exception|undefined|null|http|status)\b/i.test(b.error) || /\b(?:400|404|500|503)\b/.test(b.error))) why.push('refusal sentence is not plain');
  } else if (r.status !== 200) why.push(`refused: ${b.error} (${r.internal})`);
  else {
    if (Object.keys(b)[0] !== 'answer') why.push('answer is not the first key');
    for (const k of ['verdict', 'confidence', 'entity', 'filing_count', 'filings', 'urls', 'period_start', 'period_end', 'date_basis', 'as_of', 'source_name', 'source_url', 'fetched_at', 'limitations']) if (!(k in b)) why.push(`missing ${k}`);
    if (!Number.isInteger(b.filing_count) || b.filing_count < 0) why.push('filing_count is not a whole number');
    if (!Array.isArray(b.filings) || !Array.isArray(b.urls) || b.filings.length !== b.urls.length) why.push('filings and urls do not line up');
    if (!exp.noList && b.filings.length !== Math.min(b.filing_count, 100)) why.push(`list has ${b.filings.length} for a count of ${b.filing_count}`);
    if (exp.src === 'sec' && b.source_name !== 'SEC EDGAR submissions') why.push(`source ${b.source_name}`);
    if (exp.src === 'fts' && b.source_name !== 'SEC EDGAR full text search') why.push(`source ${b.source_name}`);
    if (exp.srcName && b.source_name !== exp.srcName) why.push(`source ${b.source_name}`);
    if (exp.src === 'fr' && b.source_name !== 'US Federal Register') why.push(`source ${b.source_name}`);
    if ((exp.src === 'sec' || exp.src === 'fts') && b.date_basis !== 'filing date') why.push('date basis');
    if (exp.src === 'fr' && b.date_basis !== 'publication date') why.push('date basis');
    if (exp.has && !String(b.entity).toLowerCase().includes(exp.has.toLowerCase())) why.push(`entity "${b.entity}" does not name ${exp.has}`);
    if (exp.start && (b.period_start !== exp.start || b.period_end !== exp.end)) why.push(`window ${b.period_start} to ${b.period_end}, wanted ${exp.start} to ${exp.end}`);
    if (exp.forms && JSON.stringify([...(b.form_filter || [])].sort()) !== JSON.stringify([...exp.forms].sort())) why.push(`form filter ${JSON.stringify(b.form_filter)}`);
    if (exp.exact != null && b.filing_count !== exp.exact) why.push(`count ${b.filing_count}, the record has ${exp.exact}`);
    if (exp.note && !b.limitations.some((l) => exp.note.test(l))) why.push('expected limitation missing');
    if (!b.answer.startsWith(b.verdict)) why.push('verdict is not the first sentence');
    if (!new RegExp(`\\b${b.filing_count.toLocaleString('en-US')}\\b`).test(b.answer)) why.push('answer does not carry the count');
    if (exp.latest && !/^The newest/.test(b.answer)) why.push('answer does not lead with the newest filing');
    if (exp.maxConf && b.confidence > exp.maxConf) why.push(`confidence ${b.confidence} not lowered`);
    if (exp.maxSecs && secs > exp.maxSecs) why.push(`took ${secs.toFixed(2)}s, limit ${exp.maxSecs}s`);
    if (words(b.answer) > 60) why.push('answer longer than 60 words');
    if (!(b.confidence > 0 && b.confidence <= 1)) why.push('confidence out of range');
    // Owner copy rule: no dash between words. Dates, form codes, the company name and the search words keep theirs.
    const visible = [b.answer, ...b.limitations].join(' ')
      .replace(/\d{4}-\d{2}-\d{2}/g, ' ').replace(/"[^"]*"/g, ' ').split(String(b.entity)).join(' ')
      .replace(/\b[0-9A-Z]{1,4}-[0-9A-Z]{1,4}(\/A)?\b/g, ' ');
    if (/[A-Za-z]-[A-Za-z]|\s[-\u2013\u2014]\s|[\u2013\u2014]/.test(visible)) why.push('dash in a sentence');
    if (b.urls.some((u) => !/^https:\/\/(www\.sec\.gov\/Archives\/edgar\/data\/|www\.federalregister\.gov\/documents\/)/.test(u))) why.push('a link is not an official record page');
    if (exp.rawFnLastMonth) { exp.rawFn = rawFtsForm(exp.rawFnLastMonth, b.period_start, b.period_end); }
    if (exp.raw || exp.rawFn) {
      try {
        raw = exp.rawFn ? await exp.rawFn() : (exp.src === 'sec' || exp.src === 'fts') ? await rawSec(exp.raw[0], b.period_start, b.period_end, exp.raw[1]) : await rawFr(b.entity, b.period_start, b.period_end);
        rawChecks++;
        if (Math.abs(raw.count - b.filing_count) > (exp.rawTol || 0)) why.push(`raw recount ${raw.count}, engine ${b.filing_count}`);
      } catch (e) { why.push(`raw recount failed: ${e.message}`); }
    }
  }
  const ok = why.length === 0;
  if (ok) pass++;
  rows.push({ group, label, q, ok, status: r.status, count: b.filing_count ?? null, raw: raw && raw.count, raw_url: raw && raw.url, entity: b.entity || '', window: b.period_start ? `${b.period_start}..${b.period_end}` : '', reason: b.reason || '', secs, why, internal: r.internal || '', answer: b.answer || b.error });
  const shown = r.status === 200 ? `${String(b.entity).slice(0, 30).padEnd(30)} ${String(b.filing_count).padStart(7)}${raw ? ` raw ${raw.count}` : ''}` : `${(b.reason || '').padEnd(30)}`;
  console.log(`${group.padEnd(8)} | ${label.slice(0, 44).padEnd(44)} | ${ok ? 'pass' : 'FAIL'} ${r.status} | ${shown} | ${secs.toFixed(2)}s`);
  if (!ok) console.log('      ' + why.join('; '));
}
console.log(`\nRaw recounts made: ${rawChecks}. Slowest ${Math.max(...rows.map((r) => r.secs)).toFixed(2)}s, total ${((Date.now() - t00) / 1000).toFixed(0)}s`);
console.log(`${pass} of ${rows.length} behaved as expected`);
writeFileSync(new URL('./filings-last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
process.exitCode = pass === rows.length && rawChecks >= 8 ? 0 : 1;
