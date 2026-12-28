// Energi Data Service (Energinet, the Danish system operator). Day ahead prices, no key.
// DayAheadPrices holds 15 minute data from 2025-10-01. Older hours are in Elspotprices (hourly).
// The service allows about one call a minute from one address (it answers RemainingCalls: 0 after a single
// call, then 429 with Retry-After near 60 seconds). So one call fetches a whole Danish day for every area
// below and is cached, and while the minute is not over the service is not asked at all: the zone's chain
// moves on to its next source. Before this, each quarter hour asked its own window and the second zone of a
// country was refused for the limit, which is why SE4 looked out of reach while SE3 answered.
import { getJson, cachedFresh, ttlFor } from '../../../lib/http.mjs';
import { noData, wrapNet, unreachable } from '../../../lib/errors.mjs';
import { localParts, localDateStr } from '../../../lib/time.mjs';

export const EDS_AREAS = { 'DE-LU': 'DE', DK1: 'DK1', DK2: 'DK2', NO2: 'NO2', SE3: 'SE3', SE4: 'SE4' };
const NAME = 'Energi Data Service (Energinet)';
const CUT = Date.parse('2025-09-30T22:00:00Z');
const TZ = 'Europe/Copenhagen';
const GAP = 61000;

let nextOk = 0;
// The query's start and end are read as Danish local time, so a local date pair gives exactly that day.
function dayUrl(ms) {
  const d = localDateStr(TZ, ms);
  const p = localParts(TZ, ms);
  const n = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1)).toISOString().slice(0, 10);
  // Delivery days from 1 October 2025 are in the 15 minute table. Danish days start on CUT, so one test is enough.
  const old = ms < CUT;
  const ds = old ? 'Elspotprices' : 'DayAheadPrices';
  const tf = old ? 'HourUTC' : 'TimeUTC', vf = old ? 'SpotPriceEUR' : 'DayAheadPriceEUR';
  const filter = encodeURIComponent(JSON.stringify({ PriceArea: Object.values(EDS_AREAS) }));
  return { url: `https://api.energidataservice.dk/dataset/${ds}?start=${d}T00:00&end=${n}T00:00&filter=${filter}&sort=${tf}%20asc&limit=0`, tf, vf, step: old ? 3600000 : 900000, endGuess: Date.parse(n + 'T00:00:00Z') };
}
async function day(ms, ttlMs) {
  const u = dayUrl(ms);
  if (!cachedFresh(u.url, ttlMs)) {
    if (Date.now() < nextOk) throw unreachable('Energi Data Service allows about one call a minute, so it was not asked this time.');
    nextOk = Date.now() + GAP;
  }
  try {
    const { json } = await getJson(u.url, { ttlMs });
    return { ...u, records: json.records || [] };
  } catch (e) {
    if (e.status === 429) nextOk = Date.now() + GAP;
    throw e;
  }
}

export async function eds({ zone, startMs, latest, nowMs }) {
  const area = EDS_AREAS[zone];
  if (!area) throw noData(`Energi Data Service does not carry the ${zone} zone.`);
  try {
    if (latest) {
      const d = await day(nowMs, 300000);
      const row = rowsOf(d, area).filter((x) => x.t <= nowMs).at(-1);
      if (!row) throw noData('Energi Data Service has no recent published price for that zone.');
      return mk(row, d);
    }
    const d = await day(startMs, ttlFor(dayUrl(startMs).endGuess));
    const row = rowsOf(d, area).find((x) => x.t <= startMs && startMs < x.t + d.step);
    if (!row) throw noData('Energi Data Service has no published price for that interval.');
    return mk(row, d);
  } catch (e) { throw wrapNet(e, NAME); }
}
const rowsOf = (d, area) => d.records.filter((r) => r.PriceArea === area && r[d.vf] != null).map((r) => ({ t: Date.parse(r[d.tf] + 'Z'), v: r[d.vf], r }));
function mk(row, d) {
  return { startMs: row.t, endMs: row.t + d.step, value: row.v, unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: d.step / 60000,
    source: { name: NAME, url: d.url }, raw: `${d.url} -> ${JSON.stringify(row.r)}` };
}
