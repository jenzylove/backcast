// Runs 12 groups of our own cases (some with parts) across the market families, plus 8 extra zones.
// Run: node test/replay.mjs
import { writeFileSync } from 'node:fs';
import { answer, crossCheck } from '../src/engines/grid/answer.mjs';

const CASES = [
  ['1', 'Belgium (BE) day ahead, latest'],
  ['2', 'Slovenia (SI) day ahead at 2026-02-11T06:45:00Z'],
  ['3', 'MISO MICHIGAN.HUB day ahead at 2026-10-27T17:00:00Z'],
  ['4', 'NYISO zone CAPITL day ahead at 2026-11-14T16:00:00Z'],
  ['5', 'ERCOT South Hub HB_SOUTH day ahead at 2026-02-23T14:00:00Z'],
  ['6', 'ERCOT Panhandle Hub HB_PAN day ahead, latest'],
  ['7', 'Nord Pool Estonia latest'],
  ['8', 'Statnett Norway latest'],
  ['9', 'Latvia (LV) latest'],
  ['10', 'Slovakia (SK) at 2026-08-12T18:00:00Z'],
  ['11a', 'CAISO DLAP_PGAE-APND day ahead, latest'],
  ['11b', 'CAISO DLAP_PGAE-APND day ahead at 2026-10-08T21:00:00Z'],
  ['12a', 'AEMO QLD1 regional price, latest'],
  ['12b', 'AEMO QLD1 regional price at 2026-10-14T05:35:00Z'],
  ['12c', 'AEMO SA1 regional price, latest'],
  ['12d', 'AEMO SA1 regional price at 2026-11-29T23:50:00Z'],
];
const EXTRA = [
  ['x1', 'France (FR) day ahead at 2026-03-10T11:00:00Z'],
  ['x2', 'Netherlands (NL) day ahead at 2026-12-15T18:00:00Z'],
  ['x3', 'Poland (PL) day ahead at 2026-09-04T05:15:00Z'],
  ['x4', 'Denmark DK1 day ahead at 2026-12-10T17:00:00Z'],
  ['x5', 'Norway NO2 day ahead at 2026-02-02T08:00:00Z'],
  ['x6', 'NYISO zone J N.Y.C. day ahead at 2026-11-03T15:00:00Z'],
  ['x7', 'MISO ILLINOIS.HUB day ahead at 2026-07-04T20:00:00Z'],
  ['x8', 'CAISO SP15 day ahead at 2026-10-15T02:00:00Z'],
];
const only = process.argv[2];
const rows = [];
for (const [id, q] of [...CASES, ...EXTRA]) {
  if (only && !id.startsWith(only)) continue;
  const t0 = Date.now();
  const a = await answer(q);
  const secs = (Date.now() - t0) / 1000; // time to answer, cross checks excluded
  const cc = await crossCheck(q, a);
  rows.push({ id, q, a, cc, secs });
  const v = a.ok ? (typeof a.value === 'object' ? JSON.stringify(a.value) : a.value) + ' ' + a.unit : '';
  const agree = cc.length ? cc.map((c) => `${c.source}:${c.answered ? (c.agree === true ? 'agree' : c.agree === false ? 'DIFFER ' + c.value + ' vs ' + c.compared_to : 'n/a ' + c.value) : 'no (' + c.why.slice(0, 40) + ')'}`).join(' ') : '-';
  console.log(`${id.padEnd(4)} | ${a.ok ? 'YES' : 'NO '} | ${v.padEnd(34)} | ${(a.ok ? a.source.name : a.reason).slice(0, 30).padEnd(30)} | ${secs.toFixed(1).padStart(5)}s | ${agree}`);
  if (!a.ok) console.log('       ' + a.answer);
}
writeFileSync(new URL('./last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
const groups = new Set(CASES.map(([i]) => i.replace(/[a-d]$/, '')));
const okBy = (ids) => ids.filter((n) => rows.filter((r) => r.id.replace(/[a-d]$/, '') === n).every((r) => r.a.ok)).length;
if (!only) {
  console.log(`\nCase groups fully answered: ${okBy([...groups])} of ${groups.size}`);
  console.log(`All questions fully answered: ${okBy([...groups, ...EXTRA.map(([i]) => i)])} of ${groups.size + EXTRA.length}`);
  console.log(`Rows answered: ${rows.filter((r) => r.a.ok).length} of ${rows.length}`);
}
