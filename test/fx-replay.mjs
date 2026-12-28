// Replays the foreign exchange engine against the live public sources.
// Run: node test/fx-replay.mjs
import { fxRate, fxConvert, marketOpenAt, pickLead, warm } from '../src/engines/fx/service.mjs';
import { ecbQuote, liveQuote } from '../src/engines/fx/feed.mjs';

const UA = 'backcast/0.1 (public data client)';
async function yahoo(sym) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?interval=1m&range=1d`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
  const m = (await r.json()).chart.result[0].meta;
  return m.regularMarketPrice;
}
async function ecb(code) {
  const r = await fetch(`https://api.frankfurter.dev/v1/latest?base=USD&symbols=${code}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
  return (await r.json()).rates[code];
}
const within = (a, b, pct) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) / b * 100 <= pct;

const erNow = (await (await fetch('https://open.er-api.com/v6/latest/USD', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) })).json()).rates;
let n = 0, pass = 0;
function report(label, ok, note = '') { n++; if (ok) pass++; console.log(`${ok ? 'pass' : 'FAIL'} | ${label.slice(0, 62).padEnd(62)} | ${note}`.trimEnd()); }

// Wording rules for every answer a caller sees.
function wording(r) {
  const b = r.body;
  if (r.status === 200) {
    const a = b.answer;
    if (Object.keys(b)[0] !== 'answer') return 'answer is not the first key';
    if (!/^(One |\d)/.test(a)) return 'answer does not start with the fact';
    if (/\w[-\u2013\u2014]\w|\s[-\u2013\u2014]\s/.test(a)) return 'dash in answer';
    if (a.split(/\s+/).length > 60) return 'answer too long';
    if (b.limitations.some((s) => /\w[-\u2013\u2014]\w|\s[-\u2013\u2014]\s/.test(s))) return 'dash in limitation';
    if (!Array.isArray(b.limitations) || typeof b.confidence !== 'number' || !b.verdict || !b.source_url || !b.fetched_at) return 'missing common field';
  } else {
    const e = b.error;
    if (typeof e !== 'string' || !e || /\w[-\u2013\u2014]\w/.test(e) || /\d{3}|Error|undefined/.test(e) || e.split('. ').length > 3) return 'error not one plain sentence';
    if (!b.reason) return 'no reason';
  }
  return '';
}
async function run(label, fn, q, check, opts) {
  const t0 = Date.now();
  let r, why = '';
  try { r = await fn(q, opts); why = wording(r); if (!why) why = check(r) || ''; } catch (e) { why = 'threw ' + e.message; }
  const secs = (Date.now() - t0) / 1000;
  report(label, !why, why || (r.status === 200 ? (r.body.answer || '').slice(0, 70) : `${r.status} ${r.body.reason}`) + ` (${secs.toFixed(1)}s)`);
  return r;
}
const ok = (f) => (r) => (r.status !== 200 ? `status ${r.status} ${r.body.reason}` : f ? f(r.body) : '');
const refuse = (status, reason) => (r) => (r.status === status && r.body.reason === reason ? '' : `got ${r.status} ${r.body.reason || ''}`);

// ---- plain shapes (on a cold start the live quote may not be back inside its short wait, and is then left out)
for (const c of ['CAD', 'EUR', 'SEK']) await run(`rate ${c}`, fxRate, { currency: c }, ok((b) => (b.currency === c && b.pair === `USD/${c}` && b.base === 'USD' && b.rate > 0 && b.inverse_rate > 0 && Math.abs(b.rate * b.inverse_rate - 1) < 0.001 && /^\d{4}-\d\d-\d\d$/.test(b.as_of) && b.as_of === b.reference_date && (b.live_quoted_at === null || /^\d{4}-\d\d-\d\dT/.test(b.live_quoted_at)) ? '' : 'bad fields')));
await run('rate cad lower case', fxRate, { currency: 'cad' }, ok((b) => (b.currency === 'CAD' ? '' : 'wrong')));
await run('rate Canadian dollar', fxRate, { currency: 'Canadian dollar' }, ok((b) => (b.currency === 'CAD' ? '' : 'wrong')));
await run('rate krona with note', fxRate, { currency: 'krona' }, ok((b) => (b.currency === 'SEK' && b.limitations.some((s) => /Swedish krona/.test(s)) ? '' : 'wrong')));
await run('rate yen', fxRate, { currency: 'yen' }, ok((b) => (b.currency === 'JPY' && b.rate > 50 ? '' : 'wrong')));
await run('rate naira', fxRate, { currency: 'naira' }, ok((b) => (b.currency === 'NGN' && b.rate > 100 ? '' : 'wrong')));
await run('rate pound sterling', fxRate, { currency: 'pound sterling' }, ok((b) => (b.currency === 'GBP' ? '' : 'wrong')));
await run('rate Swiss Franc mixed case', fxRate, { currency: 'SwIsS fRaNc' }, ok((b) => (b.currency === 'CHF' ? '' : 'wrong')));
await run('rate Hong Kong dollars', fxRate, { currency: 'Hong Kong dollars' }, ok((b) => (b.currency === 'HKD' ? '' : 'wrong')));
await run('rate Indian rupee', fxRate, { currency: 'Indian rupee' }, ok((b) => (b.currency === 'INR' ? '' : 'wrong')));
await run('rate Kuwaiti dinar (small value)', fxRate, { currency: 'KWD' }, ok((b) => (b.currency === 'KWD' && b.rate < 1 && b.rate > 0.1 ? '' : 'wrong')));
await run('rate Indonesian rupiah (big value)', fxRate, { currency: 'IDR' }, ok((b) => (b.rate > 5000 ? '' : 'wrong')));
await run('rate padded code', fxRate, { currency: '  eur ' }, ok((b) => (b.currency === 'EUR' ? '' : 'wrong')));
await run('rate whole question only', fxRate, { question: 'What is the current USD/CAD mid-market exchange rate?' }, ok((b) => (b.currency === 'CAD' && b.limitations.length >= 0 ? '' : 'wrong')));
await run('rate question: how many euros for a dollar', fxRate, { question: 'How many euros does one dollar buy right now?' }, ok((b) => (b.currency === 'EUR' && /^One US dollar buys/.test(b.answer) ? '' : 'wrong')));
await run('rate question lower case codes', fxRate, { question: 'usd to sek rate please' }, ok((b) => (b.currency === 'SEK' ? '' : 'wrong')));
await run('rate param and question', fxRate, { currency: 'EUR', question: 'What is the current USD/EUR mid-market exchange rate?' }, ok((b) => (b.currency === 'EUR' ? '' : 'wrong')));
// inverse wording
await run('inverse: USD per EUR', fxRate, { currency: 'EUR', question: 'What is the rate in USD per EUR?' }, ok((b) => (/^One euro is/.test(b.answer) && b.rate < 1.3 && b.rate > 0.5 && b.inverse_rate > 1 ? '' : `answer: ${b.answer}`)));
await run('inverse: EUR/USD', fxRate, { question: 'EUR/USD' }, ok((b) => (/^One euro is/.test(b.answer) && b.rate < 1 ? '' : `answer: ${b.answer}`)));
await run('inverse: price of one euro in dollars', fxRate, { question: 'What is the price of one euro in dollars?' }, ok((b) => (/^One euro is/.test(b.answer) && b.rate < 1 ? '' : `answer: ${b.answer}`)));
// USD against USD
await run('USD against USD is 1', fxRate, { currency: 'USD' }, ok((b) => (b.rate === 1 && /rate is 1/.test(b.answer) ? '' : 'wrong')));
await run('convert USD to USD', fxConvert, { from_currency: 'USD', to_currency: 'usd', amount: '250' }, ok((b) => (b.converted_amount === 250 && b.rate === 1 ? '' : 'wrong')));
await run('convert same currency EUR to EUR', fxConvert, { from_currency: 'EUR', to_currency: 'EUR' }, ok((b) => (b.converted_amount === 1 ? '' : 'wrong')));

// ---- convert shapes
await run('convert USD to EUR 100', fxConvert, { from_currency: 'USD', to_currency: 'EUR', amount: '100' }, ok((b) => (b.amount === 100 && b.to_currency === 'EUR' && within(b.converted_amount, 100 * b.rate, 0.01) ? '' : 'wrong')));
await run('convert default amount is 1', fxConvert, { from_currency: 'USD', to_currency: 'GBP' }, ok((b) => (b.amount === 1 && within(b.converted_amount, b.rate, 0.1) ? '' : 'wrong')));
await run('convert whole question', fxConvert, { question: 'What do 340 US dollars come to in euros at the moment?' }, ok((b) => (b.from_currency === 'USD' && b.to_currency === 'EUR' && b.amount === 340 ? '' : 'wrong')));
await run('convert question JPY', fxConvert, { question: 'Turn 275 US dollars into JPY at the current rate.' }, ok((b) => (b.to_currency === 'JPY' && Number.isInteger(b.converted_amount) ? '' : 'yen should have no decimals')));
await run('convert question names', fxConvert, { question: 'Convert 2,500 Canadian dollars to Swedish krona' }, ok((b) => (b.from_currency === 'CAD' && b.to_currency === 'SEK' && b.amount === 2500 && b.route === 'through USD' ? '' : 'wrong')));
await run('convert how many euros is 100 dollars', fxConvert, { question: 'How many euros is 100 dollars?' }, ok((b) => (b.from_currency === 'USD' && b.to_currency === 'EUR' ? '' : 'wrong')));
await run('convert million shorthand', fxConvert, { question: 'What is 1.5 million yen in US dollars?' }, ok((b) => (b.amount === 1500000 && b.from_currency === 'JPY' ? '' : 'wrong')));
await run('convert EUR to GBP cross', fxConvert, { from_currency: 'eur', to_currency: 'gbp', amount: '1000' }, ok((b) => (b.route === 'through USD' && b.limitations.some((s) => /Neither currency/.test(s)) ? '' : 'wrong')));
await run('convert zero amount', fxConvert, { from_currency: 'USD', to_currency: 'EUR', amount: '0' }, ok((b) => (b.converted_amount === 0 ? '' : 'wrong')));
await run('convert amount with commas', fxConvert, { from_currency: 'USD', to_currency: 'EUR', amount: '1,000,000' }, ok((b) => (b.amount === 1e6 ? '' : 'wrong')));
await run('convert small amount keeps places', fxConvert, { from_currency: 'JPY', to_currency: 'USD', amount: '5' }, ok((b) => (b.converted_amount > 0 && b.converted_amount < 0.1 ? '' : 'wrong')));

// ---- refusals
await run('refuse empty rate', fxRate, {}, refuse(400, 'missing_currency'));
await run('refuse blank currency', fxRate, { currency: '   ' }, refuse(400, 'missing_currency'));
await run('refuse unknown code', fxRate, { currency: 'QQQ' }, refuse(404, 'unknown_currency'));
await run('refuse nonsense words', fxRate, { currency: 'blorp zan quiffle' }, refuse(404, 'unknown_currency'));
await run('refuse Deutsche mark (retired)', fxRate, { currency: 'DEM' }, refuse(404, 'retired_currency'));
await run('refuse French franc by name', fxRate, { currency: 'French franc' }, refuse(404, 'retired_currency'));
await run('refuse gold', fxRate, { currency: 'XAU' }, refuse(404, 'not_national'));
await run('refuse silver by name', fxRate, { currency: 'silver' }, refuse(404, 'not_national'));
await run('refuse bitcoin', fxRate, { currency: 'BTC' }, refuse(404, 'not_national'));
await run('refuse peso (ambiguous)', fxRate, { currency: 'peso' }, refuse(404, 'ambiguous_currency'));
await run('refuse two currencies on rate', fxRate, { question: 'What is EUR to GBP?' }, refuse(400, 'two_currencies'));
await run('refuse convert missing target', fxConvert, { from_currency: 'USD' }, refuse(400, 'missing_pair'));
await run('refuse convert empty', fxConvert, {}, refuse(400, 'missing_pair'));
await run('refuse convert bad amount', fxConvert, { from_currency: 'USD', to_currency: 'EUR', amount: 'lots' }, refuse(400, 'bad_amount'));
await run('refuse convert negative amount', fxConvert, { from_currency: 'USD', to_currency: 'EUR', amount: '-5' }, refuse(400, 'bad_amount'));
await run('refuse convert unknown to', fxConvert, { from_currency: 'USD', to_currency: 'ZZZ' }, refuse(404, 'unknown_currency'));
await run('refuse convert to bitcoin', fxConvert, { from_currency: 'USD', to_currency: 'bitcoin' }, refuse(404, 'not_national'));
await run('refuse question with no currency', fxConvert, { question: 'How much is it worth today?' }, refuse(404, 'unknown_currency'));

// ---- market closed, fallback, clock
const sat = Date.parse('2026-12-26T12:00:00Z');
await run('weekend: market closed, the daily rate still leads', fxRate, { currency: 'EUR' }, ok((b) => (b.market_state === 'closed' && /European Central Bank/.test(b.source_name) && /^\d{4}-\d\d-\d\d$/.test(b.as_of) && b.rate > 0 ? '' : 'wrong')), { nowMs: sat });
await run('weekend: a currency off the daily list gives the last quote', fxRate, { currency: 'NGN' }, ok((b) => (b.market_state === 'closed' && /quote feed/.test(b.source_name) && b.limitations.some((s) => /closed/.test(s)) ? '' : 'wrong')), { nowMs: sat });
await run('old daily rate and no fresh quote: daily rate, said to be old', fxRate, { currency: 'EUR' }, ok((b) => (/European Central Bank/.test(b.source_name) && /^\d{4}-\d\d-\d\d$/.test(b.as_of) && b.live_rate === null && b.confidence === 0.6 && b.limitations.some((s) => /five days/.test(s)) ? '' : 'wrong')), { nowMs: Date.now() + 9 * 86400000 });
await run('old live quote, currency the daily list lacks', fxRate, { currency: 'NGN' }, (r) => (r.status === 404 && r.body.reason === 'no_quote' ? '' : `got ${r.status}`), { nowMs: Date.now() + 9 * 86400000 });
await run('convert with no fresh quote uses the daily rate', fxConvert, { from_currency: 'USD', to_currency: 'EUR', amount: '100' }, ok((b) => (/European Central Bank/.test(b.source_name) && b.gap_percent === null ? '' : 'wrong')), { nowMs: Date.now() + 9 * 86400000 });
report('market hours rule', marketOpenAt(Date.parse('2026-12-23T12:00:00Z')) && !marketOpenAt(Date.parse('2026-12-26T12:00:00Z')) && !marketOpenAt(Date.parse('2026-12-25T23:00:00Z')) && !marketOpenAt(Date.parse('2026-12-27T10:00:00Z')) && marketOpenAt(Date.parse('2026-12-27T23:00:00Z')));

// ---- values against the raw public records, read by a second route
const hand = [];
for (const [label, code] of [['CAD', 'CAD'], ['EUR', 'EUR'], ['SEK', 'SEK'], ['JPY', 'JPY'], ['NGN', 'NGN'], ['GBP', 'GBP'], ['KRW', 'KRW'], ['CHF', 'CHF']]) {
  const r = await fxRate({ currency: code });
  const raw = await yahoo(`${code}=X`);
  const good = r.status === 200 && within(r.body.live_rate, raw, 0.1) && typeof r.body.live_quoted_at === 'string';
  report(`raw live check ${label}`, good, `ours ${r.body.live_rate} raw ${raw} https://query1.finance.yahoo.com/v8/finance/chart/${code}=X`);
  hand.push(label);
}
// a conversion about now is led by the ExchangeRate-API daily rate, read separately from the source: 640 dollars to
// euros, pounds and yen, to the currency's own decimals, exactly, with the bank's daily rate given beside it
for (const [code, dp] of [['EUR', 2], ['GBP', 2], ['JPY', 0]]) {
  const r = await fxConvert({ question: `What do 640 US dollars come to in ${code} at the moment?` });
  const day = await ecb(code);
  const want = Math.round(640 * erNow[code] * 10 ** dp) / 10 ** dp;
  report(`convert 640 USD to ${code} at the moment equals the ExchangeRate-API rate`, r.status === 200 && r.body.converted_amount === want && within(r.body.reference_rate, day, 0.01), `ours ${r.body.converted_amount} ExchangeRate-API ${want} daily ${r.body.reference_rate}`);
}
// the rate equals the daily list figure, to four places
for (const code of ['CAD', 'EUR', 'SEK']) {
  const r = await fxRate({ currency: code });
  const day = await ecb(code);
  report(`rate ${code} equals the daily list to four places`, r.status === 200 && Math.abs(r.body.rate - day) < 0.00005 + 1e-12 && r.body.reference_rate === r.body.rate && /European Central Bank reference rate for \d/.test(r.body.answer), `ours ${r.body.rate} daily ${day}`);
}
{ // a currency the daily list does not carry leads with the live quote and says why
  const r = await fxRate({ currency: 'NGN' });
  report('naira leads with the live quote and says why', r.status === 200 && r.body.reference_rate === null && r.body.rate === r.body.live_rate && /quote feed/.test(r.body.source_name) && r.body.limitations.some((s) => /does not carry/.test(s)) && r.body.confidence === 0.85, (r.body.answer || '').slice(0, 80));
  const c = await fxConvert({ from_currency: 'NGN', to_currency: 'EUR', amount: '50000' });
  report('a pair the bank does not list is converted at the ExchangeRate API rate, no bank figure beside it', c.status === 200 && /ExchangeRate API daily rate/.test(c.body.answer) && c.body.reference_rate === null && Math.abs(c.body.converted_amount - 50000 * erNow.EUR / erNow.NGN) < 0.02, (c.body.answer || '').slice(0, 90));
}
// the lead rule, without the network
{
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  report('lead rule: daily rate leads when both are there', eq(pickLead({ refOk: true, liveOk: true, refOld: false, refFailed: false }), { mode: 'ecb', old: false }));
  report('lead rule: daily rate leads with no live quote', eq(pickLead({ refOk: true, liveOk: false, refOld: false, refFailed: false }), { mode: 'ecb', old: false }));
  report('lead rule: old daily rate gives way to a fresh live quote', eq(pickLead({ refOk: true, liveOk: true, refOld: true, refFailed: false }), { mode: 'live', why: 'old' }));
  report('lead rule: old daily rate stays when no live quote', eq(pickLead({ refOk: true, liveOk: false, refOld: true, refFailed: false }), { mode: 'ecb', old: true }));
  report('lead rule: unlisted currency leads with the live quote', eq(pickLead({ refOk: false, liveOk: true, refOld: false, refFailed: false }), { mode: 'live', why: 'unlisted' }));
  report('lead rule: daily list down leads with the live quote', eq(pickLead({ refOk: false, liveOk: true, refOld: false, refFailed: true }), { mode: 'live', why: 'down' }));
  report('lead rule: nothing usable gives nothing', pickLead({ refOk: false, liveOk: false, refOld: false, refFailed: true }) === null);
}
{ // a cross rate against the direct cross symbol
  const r = await fxConvert({ from_currency: 'EUR', to_currency: 'GBP', amount: '1' });
  const raw = await yahoo('EURGBP=X');
  report('cross EUR to GBP is the right way up, near EURGBP=X', r.status === 200 && within(r.body.rate, raw, 1), `ours ${r.body.rate} raw ${raw}`);
}
// ---- daily rate comparison for at least ten currencies, and convert equals amount times rate
let compared = 0;
for (const code of ['AUD', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'INR', 'JPY', 'KRW', 'MXN', 'NOK', 'NZD', 'PLN', 'SEK', 'SGD', 'TRY', 'ZAR']) {
  await liveQuote(code).catch(() => null); // a first read does not wait long for the live quote, so it is read here first
  const r = await fxRate({ currency: code });
  const day = await ecb(code);
  const c = await fxConvert({ from_currency: 'USD', to_currency: code, amount: '37.5' });
  const good = r.status === 200 && within(r.body.rate, day, 0.01) && within(r.body.live_rate, day, 1.5) && c.status === 200 && within(c.body.converted_amount, 37.5 * c.body.rate, 0.3) && within(r.body.reference_rate, day, 0.01);
  if (good) compared++;
  report(`daily rate check ${code}`, good, `ours ${r.body.rate} daily ${day} gap ${r.body.gap_percent}%`);
}
report('at least 18 of 22 currencies give the daily rate with a live quote within 1.5 percent', compared >= 18, `${compared} matched`);
// a repeat read comes from the cache (a currency no earlier case read, so the first read here is a fresh one)
{ await fxRate({ currency: 'ISK' }); const t = Date.now(); await fxRate({ currency: 'ISK' }); await fxRate({ currency: 'ISK' }); const ms = Date.now() - t; report('repeat read is served from the cache', ms < 200, `${ms} ms`); }

{ // a fresh read of the daily list gives the same figure, and the copy in memory answers at once afterwards
  const a = await ecbQuote('EUR'); const b = await ecbQuote('EUR', { fresh: true }); const t = Date.now(); const c = await ecbQuote('EUR'); const ms = Date.now() - t;
  report('daily list: fresh read agrees and the memory copy answers at once', a.perUsd === b.perUsd && c.perUsd === b.perUsd && a.date === b.date && ms < 20, `${a.perUsd} on ${a.date}, ${ms} ms`);
  report('warm up is there for the server to run', typeof warm === 'function');
}
// a past date: that day's daily rate, read independently from the source for the same day, never today's
{
  const day = async (d, codes) => (await (await fetch(`https://api.frankfurter.dev/v1/${d}?base=USD&symbols=${codes}`)).json());
  const j1 = await day('2024-03-15', 'JPY');
  const r1 = await fxConvert({ amount: '100', from_currency: 'USD', to_currency: 'JPY', question: 'Convert 100 USD to JPY at the rate on 2024-03-15' });
  report('past date in the question: that day\'s daily rate', r1.status === 200 && r1.body.as_of === '2024-03-15' && Math.abs(r1.body.converted_amount - 100 * j1.rates.JPY) < 1 && /^100 US dollars was /.test(r1.body.answer), `${r1.body.converted_amount} vs ${(100 * j1.rates.JPY).toFixed(0)}`);
  const j2 = await day('2024-03-15', 'GBP,AUD');
  const r2 = await fxConvert({ question: 'On 15 March 2024, how much is 250 GBP in AUD?' });
  report('date words are never read as a currency or an amount', r2.status === 200 && r2.body.from_currency === 'GBP' && r2.body.to_currency === 'AUD' && r2.body.amount === 250 && Math.abs(r2.body.converted_amount - 250 * j2.rates.AUD / j2.rates.GBP) < 0.05, r2.body.answer || r2.body.error);
  const r3 = await fxConvert({ question: 'What was 1,000 euros in US dollars on March 16, 2024?' });
  report('a day without a list: the business day before, and it says so', r3.status === 200 && r3.body.as_of === '2024-03-15' && r3.body.date_asked === '2024-03-16' && r3.body.limitations.some((x) => /no rate on 16 Mar 2024/.test(x)), r3.body.as_of);
  const r4 = await fxConvert({ amount: '100', from_currency: 'USD', to_currency: 'EUR', date: '15 March 2024' });
  report('the date can come as its own field', r4.status === 200 && r4.body.as_of === '2024-03-15', r4.body.as_of);
  const r5 = await fxConvert({ amount: '100', from_currency: 'USD', to_currency: 'EUR', date: '1998-05-01' });
  report('before the daily list began: a plain refusal', r5.status === 404 && r5.body.reason === 'too_early', r5.body.reason);
  const r6 = await fxConvert({ amount: '100', from_currency: 'USD', to_currency: 'EUR', date: '2024-02-30' });
  report('a date that does not exist: a plain refusal', r6.status === 400 && r6.body.reason === 'bad_date', r6.body.reason);
  const r7 = await fxConvert({ amount: '100', from_currency: 'USD', to_currency: 'NGN', date: '2024-03-15' });
  report('a currency the bank did not list that day: refused, never today\'s rate', r7.status === 404 && r7.body.reason === 'no_rate_that_day', r7.body.reason);
  const r8 = await fxConvert({ amount: '100', from_currency: 'USD', to_currency: 'EUR' });
  report('no date: still the latest daily rate', r8.status === 200 && !r8.body.date_asked && / is /.test(r8.body.answer), r8.body.as_of);
}
console.log(`${pass} of ${n} behaved as expected`);
process.exit(pass === n ? 0 : 1);
