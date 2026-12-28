// Open-Meteo: place search (GeoNames based) and the CAMS air quality model. Modelled, not measured.
// Docs: https://open-meteo.com/en/docs/air-quality-api and https://open-meteo.com/en/docs/geocoding-api
import { getJson, DAY } from '../../../lib/http.mjs';
import { noData, unreachable, wrapNet } from '../../../lib/errors.mjs';
import { stateName } from '../states.mjs';

const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const AQ = 'https://air-quality-api.open-meteo.com/v1/air-quality';
export const OM_SOURCE = { name: 'Open-Meteo air quality model (Copernicus CAMS)', url: 'https://open-meteo.com/en/docs/air-quality-api' };
const VARS = 'us_aqi,european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide';

// A few country names people write that differ from the place search's own country names.
const COUNTRY_ALIAS = { usa: 'united states', us: 'united states', 'u.s.': 'united states', uk: 'united kingdom', britain: 'united kingdom', england: 'united kingdom', scotland: 'united kingdom', wales: 'united kingdom', 'south korea': 'south korea', korea: 'south korea', uae: 'united arab emirates', 'czech republic': 'czechia', holland: 'netherlands', 'the netherlands': 'netherlands' };

// "St Paul" and "Saint Paul" are the same place. The place search knows some by one spelling only.
export const foldName = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
export async function geocode(name, opts = {}) {
  const first = await geocodeOnce(name, opts);
  if (first) return first;
  const alt = /^St\.?\s+/i.test(name) ? name.replace(/^St\.?\s+/i, 'Saint ') : /^Saint\s+/i.test(name) ? name.replace(/^Saint\s+/i, 'St ') : null;
  return alt ? geocodeOnce(alt, opts) : null;
}
async function geocodeOnce(name, { country = null, state = null } = {}) {
  const url = `${GEO}?name=${encodeURIComponent(name)}&count=20&language=en&format=json`;
  let json;
  try { ({ json } = await getJson(url, { ttlMs: 30 * DAY, timeoutMs: 12000 })); } catch (e) { throw wrapNet(e, 'The place search'); }
  let list = json.results || [];
  if (!list.length) return null;
  const c = country ? (COUNTRY_ALIAS[country.toLowerCase()] || country.toLowerCase()) : null;
  if (state) list = list.filter((r) => r.country_code === 'US' && (r.admin1 || '').toLowerCase() === (stateName(state) || '').toLowerCase());
  else if (c) list = list.filter((r) => (r.country || '').toLowerCase() === c || (r.country_code || '').toLowerCase() === c || (r.admin1 || '').toLowerCase() === c);
  if (!list.length) return null;
  // The search ranks by relevance; among exact name matches prefer populated places, largest first.
  // Names are compared with accents folded, so "Bogota" is Bogotá and "Zurich" is Zürich.
  const exact = list.filter((r) => foldName(r.name) === foldName(name) && /^PPL/.test(r.feature_code || ''));
  const pool = exact.length ? exact : list;
  const best = pool.slice().sort((a, b) => (b.population || 0) - (a.population || 0))[0];
  // Keep the search's first pick if it is a capital or big city and the population pick is tiny.
  return best;
}

function num(v) { return v == null || Number.isNaN(v) ? null : v; }

// when: { kind: 'now' } or { kind: 'utc', ms } (start of an hour, UTC). Returns values for that hour.
export async function modelHour(lat, lon, when, nowMs) {
  if (when.kind === 'now') {
    const url = `${AQ}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=${VARS}&timezone=GMT`;
    let json;
    try { ({ json } = await getJson(url, { ttlMs: 10 * 60000, timeoutMs: 15000 })); } catch (e) { throw wrapNet(e, 'The air quality model service'); }
    const c = json.current;
    if (!c || c.us_aqi == null) throw noData('The model has no value for that place right now.');
    return { ms: Date.parse(c.time + 'Z'), values: pick(c), url };
  }
  const d = new Date(when.ms).toISOString().slice(0, 10);
  if (d < '2013-01-01') throw noData('The model record starts in 2013.');
  const url = `${AQ}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&hourly=${VARS}&start_date=${d}&end_date=${d}&timezone=GMT`;
  let json;
  try { ({ json } = await getJson(url, { ttlMs: nowMs - when.ms > 3 * DAY ? 30 * DAY : 30 * 60000, timeoutMs: 15000 })); }
  catch (e) { if (e.status === 400) throw noData('The model has no record for that date.'); throw wrapNet(e, 'The air quality model service'); }
  const h = json.hourly;
  const i = h ? h.time.indexOf(new Date(when.ms).toISOString().slice(0, 13) + ':00') : -1;
  if (i < 0) throw noData('The model has no record for that hour.');
  const row = Object.fromEntries(Object.keys(h).map((k) => [k, h[k][i]]));
  if (row.us_aqi == null && row.pm2_5 == null) throw noData('The model has no record for that hour.');
  return { ms: when.ms, values: pick(row), url };
}

// Every hour of one UTC range (used for a whole local day).
export async function modelRange(lat, lon, startMs, endMs, nowMs) {
  const a = new Date(startMs).toISOString().slice(0, 10), b = new Date(endMs - 1).toISOString().slice(0, 10);
  if (a < '2013-01-01') throw noData('The model record starts in 2013.');
  const url = `${AQ}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&hourly=${VARS}&start_date=${a}&end_date=${b}&timezone=GMT`;
  let json;
  try { ({ json } = await getJson(url, { ttlMs: nowMs - endMs > 3 * DAY ? 30 * DAY : 30 * 60000, timeoutMs: 15000 })); }
  catch (e) { if (e.status === 400) throw noData('The model has no record for that date.'); throw wrapNet(e, 'The air quality model service'); }
  const h = json.hourly;
  if (!h) throw unreachable('The model service gave an empty reply.');
  const out = [];
  h.time.forEach((t, i) => {
    const ms = Date.parse(t + 'Z');
    if (ms >= startMs && ms < endMs) out.push({ ms, values: pick(Object.fromEntries(Object.keys(h).map((k) => [k, h[k][i]]))) });
  });
  return { hours: out.filter((x) => x.values.us_aqi != null), url };
}

function pick(r) {
  return {
    us_aqi: num(r.us_aqi), european_aqi: num(r.european_aqi), pm2_5: num(r.pm2_5), pm10: num(r.pm10),
    ozone: num(r.ozone), no2: num(r.nitrogen_dioxide), so2: num(r.sulphur_dioxide), co: num(r.carbon_monoxide),
  };
}
