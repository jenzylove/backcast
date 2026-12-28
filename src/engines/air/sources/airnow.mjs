// US EPA AirNow reporting area file (observed AQI, preliminary, not yet validated).
// Layout from the AirNow "Reporting Area" file fact sheet, https://docs.airnowapi.org/docs/ReportingAreaFactSheet.pdf :
// issue date | valid date | valid time | time zone | record sequence | data type | primary | reporting area |
// state code | latitude | longitude | pollutant | AQI value | AQI category | action day | discussion | forecast source
// Data type: F forecast, Y yesterday's observed maximum AQI, O hourly AQI observation. Primary Y marks the
// highest pollutant. The valid time of an O row is the end of the hour measured (8:00 covers 7:00 to 7:59).
// The latest file is in airnow/today/, and the last file of each day stays in airnow/YYYY/YYYYMMDD/.
import { getText, DAY } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';

export const AN_SOURCE = { name: 'US EPA AirNow reporting area observations', url: 'https://files.airnowtech.org/airnow/today/reportingarea.dat' };
const TZ = { EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8, HST: -10, AST: -4, ADT: -3, SST: -11, CHST: 10, UTC: 0, GMT: 0 };

function parse(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const f = line.split('|');
    if (f.length < 15) continue;
    if (f[5] !== 'O' && f[5] !== 'Y') continue;
    rows.push({ issue: f[0], valid: f[1], time: f[2], tz: f[3], seq: f[4], type: f[5], primary: f[6] === 'Y', area: f[7], state: f[8], lat: +f[9], lon: +f[10], pollutant: f[11], aqi: f[12] === '' ? null : +f[12], category: f[13], agency: f[16] || '' });
  }
  return rows;
}
const km = (a, b, c, d) => { const r = Math.PI / 180, x = (d - b) * r * Math.cos(((a + c) / 2) * r), y = (c - a) * r; return Math.sqrt(x * x + y * y) * 6371; };

async function load(url, ttlMs) {
  try { const { text } = await getText(url, { ttlMs, timeoutMs: 20000 }); return parse(text); }
  catch (e) { throw wrapNet(e, 'AirNow'); }
}

function nearestArea(rows, lat, lon, state, maxKm = 40, name = null) {
  const areas = new Map();
  for (const r of rows) { const k = r.area + '|' + r.state; if (!areas.has(k)) areas.set(k, r); }
  let best = null;
  // A reporting area named after the city (for example "Houston-Galveston-Brazoria") wins if it is within 80 km.
  if (name) {
    const plain = (s) => s.toLowerCase().replace(/\./g, '').replace(/^saint /, 'st ');
    const n = plain(name);
    for (const r of areas.values()) {
      if (state && r.state !== state) continue;
      const area = plain(r.area);
      const words = area.split(/[-\s/()]+/);
      const d = km(lat, lon, r.lat, r.lon);
      if ((area === n || area.split('-')[0] === n || (n.split(' ').length === 1 && words[0] === n)) && d <= 80 && (!best || d < best.d)) best = { ...r, d };
    }
    if (best) return best;
  }
  for (const r of areas.values()) {
    if (state && r.state !== state) continue;
    const d = km(lat, lon, r.lat, r.lon);
    if (d <= maxKm && (!best || d < best.d)) best = { ...r, d };
  }
  return best;
}
function mdy(s) { const [m, d, y] = s.split('/').map(Number); return { y: 2000 + y, m, d, iso: `${2000 + y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` }; }

function group(rows, area, state, type, validIso) {
  const g = rows.filter((r) => r.area === area && r.state === state && r.type === type && mdy(r.valid).iso === validIso && r.aqi != null);
  if (!g.length) return null;
  const prim = g.find((r) => r.primary) || g.slice().sort((a, b) => b.aqi - a.aqi)[0];
  const by = {};
  for (const r of g) by[r.pollutant] = r.aqi;
  return { primary: prim, by };
}

// Latest hourly observation for the reporting area nearest to the point.
export async function airnowNow(lat, lon, state, name = null) {
  const rows = await load(AN_SOURCE.url, 10 * 60000);
  const a = nearestArea(rows.filter((r) => r.type === 'O'), lat, lon, state, 40, name);
  if (!a) throw noData('No AirNow reporting area lies within 40 km of that place.');
  const g = group(rows, a.area, a.state, 'O', mdy(a.valid).iso);
  if (!g) throw noData('AirNow has no current reading for that area.');
  const p = g.primary;
  const v = mdy(p.valid);
  const [hh, mm] = (p.time || '0:00').split(':').map(Number);
  const off = TZ[(p.tz || '').toUpperCase()];
  const endUtc = off == null ? null : Date.UTC(v.y, v.m - 1, v.d, hh, mm) - off * 3600000;
  return { area: a.area, state: a.state, distKm: a.d, aqi: p.aqi, category: p.category, pollutant: p.pollutant, by: g.by, localEnd: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${p.tz}`, localDate: v.iso, endUtc, agency: p.agency, url: AN_SOURCE.url };
}

// Observed daily maximum AQI for a past local date: read from the last file of the next day ("Y" rows).
export async function airnowDay(lat, lon, state, dateIso, nowMs, name = null) {
  const next = new Date(Date.parse(dateIso + 'T00:00:00Z') + DAY);
  const nd = next.toISOString().slice(0, 10).replaceAll('-', '');
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10).replaceAll('-', '');
  if (nd > todayUtc) throw noData('The daily figure for that date is not complete yet.');
  const url = nd === todayUtc ? AN_SOURCE.url : `https://files.airnowtech.org/airnow/${nd.slice(0, 4)}/${nd}/reportingarea.dat`;
  const rows = await load(url, nd === todayUtc ? 10 * 60000 : 30 * DAY);
  const ys = rows.filter((r) => r.type === 'Y' && mdy(r.valid).iso === dateIso);
  const a = nearestArea(ys, lat, lon, state, 40, name);
  if (!a) throw noData('AirNow has no daily figure for an area near that place on that date.');
  const g = group(rows, a.area, a.state, 'Y', dateIso);
  if (!g) throw noData('AirNow has no daily figure for that area on that date.');
  return { area: a.area, state: a.state, distKm: a.d, aqi: g.primary.aqi, category: g.primary.category, pollutant: g.primary.pollutant, by: g.by, agency: g.primary.agency, url };
}
