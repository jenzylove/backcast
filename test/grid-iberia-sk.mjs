// Spain, Portugal and Slovakia day ahead prices, proven live. Sources: OMIE (ES and PT) and OKTE (SK).
//   ES: every interval of nine days equals the Spanish grid operator's own open data (a different publisher).
//   PT: the file's column order is proven on intervals where Portugal and Spain differ. A second open route for
//       Portugal is tried (the Portuguese grid operator REN); if it cannot be reached the check is "not proven".
//   SK: compared with Energy-Charts if that answers; if it is down the check is "not proven", never passed.
//   All zones: old date, recent date, first and last interval of a day, clock change days, latest, dates before the
//   record, and the 1 October 2025 switch from hourly to 15 minute prices.
// Every expected value is read live here, by this file's own reader. Nothing is typed in by hand.
// Uses its own empty cache folder and spaces calls to any one host.
// Run: node test/grid-iberia-sk.mjs
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.BACKCAST_CACHE = mkdtempSync(join(tmpdir(), 'grid-iberia-sk-'));
const realFetch = globalThis.fetch;
const lastHost = {};
globalThis.fetch = async (url, opts) => {
  const host = new URL(String(url)).host;
  const wait = (lastHost[host] || 0) + 350 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHost[host] = Date.now();
  return realFetch(url, opts);
};
const { omie } = await import('../src/engines/grid/sources/omie.mjs');
const { okte } = await import('../src/engines/grid/sources/okte.mjs');
const { localToUtc } = await import('../src/lib/time.mjs');

let pass = 0, fail = 0, notProven = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};
const unproven = (name, detail = '') => { notProven++; console.log(`NOT PROVEN | ${name}${detail ? ' | ' + detail : ''}`); };
const UA = 'backcast/0.1 (public data client)';
const DAY = 86400000;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const plain = (s) => /^[A-Z][^.]*\.$/.test(s) && !/error|exception|undefined|null|[-\u2013\u2014]/i.test(s);
const same = (a, b) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.005;
const ymd = (s) => s.split('-').map(Number);
const midnight = (tz, s) => { const [y, m, d] = ymd(s); return localToUtc(tz, y, m, d); };
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const get = async (url, as = 'text') => {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30000) });
  const body = await res.text();
  return { status: res.status, body, json: () => JSON.parse(body) };
};
const asks = async (fn, args) => { try { return { r: await fn(args) }; } catch (e) { return { e }; } };

// ---------- this file's own readers ----------
// OMIE: rows in file order. Row i starts i steps after local midnight in Madrid, where the step is the day length
// divided by the row count (so no switch date is typed in).
const omieDays = new Map();
async function omieOwn(s) {
  if (!omieDays.has(s)) {
    const res = await get(`https://www.omie.es/es/file-download?parents=marginalpdbc&filename=marginalpdbc_${s.replaceAll('-', '')}.1`);
    const rows = [];
    if (res.status === 200) for (const l of res.body.split(/\r?\n/)) { const m = /^(\d{4});(\d+);(\d+);(\d+);(-?[\d.]+);(-?[\d.]+);/.exec(l); if (m) rows.push({ pt: Number(m[5]), es: Number(m[6]), line: l }); }
    const a = midnight('Europe/Madrid', s), b = midnight('Europe/Madrid', addDays(s, 1));
    const step = rows.length ? (b - a) / rows.length : 0;
    omieDays.set(s, { rows, a, b, step, status: res.status });
  }
  return omieDays.get(s);
}
const omieAt = async (s, ms) => { const d = await omieOwn(s); const i = Math.floor((ms - d.a) / d.step); return d.rows[i] ? { ...d.rows[i], start: d.a + i * d.step, step: d.step } : null; };
// OKTE: rows keyed by their own UTC start and end.
const okteDays = new Map();
async function okteOwn(s) {
  if (!okteDays.has(s)) {
    const res = await get(`https://isot.okte.sk/api/v1/dam/results?deliveryDayFrom=${s}&deliveryDayTo=${s}`);
    const rows = res.status === 200 ? res.json().filter((x) => typeof x.price === 'number').map((x) => ({ a: Date.parse(x.deliveryStart), b: Date.parse(x.deliveryEnd), price: x.price })) : [];
    okteDays.set(s, rows);
  }
  return okteDays.get(s);
}
const okteAt = async (s, ms) => (await okteOwn(s)).find((x) => x.a <= ms && ms < x.b) || null;
// REE: the Spanish grid operator's open data, spot price series, every point with its own time and offset.
const reeDays = new Map();
async function reeOwn(s) {
  if (!reeDays.has(s)) {
    const res = await get(`https://apidatos.ree.es/es/datos/mercados/precios-mercados-tiempo-real?start_date=${s}T00:00&end_date=${s}T23:59&time_trunc=hour`);
    let pts = [];
    if (res.status === 200) {
      const spot = res.json().included.find((i) => i.attributes.title === 'Precio mercado spot');
      pts = (spot?.attributes.values || []).map((v) => ({ ms: Date.parse(v.datetime), value: v.value }));
    }
    reeDays.set(s, { pts, status: res.status });
  }
  return reeDays.get(s);
}
// Steps every 15 minutes through a local day and returns the distinct intervals the source answers.
async function sweep(fn, zone, tz, s) {
  const a = midnight(tz, s), b = midnight(tz, addDays(s, 1));
  const seen = new Map();
  let fails = 0;
  for (let t = a; t < b; t += 900000) {
    const x = await asks(fn, { zone, startMs: t, nowMs: now });
    if (x.r) seen.set(x.r.startMs, x.r); else fails++;
  }
  return { a, b, list: [...seen.values()].sort((p, q) => p.startMs - q.startMs), fails };
}
const contiguous = (list, a, b) => list.length > 0 && list[0].startMs === a && list.at(-1).endMs === b && list.every((x, i) => i === 0 || x.startMs === list[i - 1].endMs);

const NAMES = { ES: 'Spain', PT: 'Portugal' };
const TZM = 'Europe/Madrid', TZB = 'Europe/Bratislava';
const yesterday = new Date(now - DAY).toISOString().slice(0, 10);

// ---------- 1. Spain against the Spanish grid operator ----------
console.log('1. Spain: every interval against the Spanish grid operator (a different publisher)');
const ES_DAYS = [
  [yesterday, 'recent day'], ['2026-11-20', 'recent day'], ['2026-03-29', 'spring clock change, 92 quarters'], ['2026-10-25', 'autumn clock change, 100 quarters'],
  ['2025-10-01', 'first 15 minute day'], ['2025-09-30', 'last hourly day'], ['2025-03-30', 'spring clock change, hourly, 23 hours'], ['2024-10-27', 'autumn clock change, hourly, 25 hours'],
  ['2024-01-01', 'hourly day'], ['2023-01-01', 'first day held'],
];
for (const [s, why] of ES_DAYS) {
  const ree = await reeOwn(s);
  if (ree.status !== 200 || !ree.pts.length) { unproven(`ES ${s} (${why}) against REE`, `REE answered ${ree.status}`); continue; }
  const own = await omieOwn(s);
  let bad = 0, n = 0, first = '';
  const starts = new Set();
  const hourBuckets = new Map();
  for (const p of ree.pts) {
    const x = await asks(omie, { zone: 'ES', startMs: p.ms, nowMs: now });
    n++;
    if (!x.r || !same(x.r.value, p.value) || !(x.r.startMs <= p.ms && p.ms < x.r.endMs)) { bad++; if (!first) first = `${iso(p.ms)} REE ${p.value} | ${x.r ? x.r.value : x.e.message}`; continue; }
    starts.add(x.r.startMs);
    if (x.r.grainMin === 60) { const k = x.r.startMs; hourBuckets.set(k, (hourBuckets.get(k) || 0) + 1); }
  }
  const hourly = own.step === 3600000;
  const label = hourly ? `all four REE quarters inside each OMIE hour equal that hour (REE repeats the hour on hourly days)` : `every 15 minute interval equals REE`;
  check(`ES ${s} (${why}): ${label}`, bad === 0 && n > 0, `${n - bad} of ${n} REE points agree${first ? ' | first miss ' + first : ''}`);
  const want = own.rows.length;
  check(`ES ${s}: ${want} intervals in the file, the engine answers ${starts.size} distinct ones, REE holds ${n} points`, starts.size === want && (hourly ? (n === want || n === want * 4) : n === want), hourly ? 'REE holds one point per hour before 2025 and four equal points per hour from 2025' : '');
}

// ---------- 2. Portugal ----------
console.log('\n2. Portugal: column order proven where Portugal and Spain differ');
for (const s of ['2025-10-01', '2025-03-30', '2024-01-01']) {
  const ree = await reeOwn(s);
  if (ree.status !== 200) { unproven(`PT ${s} against REE`, `REE answered ${ree.status}`); continue; }
  let diff = 0, esMatch = 0, ptMatch = 0, ptFileMatch = 0;
  for (const p of ree.pts) {
    const e = await asks(omie, { zone: 'ES', startMs: p.ms, nowMs: now }), t = await asks(omie, { zone: 'PT', startMs: p.ms, nowMs: now });
    if (!e.r || !t.r) continue;
    if (!same(e.r.value, t.r.value)) {
      diff++;
      if (same(e.r.value, p.value)) esMatch++;
      if (same(t.r.value, p.value)) ptMatch++;
      const o = await omieAt(s, p.ms);
      if (o && same(o.pt, t.r.value) && same(o.es, e.r.value)) ptFileMatch++;
    }
  }
  check(`${s}: Portugal and Spain differ at ${diff} intervals; the Spanish operator's data equals the engine's ES value at all of them and the PT value at none`, diff > 0 && esMatch === diff && ptMatch === 0, `${esMatch} ES matches, ${ptMatch} PT matches of ${diff}`);
  check(`${s}: PT is the fifth field and ES the sixth field of the file, read by this test's own reader`, diff > 0 && ptFileMatch === diff, `${ptFileMatch} of ${diff}`);
}
{
  // A second open route for Portugal: the Portuguese grid operator REN, documented at datahub.ren.pt/en/api-instructions.
  const url = 'https://servicebus.ren.pt/datahubapi/electricity/ElectricityMarketPricesDaily?culture=en-US&date=2025-10-01';
  let reason = '';
  try { const res = await get(url); reason = res.status === 200 ? 'answered, but its price format is not read by this test' : `answered ${res.status}`; } catch (e) { reason = `could not be reached (${e.cause?.code || e.message})`; }
  unproven('PT against a second route that is not OMIE (REN open data)', reason);
}

// ---------- 3. Slovakia against Energy-Charts ----------
console.log('\n3. Slovakia: against a second open route (Energy-Charts)');
for (const s of ['2026-11-20', '2025-10-01', '2025-03-30', '2024-01-01']) {
  const res = await get(`https://api.energy-charts.info/price?bzn=SK&start=${s}&end=${s}`).catch((e) => ({ status: 0, body: String(e.cause?.code || e.message) }));
  let j = null;
  try { j = JSON.parse(res.body); } catch { /* not json */ }
  if (res.status !== 200 || !j || !Array.isArray(j.unix_seconds) || !Array.isArray(j.price)) { unproven(`SK ${s} against Energy-Charts`, `the comparison could not be made, it answered ${res.status}`); continue; }
  let n = 0, bad = 0, first = '';
  for (let i = 0; i < j.unix_seconds.length; i++) {
    if (j.price[i] == null) continue;
    const t = j.unix_seconds[i] * 1000;
    const x = await asks(okte, { zone: 'SK', startMs: t, nowMs: now });
    n++;
    if (!x.r || !same(x.r.value, j.price[i])) { bad++; if (!first) first = `${iso(t)} EC ${j.price[i]} | ${x.r ? x.r.value : x.e.message}`; }
  }
  check(`SK ${s}: every Energy-Charts point equals the OKTE interval that holds it`, n > 0 && bad === 0, `${n - bad} of ${n}${first ? ' | first miss ' + first : ''}`);
}

// ---------- 4. All three zones against the operators' own files, read by this test ----------
const ZONES = [
  { zone: 'ES', fn: omie, tz: TZM, first: '2023-01-01', before: ['2022-12-31T22:30:00Z', '2022-12-20T12:00:00Z'], own: async (s, ms) => { const o = await omieAt(s, ms); return o && { value: o.es, start: o.start, end: o.start + o.step }; } },
  { zone: 'PT', fn: omie, tz: TZM, first: '2023-01-01', before: ['2022-12-31T22:30:00Z', '2022-12-20T12:00:00Z'], own: async (s, ms) => { const o = await omieAt(s, ms); return o && { value: o.pt, start: o.start, end: o.start + o.step }; } },
  { zone: 'SK', fn: okte, tz: TZB, first: '2013-04-27', before: ['2013-04-26T21:30:00Z', '2013-04-20T12:00:00Z'], own: async (s, ms) => { const o = await okteAt(s, ms); return o && { value: o.price, start: o.a, end: o.b }; } },
];
const dayOf = (tz, ms) => { const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }); return f.format(new Date(ms)); };
const OLD = { ES: ['2023-06-15T10:20:00Z', '2023-01-01T11:00:00Z'], PT: ['2023-08-02T18:40:00Z', '2023-01-01T11:00:00Z'], SK: ['2016-07-13T08:10:00Z', '2013-04-27T11:00:00Z', '2020-01-01T11:00:00Z'] };
for (const Z of ZONES) {
  const { zone, fn, tz } = Z;
  console.log(`\n4. ${zone}: against the operator's own file`);
  // old dates and the first day held
  for (const t of OLD[zone]) {
    const ms = Date.parse(t), s = dayOf(tz, ms), want = await Z.own(s, ms), r = await asks(fn, { zone, startMs: ms, nowMs: now });
    check(`${zone} ${t} (old date) is the file's row`, !!want && !!r.r && same(r.r.value, want.value) && r.r.startMs === want.start && r.r.endMs === want.end && r.r.unit === 'EUR/MWh' && r.r.currency === 'EUR' && r.r.market === 'day ahead', r.r ? `${r.r.value} | file ${want?.value} | ${iso(r.r.startMs)} to ${iso(r.r.endMs)} | ${r.r.grainMin} min` : r.e.message);
  }
  // a recent date, yesterday at midday local, and a time inside an interval gives the interval that holds it
  {
    const ms = midnight(tz, yesterday) + 12 * 3600000 + 7 * 60000, want = await Z.own(yesterday, ms), r = await asks(fn, { zone, startMs: ms, nowMs: now });
    check(`${zone} ${iso(ms)} (recent date, a time inside a 15 minute interval) gives the interval that holds it`, !!want && !!r.r && same(r.r.value, want.value) && r.r.startMs <= ms && ms < r.r.endMs && r.r.grainMin === 15 && r.r.startMs === want.start, r.r ? `${r.r.value} | file ${want?.value} | ${iso(r.r.startMs)}` : r.e.message);
    if (r.r) console.log(`     raw: ${r.r.raw}`);
  }
  // first and last interval of a local day, one hourly day and one 15 minute day
  for (const s of ['2024-06-01', '2026-11-20']) {
    const a = midnight(tz, s), b = midnight(tz, addDays(s, 1));
    const f = await asks(fn, { zone, startMs: a, nowMs: now }), l = await asks(fn, { zone, startMs: b - 1, nowMs: now });
    const wf = await Z.own(s, a), wl = await Z.own(s, b - 1);
    check(`${zone} ${s}: the first interval starts at local midnight and the last ends at the next local midnight`, !!f.r && !!l.r && f.r.startMs === a && l.r.endMs === b && !!wf && !!wl && same(f.r.value, wf.value) && same(l.r.value, wl.value), f.r && l.r ? `first ${iso(f.r.startMs)} ${f.r.value} (file ${wf?.value}) | last ends ${iso(l.r.endMs)} ${l.r.value} (file ${wl?.value})` : (f.e || l.e).message);
  }
  // clock change days: whole day, contiguous, right number of intervals, every value the file's
  for (const [s, why, rows] of [['2025-03-30', 'spring, hourly', 23], ['2024-10-27', 'autumn, hourly', 25], ['2026-03-29', 'spring, 15 minute', 92], ['2025-10-26', 'autumn, 15 minute', 100], ['2026-10-25', 'autumn, 15 minute', 100]]) {
    const sw = await sweep(fn, zone, tz, s);
    let bad = 0;
    for (const x of sw.list) { const w = await Z.own(s, x.startMs); if (!w || !same(w.value, x.value) || w.start !== x.startMs || w.end !== x.endMs) bad++; }
    check(`${zone} ${s} (clock change, ${why}): ${rows} intervals, no gap, from midnight to midnight, every value the file's`, sw.fails === 0 && sw.list.length === rows && contiguous(sw.list, sw.a, sw.b) && bad === 0, `${sw.list.length} intervals, ${(sw.b - sw.a) / 3600000} hours, ${bad} wrong, ${sw.fails} refused`);
  }
  // the switch from hourly to 15 minute prices on the delivery day of 1 October 2025
  {
    const sw = midnight(tz, '2025-10-01');
    const h = await asks(fn, { zone, startMs: sw - 1, nowMs: now }), q = await asks(fn, { zone, startMs: sw, nowMs: now });
    const wh = await Z.own('2025-09-30', sw - 1), wq = await Z.own('2025-10-01', sw);
    check(`${zone}: the last interval of 30 September 2025 is one hour and the first of 1 October 2025 is 15 minutes`, !!h.r && !!q.r && h.r.grainMin === 60 && q.r.grainMin === 15 && h.r.endMs === sw && q.r.endMs === sw + 900000 && !!wh && !!wq && same(h.r.value, wh.value) && same(q.r.value, wq.value),
      h.r && q.r ? `${iso(h.r.startMs)} to ${iso(h.r.endMs)} ${h.r.value} (file ${wh?.value}) | ${iso(q.r.startMs)} to ${iso(q.r.endMs)} ${q.r.value} (file ${wq?.value})` : (h.e || q.e).message);
  }
  // latest
  {
    const r = await asks(fn, { zone, latest: true, nowMs: now });
    const want = r.r && await Z.own(dayOf(tz, now), now);
    check(`${zone} latest is the interval that holds now`, !!r.r && !!want && r.r.startMs <= now && now < r.r.endMs && same(r.r.value, want.value), r.r ? `${iso(r.r.startMs)} to ${iso(r.r.endMs)} ${r.r.value} (file ${want?.value}) | ${r.r.grainMin} min` : r.e.message);
    const e = await asks(fn, { zone, latest: true, nowMs: midnight(tz, '2026-12-26') + 600000 });
    check(`${zone} latest ten minutes after local midnight is that midnight's interval`, !!e.r && e.r.startMs === midnight(tz, '2026-12-26'), e.r ? `${iso(e.r.startMs)} ${e.r.value}` : e.e.message);
  }
  // before the first day, and a day not yet auctioned
  for (const t of Z.before) {
    const r = await asks(fn, { zone, startMs: Date.parse(t), nowMs: now });
    check(`${zone} ${t} (before the record starts on ${Z.first}) refuses in one plain sentence`, !!r.e && r.e.kind === 'nodata' && plain(r.e.message), r.e ? r.e.message : `answered ${r.r.value}`);
  }
  {
    const first = await asks(fn, { zone, startMs: midnight(tz, Z.first), nowMs: now }), wf = await Z.own(Z.first, midnight(tz, Z.first));
    check(`${zone}: the first day held (${Z.first}) answers with its first interval`, !!first.r && !!wf && same(first.r.value, wf.value) && first.r.startMs === midnight(tz, Z.first), first.r ? `${iso(first.r.startMs)} ${first.r.value} (file ${wf?.value})` : first.e.message);
    const fut = await asks(fn, { zone, startMs: midnight(tz, addDays(dayOf(tz, now), 3)), nowMs: now });
    check(`${zone}: a day that is not yet auctioned refuses in one plain sentence`, !!fut.e && fut.e.kind === 'nodata' && plain(fut.e.message), fut.e ? fut.e.message : `answered ${fut.r.value}`);
    const other = await asks(fn, { zone: 'DE', startMs: now - DAY, nowMs: now });
    check(`${zone}: a zone this source does not carry refuses in one plain sentence`, !!other.e && other.e.kind === 'nodata' && plain(other.e.message), other.e ? other.e.message : 'answered');
  }
}

console.log(`\n${pass} of ${pass + fail} checks passed`);
console.log(`${notProven} comparisons not proven (counted neither as passed nor as failed)`);
process.exit(fail ? 1 : 0);
