// The hour written inside the question. A request may carry only the whole question, with the time in words,
// and no interval_start. The hour and its time zone must be read, or the price is for the wrong hour.
// Part 1 checks the reading with no network. Part 2 asks the live service with the question alone and checks the
// answer against the same zone asked with interval_start, and against the raw SMARD rows.
// Run: node test/grid-question.mjs
import { readWhen } from '../src/engines/grid/when.mjs';
import { byZone } from '../src/engines/grid/registry.mjs';
import { gridPrice } from '../src/engines/grid/service.mjs';
import { smard } from '../src/engines/grid/sources/smard.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};
const NOW = Date.parse('2026-12-27T12:00:00Z');
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString().replace('.000Z', 'Z'));

// 1. Reading, no network. [zone, question, the UTC start it must give]
const READ = [
  ['DE-LU', 'What was the day-ahead price for DE-LU on 2026-12-20 at 12:00 UTC?', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'Day ahead price in Germany on 2026-12-20 12:00 UTC', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'Germany power price on December 20, 2026 at noon UTC', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'DE-LU price on 20 December 2026 at 14:00 CET', '2026-12-20T13:00:00Z'],
  ['DE-LU', 'DE-LU day ahead price for 2026-12-20, hour ending 15', '2026-12-20T13:00:00Z'],
  ['DE-LU', 'DE-LU day ahead price for 2026-12-20, HE15 CET', '2026-12-20T13:00:00Z'],
  ['DE-LU', 'Price in Germany on 2026-12-20 at 3 pm local time', '2026-12-20T14:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-12-20 between 12:00 and 13:00 UTC', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-12-20 for 12:00-13:00 UTC', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-12-20 from 9 am to 10 am CET', '2026-12-20T08:00:00Z'],
  ['DE-LU', 'DE-LU price at 2026-12-20T13:00:00+01:00', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'DE-LU price at 2026-12-20T12:00:00Z', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-06-14 at 13:00 CEST', '2026-06-14T11:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-06-14 at 13:00 CET', '2026-06-14T11:00:00Z'], // CET read as the clock in Central Europe
  ['DE-LU', 'DE-LU price on 2026-12-20 at 12:00 GMT', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-12-20 at 12:00 UTC+1', '2026-12-20T11:00:00Z'],
  ['DE-LU', 'DE-LU price on Dec 20 at 9:30 am UTC', '2026-12-20T09:30:00Z'],
  ['DE-LU', 'DE-LU price on 20/12/2026 at 18:00 UTC', '2026-12-20T18:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-12-20 at 12 am UTC', '2026-12-20T00:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-12-20 at 12 pm UTC', '2026-12-20T12:00:00Z'],
  ['DE-LU', 'DE-LU price on 2026-12-20 hour ending 24', '2026-12-20T22:00:00Z'],
  ['AT', 'Austria price on 2026-12-18 at 18:00 CET', '2026-12-18T17:00:00Z'],
  ['FI', 'Finland price on 2026-12-20 at 14:00 EET', '2026-12-20T12:00:00Z'],
  ['GB', 'GB price on 2026-07-01 at 17:00 UK time', '2026-07-01T16:00:00Z'],
  ['HB_HOUSTON', 'ERCOT Houston hub price on 2026-12-20 hour ending 15', '2026-12-20T20:00:00Z'],
  ['HB_HOUSTON', 'ERCOT Houston hub price on 2026-07-20 hour ending 15 Central time', '2026-07-20T19:00:00Z'],
  ['HB_NORTH', 'ERCOT north hub on 2026-12-20 at 2 pm CT', '2026-12-20T20:00:00Z'],
  ['N.Y.C.', 'NYISO zone J price on December 20, 2026 at 3 pm ET', '2026-12-20T20:00:00Z'],
  ['N.Y.C.', 'NYISO zone J price on 12/20/2026 at 15:00 EST', '2026-12-20T20:00:00Z'],
  ['MINN.HUB', 'MINN.HUB day ahead price 2026-12-16 hour ending 10 EST', '2026-12-16T14:00:00Z'],
  ['NP15', 'NP15 price on 2026-12-20 at 8:00 PST', '2026-12-20T16:00:00Z'],
  ['NSW1', 'NSW1 price on 2026-12-20 at 10:00 AEST', '2026-12-20T00:00:00Z'],
];
for (const [zone, q, want] of READ) {
  const w = readWhen(q, byZone(zone), NOW);
  check(`reads "${q}"`, w && iso(w.ms) === want, `${w ? iso(w.ms) : 'nothing'} want ${want}`);
}
// No hour: the date alone, as before.
{
  const w = readWhen('DE-LU price on 2026-12-20', byZone('DE-LU'), NOW);
  check('a date alone is 00:00 UTC of that date', w && w.dateOnly && iso(w.ms) === '2026-12-20T00:00:00Z');
  check('no date or time means latest', readWhen('What is the DE-LU price?', byZone('DE-LU'), NOW) === null);
  check('zone codes are not times', readWhen('NP15 price', byZone('NP15'), NOW) === null && readWhen('NSW1 and SE3', byZone('NSW1'), NOW) === null);
  const t = readWhen('DE-LU price at 14:00', byZone('DE-LU'), NOW);
  check('a time with no zone is UTC and says so', t && iso(t.ms) === '2026-12-27T14:00:00Z' && t.notes.some((n) => /without a time zone/.test(n)));
  const he = readWhen('DE-LU price for 2026-12-20, hour ending 15', byZone('DE-LU'), NOW);
  check('hour ending says which hour it is', he && he.notes.some((n) => /Hour ending 15 is the hour from 14:00 to 15:00/.test(n)), he?.notes.join(' '));
  check('a bad date is refused', readWhen('DE-LU price on 2026-13-40 at 12:00 UTC', byZone('DE-LU'), NOW)?.error === true);
}

// 2. Live. The question alone must price the same hour as interval_start, and match the raw SMARD rows.
const LIVE = [
  ['DE-LU', { question: 'What was the day-ahead price for DE-LU on 2026-12-20 at 12:00 UTC?' }, '2026-12-20T12:00:00Z'],
  ['DE-LU', { question: 'Germany power price on December 20, 2026 at noon UTC' }, '2026-12-20T12:00:00Z'],
  ['DE-LU', { question: 'DE-LU price on 20 December 2026 at 14:00 CET' }, '2026-12-20T13:00:00Z'],
  ['DE-LU', { question: 'DE-LU day ahead price for 2026-12-20, hour ending 15' }, '2026-12-20T13:00:00Z'],
  ['DE-LU', { question: 'Price in Germany on 2026-12-20 at 3 pm local time' }, '2026-12-20T14:00:00Z'],
  ['DE-LU', { question: 'DE-LU price on 2026-12-20 between 12:00 and 13:00 UTC' }, '2026-12-20T12:00:00Z'],
  ['DE-LU', { node_or_zone: 'DE-LU', question: 'What was the day-ahead price for DE-LU on 2026-12-20 at 17:00 UTC?' }, '2026-12-20T17:00:00Z'],
  ['AT', { question: 'Austria price on 2026-12-18 at 18:00 CET' }, '2026-12-18T17:00:00Z'],
  ['AT', { node_or_zone: 'Austria', question: 'Austria day ahead price, 18 December 2026, hour ending 19 CET' }, '2026-12-18T17:00:00Z'],
];
const HOUR = 3600000, QUARTER = 900000;
for (const [zone, req, want] of LIVE) {
  const label = req.question;
  const r = await gridPrice(req);
  const s = await gridPrice({ node_or_zone: zone, interval_start: want });
  if (r.status !== 200 || s.status !== 200) { check(`${label} answers`, false, `${r.status} ${r.body.error || ''} / ${s.status}`); continue; }
  check(`${label} prices ${want}`, r.body.interval_start === want && Date.parse(r.body.interval_end) === Date.parse(want) + HOUR, `${r.body.interval_start} to ${r.body.interval_end}`);
  check(`${label} equals interval_start`, r.body.native_price === s.body.native_price && r.body.lmp_usd_per_mwh === s.body.lmp_usd_per_mwh, `${r.body.native_price} vs ${s.body.native_price}`);
  const t0 = Date.parse(want), raw = [];
  for (let k = 0; k < 4; k++) raw.push((await smard({ zone, startMs: t0 + k * QUARTER, latest: false, nowMs: Date.now() })).value);
  const mean = raw.reduce((a, b) => a + b, 0) / 4;
  check(`${label} equals the SMARD rows`, Math.abs(r.body.native_price - mean) <= 0.0051, `${r.body.native_price} vs ${mean.toFixed(4)} from ${raw.join(', ')}`);
}
// A date alone: the answer says which hour it priced.
{
  const r = await gridPrice({ question: 'What was the DE-LU day ahead price on 2026-12-20?' });
  check('a date alone says which hour was priced', r.status === 200 && r.body.interval_start === '2026-12-20T00:00:00Z' && /No hour was named, so the hour from 00:00 to 01:00 UTC was priced\./.test(r.body.answer), r.body.answer);
  check('answer has no dash between words', r.status === 200 && !/\s[-\u2013\u2014]\s/.test(r.body.answer));
}

console.log(`\n${pass} of ${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
