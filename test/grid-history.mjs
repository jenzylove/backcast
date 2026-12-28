// History for the zones the Nord Pool portal only shows for about 62 days: FI, EE, LV, LT (Elering),
// SE1 to SE4 (SMARD for SE4, Energi Data Service, and a relay of the ENTSO-E record), NO1, NO3, NO4, NO5
// (a relay of the ENTSO-E record, hourly era only). Live. Uses its own empty cache folder, and spaces
// calls to any one host (portal 1.1 seconds, others 0.35 seconds).
// Run: node test/grid-history.mjs
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.BACKCAST_CACHE = mkdtempSync(join(tmpdir(), 'grid-history-'));
const realFetch = globalThis.fetch;
const lastHost = {};
globalThis.fetch = async (url, opts) => {
  const host = new URL(String(url)).host;
  const gap = host.startsWith('dataportal-api') ? 1100 : 350;
  const wait = (lastHost[host] || 0) + gap - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHost[host] = Date.now();
  return realFetch(url, opts);
};
const { gridPrice } = await import('../src/engines/grid/service.mjs');
const { nordpool } = await import('../src/engines/grid/sources/nordpool.mjs');
const { elering } = await import('../src/engines/grid/sources/elering.mjs');
const { relaySe, relayNo } = await import('../src/engines/grid/sources/relay.mjs');
const { smard } = await import('../src/engines/grid/sources/smard.mjs');
const { localToUtc } = await import('../src/lib/time.mjs');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};
const UA = 'backcast/0.1 (public data client)';
const raw = async (url) => (await fetch(url, { headers: { 'user-agent': UA } })).json();
const ask = (zone, t) => gridPrice({ node_or_zone: zone, interval_start: t });
const cents = (v) => Math.round(v * 100);
const plain = (s) => /^[A-Z][^.]*\.$/.test(s) && !/\d/.test(s) && !/error|exception|undefined|null/i.test(s);
const QUARTER_FROM = Date.UTC(2025, 8, 30, 22);
const DAY = 86400000;
const now = Date.now();
const ELERING = ['FI', 'EE', 'LV', 'LT'], SE = ['SE1', 'SE2'], NO = ['NO1', 'NO3', 'NO4', 'NO5'];
const RELAY_NAME = /relay of the ENTSO-E day ahead record/;

// The raw row a source file holds for an instant, read straight from the source, not through the engine.
async function rawRow(zone, t0) {
  if (ELERING.includes(zone)) {
    const step = t0 >= QUARTER_FROM ? 900000 : 3600000;
    const j = await raw(`https://dashboard.elering.ee/api/nps/price?start=${new Date(t0 - 3 * 3600000).toISOString()}&end=${new Date(t0 + 3 * 3600000).toISOString()}`);
    const r = j.data[zone.toLowerCase()].find((x) => x.timestamp * 1000 === Math.floor(t0 / step) * step);
    return r && { s: r.timestamp * 1000, e: r.timestamp * 1000 + step, v: r.price };
  }
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Stockholm' }).format(new Date(t0));
  const host = zone.startsWith('SE') ? 'https://www.elprisetjustnu.se' : 'https://www.hvakosterstrommen.no';
  const j = await raw(`${host}/api/v1/prices/${d.slice(0, 4)}/${d.slice(5)}_${zone}.json`);
  const r = j.find((x) => Date.parse(x.time_start) <= t0 && t0 < Date.parse(x.time_end));
  return r && { s: Date.parse(r.time_start), e: Date.parse(r.time_end), v: Math.round(r.EUR_per_kWh * 100000) / 100 };
}

// 1. Each of the eleven zones at three old dates, one hour each.
const DATES = ['2026-09-10T08:00:00Z', '2025-06-10T14:00:00Z', '2024-03-12T19:00:00Z'];
console.log('\n1. Eleven zones at three old dates');
for (const zone of [...ELERING, ...SE, ...NO]) {
  for (const t of DATES) {
    const t0 = Date.parse(t), r = await ask(zone, t), b = r.body;
    if (NO.includes(zone) && t0 >= QUARTER_FROM) {
      // No keyless source holds the published 15 minute prices for these zones beyond the portal window. A time
      // on the hour gets the relay's hourly average, named as one, equal to the relay's own row for that hour.
      const row = r.status === 200 ? await rawRow(zone, t0) : null;
      check(`${zone} ${t} is the relay's hourly average and says so`, r.status === 200 && /\(hourly average\)$/.test(b.source_name) && b.limitations.some((x) => x.includes('average price of the whole hour')) && row && cents(b.native_price) === cents(row.v) && Date.parse(b.interval_end) - Date.parse(b.interval_start) === 3600000, `${r.status} ${b.source_name || b.error} | ${b.native_price} vs ${row && row.v}`);
      continue;
    }
    if (r.status !== 200) { check(`${zone} ${t} answers`, false, `${r.status} ${b.error} | ${r.internal}`); continue; }
    const row = await rawRow(zone, t0);
    const grain = t0 >= QUARTER_FROM ? 900000 : 3600000;
    const src = ELERING.includes(zone) ? /^Elering/.test(b.source_name) : RELAY_NAME.test(b.source_name);
    const ok = src && row && b.native_price === row.v && Date.parse(b.interval_start) === row.s && Date.parse(b.interval_end) === row.s + grain;
    check(`${zone} ${t} equals the raw source row`, ok, `${b.native_price} EUR/MWh ${b.interval_start} to ${b.interval_end} from ${b.source_name} | raw ${row && row.v}`);
  }
}

// 2. Sameness: every interval of each new source against the engine's Nord Pool answer, on days the portal still shows.
console.log('\n2. Every interval against the Nord Pool portal');
const cetDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo' }).format(new Date(ms));
const dayStart = (d) => localToUtc('Europe/Oslo', +d.slice(0, 4), +d.slice(5, 7), +d.slice(8, 10));
const days = [cetDate(now - 6 * DAY), cetDate(now - 30 * DAY), '2026-10-25'];
for (const d of days) {
  const a = dayStart(d), nx = new Date(Date.parse(d + 'T12:00:00Z') + DAY).toISOString().slice(0, 10), bnd = dayStart(nx);
  let probe;
  try { probe = await nordpool({ zone: 'FI', startMs: a, latest: false, nowMs: now }); } catch (e) { probe = e; }
  if (!probe.value && probe.value !== 0) { console.log(`     | ${d} not run: the portal no longer shows that day (${probe.message})`); continue; }
  const pairs = [...ELERING.map((z) => [z, elering]), ...SE.map((z) => [z, relaySe]), ['SE3', relaySe], ['SE4', relaySe], ['SE4', smard]];
  for (const [zone, fn] of pairs) {
    let n = 0, eq = 0; const diff = [];
    for (let t = a; t < bnd; t += 900000) {
      const np = await nordpool({ zone, startMs: t, latest: false, nowMs: now });
      let v;
      try { v = await fn({ zone, startMs: t, latest: false, nowMs: now }); } catch (e) { diff.push(`${new Date(t).toISOString()} none: ${e.message}`); n++; continue; }
      n++;
      if (v.startMs === np.startMs && v.endMs === np.endMs && cents(v.value) === cents(np.value)) eq++; else diff.push(`${new Date(t).toISOString()} ${v.value} vs ${np.value}`);
    }
    check(`${d} ${zone} ${fn.name} equals Nord Pool at every interval`, n === (bnd - a) / 900000 && eq === n, `${eq} of ${n} equal${diff.length ? ' | ' + diff.slice(0, 2).join('; ') : ''}`);
  }
  for (const zone of NO) {
    // On a 15 minute day the Norwegian relay never answers a quarter hour. On the hour it gives an hourly
    // average, and every hour of the day is within a cent of the average of the four published quarter hours.
    let r; try { r = await relayNo({ zone, startMs: a + 10 * 3600000 + 900000, latest: false, nowMs: now }); } catch (e) { r = e; }
    check(`${d} ${zone} relayNo refuses a quarter hour on a 15 minute day`, r.kind === 'outofreach', r.message);
    let n = 0, near = 0, worst = 0;
    for (let h = a; h < bnd; h += 3600000) {
      const q = [];
      for (let k = 0; k < 4; k++) q.push((await nordpool({ zone, startMs: h + k * 900000, latest: false, nowMs: now })).value);
      const avg = q.reduce((x, y) => x + y, 0) / 4;
      let v; try { v = await relayNo({ zone, startMs: h, latest: false, nowMs: now }); } catch { n++; continue; }
      n++; const gap = Math.abs(v.value - avg); worst = Math.max(worst, gap);
      if (gap <= 0.0101 && v.grainMin === 60 && /\(hourly average\)$/.test(v.source.name)) near++;
    }
    check(`${d} ${zone} relayNo hourly average is within a cent of the four quarter hours, every hour`, n === (bnd - a) / 3600000 && near === n, `${near} of ${n}, largest gap ${worst.toFixed(4)}`);
  }
}

// 3. Old days the portal no longer shows: each relay against SMARD in the zones both carry, by hour, including both clock changes.
console.log('\n3. Relays against SMARD on old days, clock changes included');
for (const d of ['2024-03-12', '2024-10-27', '2025-03-30', '2025-06-10']) {
  const a = dayStart(d), nx = new Date(Date.parse(d + 'T12:00:00Z') + DAY).toISOString().slice(0, 10), bnd = dayStart(nx);
  for (const [zone, fn] of [['NO2', relayNo], ['SE4', relaySe]]) {
    let n = 0, eq = 0; const diff = [];
    for (let t = a; t < bnd; t += 3600000) {
      n++;
      try {
        const s = await smard({ zone, startMs: t, latest: false, nowMs: now }), v = await fn({ zone, startMs: t, latest: false, nowMs: now });
        if (v.startMs === s.startMs && v.endMs === s.endMs && cents(v.value) === cents(s.value)) eq++; else diff.push(`${new Date(t).toISOString()} ${v.value} vs ${s.value}`);
      } catch (e) { diff.push(`${new Date(t).toISOString()} ${e.message}`); }
    }
    check(`${d} ${zone} ${fn.name} equals SMARD every hour`, eq === n && n === (bnd - a) / 3600000, `${eq} of ${n} equal${diff.length ? ' | ' + diff.slice(0, 2).join('; ') : ''}`);
  }
}
{
  // The clock change file that labels NO1 one hour late is refused, not read.
  let r; try { r = await relayNo({ zone: 'NO1', startMs: Date.parse('2024-10-27T05:00:00Z'), latest: false, nowMs: now }); } catch (e) { r = e; }
  check('2024-10-27 NO1 relay file with shifted hours is refused', r.kind === 'nodata' && /gaps or overlaps/.test(r.message), r.message);
}
{
  // First 15 minute day: the Swedish relay against SMARD for SE4, every quarter.
  const a = dayStart('2025-10-01'), bnd = dayStart('2025-10-02');
  let n = 0, eq = 0;
  for (let t = a; t < bnd; t += 900000) {
    n++;
    const s = await smard({ zone: 'SE4', startMs: t, latest: false, nowMs: now }), v = await relaySe({ zone: 'SE4', startMs: t, latest: false, nowMs: now });
    if (v.grainMin === 15 && v.startMs === s.startMs && cents(v.value) === cents(s.value)) eq++;
  }
  check('2025-10-01 SE4 relaySe equals SMARD every quarter hour', n === 96 && eq === n, `${eq} of ${n} equal`);
}

// 4. A 15 minute interval after 1 October 2025.
console.log('\n4. Quarter hours after 1 October 2025');
for (const [zone, t] of [['FI', '2025-10-01T10:15:00Z'], ['LT', '2026-02-14T17:45:00Z'], ['SE1', '2025-10-01T10:15:00Z'], ['SE2', '2026-03-03T06:30:00Z']]) {
  const t0 = Date.parse(t), r = await ask(zone, t), b = r.body;
  if (r.status !== 200) { check(`${zone} ${t} answers`, false, `${b.error} | ${r.internal}`); continue; }
  const row = await rawRow(zone, t0);
  check(`${zone} ${t} is the quarter hour as published`, row && b.native_price === row.v && Date.parse(b.interval_start) === t0 && Date.parse(b.interval_end) === t0 + 900000, `${b.native_price} vs ${row && row.v} | ${b.answer}`);
}
{
  // On the hour in a 15 minute zone: the quarter hour, with the hourly average beside it (rule kept from grid-hour).
  const r = await ask('EE', '2025-11-20T12:00:00Z'), b = r.body;
  const q = b.quarter_hour_prices_native || [];
  check('EE 2025-11-20T12:00:00Z is the first quarter hour with the hourly average beside it', r.status === 200 && Date.parse(b.interval_end) - Date.parse(b.interval_start) === 900000 && q.length === 4 && b.native_price === q[0], `${b.native_price} | ${q.join(', ')} | avg ${b.hour_average_native}`);
}

// 5. Hours no source holds: plain refusal below 500.
console.log('\n5. Hours no source holds');
// (North Norway after the move to 15 minute prices: a quarter hour has no keyless source. A time on the hour is
// answered with the relay's hourly average; test/grid-replay.mjs covers that.)
for (const [zone, t] of [['EE', '2012-06-01T10:00:00Z'], ['NO4', '2025-11-20T12:15:00Z']]) {
  const r = await ask(zone, t), b = r.body;
  check(`${zone} ${t} refuses in one plain sentence`, r.status === 404 && plain(b.error), `${r.status} ${b.error} (${b.reason}) | ${r.internal}`);
}

// 6. Sweden as a whole at an old date: every zone answered (SE4 no longer refused after SE3).
console.log('\n6. Sweden at old dates');
for (const t of ['2025-06-10T14:00:00Z', '2026-09-10T08:00:00Z']) {
  const r = await gridPrice({ node_or_zone: 'Sweden', interval_start: t }), b = r.body;
  const zp = b.zone_prices || {};
  check(`Sweden ${t} gives all four zones`, r.status === 200 && ['SE1', 'SE2', 'SE3', 'SE4'].every((z) => typeof zp[z] === 'number'), r.status === 200 ? JSON.stringify(zp) : `${b.error} | ${r.internal}`);
}

console.log(`\n${pass} of ${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
