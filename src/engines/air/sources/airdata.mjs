// US EPA AirData pre generated daily AQI files (official, from the Air Quality System).
// Page: https://aqs.epa.gov/aqsweb/airdata/download_files.html
// daily_aqi_by_county_YYYY.zip columns: State Name, county Name, State Code, County Code, Date, AQI, Category,
//   Defining Parameter, Defining Site, Number of Sites Reporting
// daily_aqi_by_cbsa_YYYY.zip columns: CBSA, CBSA Code, Date, AQI, Category, Defining Parameter, Defining Site,
//   Number of Sites Reporting
// aqs_sites.zip gives each site's local name, address and city. Files are updated twice a year (June and December).
// A year file is fetched once, kept on disk, inflated once and kept in memory. Only the rows of the asked
// date are split into fields.
import { getBytes, DAY } from '../../../lib/http.mjs';
import { listZip, readEntry } from '../../../lib/zip.mjs';
import { splitCsvLine } from '../../../lib/csv.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { stateName } from '../states.mjs';

const BASE = 'https://aqs.epa.gov/aqsweb/airdata/';
export const AD_SOURCE = { name: 'US EPA AirData daily AQI (Air Quality System)', url: BASE + 'download_files.html' };
export const FIRST_YEAR = 1980;
const mem = new Map(); // url -> Buffer (inflated csv)
const MEM_MAX = 8;

async function csvBuf(file, ttlMs) {
  const url = BASE + file;
  if (mem.has(url)) return { buf: mem.get(url), url };
  let bytes;
  try { ({ bytes } = await getBytes(url, { ttlMs, timeoutMs: 25000 })); } catch (e) { throw wrapNet(e, 'EPA AirData'); }
  const ent = listZip(bytes).find((x) => x.name.endsWith('.csv'));
  const buf = readEntry(bytes, ent);
  // The site list is used by every answer, so it is never dropped. Year files are dropped oldest first.
  if (mem.size >= MEM_MAX) for (const k of mem.keys()) { if (!k.endsWith('aqs_sites.zip')) { mem.delete(k); break; } }
  mem.set(url, buf);
  return { buf, url };
}

const yearTtl = (year, nowMs) => (year >= new Date(nowMs).getUTCFullYear() - 1 ? DAY : 30 * DAY);

// All rows of one date. The date column is quoted, so the needle cannot match another column.
function rowsFor(buf, date) {
  const needle = Buffer.from(`"${date}"`);
  const out = [];
  let i = buf.indexOf(needle);
  while (i >= 0) {
    const s = buf.lastIndexOf(10, i) + 1;
    let e = buf.indexOf(10, i); if (e < 0) e = buf.length;
    out.push(splitCsvLine(buf.toString('utf8', s, e).replace(/\r$/, '')));
    i = buf.indexOf(needle, e);
  }
  return out;
}
// Newest date in a file (used to say how far the current year file reaches).
const lastDateCache = new Map();
function lastDate(buf, url) {
  if (lastDateCache.has(url)) return lastDateCache.get(url);
  let max = '';
  const re = /"(\d{4}-\d{2}-\d{2})"/g;
  const s = buf.toString('latin1');
  let m; while ((m = re.exec(s))) if (m[1] > max) max = m[1];
  lastDateCache.set(url, max);
  return max;
}

// EPA writes "Saint Louis" where people write "St. Louis", so both are read the same way.
const normCounty = (s) => s.toLowerCase().replace(/\bst\.?\s+/g, 'saint ').replace(/\bste\.?\s+/g, 'sainte ').replace(/\b(county|parish|borough|census area|municipio|city and borough)\b/g, '').replace(/[^a-z]/g, '');

// Coverage check without a row lookup: is this date inside the published files?
export async function covers(date, nowMs) {
  const y = +date.slice(0, 4);
  if (y < FIRST_YEAR) return { ok: false, last: null };
  const { buf, url } = await csvBuf(`daily_aqi_by_county_${y}.zip`, yearTtl(y, nowMs)).catch((e) => { if (e.kind === 'nodata') return {}; throw e; });
  if (!buf) return { ok: false, last: null };
  const last = lastDate(buf, url);
  return { ok: date <= last, last };
}

export async function countyDay({ state, county, date, nowMs }) {
  const y = +date.slice(0, 4);
  if (y < FIRST_YEAR) throw noData('EPA AirData daily files start in 1980.');
  const { buf, url } = await csvBuf(`daily_aqi_by_county_${y}.zip`, yearTtl(y, nowMs));
  const sn = (stateName(state) || state || '').toLowerCase();
  const rows = rowsFor(buf, date);
  const want = normCounty(county);
  const hits = rows.filter((f) => (!sn || f[0].toLowerCase() === sn) && normCounty(f[1]) === want);
  // With no state, a county name counts only when it is unique that day.
  const r = hits.length === 1 || (sn && hits.length) ? hits[0] : null;
  if (!r) {
    const last = lastDate(buf, url);
    if (date > last) throw Object.assign(noData('EPA has not yet published that date.'), { after: last });
    throw noData('EPA has no daily AQI for that county on that date.');
  }
  return { kind: 'county', name: `${r[1]} County, ${r[0]}`, county: r[1], stateName: r[0], stateCode: r[2], countyCode: r[3], date: r[4], aqi: +r[5], category: r[6], defining: r[7], site: r[8], sites: +r[9], url, last: lastDate(buf, url) };
}

// CBSA by city name and state, for example "Houston" and "TX" matches "Houston-Pasadena-The Woodlands, TX".
export async function cbsaDay({ city, state, date, nowMs, exactName = null }) {
  const y = +date.slice(0, 4);
  if (y < FIRST_YEAR) throw noData('EPA AirData daily files start in 1980.');
  const { buf, url } = await csvBuf(`daily_aqi_by_cbsa_${y}.zip`, yearTtl(y, nowMs));
  const rows = rowsFor(buf, date);
  const c = (city || '').toLowerCase();
  const r = rows.find((f) => {
    if (exactName) return f[0].toLowerCase() === exactName.toLowerCase();
    const [names, sts = ''] = f[0].split(/,\s*(?=[A-Z]{2}(?:-[A-Z]{2})*$)/);
    const cities = names.toLowerCase().split('-').map((x) => x.trim());
    return cities.includes(c) && (!state || sts.split('-').includes(state));
  });
  if (!r) {
    const last = lastDate(buf, url);
    if (date > last) throw Object.assign(noData('EPA has not yet published that date.'), { after: last });
    throw noData('EPA has no daily AQI for a metro area by that name on that date.');
  }
  return { kind: 'cbsa', name: r[0], cbsaCode: r[1], date: r[2], aqi: +r[3], category: r[4], defining: r[5], site: r[6], sites: +r[7], url, last: lastDate(buf, url) };
}

// Fetches the files most questions need, so the first request does not wait for them.
export async function warmAirdata(nowMs = Date.now()) {
  const y = new Date(nowMs).getUTCFullYear();
  for (const f of ['aqs_sites.zip', `daily_aqi_by_county_${y}.zip`, `daily_aqi_by_cbsa_${y}.zip`, `daily_aqi_by_county_${y - 1}.zip`, `daily_aqi_by_cbsa_${y - 1}.zip`]) {
    try { const { buf, url } = await csvBuf(f, f === 'aqs_sites.zip' ? 30 * DAY : yearTtl(y, nowMs)); if (f !== 'aqs_sites.zip') lastDate(buf, url); } catch { /* the request path reports it */ }
  }
}

// Site name for an AQS site id like "48-201-1035". Returns null if not found.
export async function siteInfo(id) {
  const m = /^(\d{2})-(\d{3})-(\d{4})$/.exec(id || '');
  if (!m) return null;
  let buf;
  try { ({ buf } = await csvBuf('aqs_sites.zip', 30 * DAY)); } catch { return null; }
  const needle = Buffer.from(`"${m[1]}","${m[2]}","${m[3]}"`);
  const i = buf.indexOf(needle);
  if (i < 0) return null;
  let e = buf.indexOf(10, i); if (e < 0) e = buf.length;
  const f = splitCsvLine(buf.toString('utf8', i, e).replace(/\r$/, ''));
  return { name: f[19] || null, address: f[20] || null, city: f[24] || null, county: f[23] || null };
}
