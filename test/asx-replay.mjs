// Replays the ASX share price engine against the live public feed.
// Run: node test/asx-replay.mjs
import { writeFileSync } from 'node:fs';
import { asxPrice, warmAsx } from '../src/engines/asx/service.mjs';

const QUESTION = (k) => `What is the current share price of ${k} on the ASX in Australian dollars?`;
const GROUPS = [
  ['network', ['BHP', 'CBA', 'CSL', 'NAB', 'WBC'].map((k) => [k, { ticker: k }, true])],
  ['more codes', ['ANZ', 'MQG', 'RIO', 'FMG', 'WDS', 'WES', 'WOW', 'COL', 'TLS', 'QAN', 'JBH', 'NST', 'S32', 'ALL', 'XRO', 'VAS', 'IOZ'].map((k) => [k, { ticker: k }, true])],
  ['forms', [['bhp', { ticker: 'bhp' }], ['BHP.AX', { ticker: 'BHP.AX' }], ['ASX:BHP', { ticker: 'ASX:BHP' }], ['BHP Group', { ticker: 'BHP Group' }], ['Commonwealth Bank', { ticker: 'Commonwealth Bank' }], ['CommBank', { ticker: 'CommBank' }], ['Woolworths Group', { ticker: 'Woolworths Group' }], ['Westpac', { ticker: 'Westpac' }], ['National Australia Bank', { ticker: 'National Australia Bank' }], ['Telstra', { ticker: 'Telstra' }], ['Fortescue', { ticker: 'Fortescue' }], ['Wesfarmers', { ticker: 'Wesfarmers' }]].map(([a, b]) => [a, b, true])],
  ['question only', [[QUESTION('CBA'), { question: QUESTION('CBA') }, true], [QUESTION('Commonwealth Bank'), { question: QUESTION('Commonwealth Bank') }, true], [QUESTION('BHP.AX'), { question: QUESTION('BHP.AX') }, true]]],
  // Funds are not on the company list, so a code typed in capitals is asked as a code before any name match.
  ['fund codes', [['GOLD', { ticker: 'GOLD' }, true, 'GOLD'], ['A200', { ticker: 'A200' }, true, 'A200'], ['NDQ', { ticker: 'NDQ' }, true, 'NDQ'], ['QANTAS in capitals', { ticker: 'QANTAS' }, true, 'QAN'], ['ticker VAS with the full question', { ticker: 'VAS', question: QUESTION('VAS') }, true, 'VAS']]],
  ['must refuse', [['ZZZZ (no such code)', { ticker: 'ZZZZ' }, false], ['AAPL (US ticker)', { ticker: 'AAPL' }, false], ['(empty)', { ticker: '' }, false], ['(nothing)', {}, false], ['nonsense text', { ticker: 'blorp zan quiffle' }, false], ['OZL (delisted 2023)', { ticker: 'OZL' }, false], ['Apple Inc', { ticker: 'Apple Inc' }, false], [QUESTION('Tesla'), { question: QUESTION('Tesla') }, false]]],
];
await warmAsx();
const rows = [];
for (const [group, items] of GROUPS) {
  for (const [label, q, shouldAnswer, wantCode] of items) {
    const t0 = Date.now();
    const r = await asxPrice(q);
    const secs = (Date.now() - t0) / 1000;
    const ok = r.status === 200 && (!wantCode || r.body.ticker === wantCode);
    rows.push({ group, label, ok, shouldAnswer, status: r.status, code: ok ? r.body.ticker : '', price: ok ? r.body.price_aud : '', as_of: ok ? r.body.as_of : '', secs, error: ok ? '' : r.body.error, body: r.body });
    console.log(`${group.padEnd(14)} | ${label.slice(0, 40).padEnd(40)} | ${ok ? 'yes' : 'no '} ${r.status} | ${String(ok ? r.body.ticker : '').padEnd(4)} | ${String(ok ? r.body.price_aud : '').padStart(8)} | ${String(ok ? r.body.as_of : '').padEnd(20)} | ${secs.toFixed(2)}s`);
    if (!ok) console.log('      ' + r.body.error);
  }
}
// Fixed clock times, live prices: the market state must follow the exchange calendar.
import { localToUtc } from '../src/lib/time.mjs';
const CLOCK = [
  ['Christmas Day, noon in Sydney', localToUtc('Australia/Sydney', 2026, 12, 25, 12, 0), 'closed', 'The market is closed'],
  ['Boxing Day holiday, 11:00', localToUtc('Australia/Sydney', 2026, 12, 28, 11, 0), 'closed', 'The market is closed'],
  ['Tuesday 29 Dec, 10:05, first minutes', localToUtc('Australia/Sydney', 2026, 12, 29, 10, 5), 'open', 'no trade for today yet'],
  ['New Year\'s Eve, 15:00, after the early close', localToUtc('Australia/Sydney', 2026, 12, 31, 15, 0), 'closed', 'The market is closed'],
];
let clockPass = 0;
console.log('');
for (const [label, nowMs, wantState, wantText] of CLOCK) {
  const r = await asxPrice({ ticker: 'BHP' }, { nowMs });
  const ok = r.status === 200 && r.body.market_state === wantState && r.body.answer.includes(wantText);
  if (ok) clockPass++;
  console.log(`clock          | ${label.padEnd(40)} | ${ok ? 'pass' : 'FAIL'} | ${r.status === 200 ? r.body.answer : r.body.error}`);
}
const should = rows.filter((r) => r.shouldAnswer), refuse = rows.filter((r) => !r.shouldAnswer);
const warm = Date.now(); await asxPrice({ ticker: 'BHP' }); const warmMs = Date.now() - warm;
console.log(`\nShould answer: ${should.filter((r) => r.ok).length} of ${should.length} answered`);
console.log(`Clock checks: ${clockPass} of ${CLOCK.length} pass`);
console.log(`Should refuse: ${refuse.filter((r) => !r.ok).length} of ${refuse.length} refused`);
console.log(`Slowest ${Math.max(...rows.map((r) => r.secs)).toFixed(2)}s, average ${(rows.reduce((a, r) => a + r.secs, 0) / rows.length).toFixed(2)}s, a repeat request ${warmMs} ms`);
writeFileSync(new URL('./asx-last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
