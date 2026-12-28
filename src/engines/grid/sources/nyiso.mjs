// NYISO day ahead zonal LBMP, one csv per day. "Time Stamp" is local Eastern time, hour beginning.
// If this machine cannot reach the NYISO host the answer says so. The parser is ready for a US host.
import { getText, getBytes } from '../../../lib/http.mjs';
import { listZip, readEntry } from '../../../lib/zip.mjs';
import { noData, unreachable, wrapNet, SourceError } from '../../../lib/errors.mjs';
import { splitCsvLine } from '../../../lib/csv.mjs';
import { compactDate, localToUtc } from '../../../lib/time.mjs';
const NAME = 'NYISO market data';
const TZ = 'America/New_York';

export function parseNyiso(text, zone, targetMs) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const h = splitCsvLine(lines[0]);
  const iT = h.indexOf('Time Stamp'), iN = h.indexOf('Name'), iV = h.findIndex((x) => x.startsWith('LBMP'));
  const hits = [];
  const seen = new Set();
  for (const l of lines.slice(1)) {
    const c = splitCsvLine(l);
    if (c[iN] !== zone) continue;
    const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)$/.exec(c[iT]);
    if (!m) continue;
    let t = localToUtc(TZ, +m[3], +m[1], +m[2], +m[4], +m[5]);
    // On the day clocks go back the stamp appears twice, first the earlier hour then the later one (file order).
    if (seen.has(c[iT]) && t != null) t += 3600000;
    seen.add(c[iT]);
    hits.push({ line: l, stamp: c[iT], t, v: Number(c[iV]), local: { y: +m[3], mo: +m[1], d: +m[2], h: +m[4] } });
  }
  return hits;
}

export async function nyiso({ zone, startMs, latest, nowMs }) {
  try {
    const t = latest ? nowMs : startMs;
    const ymd = compactDate(TZ, t);
    let url = `https://mis.nyiso.com/public/csv/damlbmp/${ymd}damlbmp_zone.csv`;
    let text;
    try { text = (await getText(url, { ttlMs: latest ? 600000 : 7 * 86400000 })).text; }
    catch (e) {
      if (!e.status) throw unreachable('NYISO could not be reached from this machine. It should be reachable from a US host.');
      if (e.status !== 404 || latest) throw e;
      // Days older than the rolling window are kept in one zip per month.
      url = `https://mis.nyiso.com/public/csv/damlbmp/${ymd.slice(0, 6)}01damlbmp_zone_csv.zip`;
      const { bytes } = await getBytes(url, { ttlMs: 7 * 86400000, timeoutMs: 30000 });
      let ent;
      try { ent = listZip(bytes).find((x) => x.name.endsWith(`${ymd}damlbmp_zone.csv`)); } catch { ent = null; }
      if (!ent) throw noData('NYISO has no published file for that date.');
      text = readEntry(bytes, ent).toString('utf8');
      url += ` (file ${ent.name})`;
    }
    const hits = parseNyiso(text, zone, t);
    const cand = hits.filter((x) => x.t != null && x.t <= t && t < x.t + 3600000);
    if (!hits.length) throw noData(`NYISO has no zone called ${zone} in that day's file.`);
    if (!cand.length) throw noData('NYISO has no price in that hour.');
    const x = cand.at(-1);
    return { startMs: x.t, endMs: x.t + 3600000, value: x.v, unit: 'USD/MWh', currency: 'USD', market: 'day ahead', grainMin: 60,
      source: { name: NAME, url }, raw: `${url} -> ${x.line}` };
  } catch (e) { throw wrapNet(e, NAME); }
}

// NYISO real time zonal LBMP, one csv per day: a row per zone for every real time dispatch interval. The intervals
// are five minutes long, with an extra row whenever the operator runs a dispatch off the five minute cycle, so an
// interval runs from one stamp of the zone to the next. Whether the stamp marks the start or the end of its interval
// is read from the file itself: a file whose first stamp is midnight of its own day is stamped at the start,
// any other file is stamped at the end. The answer says which.
// Seen on the live file on 25 Dec 2026: the day's file starts at 00:05:00 and the day before ends at 00:00:00, so
// the stamp is the end of the interval. A price appears when its interval closes. The file also carries rows
// stamped up to an hour ahead of the clock: those are the operator's advisory look ahead prices, not real time
// prices, and they change with every run. Rows stamped later than now are therefore never used.
export function parseNyisoRt(text, zone, fileYmd, nowMs = Infinity) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const h = splitCsvLine(lines[0] || '');
  const iT = h.indexOf('Time Stamp'), iN = h.indexOf('Name'), iV = h.findIndex((x) => x.startsWith('LBMP'));
  if (iT < 0 || iN < 0 || iV < 0) return { rows: [], endStamped: null };
  const rows = [];
  const seen = new Map();
  let firstStamp = null;
  for (const l of lines.slice(1)) {
    const c = splitCsvLine(l);
    const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)(?::(\d\d))?$/.exec(c[iT] || '');
    if (!m) continue;
    if (!firstStamp) firstStamp = m;
    if (c[iN] !== zone) continue;
    let t = localToUtc(TZ, +m[3], +m[1], +m[2], +m[4], +m[5]);
    if (t == null) continue;
    t += (+m[6] || 0) * 1000;
    // On the day clocks go back the local hour from 01:00 to 02:00 is written twice: the second pass is an hour later.
    const n = seen.get(c[iT]) || 0;
    seen.set(c[iT], n + 1);
    if (n > 0) t += 3600000;
    const v = Number(c[iV]);
    if (!Number.isFinite(v)) continue;
    rows.push({ t, v, line: l, stamp: c[iT] });
  }
  rows.sort((a, b) => a.t - b.t);
  const ahead = rows.filter((r) => r.t > nowMs).length;
  if (ahead) rows.splice(rows.length - ahead, ahead);
  const startOfDay = firstStamp && `${firstStamp[3]}${firstStamp[1]}${firstStamp[2]}` === fileYmd && firstStamp[4] === '00' && firstStamp[5] === '00' && (!firstStamp[6] || firstStamp[6] === '00');
  const endStamped = !startOfDay;
  const FIVE = 300000;
  for (let i = 0; i < rows.length; i++) {
    if (endStamped) { rows[i].endMs = rows[i].t; rows[i].startMs = i > 0 ? rows[i - 1].t : rows[i].t - FIVE; }
    else { rows[i].startMs = rows[i].t; rows[i].endMs = i + 1 < rows.length ? rows[i + 1].t : rows[i].t + FIVE; }
  }
  return { rows, endStamped, ahead };
}

const RT_URL = (ymd) => `https://mis.nyiso.com/public/csv/realtime/${ymd}realtime_zone.csv`;
const pad2 = (n) => String(n).padStart(2, '0');
const shiftYmd = (ymd, days) => { const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + days)); return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`; };
// The UTC moment an Eastern calendar day ends.
const dayEndMs = (ymd) => { const n = shiftYmd(ymd, 1); return localToUtc(TZ, +n.slice(0, 4), +n.slice(4, 6), +n.slice(6, 8), 0, 0); };

// Today's real time file is read at most once in 20 seconds, and "at" is the moment that read was started. A quarter
// hour row can sit in the file as an advisory price before its real price is posted, so a row is used only when its
// stamp is not later than "at": a copy taken before the stamp may still hold the advisory figure.
const rtToday = new Map(); // url -> { text, at }
const rtLoading = new Map();
function todayFile(url) {
  const m = rtToday.get(url);
  if (m && Date.now() - m.at < 20000) return Promise.resolve(m);
  if (rtLoading.has(url)) return rtLoading.get(url);
  const p = (async () => {
    const at = Date.now();
    try {
      const x = { text: (await getText(url, { ttlMs: 0, timeoutMs: 6000 })).text, at };
      rtToday.clear(); rtToday.set(url, x);
      return x;
    } catch (e) {
      // A failed read falls back to the last copy while it is under ten minutes old. Its own read time still bounds what is used.
      if (m && Date.now() - m.at < 600000 && e.status !== 404) return m;
      throw e;
    } finally { rtLoading.delete(url); }
  })();
  rtLoading.set(url, p);
  return p;
}

// One day's file with the latest moment a row in it may be stamped ("cut").
async function rtDay(ymd, nowMs, zip) {
  let url = RT_URL(ymd);
  if (ymd === compactDate(TZ, nowMs)) { const x = await todayFile(url); return { text: x.text, url, cut: Math.min(nowMs, x.at) }; }
  // A finished day is kept for a week, but only a copy taken after the day had closed. A copy taken during the day is
  // short and can hold advisory rows, so it is never reused.
  const ttlMs = Math.max(0, Math.min(7 * 86400000, nowMs - dayEndMs(ymd) - 15 * 60000));
  try { return { text: (await getText(url, { ttlMs })).text, url, cut: nowMs }; }
  catch (e) {
    if (e.status !== 404 || !zip) throw e;
    // Days older than the rolling window are kept in one zip per month.
    url = `https://mis.nyiso.com/public/csv/realtime/${ymd.slice(0, 6)}01realtime_zone_csv.zip`;
    const { bytes } = await getBytes(url, { ttlMs: 7 * 86400000, timeoutMs: 30000 });
    let ent;
    try { ent = listZip(bytes).find((x) => x.name.endsWith(`${ymd}realtime_zone.csv`)); } catch { ent = null; }
    if (!ent) throw noData('NYISO has no published real time file for that date.');
    return { text: readEntry(bytes, ent).toString('utf8'), url: `${url} (file ${ent.name})`, cut: nowMs };
  }
}

export async function nyisoRt({ zone, startMs, latest, nowMs }) {
  try {
    const t = latest ? nowMs : startMs;
    let ymd = compactDate(TZ, t);
    let day = null, p = { rows: [], endStamped: true, ahead: 0 };
    try { day = await rtDay(ymd, nowMs, !latest); p = parseNyisoRt(day.text, zone, ymd, day.cut); }
    catch (e) {
      if (e instanceof SourceError) throw e;
      if (!e.status) throw unreachable('NYISO could not be reached from this machine. It should be reachable from a US host.');
      if (!(latest && e.status === 404)) throw e;
    }
    // Just after midnight Eastern the new day's file is not there yet or holds no closed interval. The newest closed
    // interval is then the last row of the day before, which is stamped midnight.
    if (latest && !p.rows.length) {
      const before = shiftYmd(ymd, -1);
      try { const d2 = await rtDay(before, nowMs, false); const p2 = parseNyisoRt(d2.text, zone, before, d2.cut); if (p2.rows.length) { day = d2; p = p2; ymd = before; } }
      catch (e) { if (e instanceof SourceError) throw e; if (!e.status) throw unreachable('NYISO could not be reached from this machine. It should be reachable from a US host.'); }
    }
    const { rows, endStamped, ahead } = p;
    if (!rows.length) throw noData(ahead || latest ? 'NYISO has not published a real time price for today yet.' : `NYISO has no zone called ${zone} in that day's real time file.`);
    // Latest: the newest interval that has closed. A time: the closed interval that holds it.
    const last = rows.at(-1);
    let x = latest ? last : rows.find((r) => r.startMs <= t && t < r.endMs);
    if (latest && nowMs - last.endMs > 30 * 60000) throw noData('NYISO has not published a real time price in the last half hour.');
    const notes = [];
    // The interval asked for is the one running now, or closed a moment ago and is not in the file yet: the newest
    // published one is given and the answer says so. A time further ahead than a minute is not answered.
    if (!x && !latest && t >= last.endMs && t <= nowMs + 60000 && nowMs - last.endMs < 20 * 60000) {
      x = last;
      notes.push('The interval asked for has not been published yet. NYISO publishes a real time price when its interval closes, so the newest published interval is given.');
    }
    if (!x) throw noData(t > nowMs ? 'That time has not happened yet, so NYISO has no real time price for it.' : 'NYISO has no real time price for that time.');
    const mins = Math.round((x.endMs - x.startMs) / 6000) / 10;
    notes.push(`NYISO stamps each real time price with the ${endStamped ? 'end' : 'start'} of its interval. This one is stamped ${x.stamp} Eastern time.`);
    if (ahead) notes.push('Advisory look ahead prices in the same file are not real time prices and are left out.');
    if (mins !== 5) notes.push(`By the operator's own stamps this interval is ${mins} minutes long, not the usual five.`);
    return { startMs: x.startMs, endMs: x.endMs, value: x.v, unit: 'USD/MWh', currency: 'USD', market: 'real time', grainMin: 5, notes,
      source: { name: NAME, url: day.url }, raw: `${day.url} -> ${x.line} | file runs ${rows[0].stamp} to ${rows.at(-1).stamp}, ${rows.length} rows for the zone` };
  } catch (e) { throw wrapNet(e, NAME); }
}
