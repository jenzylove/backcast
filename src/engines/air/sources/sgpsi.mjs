// Singapore National Environment Agency PSI, through data.gov.sg (official, no key).
// https://api-open.data.gov.sg/v2/real-time/api/psi , optional ?date=YYYY-MM-DD (Singapore calendar day,
// one item per hour) or ?date=YYYY-MM-DDTHH:mm:ss. Timestamps carry +08:00. Readings by region:
// north, south, east, west, central. Records found from 2017 onward (2016 and earlier answer "not found").
import { getJson, DAY } from '../../../lib/http.mjs';
import { noData, unreachable, wrapNet } from '../../../lib/errors.mjs';

export const SG_SOURCE = { name: 'Singapore National Environment Agency PSI, via data.gov.sg', url: 'https://api-open.data.gov.sg/v2/real-time/api/psi' };
export const REGIONS = ['north', 'south', 'east', 'west', 'central'];
// Older records (before about 2020) also carry a 'national' figure.

async function call(url, ttlMs) {
  let json;
  try { ({ json } = await getJson(url, { ttlMs, timeoutMs: 15000 })); }
  catch (e) { if (e.status === 404) throw noData('NEA has no PSI reading for that date.'); throw wrapNet(e, 'data.gov.sg'); }
  if (json.code === 17 || (json.data && !json.data.items?.length)) throw noData('NEA has no PSI reading for that date.');
  if (json.code !== 0 || !json.data) throw unreachable('data.gov.sg gave an unexpected reply.');
  return json.data.items;
}

// sgDate: YYYY-MM-DD in Singapore time, or null for the latest. sgHour: 0 to 23 or null (last reading of the day).
export async function psi({ sgDate = null, sgHour = null, nowMs }) {
  if (sgDate && sgDate < '2017-01-01') throw noData('The PSI record on data.gov.sg starts in 2017.');
  const url = sgDate ? `${SG_SOURCE.url}?date=${sgDate}` : SG_SOURCE.url;
  const old = sgDate && nowMs - Date.parse(sgDate + 'T23:59:59+08:00') > 2 * DAY;
  const items = await call(url, old ? 30 * DAY : 5 * 60000);
  let item;
  if (sgHour != null) item = items.find((x) => +x.timestamp.slice(11, 13) === sgHour && x.timestamp.slice(0, 10) === sgDate);
  else item = items.filter((x) => !sgDate || x.timestamp.slice(0, 10) === sgDate).sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))[0];
  if (!item) throw noData('NEA has no PSI reading for that hour.');
  const r = item.readings;
  return { timestamp: item.timestamp, updated: item.updatedTimestamp, psi24: r.psi_twenty_four_hourly, pm25_24: r.pm25_twenty_four_hourly, pm10_24: r.pm10_twenty_four_hourly, o3_8h: r.o3_eight_hour_max, no2_1h: r.no2_one_hour_max, so2_24: r.so2_twenty_four_hourly, co_8h: r.co_eight_hour_max, url };
}
