// Australian history. The NEMweb dispatch files reach back about a year. Older dates are read from AEMO's own
// monthly "aggregated price and demand" files, which go back to 7 December 1998. This test proves three things, live:
//   1. On days both sources hold, the monthly file gives the same price as NEMweb, to the cent.
//   2. For old dates the engine returns exactly the row the monthly file holds, read here by a separate parser.
//   3. Dates nobody holds are refused in one plain sentence, and recent dates still come from NEMweb.
// Uses its own empty cache folder and spaces calls to any one host.
// Run: node test/grid-aemo-history.mjs
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.BACKCAST_CACHE = mkdtempSync(join(tmpdir(), 'grid-aemo-history-'));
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
const { aemo } = await import('../src/engines/grid/sources/aemo.mjs');
const { aemoMonthly, FIVE_MINUTE_FROM } = await import('../src/engines/grid/sources/aemo-monthly.mjs');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};
const UA = 'backcast/0.1 (public data client)';
const ask = (zone, t) => gridPrice({ node_or_zone: zone, interval_start: t });
const cents = (v) => Math.round(v * 100);
const plain = (s) => /^[A-Z][^.]*\.$/.test(s) && !/error|exception|undefined|null/i.test(s);
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const REGIONS = ['NSW1', 'VIC1', 'QLD1', 'SA1', 'TAS1'];
const MONTHLY = 'AEMO aggregated price and demand data';
const DAY = 86400000, AEST = 10 * 3600000;
const now = Date.now();
const pad = (n) => String(n).padStart(2, '0');

// The test's own reading of a monthly file: every row keyed by region and the end of the interval, to the minute.
const files = new Map();
async function monthRows(zone, startMs) {
  const loc = new Date(startMs + AEST);
  const url = `https://aemo.com.au/aemo/data/nem/priceanddemand/PRICE_AND_DEMAND_${loc.getUTCFullYear()}${pad(loc.getUTCMonth() + 1)}_${zone}.csv`;
  if (!files.has(url)) {
    const res = await fetch(url, { headers: { 'user-agent': UA } });
    const rows = new Map();
    if (res.ok) {
      for (const line of (await res.text()).split('\n').slice(1)) {
        const m = /^([A-Z0-9]+),"?(\d{4})\/(\d\d)\/(\d\d) (\d\d):(\d\d)(?::\d\d)?"?,[^,]*,(-?[\d.]+),/.exec(line.trim());
        if (m) rows.set(`${m[1]}|${m[2]}-${m[3]}-${m[4]}T${m[5]}:${m[6]}`, Number(m[7]));
      }
    }
    files.set(url, rows);
  }
  return files.get(url);
}
// The price the file holds for the interval that starts at startMs (UTC), found by the END of the interval in AEST.
async function fileRow(zone, startMs, stepMs) {
  const start = Math.floor(startMs / stepMs) * stepMs;
  const end = new Date(start + stepMs + AEST);
  const key = `${zone}|${end.getUTCFullYear()}-${pad(end.getUTCMonth() + 1)}-${pad(end.getUTCDate())}T${pad(end.getUTCHours())}:${pad(end.getUTCMinutes())}`;
  return { start, value: (await monthRows(zone, start)).get(key) };
}

// 1. The monthly file equals NEMweb where both hold the day.
console.log('1. Monthly file against NEMweb on days both hold');
{
  const days = [3, 20, 75, 160, 260];
  const minutes = [5, 245, 610, 1015, 1435];
  let same = 0, n = 0, worst = 0;
  for (let d = 0; d < days.length; d++) {
    for (let z = 0; z < REGIONS.length; z++) {
      const zone = REGIONS[z];
      const startMs = Math.floor((now - days[d] * DAY) / DAY) * DAY + minutes[(d + z) % minutes.length] * 60000;
      let a = null, b = null, err = '';
      try { a = await aemo({ zone, startMs, nowMs: now }); } catch (e) { err += `nemweb: ${e.message} `; }
      try { b = await aemoMonthly({ zone, startMs, nowMs: now }); } catch (e) { err += `monthly: ${e.message}`; }
      n++;
      const ok = !!a && !!b && cents(a.value) === cents(b.value) && a.startMs === b.startMs && a.endMs === b.endMs;
      if (ok) same++;
      if (a && b) worst = Math.max(worst, Math.abs(a.value - b.value));
      check(`${zone} ${iso(startMs)} same price and same interval in both`, ok, a && b ? `nemweb ${a.value} | monthly ${b.value}` : err);
    }
  }
  check('every compared interval agrees to the cent', same === n, `${same} of ${n}, largest gap ${worst.toFixed(4)} AUD`);
}

// 2. Old dates: the engine's answer is the file's row.
console.log('\n2. Old dates against the file itself');
const OLD = [
  ['NSW1', '2025-03-10T02:00:00Z'], ['VIC1', '2024-01-17T06:40:00Z'], ['QLD1', '2023-08-14T07:35:00Z'], ['SA1', '2022-06-10T07:35:00Z'], ['TAS1', '2021-11-02T21:05:00Z'],
  ['NSW1', '2021-06-15T08:00:00Z'], ['VIC1', '2019-06-10T02:00:00Z'], ['QLD1', '2016-02-03T05:00:00Z'], ['SA1', '2013-10-28T22:30:00Z'], ['TAS1', '2010-01-15T03:00:00Z'],
  ['NSW1', '2008-07-21T22:30:00Z'], ['VIC1', '2005-07-01T00:00:00Z'], ['QLD1', '2002-03-09T11:30:00Z'], ['SA1', '1999-02-01T01:00:00Z'],
];
for (const [zone, t] of OLD) {
  const ms = Date.parse(t), step = ms >= FIVE_MINUTE_FROM ? 300000 : 1800000;
  const want = await fileRow(zone, ms, step);
  const r = await ask(zone, t), b = r.body;
  const ok = r.status === 200 && typeof want.value === 'number' && b.native_price === want.value && Date.parse(b.interval_start) === want.start
    && Date.parse(b.interval_end) - Date.parse(b.interval_start) === step && b.native_unit === 'AUD/MWh' && b.native_currency === 'AUD'
    && b.source_name === MONTHLY && b.market === (step === 300000 ? 'regional dispatch price (5 minute)' : 'regional trading price (30 minute)')
    && b.answer.includes(MONTHLY) && Math.abs(b.lmp_usd_per_mwh - b.native_price * b.usd_rate) < 1e-4 && b.usd_rate_date <= t.slice(0, 10);
  check(`${zone} ${t} is the row in the file (${step / 60000} minute)`, ok, r.status === 200 ? `${b.native_price} AUD | file ${want.value} | ${b.lmp_usd_per_mwh} USD at ${b.usd_rate} (${b.usd_rate_date})` : `${r.status} ${b.error} | ${r.internal}`);
}

// 3. Edges of the record.
console.log('\n3. Edges');
{
  // The last half hour before 5 minute settlement and the first 5 minute interval after it.
  const a = await ask('NSW1', '2021-09-30T13:30:00Z'), b = await ask('NSW1', '2021-09-30T14:00:00Z');
  const wa = await fileRow('NSW1', Date.parse('2021-09-30T13:30:00Z'), 1800000), wb = await fileRow('NSW1', Date.parse('2021-09-30T14:00:00Z'), 300000);
  check('the last half hour before 1 October 2021 is 30 minutes long', a.status === 200 && a.body.native_price === wa.value && a.body.interval_end === '2021-09-30T14:00:00Z', `${a.body.native_price} | file ${wa.value} | ends ${a.body.interval_end}`);
  check('the first interval of 1 October 2021 is 5 minutes long', b.status === 200 && b.body.native_price === wb.value && b.body.interval_end === '2021-09-30T14:05:00Z', `${b.body.native_price} | file ${wb.value} | ends ${b.body.interval_end}`);
}
{
  // A time inside a half hour gives the half hour that holds it.
  const r = await ask('QLD1', '2010-01-15T03:10:00Z'), w = await fileRow('QLD1', Date.parse('2010-01-15T03:00:00Z'), 1800000);
  check('a time inside a half hour gives that half hour', r.status === 200 && r.body.interval_start === '2010-01-15T03:00:00Z' && r.body.interval_end === '2010-01-15T03:30:00Z' && r.body.native_price === w.value, `${r.body.interval_start} to ${r.body.interval_end} | ${r.body.native_price} | file ${w.value}`);
}
for (const [zone, t, step] of [['NSW1', '2023-06-30T13:55:00Z', 300000], ['VIC1', '2019-12-31T13:30:00Z', 1800000], ['SA1', '2024-02-29T13:55:00Z', 300000]]) {
  // The last interval of a month (AEST) ends at midnight on the first of the next month, and is in the old month's file.
  const r = await ask(zone, t), w = await fileRow(zone, Date.parse(t), step);
  check(`${zone} ${t}, the last interval of its month, is read from that month's file`, r.status === 200 && typeof w.value === 'number' && r.body.native_price === w.value && r.body.source_name === MONTHLY, r.status === 200 ? `${r.body.native_price} | file ${w.value}` : `${r.status} ${r.body.error} | ${r.internal}`);
}
{
  // The first rows of the record, and Tasmania's first day in the market.
  for (const [zone, t] of [['NSW1', '1998-12-06T15:30:00Z'], ['VIC1', '1998-12-13T02:00:00Z'], ['QLD1', '1998-12-26T02:00:00Z'], ['TAS1', '2005-05-16T03:30:00Z']]) {
    const r = await ask(zone, t), b = r.body, w = await fileRow(zone, Date.parse(t), 1800000);
    const fed = t < '1999-01-04';
    const ok = r.status === 200 && typeof w.value === 'number' && b.native_price === w.value && b.source_name === MONTHLY
      && (!fed || (/fred\.stlouisfed\.org/.test(b.fx_source_url) && b.limitations.some((l) => /US Federal Reserve daily rate/.test(l)) && b.usd_rate > 0.55 && b.usd_rate < 0.68 && b.usd_rate_date <= t.slice(0, 10)));
    check(`${zone} ${t} answers${fed ? ' with the Federal Reserve rate, since the ECB series starts on 4 January 1999' : ''}`, ok, r.status === 200 ? `${b.native_price} AUD | file ${w.value} | ${b.lmp_usd_per_mwh} USD at ${b.usd_rate} (${b.usd_rate_date})` : `${r.status} ${b.error} | ${r.internal}`);
  }
  const first = await ask('NSW1', '1999-01-04T02:00:00Z');
  check('from 4 January 1999 the ECB rate is used', first.status === 200 && /frankfurter/.test(first.body.fx_source_url) && first.body.limitations.some((l) => /European Central Bank reference rate/.test(l)), `${first.body.usd_rate} (${first.body.usd_rate_date})`);
}

// 4. Refusals and the order of the sources.
console.log('\n4. Refusals and source order');
for (const [zone, t, why] of [['NSW1', '1998-12-06T15:00:00Z', 'before the first row'], ['NSW1', '1998-06-01T02:00:00Z', 'before the market'], ['TAS1', '2005-05-10T02:00:00Z', 'before Tasmania joined'], ['TAS1', '2004-01-10T02:00:00Z', 'before Tasmania joined, no file']]) {
  const r = await ask(zone, t), b = r.body;
  check(`${zone} ${t} (${why}) refuses in one plain sentence`, r.status === 404 && plain(b.error), `${r.status} ${b.error} | ${r.internal}`);
}
{
  let msg = '';
  try { await aemoMonthly({ zone: 'NSW1', latest: true, nowMs: now }); } catch (e) { msg = e.message; }
  check('the monthly file is never read for the latest price', /not read for the latest price/.test(msg), msg);
  const latest = await gridPrice({ node_or_zone: 'NSW1' });
  check('the latest price still comes from NEMweb', latest.status === 200 && latest.body.source_name === 'AEMO NEMweb' && now - Date.parse(latest.body.interval_start) < 3600000, `${latest.body.source_name} | ${latest.body.interval_start}`);
  const t = iso(Math.floor((now - 30 * DAY) / 300000) * 300000);
  const recent = await ask('VIC1', t);
  check('a date a month back still comes from NEMweb', recent.status === 200 && recent.body.source_name === 'AEMO NEMweb', `${t} | ${recent.body.source_name} | ${recent.body.native_price}`);
}

console.log(`\n${pass} of ${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
