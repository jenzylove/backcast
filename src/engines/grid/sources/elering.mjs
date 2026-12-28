// Elering, the Estonian system operator. Its open dashboard republishes the Nord Pool day ahead prices for
// Finland, Estonia, Latvia and Lithuania, no key. Hourly rows until the delivery day of 1 October 2025, every
// 15 minutes since. Proven equal to the Nord Pool portal at every interval on three days in Oct to Dec 2026
// (see docs/spikes/grid-history.md). Rows are [UTC seconds, EUR/MWh].
import { getJson, ttlFor, cachedFresh } from '../../../lib/http.mjs';
import { noData, wrapNet, SourceError } from '../../../lib/errors.mjs';
import { localParts, localToUtc, floorTo } from '../../../lib/time.mjs';
import { QUARTER_FROM } from './smard.mjs';

const AREAS = { FI: 'fi', EE: 'ee', LV: 'lv', LT: 'lt' };
const NAME = 'Elering (Estonian system operator)';
const TZ = 'Europe/Tallinn';

// Gentle: at most about three calls a second to this host.
let lastCall = 0;
async function gentle() {
  const wait = lastCall + 350 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

// One file per local delivery day in Tallinn time, so every question about that day reuses the same copy.
function dayBounds(ms) {
  const p = localParts(TZ, ms);
  const a = localToUtc(TZ, p.y, p.mo, p.d);
  const n = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
  const b = localToUtc(TZ, n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate());
  return [a, b];
}
async function day(ms, ttlMs) {
  const [a, b] = dayBounds(ms);
  // The end of the range is inclusive at this service, so stop one second before the next day.
  const url = `https://dashboard.elering.ee/api/nps/price?start=${new Date(a).toISOString()}&end=${new Date(b - 1000).toISOString()}`;
  if (!cachedFresh(url, ttlMs)) await gentle();
  const { json } = await getJson(url, { ttlMs });
  return { url, a, b, data: json?.data || {} };
}
const stepAt = (t) => (t >= QUARTER_FROM ? 900000 : 3600000);

export async function elering({ zone, startMs, latest, nowMs }) {
  const area = AREAS[zone];
  if (!area) throw noData(`Elering does not carry the ${zone} zone.`);
  try {
    if (latest) {
      for (const off of [0, -1]) {
        const d = await day(nowMs + off * 86400000, 300000);
        const rows = (d.data[area] || []).filter((x) => x.price != null && x.timestamp * 1000 <= nowMs);
        if (rows.length) return mk(rows.at(-1), d.url);
      }
      throw noData('Elering has no recent published price for that zone.');
    }
    const d = await day(startMs, ttlFor(dayBounds(startMs)[1]));
    const rows = (d.data[area] || []).filter((x) => x.price != null);
    // An empty past day means Elering's record does not reach that far back for this zone.
    if (!rows.length && d.b <= nowMs) throw new SourceError('outofreach', 'Elering does not hold prices for that zone on that date.');
    const t = floorTo(startMs, stepAt(startMs));
    const row = rows.find((x) => x.timestamp * 1000 === t);
    if (!row) throw noData('Elering has no published price for that interval.');
    return mk(row, d.url);
  } catch (e) { throw wrapNet(e, NAME); }
}
function mk(x, url) {
  const t = x.timestamp * 1000, step = stepAt(t);
  return { startMs: t, endMs: t + step, value: x.price, unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: step / 60000,
    source: { name: NAME, url }, raw: `${url} -> ${JSON.stringify(x)} (start time in UTC seconds)` };
}
