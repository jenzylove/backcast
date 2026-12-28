// OMIE, the Iberian market operator. Its open file "marginalpdbc" holds the day ahead marginal price for the
// delivery day, no key. Rows look like `2026;11;20;1;60.81;60.81;` : year;month;day;period;Portugal price;Spain price.
// Column order: the fifth field is Portugal and the sixth is Spain. Proven by the Spanish grid operator's own open
// data, which equals the sixth field and not the fifth on days where the two differ (test/grid-iberia-sk.mjs).
// A period counts from local midnight in Madrid time and is one hour until the delivery day of 30 September 2025,
// and 15 minutes from the delivery day of 1 October 2025 (the file for that day has 96 rows, the day before has 24).
// Clock change days have 23 or 25 hourly rows, or 92 or 100 quarter rows, so a period is always an offset from
// local midnight, never a wall clock hour. Only version 1 of a file has ever been seen (no .2 on 162 days checked).
// Files start with the delivery day of 1 January 2023. A day that is not yet auctioned answers 404.
// Prices are EUR/MWh.
import { getText, ttlFor, cachedFresh } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { localParts, localToUtc, compactDate } from '../../../lib/time.mjs';
import { QUARTER_FROM } from './smard.mjs';

const NAME = 'OMIE (Iberian market operator)';
const TZ = 'Europe/Madrid';
const COLUMN = { PT: 4, ES: 5 };
// The first delivery day OMIE holds: 1 January 2023, 00:00 in Madrid (UTC plus 1).
export const OMIE_FIRST = Date.UTC(2022, 11, 31, 23);

// Gentle: at most about three calls a second to this host.
let lastCall = 0;
async function gentle() {
  const wait = lastCall + 350 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

function dayBounds(ms) {
  const p = localParts(TZ, ms);
  const a = localToUtc(TZ, p.y, p.mo, p.d);
  const n = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
  const b = localToUtc(TZ, n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate());
  return [a, b];
}
async function day(ms, ttlMs, col) {
  const [a, b] = dayBounds(ms);
  const url = `https://www.omie.es/es/file-download?parents=marginalpdbc&filename=marginalpdbc_${compactDate(TZ, ms)}.1`;
  if (!cachedFresh(url, ttlMs)) await gentle();
  const { text } = await getText(url, { ttlMs });
  const step = a >= QUARTER_FROM ? 900000 : 3600000;
  const p = localParts(TZ, ms);
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const f = line.split(';');
    if (f.length < 6 || !/^\d{4}$/.test(f[0])) continue;
    if (+f[0] !== p.y || +f[1] !== p.mo || +f[2] !== p.d) continue;
    const value = Number(f[col]), period = Number(f[3]);
    if (!Number.isFinite(value) || !Number.isInteger(period) || period < 1) continue;
    rows.push({ startMs: a + (period - 1) * step, endMs: a + period * step, value, line });
  }
  // A whole day has exactly as many rows as it has steps. A short file is not read as a day.
  if (rows.length !== (b - a) / step) throw noData('OMIE has no complete price file for that day.');
  return { url, rows, step };
}

export async function omie({ zone, startMs, latest, nowMs }) {
  const col = COLUMN[zone];
  if (!col) throw noData(`OMIE does not carry the ${zone} zone.`);
  if (!latest && startMs < OMIE_FIRST) throw noData('OMIE holds no prices before 1 January 2023.');
  try {
    if (latest) {
      for (const off of [0, -1]) {
        const t = nowMs + off * 86400000;
        let d;
        try { d = await day(t, 300000, col); } catch (e) { if (e.kind === 'nodata' || e.status === 404) continue; throw e; }
        const rows = d.rows.filter((r) => r.startMs <= nowMs);
        if (rows.length) return mk(rows.at(-1), d);
      }
      throw noData('OMIE has no recent published price for that zone.');
    }
    const d = await day(startMs, ttlFor(dayBounds(startMs)[1]), col);
    const row = d.rows.find((r) => r.startMs <= startMs && startMs < r.endMs);
    if (!row) throw noData('OMIE has no published price for that interval.');
    return mk(row, d);
  } catch (e) { throw wrapNet(e, NAME); }
}
function mk(r, d) {
  return { startMs: r.startMs, endMs: r.endMs, value: r.value, unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: d.step / 60000,
    source: { name: NAME, url: d.url }, raw: `${d.url} -> ${r.line} (Portugal price then Spain price, period counted from local midnight in Madrid)` };
}
