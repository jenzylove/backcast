// Replays the US share price engine against the live public feeds.
// Run: node test/us-replay.mjs   (exits 0 only when every case behaves as expected; last line "N of N behaved as expected")
import { usPrice } from '../src/engines/us/service.mjs';
import { localToUtc } from '../src/lib/time.mjs';

const UA = { 'user-agent': 'backcast/0.1 (public data client)', accept: 'application/json' };
const NY = 'America/New_York';
const Q = (k) => `What is the current share price of ${k} in US dollars?`;

// ---- the second route: raw records read inside the test, not through the engine ----
async function rawYahoo(sym) {
  // A different range and interval from the engine's read, same public feed.
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=1d`, { headers: UA, signal: AbortSignal.timeout(8000) });
  const j = await r.json();
  const m = j.chart.result[0].meta;
  const closes = (j.chart.result[0].indicators.quote[0].close || []).filter((x) => typeof x === 'number');
  return { price: m.regularMarketPrice, time: m.regularMarketTime * 1000, prev: closes.length >= 2 ? closes[closes.length - 2] : null };
}
async function rawNasdaq(sym) {
  const s = sym.replace(/-([A-Z])$/, '.$1');
  for (const cls of ['stocks', 'etf']) {
    const r = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(s)}/info?assetclass=${cls}`, { headers: UA, signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => null);
    const p = j && j.data && j.data.primaryData;
    if (p) return Number(String(p.lastSalePrice).replace(/[$,]/g, ''));
  }
  return null;
}

let n = 0, good = 0;
const bad = [];
function report(group, label, ok, detail) {
  n++; if (ok) good++; else bad.push(`${group} | ${label}`);
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${group.padEnd(12)} | ${label.slice(0, 46).padEnd(46)} | ${detail}`);
}

// ---- house checks on every answer body ----
function houseChecks(b) {
  const issues = [];
  if (Object.keys(b)[0] !== 'answer') issues.push('answer is not the first key');
  if (!/^.+? \([A-Z]{1,5}(?:-[A-Z])?\) last traded at \d+(?:\.\d+)? US dollars on /.test(b.answer || '')) issues.push('answer does not lead with the fact');
  if (/\s[-\u2013\u2014]\s|[\u2013\u2014]|[a-z]-[a-z]/.test(b.answer || '')) issues.push('dash in answer');
  if (String(b.answer || '').split(/\s+/).length > 60) issues.push('answer over 60 words');
  if (typeof b.price_usd !== 'number' || !(b.price_usd > 0)) issues.push('price_usd not a number');
  if (b.currency !== 'USD') issues.push('currency');
  if (!['open', 'closed', 'unknown'].includes(b.market_state)) issues.push('market_state');
  if (typeof b.verdict !== 'string' || !b.answer.startsWith(b.verdict)) issues.push('verdict');
  if (typeof b.confidence !== 'number' || b.confidence <= 0 || b.confidence > 1) issues.push('confidence');
  if (!/^https:\/\//.test(b.source_url || '') || !/^https:\/\/www\.nyse\.com/.test(b.calendar_url || '')) issues.push('links');
  if (!Array.isArray(b.limitations) || !b.fetched_at || !b.exchange) issues.push('missing fields');
  if (b.as_of && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(b.as_of)) issues.push('as_of format');
  return issues;
}
function refusalChecks(r, secret) {
  const issues = [];
  const e = r.body && r.body.error;
  if (typeof e !== 'string' || !e) return ['no error sentence'];
  if (Object.keys(r.body)[0] !== 'error') issues.push('error not first');
  if (!/[.]$/.test(e) || (e.match(/\. /g) || []).length > 2) issues.push('not one plain sentence');
  if (/\b(?:http|https|error code|undefined|null|exception|stack|[45]\d\d)\b|\s[-\u2013\u2014]\s|[\u2013\u2014]/i.test(e)) issues.push('raw detail or dash in error');
  if (secret && secret.length >= 4 && e.toLowerCase().includes(secret.toLowerCase())) issues.push('echoes the request');
  if (!/^[a-z_]+$/.test(r.body.reason || '')) issues.push('reason');
  return issues;
}

// ---- cases ----
// [group, label, query, expect]  expect: { sym } | { refuse: reason | true }
const A = (sym, extra) => ({ sym, ...extra });
const R = (reason = true) => ({ refuse: reason });
const NETWORK = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA'].map((k) => ['network', k, { ticker: k }, A(k, { value: true })]);
const MORE = ['META', 'TSLA', 'JPM', 'KO', 'V'].map((k) => ['more codes', k, { ticker: k }, A(k, { value: true })]);
const CASES = [
  ...NETWORK,
  ...MORE,
  ['funds', 'SPY (ETF)', { ticker: 'SPY' }, A('SPY', { value: true, etf: true })],
  ['funds', 'QQQ (ETF)', { ticker: 'QQQ' }, A('QQQ', { value: true, etf: true })],
  ['funds', 'GLD (ETF)', { ticker: 'GLD' }, A('GLD', { value: true, etf: true })],
  ['adr', 'TSM (ADR)', { ticker: 'TSM' }, A('TSM', { value: true })],
  ['adr', 'BABA (ADR)', { ticker: 'BABA' }, A('BABA', { value: true })],
  ['class', 'BRK-B', { ticker: 'BRK-B' }, A('BRK-B', { value: true })],
  ['class', 'BRK.B', { ticker: 'BRK.B' }, A('BRK-B')],
  ['class', 'BRK/B', { ticker: 'BRK/B' }, A('BRK-B')],
  ['class', 'BRK B', { ticker: 'BRK B' }, A('BRK-B')],
  ['class', 'brk.b in lower case', { ticker: 'brk.b' }, A('BRK-B')],
  ['class', 'Berkshire class B', { ticker: 'Berkshire class B' }, A('BRK-B')],
  ['class', 'Berkshire Hathaway Class A', { ticker: 'Berkshire Hathaway Class A' }, A('BRK-A')],
  ['class', 'GOOG stays GOOG', { ticker: 'GOOG' }, A('GOOG')],
  ['class', 'GOOGL stays GOOGL', { ticker: 'GOOGL' }, A('GOOGL')],
  ['class', 'Alphabet class C is GOOG', { ticker: 'Alphabet class C' }, A('GOOG')],
  ['class', 'Alphabet class A is GOOGL', { ticker: 'Alphabet class A' }, A('GOOGL')],
  ['forms', 'aapl in lower case', { ticker: 'aapl' }, A('AAPL')],
  ['forms', '$AAPL', { ticker: '$AAPL' }, A('AAPL')],
  ['forms', 'NASDAQ:AAPL', { ticker: 'NASDAQ:AAPL' }, A('AAPL')],
  ['forms', 'NYSE:KO', { ticker: 'NYSE:KO' }, A('KO')],
  ['forms', 'AAPL.US', { ticker: 'AAPL.US' }, A('AAPL')],
  ['forms', '  msft  with spaces', { ticker: '  msft  ' }, A('MSFT')],
  ['forms', 'Apple', { ticker: 'Apple' }, A('AAPL')],
  ['forms', 'Apple Inc', { ticker: 'Apple Inc' }, A('AAPL')],
  ['forms', 'Microsoft', { ticker: 'Microsoft' }, A('MSFT')],
  ['forms', 'Nvidia', { ticker: 'Nvidia' }, A('NVDA')],
  ['forms', 'Tesla', { ticker: 'Tesla' }, A('TSLA')],
  ['forms', 'TESLA in capitals', { ticker: 'TESLA' }, A('TSLA')],
  ['forms', 'Coca-Cola', { ticker: 'Coca-Cola' }, A('KO')],
  ['forms', 'Amazon.com', { ticker: 'Amazon.com' }, A('AMZN')],
  ['question', 'whole question, AAPL', { question: Q('AAPL') }, A('AAPL')],
  ['question', 'whole question, MSFT', { question: Q('MSFT') }, A('MSFT')],
  ['question', 'whole question, a name', { question: Q('Microsoft') }, A('MSFT')],
  ['question', 'ticker and question together', { ticker: 'NVDA', question: Q('NVDA') }, A('NVDA')],
  ['question', 'a question with a dollar sign', { question: 'How much is $TSLA trading at?' }, A('TSLA')],
  ['question', 'NYSE: in a question', { question: 'What is the share price of NYSE:KO right now?' }, A('KO')],
  ['must refuse', 'index ^GSPC', { ticker: '^GSPC' }, R('index')],
  ['must refuse', 'index in words', { ticker: 'S&P 500 index' }, R('index')],
  ['must refuse', 'crypto pair BTC-USD', { ticker: 'BTC-USD' }, R('pair')],
  ['must refuse', 'currency pair EUR/USD', { ticker: 'EUR/USD' }, R('pair')],
  ['must refuse', 'currency pair EURUSD=X', { ticker: 'EURUSD=X' }, R('pair')],
  ['must refuse', 'futures GC=F', { ticker: 'GC=F' }, R('future')],
  ['must refuse', 'mutual fund FXAIX', { ticker: 'FXAIX' }, R('fund')],
  ['must refuse', 'no such ticker', { ticker: 'ZZZZZ' }, R('unknown_symbol')],
  ['must refuse', 'delisted OZL', { ticker: 'OZL' }, R()],
  ['must refuse', 'delisted SIVB', { ticker: 'SIVB' }, R()],
  ['must refuse', 'ASX code BHP.AX', { ticker: 'BHP.AX' }, R('asx')],
  ['must refuse', 'ASX code ASX:CBA', { ticker: 'ASX:CBA' }, R('asx')],
  ['must refuse', 'ASX named in a question', { question: 'What is the share price of CBA on the ASX?' }, R('asx')],
  ['must refuse', 'Tokyo code 7203.T', { ticker: '7203.T' }, R('foreign')],
  ['must refuse', 'Frankfurt code SAP.DE', { ticker: 'SAP.DE' }, R('foreign')],
  ['must refuse', 'London code VOD.L', { ticker: 'VOD.L' }, R()],
  ['must refuse', 'OTC ADR NSRGY', { ticker: 'NSRGY' }, R()],
  ['must refuse', 'ambiguous name Delta', { ticker: 'Delta' }, R('ambiguous_name')],
  ['must refuse', 'class that does not exist', { ticker: 'Berkshire Hathaway class Z' }, R()],
  ['must refuse', 'nonsense text', { ticker: 'blorp zan quiffle' }, R()],
  ['must refuse', 'empty ticker', { ticker: '' }, R('missing')],
  ['must refuse', 'nothing at all', {}, R('missing')],
  ['must refuse', 'too long', { ticker: 'x'.repeat(200) }, R()],
];

const bodies = {};
for (const [group, label, q, expect] of CASES) {
  const t0 = Date.now();
  let r;
  try { r = await usPrice(q); } catch (e) { report(group, label, false, 'THREW ' + e.message); continue; }
  const secs = ((Date.now() - t0) / 1000).toFixed(2);
  if (expect.refuse) {
    const secret = String(q.ticker || '').trim();
    const issues = refusalChecks(r, secret.length >= 6 ? secret : '');
    const ok = [400, 404, 503].includes(r.status) && r.status !== 503 && (expect.refuse === true || r.body.reason === expect.refuse) && !issues.length;
    report(group, label, ok, `${r.status} ${r.body.reason || ''} ${issues.join(', ')} ${secs}s${ok ? '' : ' | ' + (r.body.error || JSON.stringify(r.body).slice(0, 80))}`);
    continue;
  }
  if (r.status !== 200) { report(group, label, false, `${r.status} ${r.body.error} (${r.internal || ''})`); continue; }
  const issues = houseChecks(r.body);
  if (r.body.ticker !== expect.sym) issues.push(`wrong ticker ${r.body.ticker}`);
  if (expect.etf && !/ETF|Trust|Fund|Shares|SPDR|Invesco|iShares/i.test(r.body.name)) issues.push('ETF name');
  report(group, label, !issues.length, `${r.body.ticker} ${r.body.price_usd} | ${r.body.exchange} | ${r.body.market_state} | chk ${r.body.check_price} | ${secs}s ${issues.join(', ')}`);
  if (expect.value) bodies[expect.sym] = r.body;
}

// ---- value checks: the engine's price against two raw records read separately ----
console.log('');
for (const [sym, b] of Object.entries(bodies)) {
  let y = null, nd = null;
  try { y = await rawYahoo(sym); } catch { /* reported below */ }
  try { nd = await rawNasdaq(sym); } catch { /* reported below */ }
  const gapN = nd ? Math.abs(b.price_usd - nd) / nd * 100 : null;
  const gapY = y ? Math.abs(b.price_usd - y.price) / y.price * 100 : null;
  report('value', `${sym} against Nasdaq`, gapN != null && gapN <= 1, `engine ${b.price_usd} | Nasdaq ${nd} | gap ${gapN == null ? 'n/a' : gapN.toFixed(3)} percent`);
  const prevOk = y && y.prev != null && Math.abs(b.previous_close_usd - y.prev) / y.prev <= 0.005;
  report('value', `${sym} against raw Yahoo`, gapY != null && gapY <= 1 && Math.abs(y.time - Date.parse(b.as_of)) < 15 * 60000 && prevOk,`engine ${b.price_usd} at ${b.as_of} | raw ${y && y.price} at ${y && new Date(y.time).toISOString()} | previous close ${b.previous_close_usd} vs raw ${y && y.prev}`);
}

// ---- clock checks: fixed times, live prices. The market state must follow the calendar ----
console.log('');
const at = (y, mo, d, h, mi) => localToUtc(NY, y, mo, d, h, mi);
const CLOCK = [
  ['Christmas Day, noon in New York', at(2026, 12, 25, 12, 0), 'closed', 'The market is closed'],
  ['Saturday afternoon', at(2026, 12, 26, 14, 0), 'closed', 'The market is closed'],
  ['Wednesday 30 Dec, 11:00', at(2026, 12, 30, 11, 0), 'open', 'The market is open'],
  ['Wednesday 30 Dec, 09:31, no trade yet today', at(2026, 12, 30, 9, 31), 'open', 'no trade yet today'],
  ['Wednesday 30 Dec, 17:00, after hours', at(2026, 12, 30, 17, 0), 'closed', 'last regular session trade'],
  ['Friday 27 Nov 2026, 13:30, after the early close', at(2026, 11, 27, 13, 30), 'closed', 'is closed'],
  ['Thanksgiving 2026, 11:00', at(2026, 11, 26, 11, 0), 'closed', 'The market is closed'],
  ['Year 2029, calendar not loaded', at(2029, 3, 5, 11, 0), 'unknown', null],
];
for (const [label, nowMs, wantState, wantText] of CLOCK) {
  const r = await usPrice({ ticker: 'AAPL' }, { nowMs });
  const issues = r.status === 200 ? [] : ['status ' + r.status];
  if (r.status === 200) {
    if (r.body.market_state !== wantState) issues.push(`state ${r.body.market_state}`);
    if (wantText && !r.body.answer.includes(wantText)) issues.push('text');
    if (wantState === 'unknown' && !r.body.limitations.some((l) => /calendar is not loaded/.test(l))) issues.push('no calendar note');
    if (wantState === 'unknown' && /The market is (?:open|closed)/.test(r.body.answer)) issues.push('guessed a state');
  }
  report('clock', label, !issues.length, `${r.status === 200 ? r.body.market_state + ' | ' + r.body.answer.slice(-90) : r.body.error} ${issues.join(', ')}`);
}

// ---- repeat requests come from the 15 second cache ----
await usPrice({ ticker: 'MSFT' }); const t1 = Date.now(); await usPrice({ ticker: 'MSFT' }); const warm1 = Date.now() - t1;
report('cache', 'a repeat request is quick', warm1 < 150, `${warm1} ms`);
const t2 = Date.now(); const both = await Promise.all([usPrice({ ticker: 'ORCL' }), usPrice({ ticker: 'ORCL' }), usPrice({ ticker: 'ORCL' })]);
report('cache', 'three at once share one read', both.every((x) => x.status === 200 && x.body.fetched_at === both[0].body.fetched_at), `${Date.now() - t2} ms`);

console.log(`\n${good} of ${n} behaved as expected`);
if (bad.length) console.log('Did not behave: ' + bad.join('; '));
process.exit(good === n ? 0 : 1);
