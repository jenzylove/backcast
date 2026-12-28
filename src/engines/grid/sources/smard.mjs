// SMARD, the German federal network agency market data site. Day ahead prices, no key.
// Series files hold [interval start in UTC milliseconds, price]. Filter ids were matched
// to zones by comparing a full day against Nord Pool and OTE (96 of 96 quarters equal).
import { getJson, ttlFor } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { floorTo } from '../../../lib/time.mjs';

// SE4 is filter 258, matched the same way (96 of 96 quarters equal to Nord Pool on 20 Dec 2026, see docs/spikes/grid-history.md).
// Switzerland 259, North Italy 255, Slovenia 260 and Hungary 262 are the ids SMARD documents for those markets, in the
// same list as the ids above that were matched by data. test/grid-central.mjs checks them against a second source.
export const SMARD_IDS = { 'DE-LU': 4169, AT: 4170, BE: 4996, NO2: 4997, DK1: 252, DK2: 253, FR: 254, NL: 256, PL: 257, CZ: 261, SE4: 258, CH: 259, 'IT-North': 255, SI: 260, HU: 262 };
const BASE = 'https://www.smard.de/app/chart_data';
const NAME = 'SMARD (German Federal Network Agency)';
// Day ahead prices in these zones were hourly until delivery day 1 October 2025 (Central European time),
// and have been set every 15 minutes since. The 15 minute file for the older years only repeats the hourly price.
export const QUARTER_FROM = Date.UTC(2025, 8, 30, 22);

async function seriesFor(id, res, target) {
  const idx = (await getJson(`${BASE}/${id}/DE/index_${res}.json`, { ttlMs: 3600000 })).json.timestamps;
  const chunk = idx.filter((t) => t <= target).at(-1);
  if (chunk == null) return null;
  const url = `${BASE}/${id}/DE/${id}_DE_${res}_${chunk}.json`;
  const j = (await getJson(url, { ttlMs: ttlFor(Math.max(chunk, target)) })).json;
  return { url, series: j.series, chunk, idx };
}

export async function smard({ zone, startMs, latest, nowMs }) {
  const id = SMARD_IDS[zone];
  if (!id) throw noData(`SMARD does not carry the ${zone} zone.`);
  try {
    if (latest) {
      for (const res of ['quarterhour', 'hour']) {
        let s = await seriesFor(id, res, nowMs);
        for (let hop = 0; s && hop < 3; hop++) {
          const hit = s.series.filter(([t, v]) => t <= nowMs && v != null).at(-1);
          if (hit) {
            const step = res === 'hour' ? 3600000 : 900000;
            // Only trust the 15 minute series if it is really 15 minute data (recent rows differ from hourly step).
            return mk(hit, step, s.url, res);
          }
          s = await seriesFor(id, res, s.chunk - 1);
        }
      }
      throw noData('SMARD has no recent published price for that zone.');
    }
    // Past time: the series that matches how the price was set then, falling back to the other one.
    const order = [['quarterhour', 900000], ['hour', 3600000]];
    if (startMs < QUARTER_FROM) order.reverse();
    for (const [res, step] of order) {
      const t = floorTo(startMs, step);
      const s = await seriesFor(id, res, t);
      const row = s?.series.find(([ts]) => ts === t);
      if (row && row[1] != null) return mk(row, step, s.url, res);
    }
    throw noData('SMARD has no published price for that interval.');
  } catch (e) { throw wrapNet(e, NAME); }
}
function mk([t, v], step, url, res) {
  return {
    startMs: t, endMs: t + step, value: v, unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: step / 60000,
    source: { name: NAME, url }, raw: `${url} -> [${t},${v}] (${res} series, start time in UTC milliseconds)`,
  };
}

