// Switzerland, North Italy, Slovenia and Hungary, read from the SMARD day ahead files (ids 259, 255, 260, 262).
// What this proves, live:
//   1. The engine's answer is exactly the row in the SMARD file, read here by separate code.
//   2. Hungary: the SMARD file equals the Hungarian price the Slovak market operator (OKTE) published for the
//      years the two markets were coupled, on days when Hungary and Slovakia had different prices.
//   3. Switzerland, North Italy, Slovenia: compared with Energy-Charts when it answers. It often answers 503. When
//      it does, the comparison is printed as NOT PROVEN TODAY and is not counted as a pass.
//   4. How the zones are asked for, the move to 15 minute prices, and refusals for dates no file holds.
// Run: node test/grid-central.mjs
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.BACKCAST_CACHE = mkdtempSync(join(tmpdir(), 'grid-central-'));
const realFetch = globalThis.fetch;
const lastHost = {};
globalThis.fetch = async (url, opts) => {
  const host = new URL(String(url)).host;
  const wait = (lastHost[host] || 0) + 350 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHost[host] = Date.now();
  return realFetch(url, opts);
};
const { gridPrice } = await import('../src/engines/grid/service.mjs');
const { SMARD_IDS, QUARTER_FROM } = await import('../src/engines/grid/sources/smard.mjs');

let pass = 0, fail = 0, unproven = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};
const notProven = (name, why) => { unproven++; console.log(`NOT PROVEN TODAY | ${name} | ${why}`); };
const UA = { 'user-agent': 'backcast/0.1 (public data client)' };
const getJson = async (url) => { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(40000) }); if (!r.ok) throw new Error('http ' + r.status); return r.json(); };
const ask = (zone, t) => gridPrice(t ? { node_or_zone: zone, interval_start: t } : { node_or_zone: zone });
const plain = (s) => /^[A-Z][^.]*\.$/.test(s) && !/error|exception|undefined|null/i.test(s);
const ZONES = ['CH', 'IT-North', 'SI', 'HU'];
const NAMES = { CH: 'Switzerland', 'IT-North': 'North Italy', SI: 'Slovenia', HU: 'Hungary' };
const SMARD = 'SMARD (German Federal Network Agency)';
const BASE = 'https://www.smard.de/app/chart_data';

// The test's own reading of a SMARD file: the row that starts at t in the hourly or the 15 minute series.
const chunks = new Map();
async function smardRow(zone, t, res) {
  const id = SMARD_IDS[zone];
  const ik = `${id}|${res}`;
  if (!chunks.has(ik)) chunks.set(ik, (await getJson(`${BASE}/${id}/DE/index_${res}.json`)).timestamps);
  const chunk = chunks.get(ik).filter((x) => x <= t).at(-1);
  if (chunk == null) return null;
  const ck = `${ik}|${chunk}`;
  if (!chunks.has(ck)) chunks.set(ck, new Map((await getJson(`${BASE}/${id}/DE/${id}_DE_${res}_${chunk}.json`)).series));
  const v = chunks.get(ck).get(t);
  return v == null ? null : v;
}

// 1. The engine's answer is the row in the file.
console.log('1. Engine against the SMARD file');
const TIMES = ['2026-12-10T12:00:00Z', '2026-11-12T21:45:00Z', '2026-10-05T04:45:00Z', '2025-10-01T00:30:00Z', '2025-06-10T12:00:00Z', '2023-01-17T18:00:00Z', '2019-06-10T12:00:00Z', '2016-02-03T05:00:00Z'];
for (const zone of ZONES) {
  for (const t of TIMES) {
    const ms = Date.parse(t), quarter = ms >= QUARTER_FROM, step = quarter ? 900000 : 3600000;
    const start = Math.floor(ms / step) * step;
    const want = await smardRow(zone, start, quarter ? 'quarterhour' : 'hour');
    const r = await ask(zone, t), b = r.body;
    const ok = r.status === 200 && typeof want === 'number' && b.native_price === want && Date.parse(b.interval_start) === start
      && Date.parse(b.interval_end) - start === step && b.native_unit === 'EUR/MWh' && b.source_name === SMARD && b.node_or_zone === zone
      && b.answer.startsWith(`${NAMES[zone]} (${zone}) day ahead price`) && Math.abs(b.lmp_usd_per_mwh - b.native_price * b.usd_rate) < 1e-4;
    check(`${zone} ${t} is the row in the file (${step / 60000} minute)`, ok, r.status === 200 ? `${b.native_price} EUR | file ${want} | ${b.lmp_usd_per_mwh} USD` : `${r.status} ${b.error} | ${r.internal}`);
  }
}

// 2. Hungary against the Slovak operator's record of the coupled Hungarian price.
console.log('\n2. Hungary against OKTE, the Slovak market operator');
{
  let hours = 0, same = 0, differsFromSk = 0;
  for (const day of ['2019-06-10', '2018-01-17', '2020-08-05']) {
    const rows = await getJson(`https://isot.okte.sk/api/v1/dam/results?deliveryDayFrom=${day}&deliveryDayTo=${day}`);
    let dSame = 0, dHours = 0, dDiff = 0;
    for (const row of rows) {
      if (typeof row.priceHu !== 'number') continue;
      const v = await smardRow('HU', Date.parse(row.deliveryStart), 'hour');
      dHours++;
      if (v === row.priceHu) dSame++;
      if (row.priceHu !== row.price) dDiff++;
    }
    hours += dHours; same += dSame; differsFromSk += dDiff;
    check(`HU ${day}: every hour equals the Hungarian price OKTE published`, dHours >= 23 && dSame === dHours, `${dSame} of ${dHours} hours equal, Hungary differed from Slovakia in ${dDiff}`);
  }
  check('the days compared include hours where Hungary and Slovakia had different prices', differsFromSk >= 12, `${differsFromSk} of ${hours} hours`);
}

// 3. Switzerland, North Italy and Slovenia against Energy-Charts, when it answers.
console.log('\n3. Switzerland, North Italy and Slovenia against Energy-Charts');
for (const zone of ['CH', 'IT-North', 'SI']) {
  for (const day of ['2026-12-10', '2024-06-10']) {
    let j;
    try { j = await getJson(`https://api.energy-charts.info/price?bzn=${zone}&start=${day}&end=${day}`); }
    catch (e) { notProven(`${zone} ${day} against Energy-Charts`, `Energy-Charts did not answer (${e.message})`); continue; }
    const ts = (j.unix_seconds || []).map((s) => s * 1000);
    const step = ts.length > 30 ? 900000 : 3600000;
    let n = 0, same = 0;
    for (let i = 0; i < ts.length; i++) {
      if (j.price[i] == null) continue;
      const v = await smardRow(zone, ts[i], step === 900000 ? 'quarterhour' : 'hour');
      n++;
      if (v != null && Math.abs(v - j.price[i]) < 0.006) same++;
    }
    check(`${zone} ${day}: every interval equals Energy-Charts`, n >= 23 && same === n, `${same} of ${n} intervals equal`);
  }
}

// 4. How the zones are asked for.
console.log('\n4. Names, the latest price and the move to 15 minute prices');
for (const [text, zone] of [['Switzerland (CH)', 'CH'], ['Swiss day ahead price', 'CH'], ['Hungary', 'HU'], ['HUPX', 'HU'], ['Slovenia', 'SI'], ['North Italy', 'IT-North'], ['IT-NORTH', 'IT-North'], ['northern Italy', 'IT-North']]) {
  const r = await ask(text, '2026-12-10T12:00:00Z');
  check(`"${text}" is read as ${zone}`, r.status === 200 && r.body.node_or_zone === zone, `${r.status} ${r.body.node_or_zone || r.body.error}`);
}
{
  const r = await ask('Italy', '2026-12-10T12:00:00Z'), b = r.body;
  check('"Italy" gives the North zone and says so', r.status === 200 && b.node_or_zone === 'IT-North' && b.limitations.some((l) => /several price zones/.test(l) && /North zone/.test(l)), (b.limitations || []).join(' / ').slice(0, 160));
}
for (const zone of ZONES) {
  const r = await ask(zone), b = r.body;
  const age = Date.now() - Date.parse(b.interval_start || 0);
  check(`${zone} latest is an interval that has started, no older than a day`, r.status === 200 && age >= 0 && age < 86400000 && b.source_name === SMARD, `${b.interval_start} | ${b.native_price}`);
}
for (const zone of ZONES) {
  // The last hourly price and the first 15 minute price, on the delivery day of 1 October 2025 (Central European time).
  const a = await ask(zone, '2025-09-30T21:30:00Z'), b = await ask(zone, '2025-09-30T22:30:00Z');
  const la = Date.parse(a.body.interval_end) - Date.parse(a.body.interval_start), lb = Date.parse(b.body.interval_end) - Date.parse(b.body.interval_start);
  check(`${zone}: hourly until 1 October 2025, every 15 minutes from then`, a.status === 200 && b.status === 200 && la === 3600000 && lb === 900000 && b.body.interval_start === '2025-09-30T22:30:00Z', `${la / 60000} minutes then ${lb / 60000} minutes`);
}

// 5. Dates no file holds.
console.log('\n5. Dates no file holds');
for (const zone of ZONES) {
  const r = await ask(zone, '2012-06-10T12:00:00Z'), b = r.body;
  check(`${zone} 2012 refuses in one plain sentence`, r.status === 404 && plain(b.error), `${r.status} ${b.error}`);
}

console.log(`\n${pass} of ${pass + fail} checks passed${unproven ? `, ${unproven} comparisons not proven today because the second source did not answer` : ''}`);
process.exit(fail ? 1 : 0);
