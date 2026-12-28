// answer(question) -> one plain sentence with zone, market, interval start and end, price and unit.
// Never invents, estimates or interpolates. If no source has a row, it says so.
import { resolve } from './resolve.mjs';
import { byZone } from './registry.mjs';
import { SourceError } from '../../lib/errors.mjs';
import { fmtUtcRange, fmtLocalRange, isoZ, tzOffsetMs, floorTo } from '../../lib/time.mjs';

const KIND_RANK = { nodata: 0, needskey: 1, unreachable: 2, unsupported: 3 };

function tzLabel(def, ms) {
  if (def.label) {
    if (def.label === 'CET') return tzOffsetMs(def.tz, ms) === 7200000 ? 'CEST' : 'CET';
    if (def.label === 'EET') return tzOffsetMs(def.tz, ms) === 10800000 ? 'EEST' : 'EET';
    if (def.label === 'WET') return tzOffsetMs(def.tz, ms) === 3600000 ? 'WEST' : 'WET';
    if (def.label === 'UK') return tzOffsetMs(def.tz, ms) === 3600000 ? 'BST' : 'GMT';
    return def.label;
  }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: def.tz, timeZoneName: 'short' }).formatToParts(new Date(ms));
  return parts.find((p) => p.type === 'timeZoneName').value;
}

export async function fetchZone(def, ctx) {
  const errors = [];
  for (const fn of (ctx.rt && def.rt ? def.rt : def.chain)) {
    try { const r = await fn({ zone: def.zone, startMs: ctx.startMs, latest: ctx.latest, nowMs: ctx.nowMs }); return { res: r, fn, errors }; }
    catch (e) { if (e instanceof SourceError) errors.push({ fn: fn.name, kind: e.kind, message: e.message }); else errors.push({ fn: fn.name, kind: 'unreachable', message: 'A source failed in an unexpected way.' }); }
  }
  return { res: null, fn: null, errors };
}

function worst(errors) {
  // Say the most useful reason: a real "no data" from a reachable source first, else the first source's message.
  const nd = errors.find((e) => e.kind === 'nodata');
  const e = nd || errors[0];
  return e || { kind: 'nodata', message: 'No source returned a price.' };
}

// Average of the four published quarter hours of an hour, only if all four are real rows.
export async function hourAverage(fn, zone, hourStartMs, nowMs) {
  const v = [];
  for (let k = 0; k < 4; k++) {
    try { const r = await fn({ zone, startMs: hourStartMs + k * 900000, latest: false, nowMs }); if (r.grainMin !== 15 || r.startMs !== hourStartMs + k * 900000) return null; v.push(r.value); } catch { return null; }
  }
  return v;
}

// Zones where the hourly price is the one in common use (it is what the public hourly feeds for Germany and
// Austria publish), so a time on the hour is answered with the hour. Elsewhere it is answered with the quarter hour.
const HOUR_FIRST = new Set(['DE-LU', 'AT']);
// The hourly price is the plain average of the four quarter hour prices, to the cent, halves away from zero.
export const hourPrice = (q) => {
  const cents = q.reduce((s, y) => s + Math.round(y * 100), 0) / 4;
  return (Math.sign(cents) * Math.round(Math.abs(cents))) / 100;
};
const listVals = (q) => `${q.slice(0, -1).map(fmtVal).join(', ')} and ${fmtVal(q.at(-1))}`;

const WORD = { 2: 'two', 3: 'three', 4: 'four', 5: 'five' };
const priceWord = (m) => (/price/.test(m) ? m : `${m} price`);
const fmtVal = (v) => (Math.round(v * 10000) / 10000).toString();

export async function answer(question, { nowMs = Date.now(), startMs: startOverride, timeText } = {}) {
  const r = resolve(question, { startMs: startOverride, timeText, nowMs });
  if (!r.ok) return { ok: false, answer: r.message, reason: r.reason };
  const latest = r.interval_start == null;
  const startMs = latest ? null : Date.parse(r.interval_start);
  const results = [];
  for (const code of r.zones) {
    const def = byZone(code);
    const { res, fn, errors } = await fetchZone(def, { startMs, latest, nowMs, rt: r.rt });
    results.push({ def, res, fn, errors });
  }
  const bad = results.find((x) => !x.res);
  if (bad) {
    const e = worst(bad.errors);
    const where = `${bad.def.name} (${bad.def.zone})`;
    return { ok: false, reason: e.kind, answer: `No price is given for ${where}${latest ? ' right now' : ' at that time'}. ${e.message}`, details: bad.errors };
  }
  const first = results[0];
  let a = first.res;
  const limitations = [...r.notes];
  for (const x of results) for (const n of x.res.notes || []) if (!limitations.includes(n)) limitations.push(n);
  if (latest) limitations.push(r.rt ? 'Latest means the newest interval that has closed and has a published price.' : 'Latest means the newest interval that has already started and has a published price.');
  let quarters, hourAvg;
  if (!latest && results.length === 1 && a.grainMin === 15 && startMs % 3600000 === 0) {
    const q = await hourAverage(first.fn, first.def.zone, a.startMs, nowMs);
    if (q) {
      quarters = q; hourAvg = hourPrice(q);
      if (HOUR_FIRST.has(first.def.zone)) {
        a = { ...a, endMs: a.startMs + 3600000, value: hourAvg, grainMin: 60 };
        limitations.push(`This market prices every 15 minutes. A time on the hour is answered with the hourly price, which is the average of the four quarter hour prices: ${listVals(q)} ${a.unit}.`);
      } else {
        limitations.push(`This market prices every 15 minutes, so the value is for the 15 minutes starting at the time asked. The average of the four quarter hours in that hour is ${fmtVal(hourAvg)} ${a.unit}.`);
      }
    }
  }
  if (!latest && a.grainMin === 60 && startMs % 3600000 !== 0) limitations.push('This market prices by the hour, so the value is for the whole hour that holds the time asked.');
  if (!latest && a.grainMin === 15 && startMs % 900000 !== 0) limitations.push('This market prices every 15 minutes, so the value is for the quarter hour that holds the time asked.');
  if (!latest && a.grainMin === 30 && startMs % 1800000 !== 0) limitations.push('This price is for half hours, so the value is for the half hour that holds the time asked.');
  if (!latest && a.grainMin === 5 && startMs % 300000 !== 0) limitations.push('This price is for 5 minute intervals, so the value is for the 5 minutes that hold the time asked.');
  if (first.res.grainMin === 60 && first.def.chain[0].name === 'smard') limitations.push('Older data from this source is hourly.');

  const utc = fmtUtcRange(a.startMs, a.endMs);
  const loc = `${fmtLocalRange(first.def.tz, tzLabel(first.def, a.startMs), a.startMs, a.endMs)}`;
  let sentence, value, lead;
  const unit = a.unit;
  if (results.length > 1) {
    value = Object.fromEntries(results.map((x) => [x.def.zone, x.res.value]));
    const list = results.map((x) => `${x.def.zone} ${fmtVal(x.res.value)}`).join(', ');
    const same = results.every((x) => x.res.startMs === a.startMs);
    sentence = `${r.groupName} has ${WORD[results.length] || results.length} price zones and the request named none, so ${results.length === 2 ? 'both' : 'all ' + (WORD[results.length] || results.length)} are given: ${priceWord(a.market).replace(/ price$/, ' prices')} for ${utc} (${loc}) were ${list} ${unit}${same ? '' : ', though the interval differs between zones'}, from ${a.source.name}.`;
  } else {
    value = a.value;
    lead = `${first.def.name} (${first.def.zone}) ${priceWord(a.market)} for ${utc} (${loc})`;
    sentence = `${lead} was ${fmtVal(a.value)} ${unit}, from ${a.source.name}.`;
  }
  // No hour was named: the answer says which hour it priced.
  const tail = r.dateOnly ? `No hour was named, so the ${a.grainMin === 60 ? 'hour' : `${a.grainMin} minutes`} from ${fmtUtcRange(a.startMs, a.endMs).replace(/^\d+ \w+ \d+ /, '')} was priced.` : '';
  if (tail) sentence += ' ' + tail;
  return {
    ok: true, answer: sentence, value, unit, currency: a.currency, zone: results.length > 1 ? results.map((x) => x.def.zone) : first.def.zone,
    operator: first.res.operator || first.def.operator, market: a.market, market_index: first.res.marketIndex || null, interval_start: isoZ(a.startMs), interval_end: isoZ(a.endMs), grain_minutes: a.grainMin,
    source: a.source, fetched_at: new Date().toISOString(), limitations, lead, tail,
    hour_average: hourAvg, quarter_hour_prices: quarters, hourly_from_quarters: a !== first.res,
    raw: results.map((x) => ({ zone: x.def.zone, raw: x.res.raw })),
    _primary: first.fn?.name,
  };
}

// Ask the other sources in the chain for the same interval and say whether they agree.
export async function crossCheck(question, primary, { nowMs = Date.now() } = {}) {
  const r = resolve(question);
  if (!r.ok || !primary.ok || r.zones.length !== 1) return [];
  const def = byZone(r.zones[0]);
  const startMs = Date.parse(primary.interval_start);
  const out = [];
  const others = def.chain.filter((f) => f.name !== primary._primary);
  const settled = await Promise.all(others.map(async (fn) => {
    try { return { fn, res: await fn({ zone: def.zone, startMs, latest: false, nowMs }) }; }
    catch (e) { return { fn, err: e instanceof SourceError ? e : new Error('failed') }; }
  }));
  for (const s of settled) {
    if (!s.res) { out.push({ source: s.fn.name, answered: false, why: s.err.message }); continue; }
    let compare = primary.value, how = 'same interval';
    if (s.res.grainMin === 15 && primary.hourly_from_quarters) {
      // The answer is an hourly price built from quarter hours, so build the same from this source.
      const q = await hourAverage(s.fn, def.zone, startMs, nowMs);
      if (!q) { out.push({ source: s.fn.name, answered: true, value: s.res.value, agree: null, how: 'could not build the hourly average to compare' }); continue; }
      const v = hourPrice(q);
      out.push({ source: s.fn.name, answered: true, value: v, compared_to: compare, agree: Math.abs(compare - v) <= 0.02, how: 'hourly average vs hourly average' });
      continue;
    }
    if (s.res.grainMin === 60 && primary.grain_minutes === 15) {
      const q = await hourAverage(def.chain.find((f) => f.name === primary._primary), def.zone, floorTo(startMs, 3600000), nowMs);
      if (!q) { out.push({ source: s.fn.name, answered: true, value: s.res.value, agree: null, how: 'hourly value, could not build the hourly average to compare' }); continue; }
      compare = q.reduce((x, y) => x + y, 0) / 4; how = 'hourly value vs average of the four quarters';
      if (s.res.startMs !== floorTo(startMs, 3600000)) { out.push({ source: s.fn.name, answered: true, value: s.res.value, agree: null, how: 'different hour' }); continue; }
    } else if (s.res.startMs !== primary.interval_start && s.res.startMs !== Date.parse(primary.interval_start)) {
      out.push({ source: s.fn.name, answered: true, value: s.res.value, agree: null, how: 'different interval returned' }); continue;
    }
    out.push({ source: s.fn.name, answered: true, value: s.res.value, compared_to: compare, agree: Math.abs(compare - s.res.value) <= 0.02, how });
  }
  return out;
}
