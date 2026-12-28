// Checks the NYSE and Nasdaq regular session calendar rules with fixed clock times. No network.
// Run: node test/us-calendar.mjs
import { sessionAt, lastClose, TZ } from '../src/engines/us/calendar.mjs';
import { localToUtc, localParts } from '../src/lib/time.mjs';

const at = (y, mo, d, h, mi) => localToUtc(TZ, y, mo, d, h, mi);
const show = (ms) => { const p = localParts(TZ, ms); return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')} ${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`; };
// [label, New York clock time, open expected, close of the session the price belongs to]
const CASES = [
  ['Normal Wednesday, mid session', [2026, 12, 23, 12, 0], true, '2026-12-23 16:00'],
  ['Normal Wednesday, one minute before the open', [2026, 12, 23, 9, 29], false, '2026-12-22 16:00'],
  ['Normal Wednesday, at the open', [2026, 12, 23, 9, 30], true, '2026-12-23 16:00'],
  ['Normal Wednesday, last minute', [2026, 12, 23, 15, 59], true, '2026-12-23 16:00'],
  ['Normal Wednesday, at the close', [2026, 12, 23, 16, 0], false, '2026-12-23 16:00'],
  ['Normal Wednesday, evening', [2026, 12, 23, 21, 0], false, '2026-12-23 16:00'],
  ['Christmas Eve 2026, before the early close', [2026, 12, 24, 12, 59], true, '2026-12-24 13:00'],
  ['Christmas Eve 2026, at the early close', [2026, 12, 24, 13, 0], false, '2026-12-24 13:00'],
  ['Christmas Day 2026 (Friday)', [2026, 12, 25, 12, 0], false, '2026-12-24 13:00'],
  ['Saturday', [2026, 12, 26, 12, 0], false, '2026-12-24 13:00'],
  ['Sunday', [2026, 12, 27, 12, 0], false, '2026-12-24 13:00'],
  ['Monday after Christmas, a normal day', [2026, 12, 28, 10, 0], true, '2026-12-28 16:00'],
  ['New Year\'s Eve 2026, a full day', [2026, 12, 31, 15, 0], true, '2026-12-31 16:00'],
  ['New Year\'s Day 2027 (Friday)', [2027, 1, 1, 11, 0], false, '2026-12-31 16:00'],
  ['First trading day of 2027', [2027, 1, 4, 11, 0], true, '2027-01-04 16:00'],
  ['Martin Luther King Day 2027', [2027, 1, 18, 11, 0], false, '2027-01-15 16:00'],
  ['Washington\'s Birthday 2027', [2027, 2, 15, 11, 0], false, '2027-02-12 16:00'],
  ['Good Friday 2026', [2026, 4, 3, 11, 0], false, '2026-04-02 16:00'],
  ['Good Friday 2027', [2027, 3, 26, 11, 0], false, '2027-03-25 16:00'],
  ['Memorial Day 2027', [2027, 5, 31, 11, 0], false, '2027-05-28 16:00'],
  ['Juneteenth 2026 (Friday)', [2026, 6, 19, 11, 0], false, '2026-06-18 16:00'],
  ['Juneteenth 2027 observed on Friday 18 June', [2027, 6, 18, 11, 0], false, '2027-06-17 16:00'],
  ['Independence Day 2026 observed on Friday 3 July', [2026, 7, 3, 11, 0], false, '2026-07-02 16:00'],
  ['Thursday before it, a normal day', [2026, 7, 2, 11, 0], true, '2026-07-02 16:00'],
  ['Independence Day 2027 observed on Monday 5 July', [2027, 7, 5, 11, 0], false, '2027-07-02 16:00'],
  ['Labor Day 2026', [2026, 9, 7, 11, 0], false, '2026-09-04 16:00'],
  ['Thanksgiving 2026', [2026, 11, 26, 11, 0], false, '2026-11-25 16:00'],
  ['Day after Thanksgiving 2026, before the early close', [2026, 11, 27, 12, 30], true, '2026-11-27 13:00'],
  ['Day after Thanksgiving 2026, after the early close', [2026, 11, 27, 13, 30], false, '2026-11-27 13:00'],
  ['Day after Thanksgiving 2027, early close', [2027, 11, 26, 12, 59], true, '2027-11-26 13:00'],
  ['Christmas Eve 2027 is a holiday (Christmas on Saturday)', [2027, 12, 24, 11, 0], false, '2027-12-23 16:00'],
  ['Last Friday of 2027, a full day', [2027, 12, 31, 12, 0], true, '2027-12-31 16:00'],
  ['Summer time, mid session', [2026, 7, 7, 12, 0], true, '2026-07-07 16:00'],
  ['Day of mourning 9 Jan 2025', [2025, 1, 9, 11, 0], false, '2025-01-08 16:00'],
  ['Early close 3 July 2025', [2025, 7, 3, 13, 0], false, '2025-07-03 13:00'],
  ['Christmas Eve 2025 before the early close', [2025, 12, 24, 12, 0], true, '2025-12-24 13:00'],
  ['Martin Luther King Day 2028', [2028, 1, 17, 11, 0], false, '2028-01-14 16:00'],
];
let pass = 0;
const ok1 = (good, label, tail) => { if (good) pass++; console.log(`${good ? 'pass' : 'FAIL'} | ${label.padEnd(58)} | ${tail}`); };
for (const [label, c, open, close] of CASES) {
  const s = sessionAt(at(...c));
  ok1(s.open === open && s.calendarKnown && show(s.closeMs) === close, label, `${s.open ? 'open  ' : 'closed'} | price belongs to the session closing ${show(s.closeMs)}`);
}
let total = CASES.length;
// Extended hours flag
const ext = (c) => sessionAt(at(...c)).extended;
for (const [label, c, want] of [['Pre market 08:00 on a trading day', [2026, 12, 23, 8, 0], true], ['After hours 17:00 on a trading day', [2026, 12, 23, 17, 0], true], ['Late night 22:00', [2026, 12, 23, 22, 0], false], ['Saturday 10:00', [2026, 12, 26, 10, 0], false], ['Mid session', [2026, 12, 23, 11, 0], false]]) {
  total++; ok1(ext(c) === want, `Extended hours flag: ${label}`, String(ext(c)));
}
// A year that is not in the table
for (const c of [[2029, 3, 5, 11, 0], [2024, 3, 5, 11, 0]]) {
  const s = sessionAt(at(...c)); total++;
  ok1(s.calendarKnown === false && s.open === null, `Year ${c[0]} is not loaded, so the state is unknown`, `open ${s.open}`);
}
// Session before a given moment
const lc = lastClose(at(2026, 12, 29, 9, 31)); total++;
ok1(show(lc.closeMs) === '2026-12-28 16:00', 'Last close before 09:31 on Tuesday 29 Dec 2026', show(lc.closeMs));
const lc2 = lastClose(at(2026, 12, 28, 9, 0)); total++;
ok1(show(lc2.closeMs) === '2026-12-24 13:00', 'Last close before the open on Monday 28 Dec 2026 is the Christmas Eve early close', show(lc2.closeMs));
console.log(`\n${pass} of ${total} calendar checks pass`);
if (pass !== total) process.exit(1);
