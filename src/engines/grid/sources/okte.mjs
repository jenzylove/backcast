// OKTE, the Slovak market operator. Its open results service gives the day ahead price for Slovakia, no key.
// One call returns every period of a delivery day. A delivery day is a local day in Bratislava time, so a day
// is 23 or 25 hours on the two clock change days: 23 or 25 hourly rows, or 92 or 100 quarter hour rows.
// Each row holds its own start and end in UTC (deliveryStart, deliveryEnd), so no clock sums are done here.
// Hourly rows until the delivery day of 30 September 2025, 15 minute rows from the delivery day of 1 October 2025
// (the row for that day starts 2025-09-30 22:00 UTC). The record starts with the delivery day of 27 April 2013.
// Price is EUR/MWh. Days that are not yet auctioned answer with an empty list.
import { getJson, ttlFor, cachedFresh } from '../../../lib/http.mjs';
import { noData, wrapNet, SourceError } from '../../../lib/errors.mjs';
import { localParts, localToUtc, localDateStr } from '../../../lib/time.mjs';

const NAME = 'OKTE (Slovak market operator)';
const TZ = 'Europe/Bratislava';
// The first delivery day OKTE holds: 27 April 2013, 00:00 in Bratislava (UTC plus 2).
export const OKTE_FIRST = Date.UTC(2013, 3, 26, 22);

// Gentle: at most about three calls a second to this host.
let lastCall = 0;
async function gentle() {
  const wait = lastCall + 350 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

function dayEnd(ms) {
  const p = localParts(TZ, ms);
  const n = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
  return localToUtc(TZ, n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate());
}
async function day(ms, ttlMs) {
  const d = localDateStr(TZ, ms);
  const url = `https://isot.okte.sk/api/v1/dam/results?deliveryDayFrom=${d}&deliveryDayTo=${d}`;
  if (!cachedFresh(url, ttlMs)) await gentle();
  const { json } = await getJson(url, { ttlMs });
  const rows = (Array.isArray(json) ? json : [])
    .filter((x) => typeof x.price === 'number' && x.deliveryStart && x.deliveryEnd)
    .map((x) => ({ x, a: Date.parse(x.deliveryStart), b: Date.parse(x.deliveryEnd) }))
    .sort((p, q) => p.a - q.a);
  return { url, rows, b: dayEnd(ms) };
}

export async function okte({ zone, startMs, latest, nowMs }) {
  if (zone !== 'SK') throw noData(`OKTE does not carry the ${zone} zone.`);
  if (!latest && startMs < OKTE_FIRST) throw noData('OKTE holds no prices before 27 April 2013.');
  try {
    if (latest) {
      for (const off of [0, -1]) {
        const d = await day(nowMs + off * 86400000, 300000);
        const rows = d.rows.filter((r) => r.a <= nowMs);
        if (rows.length) return mk(rows.at(-1), d.url);
      }
      throw noData('OKTE has no recent published price for Slovakia.');
    }
    const d = await day(startMs, ttlFor(dayEnd(startMs)));
    if (!d.rows.length) throw noData('OKTE has no published price for that day.');
    const row = d.rows.find((r) => r.a <= startMs && startMs < r.b);
    if (!row) throw noData('OKTE has no published price for that interval.');
    return mk(row, d.url);
  } catch (e) { throw wrapNet(e, NAME); }
}
function mk({ x, a, b }, url) {
  const step = b - a;
  if (!(step === 900000 || step === 3600000)) throw new SourceError('nodata', 'OKTE gave an interval of an odd length.');
  return { startMs: a, endMs: b, value: x.price, unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: step / 60000,
    source: { name: NAME, url },
    raw: `${url} -> period ${x.period} of ${x.deliveryDay}, ${x.deliveryStart} to ${x.deliveryEnd}, price ${x.price}, status ${x.publicationStatus}` };
}
