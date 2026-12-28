// aWATTar. Hourly day ahead price for the German and the Austrian zone, no key. Used as a cross check and a fallback.
import { getJson } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { floorTo } from '../../../lib/time.mjs';
const NAME = 'aWATTar';
export async function awattar({ zone, startMs, latest, nowMs }) {
  const host = { 'DE-LU': 'api.awattar.de', AT: 'api.awattar.at' }[zone];
  if (!host) throw noData(`aWATTar is only used here for the German and Austrian zones, not ${zone}.`);
  try {
    const t = floorTo(latest ? nowMs : startMs, 3600000);
    const url = `https://${host}/v1/marketdata?start=${t - 3600000}&end=${t + 7200000}`;
    const { json } = await getJson(url, { ttlMs: latest ? 300000 : 7 * 86400000 });
    const row = json.data.find((r) => r.start_timestamp === t);
    if (!row) throw noData('aWATTar has no published price for that hour.');
    return { startMs: row.start_timestamp, endMs: row.end_timestamp, value: row.marketprice, unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: 60,
      source: { name: NAME, url }, raw: `${url} -> ${JSON.stringify(row)}` };
  } catch (e) { throw wrapNet(e, NAME); }
}
