// A time on the hour in a market that prices every 15 minutes.
// Germany and Austria: the answer is the hourly price, checked here to the cent against the public hourly feed.
// Other zones: the answer is the quarter hour that starts at that time, with the hourly average given beside it.
// Before 1 October 2025 the price was hourly everywhere, so the answer is the hour.
// Run: node test/grid-hour.mjs
import { gridPrice } from '../src/engines/grid/service.mjs';
import { awattar } from '../src/engines/grid/sources/awattar.mjs';
import { smard } from '../src/engines/grid/sources/smard.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};
const near = (a, b, tol = 0.005) => Math.abs(a - b) <= tol;
const ask = async (zone, t) => (await gridPrice({ node_or_zone: zone, interval_start: t }));
const HOUR = 3600000, QUARTER = 900000;

// 1. Germany and Austria, on the hour, 15 minute era: hourly price, equal to the public hourly feed.
const HOURLY = [
  ['AT', '2026-12-18T17:00:00Z'], ['AT', '2026-11-03T06:00:00Z'], ['AT', '2026-10-21T12:00:00Z'], ['AT', '2026-06-14T11:00:00Z'],
  ['DE-LU', '2026-12-17T09:00:00Z'], ['DE-LU', '2026-12-05T03:00:00Z'], ['DE-LU', '2026-11-11T18:00:00Z'], ['DE-LU', '2026-05-10T11:00:00Z'],
];
for (const [zone, t] of HOURLY) {
  const r = await ask(zone, t), b = r.body, t0 = Date.parse(t);
  if (r.status !== 200) { check(`${zone} ${t} answers`, false, b.error); continue; }
  const q = b.quarter_hour_prices_native || [];
  check(`${zone} ${t} covers the whole hour`, Date.parse(b.interval_start) === t0 && Date.parse(b.interval_end) === t0 + HOUR);
  check(`${zone} ${t} shows its four quarter hours`, q.length === 4, q.join(', '));
  let raw = [];
  for (let k = 0; k < 4; k++) raw.push((await smard({ zone, startMs: t0 + k * QUARTER, latest: false, nowMs: Date.now() })).value);
  check(`${zone} ${t} quarter hours are the raw rows`, raw.every((v, k) => v === q[k]));
  const mean = raw.reduce((s, v) => s + v, 0) / 4;
  check(`${zone} ${t} hourly price is their average to the cent`, near(b.native_price, mean, 0.0051), `${b.native_price} vs ${mean.toFixed(4)}`);
  let feed = null;
  try { feed = (await awattar({ zone, startMs: t0, latest: false, nowMs: Date.now() })).value; } catch { /* reported below */ }
  check(`${zone} ${t} equals the public hourly feed`, feed != null && near(b.native_price, feed, 0.0001), `${b.native_price} vs ${feed}`);
  check(`${zone} ${t} dollar figure is price times rate`, near(b.lmp_usd_per_mwh, b.native_price * b.usd_rate, 0.000001));
  const usd = (Math.round(b.lmp_usd_per_mwh * 100) / 100).toFixed(2);
  check(`${zone} ${t} sentence leads with dollars, then the published price`, b.answer.includes(`was ${usd} USD/MWh (${b.native_price} EUR/MWh)`), b.answer);
}

// 2. Germany and Austria, off the hour: the quarter hour, as published.
for (const [zone, t] of [['AT', '2026-12-18T17:15:00Z'], ['DE-LU', '2026-12-17T09:45:00Z'], ['DE-LU', '2026-11-11T18:30:00Z']]) {
  const r = await ask(zone, t), b = r.body, t0 = Date.parse(t);
  if (r.status !== 200) { check(`${zone} ${t} answers`, false, b.error); continue; }
  const raw = (await smard({ zone, startMs: t0, latest: false, nowMs: Date.now() })).value;
  check(`${zone} ${t} is the quarter hour as published`, b.native_price === raw && Date.parse(b.interval_end) === t0 + QUARTER && b.quarter_hour_prices_native === undefined, `${b.native_price} vs ${raw}`);
}

// 3. Before 1 October 2025: hourly price, the hour as the interval, equal to the public hourly feed.
for (const [zone, t] of [['DE-LU', '2024-03-12T14:00:00Z'], ['AT', '2025-06-03T19:00:00Z'], ['DE-LU', '2025-09-30T21:00:00Z']]) {
  const r = await ask(zone, t), b = r.body, t0 = Date.parse(t);
  if (r.status !== 200) { check(`${zone} ${t} answers`, false, b.error); continue; }
  let feed = null;
  try { feed = (await awattar({ zone, startMs: t0, latest: false, nowMs: Date.now() })).value; } catch { /* reported below */ }
  check(`${zone} ${t} is the hourly price of that time`, Date.parse(b.interval_end) === t0 + HOUR && feed != null && near(b.native_price, feed, 0.0001), `${b.native_price} vs ${feed}`);
}
{
  // The first hour priced in quarter hours.
  const r = await ask('AT', '2025-09-30T22:00:00Z'), q = r.body.quarter_hour_prices_native || [];
  check('AT first 15 minute hour has four different quarter hours', q.length === 4 && new Set(q).size > 1, q.join(', '));
}

// 4. Other zones, on the hour: the quarter hour that starts then, with the hourly average beside it.
for (const [zone, t] of [['DK1', '2026-12-10T17:00:00Z'], ['FR', '2026-11-19T08:00:00Z'], ['NL', '2026-12-15T18:00:00Z'], ['CZ', '2026-10-07T05:00:00Z']]) {
  const r = await ask(zone, t), b = r.body, t0 = Date.parse(t);
  if (r.status !== 200) { check(`${zone} ${t} answers`, false, b.error); continue; }
  const raw = (await smard({ zone, startMs: t0, latest: false, nowMs: Date.now() })).value;
  const q = b.quarter_hour_prices_native || [];
  check(`${zone} ${t} is the first quarter hour`, b.native_price === raw && Date.parse(b.interval_end) === t0 + QUARTER, `${b.native_price} vs ${raw}`);
  check(`${zone} ${t} gives the hourly average beside it`, q.length === 4 && near(b.hour_average_native, q.reduce((s, v) => s + v, 0) / 4, 0.0051) && b.limitations.some((x) => x.includes(String(b.hour_average_native))), `${b.hour_average_native}`);
}

// 5. A price already in dollars keeps its plain sentence.
{
  const r = await ask('DLAP_SDGE-APND', '2026-11-05T19:00:00Z'), b = r.body;
  check('DLAP_SDGE-APND answers in dollars with no conversion', r.status === 200 && b.usd_rate === 1 && /USD\/MWh, from CAISO OASIS\.$/.test(b.answer), r.status === 200 ? b.answer : b.error);
}

console.log(`\n${pass} of ${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
