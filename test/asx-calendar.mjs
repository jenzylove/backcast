// Checks the ASX trading calendar rules with fixed clock times. No network.
// Run: node test/asx-calendar.mjs
import { sessionAt, previousClose, TZ } from '../src/engines/asx/calendar.mjs';
import { localToUtc, localParts } from '../src/lib/time.mjs';

const at = (y, mo, d, h, mi) => localToUtc(TZ, y, mo, d, h, mi);
const show = (ms) => { const p = localParts(TZ, ms); return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')} ${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`; };
// [label, clock time in Sydney, open expected, close of the session the price belongs to]
const CASES = [
  ['Normal Wednesday, mid session', [2026, 12, 23, 12, 0], true, '2026-12-23 16:10'],
  ['Normal Wednesday, before the open', [2026, 12, 23, 9, 59], false, '2026-12-22 16:10'],
  ['Normal Wednesday, during the closing auction', [2026, 12, 23, 16, 11], true, '2026-12-23 16:10'],
  ['Normal Wednesday, after the close', [2026, 12, 23, 16, 30], false, '2026-12-23 16:10'],
  ['Christmas Eve, before the early close', [2026, 12, 24, 13, 0], true, '2026-12-24 14:10'],
  ['Christmas Eve, after the early close', [2026, 12, 24, 14, 30], false, '2026-12-24 14:10'],
  ['Christmas Day (Friday)', [2026, 12, 25, 12, 0], false, '2026-12-24 14:10'],
  ['Saturday', [2026, 12, 26, 12, 0], false, '2026-12-24 14:10'],
  ['Boxing Day holiday (Monday)', [2026, 12, 28, 11, 0], false, '2026-12-24 14:10'],
  ['Tuesday after the break, first minutes', [2026, 12, 29, 10, 5], true, '2026-12-29 16:10'],
  ['New Year\'s Eve, before the early close', [2026, 12, 31, 13, 0], true, '2026-12-31 14:10'],
  ['New Year\'s Eve, after the early close', [2026, 12, 31, 15, 0], false, '2026-12-31 14:10'],
  ['New Year\'s Day (Friday)', [2027, 1, 1, 11, 0], false, '2026-12-31 14:10'],
  ['First trading day of 2027', [2027, 1, 4, 11, 0], true, '2027-01-04 16:10'],
  ['Australia Day 2027 (Tuesday)', [2027, 1, 26, 11, 0], false, '2027-01-25 16:10'],
  ['Good Friday 2027', [2027, 3, 26, 11, 0], false, '2027-03-25 16:10'],
  ['Anzac Day Monday 2027, the exchange trades', [2027, 4, 26, 11, 0], true, '2027-04-26 16:10'],
  ['Winter time, mid session', [2027, 7, 7, 12, 0], true, '2027-07-07 16:10'],
];
let pass = 0;
for (const [label, c, open, close] of CASES) {
  const s = sessionAt(at(...c));
  const ok = s.open === open && show(s.closeMs) === close;
  if (ok) pass++;
  console.log(`${ok ? 'pass' : 'FAIL'} | ${label.padEnd(46)} | ${s.open ? 'open  ' : 'closed'} | price belongs to the session closing ${show(s.closeMs)}`);
}
const prev = previousClose(sessionAt(at(2026, 12, 29, 10, 5)));
const prevOk = show(prev.closeMs) === '2026-12-24 14:10';
if (prevOk) pass++;
console.log(`${prevOk ? 'pass' : 'FAIL'} | ${'Session before Tuesday 29 Dec'.padEnd(46)} |        | ${show(prev.closeMs)}`);
console.log(`\n${pass} of ${CASES.length + 1} calendar checks pass`);
if (pass !== CASES.length + 1) process.exit(1);
