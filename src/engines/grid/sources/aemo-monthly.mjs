// AEMO aggregated price and demand files: one CSV per month and region, no key, back to 7 December 1998
// (Tasmania from 16 May 2005, when it joined the market).
// This is the market operator's own record. It is used for dates older than the NEMweb archive (about one year),
// where the 5 minute dispatch files are no longer served.
// Columns: REGION, SETTLEMENTDATE, TOTALDEMAND, RRP, PERIODTYPE. RRP is in Australian dollars per MWh, two decimals.
// Time convention, the same as NEMweb: SETTLEMENTDATE is the END of the interval in NEM time, which is AEST,
// fixed UTC plus 10, with no daylight saving. A month file holds the intervals that START in that month, so its
// last row is stamped 00:00 on the first day of the next month.
// Rows are 5 minutes from 1 October 2021 (the start of 5 minute settlement) and 30 minutes before that.
// Proven equal to the NEMweb dispatch price, to the cent, on days both hold (test/grid-aemo-history.mjs).
import { getText } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { floorTo } from '../../../lib/time.mjs';

const NAME = 'AEMO aggregated price and demand data';
const AEST = 10 * 3600000;
const REGIONS = new Set(['NSW1', 'VIC1', 'QLD1', 'SA1', 'TAS1']);
export const FIVE_MINUTE_FROM = Date.UTC(2021, 8, 30, 14, 0); // 1 October 2021 00:00 AEST
const FIRST = Date.UTC(1998, 11, 6, 15, 30); // the first row AEMO publishes: the half hour from 01:30 on 7 December 1998 (AEST)
const pad = (n) => String(n).padStart(2, '0');
// Older files quote the time and some leave the seconds off, so rows are matched on the minute.
const stamp = (localMs) => { const d = new Date(localMs); return `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const clean = (s) => String(s || '').replace(/"/g, '').trim();

export async function aemoMonthly({ zone, startMs, latest, nowMs }) {
  if (!REGIONS.has(zone)) throw noData(`AEMO does not carry the region ${zone}.`);
  if (latest) throw noData('The monthly file is not read for the latest price.');
  if (startMs < FIRST) throw noData('AEMO publishes no price before 7 December 1998.');
  try {
    const step = startMs >= FIVE_MINUTE_FROM ? 300000 : 1800000;
    const start = floorTo(startMs, step), end = start + step;
    const loc = new Date(start + AEST);
    const url = `https://aemo.com.au/aemo/data/nem/priceanddemand/PRICE_AND_DEMAND_${loc.getUTCFullYear()}${pad(loc.getUTCMonth() + 1)}_${zone}.csv`;
    // A month that is over does not change. The running month is read again after an hour.
    const monthOver = Date.UTC(loc.getUTCFullYear(), loc.getUTCMonth() + 1, 3) - AEST < (nowMs || Date.now());
    const { text } = await getText(url, { ttlMs: monthOver ? 30 * 86400000 : 3600000, timeoutMs: 25000 });
    const want = stamp(end + AEST);
    let line = null, c = null;
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.includes(want)) continue;
      const f = raw.split(',').map(clean);
      if (f[0] === zone && f[1].slice(0, 16) === want && f[3] !== '') { line = f.join(','); c = f; break; }
    }
    const rrp = c ? Number(c[3]) : NaN;
    if (!Number.isFinite(rrp)) throw noData('AEMO has no price row for that interval in its monthly file.');
    return { startMs: start, endMs: end, value: rrp, unit: 'AUD/MWh', currency: 'AUD',
      market: step === 300000 ? 'regional dispatch price (5 minute)' : 'regional trading price (30 minute)', grainMin: step / 60000,
      source: { name: NAME, url }, raw: `${url} -> ${line}` };
  } catch (e) { throw wrapNet(e, NAME); }
}
