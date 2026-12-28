// US National Weather Service reads: live alerts, the zone lists, zone shapes, point lookups and grid forecasts.
// Docs: https://www.weather.gov/documentation/services-web-api . Public, no key. Our generic User-Agent from lib/http.mjs.
import { getJson, DAY } from '../../lib/http.mjs';
import { SourceError, unreachable, noData } from '../../lib/errors.mjs';

const API = 'https://api.weather.gov';
export const NWS_SOURCE = { name: 'US National Weather Service', url: 'https://api.weather.gov' };
export const CAP_MS = 6000; // the longest a request waits for any one upstream call

// Stop waiting after ms. The fetch itself may finish later and still fill the disk cache.
export function deadline(promise, ms, what) {
  let t;
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    new Promise((_, rej) => { t = setTimeout(() => rej(unreachable(`${what} did not answer in time.`)), ms); }),
  ]);
}
function wrap(e, what) {
  if (e instanceof SourceError) return e;
  if (e && e.status === 404) return noData(`${what} has nothing for that.`);
  return unreachable(`${what} could not be reached.`);
}

// A small map that drops its oldest entry past a cap.
export class Capped extends Map {
  constructor(cap) { super(); this.cap = cap; }
  set(k, v) { if (this.has(k)) this.delete(k); super.set(k, v); while (this.size > this.cap) this.delete(this.keys().next().value); return this; }
}

export const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9;]+/g, ' ').replace(/\s*;\s*/g, ';').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- zone lists
let zoneState = null; // { byId: Map, byName: Map(norm name -> [zone]), all: [] }
let zonePending = null;
async function readList(type) {
  const url = `${API}/zones?type=${type}`;
  let json;
  try { ({ json } = await getJson(url, { ttlMs: DAY, timeoutMs: 25000 })); }
  catch (e) {
    try { ({ json } = await getJson(url, { ttlMs: 365 * DAY, timeoutMs: 25000 })); } // an older copy on disk, if any
    catch { throw wrap(e, 'The weather service zone list'); }
  }
  return (json.features || []).map((f) => {
    const p = f.properties || {};
    return { id: p.id, name: p.name, state: p.state || null, type: type === 'county' ? 'county' : (p.type || 'public'), cwa: (p.cwa || [])[0] || p.gridIdentifier || null, tz: (p.timeZone || [])[0] || null };
  }).filter((z) => z.id && z.name);
}
export function loadZones() {
  if (zoneState) return Promise.resolve(zoneState);
  if (!zonePending) {
    zonePending = Promise.all([readList('forecast'), readList('county')]).then(([fz, cz]) => {
      const byId = new Map(), byName = new Map();
      for (const z of [...fz, ...cz]) {
        if (!byId.has(z.id)) byId.set(z.id, z);
        const k = norm(z.name);
        if (!byName.has(k)) byName.set(k, []);
        byName.get(k).push(z);
      }
      zoneState = { byId, byName, names: [...byName.keys()] };
      return zoneState;
    }).finally(() => { zonePending = null; });
  }
  return zonePending;
}
export const zonesReady = () => zoneState;

// ---------------------------------------------------------------- live alerts
let alertCache = null; // { ms, list }
let alertPending = null;
const ALERTS_TTL = 60000;
function trimAlert(f) {
  const p = f.properties || {};
  const t = (s) => (s ? Date.parse(s) : null);
  let geometry = null;
  if (f.geometry && f.geometry.type === 'Polygon' && JSON.stringify(f.geometry.coordinates).length < 40000) geometry = f.geometry.coordinates;
  return {
    id: p.id, event: p.event, severity: p.severity, certainty: p.certainty, urgency: p.urgency,
    onset: p.onset || null, ends: p.ends || null, expires: p.expires || null, effective: p.effective || null,
    startMs: t(p.onset) ?? t(p.effective), endMs: t(p.ends) ?? t(p.expires),
    headline: p.headline || null, areaDesc: p.areaDesc || '', areaNorm: norm(p.areaDesc),
    ugc: p.geocode?.UGC || [], same: p.geocode?.SAME || [], status: p.status, messageType: p.messageType,
    sender: p.senderName || null, url: p['@id'] || (p.id ? `${API}/alerts/${p.id}` : null), geometry,
  };
}
const ALERTS_KEEP = 10 * 60000; // a copy this old may still be served while a fresh read runs
export const ALERTS_STALE_NOTE = 5 * 60000; // past this age the answer says when the copy was read
function refreshAlerts() {
  if (!alertPending) {
    alertPending = getJson(`${API}/alerts/active`, { ttlMs: ALERTS_TTL - 5000, timeoutMs: CAP_MS })
      .then(({ json }) => { alertCache = { ms: Date.now(), list: (json.features || []).map(trimAlert) }; return alertCache; })
      .finally(() => { alertPending = null; });
    alertPending.catch(() => {});
  }
  return alertPending;
}
// Returns { list, ms (when read), stale }. The feed is 4 to 5 MB and takes 1 to 3 seconds, so a request never waits
// for it when a copy under 10 minutes old is held: that copy is used and a fresh read starts in the background.
// stale is true when the copy used is over 5 minutes old. Throws when no copy is held and the feed cannot be read.
export async function liveAlerts(nowMs = Date.now()) {
  const age = alertCache ? Date.now() - alertCache.ms : Infinity;
  if (age < ALERTS_TTL) return { ...alertCache, stale: false };
  if (age < ALERTS_KEEP) { refreshAlerts(); return { ...alertCache, stale: age > ALERTS_STALE_NOTE }; }
  try { const c = await deadline(refreshAlerts(), CAP_MS + 500, 'The weather service alert feed'); return { ...c, stale: false }; }
  catch (e) { throw wrap(e, 'The weather service alert feed'); }
}
// Keeps the alert copy fresh in the background once started (from warm). The timer does not hold the process open.
let refreshTimer = null;
export function keepAlertsFresh(everyMs = 50000) {
  if (refreshTimer) return;
  refreshTimer = setInterval(() => { refreshAlerts(); }, everyMs);
  if (refreshTimer.unref) refreshTimer.unref();
}
// The alert feed for one point (handles marine zones too). Used for coordinates the grid does not cover.
export async function alertsAtPoint(lat, lon) {
  const url = `${API}/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`;
  try { const { json } = await deadline(getJson(url, { ttlMs: ALERTS_TTL, timeoutMs: CAP_MS }), CAP_MS, 'The weather service alert feed'); return (json.features || []).map(trimAlert); }
  catch (e) { throw wrap(e, 'The weather service alert feed'); }
}

// ---------------------------------------------------------------- shapes and points
function ringArea(r) { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); }
function inside(pt, rings) {
  let c = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
export const pointInPolygon = inside;
function centroid(r) {
  let a = 0, x = 0, y = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    a += f; x += (r[j][0] + r[i][0]) * f; y += (r[j][1] + r[i][1]) * f;
  }
  if (!a) return r[0];
  return [x / (3 * a), y / (3 * a)];
}
// A point surely inside the zone: the centroid of its largest part when that is inside, else the middle of
// the widest crossing of a few horizontal lines through the part. Returns [lon, lat] or null.
export function interiorPoint(geometry) {
  if (!geometry) return null;
  const polys = [];
  const take = (g) => {
    if (!g) return;
    if (g.type === 'Polygon') polys.push(g.coordinates);
    else if (g.type === 'MultiPolygon') polys.push(...g.coordinates);
    else if (g.type === 'GeometryCollection') (g.geometries || []).forEach(take);
  };
  take(geometry);
  if (!polys.length) return null;
  const poly = polys.reduce((a, b) => (ringArea(b[0]) > ringArea(a[0]) ? b : a));
  const c = centroid(poly[0]);
  if (inside(c, poly)) return c;
  const ys = poly[0].map((p) => p[1]);
  const lo = Math.min(...ys), hi = Math.max(...ys);
  let best = null;
  for (const f of [0.5, 0.35, 0.65, 0.2, 0.8, 0.43, 0.57]) {
    const y = c[1] && f === 0.5 ? c[1] : lo + (hi - lo) * f;
    const xs = [];
    for (const r of poly) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > y) !== (yj > y)) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const w = xs[k + 1] - xs[k];
      if (!best || w > best.w) best = { w, p: [(xs[k] + xs[k + 1]) / 2, y] };
    }
  }
  return best && inside(best.p, poly) ? best.p : null;
}

const zonePointCache = new Capped(6000); // zone id -> { lat, lon } | null. Shapes do not change.
export async function zonePoint(id) {
  if (zonePointCache.has(id)) return zonePointCache.get(id);
  const zs = zoneState;
  const kinds = id[2] === 'C' ? ['county'] : (zs && zs.byId.has(id) ? ['forecast'] : ['fire', 'forecast']);
  let geom = null, lastErr = null;
  for (const k of kinds) {
    try {
      const { json } = await deadline(getJson(`${API}/zones/${k}/${id}`, { ttlMs: 60 * DAY, timeoutMs: CAP_MS }), CAP_MS, 'The weather service zone shape');
      geom = json.geometry; break;
    } catch (e) { lastErr = e; }
  }
  if (!geom) {
    if (lastErr && lastErr.status === 404) { zonePointCache.set(id, null); return null; }
    throw wrap(lastErr, 'The weather service zone shape');
  }
  const p = interiorPoint(geom);
  const v = p ? { lat: p[1], lon: p[0] } : null;
  zonePointCache.set(id, v);
  return v;
}

const idOf = (u) => (u ? String(u).split('/').pop() : null);
const pointCache = new Capped(4000); // "lat,lon" -> info | null (null: the service has no grid there)
// Returns { forecastZone, county, fireZone, gridUrl, tz, city, state } or null when the service covers no grid there.
export async function pointInfo(lat, lon) {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (pointCache.has(key)) return pointCache.get(key);
  let json;
  try { ({ json } = await deadline(getJson(`${API}/points/${key}`, { ttlMs: 30 * DAY, timeoutMs: CAP_MS }), CAP_MS, 'The weather service point lookup')); }
  catch (e) {
    if (e && e.status === 404) { pointCache.set(key, null); return null; }
    throw wrap(e, 'The weather service point lookup');
  }
  const p = json.properties || {};
  const rl = p.relativeLocation?.properties || {};
  const v = { forecastZone: idOf(p.forecastZone), county: idOf(p.county), fireZone: idOf(p.fireWeatherZone), gridUrl: p.forecastGridData || null, tz: p.timeZone || null, city: rl.city || null, state: rl.state || null };
  pointCache.set(key, v);
  return v;
}

// ---------------------------------------------------------------- grid forecast
function durMs(d) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(d || '');
  if (!m) return null;
  return ((+m[1] || 0) * 24 * 60 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 60000;
}
function series(s) {
  if (!s || !Array.isArray(s.values)) return null;
  return s.values.map((v) => {
    const [a, d] = String(v.validTime).split('/');
    const start = Date.parse(a), len = durMs(d);
    return v.value == null || !Number.isFinite(start) || !len ? null : { start, end: start + len, value: v.value };
  }).filter(Boolean);
}
const GUST_FACTOR = { 'wmoUnit:km_h-1': 1, 'wmoUnit:m_s-1': 3.6, 'wmoUnit:kn': 1.852, 'wmoUnit:mi_h-1': 1.609344 };
const RAIN_FACTOR = { 'wmoUnit:mm': 1, 'wmoUnit:cm': 10, 'wmoUnit:m': 1000, 'wmoUnit:in': 25.4 };

// Figures from series of { start, end, value } already in km/h and mm.
// gust: the highest gust of any period that overlaps the window. Precipitation: each period spread evenly over
// its hours, cut to the window, summed; the largest 24 hour total uses a running sum of whole hours.
export function windowFigures(gusts, rain, winStart, winEnd) {
  const out = { gust: null, total: null, max24: null, gustUntil: null, rainUntil: null };
  if (gusts && gusts.length) {
    let g = null, until = null;
    for (const p of gusts) if (p.start < winEnd && p.end > winStart) { if (g == null || p.value > g) g = p.value; until = Math.max(until ?? 0, p.end); }
    out.gust = g; out.gustUntil = until;
  }
  if (rain && rain.length) {
    const H = Math.round((winEnd - winStart) / 3600000);
    const hours = new Array(H).fill(0);
    let any = false, until = null;
    for (const p of rain) {
      if (!(p.start < winEnd && p.end > winStart)) continue;
      any = true; until = Math.max(until ?? 0, p.end);
      const rate = p.value / (p.end - p.start);
      for (let h = Math.max(0, Math.floor((p.start - winStart) / 3600000)); h < H; h++) {
        const hs = winStart + h * 3600000, he = hs + 3600000;
        if (hs >= p.end) break;
        const ov = Math.min(he, p.end) - Math.max(hs, p.start);
        if (ov > 0) hours[h] += rate * ov;
      }
    }
    if (any) {
      out.total = hours.reduce((a, b) => a + b, 0);
      if (H <= 24) out.max24 = out.total;
      else { let run = hours.slice(0, 24).reduce((a, b) => a + b, 0), best = run; for (let i = 24; i < H; i++) { run += hours[i] - hours[i - 24]; if (run > best) best = run; } out.max24 = best; }
      out.rainUntil = until;
    }
  }
  return out;
}

const gridCache = new Capped(150); // grid url -> { ms, gusts, rain, updated }
export async function gridSeries(gridUrl) {
  const c = gridCache.get(gridUrl);
  if (c && Date.now() - c.ms < 30 * 60000) return c;
  let json;
  try { ({ json } = await deadline(getJson(gridUrl, { ttlMs: 30 * 60000, timeoutMs: CAP_MS }), CAP_MS, 'The weather service grid forecast')); }
  catch (e) { throw wrap(e, 'The weather service grid forecast'); }
  const p = json.properties || {};
  const gf = GUST_FACTOR[p.windGust?.uom], rf = RAIN_FACTOR[p.quantitativePrecipitation?.uom];
  const gusts = gf ? (series(p.windGust) || []).map((x) => ({ ...x, value: x.value * gf })) : null;
  const rain = rf ? (series(p.quantitativePrecipitation) || []).map((x) => ({ ...x, value: x.value * rf })) : null;
  const v = { ms: Date.now(), gusts, rain, updated: p.updateTime || null };
  gridCache.set(gridUrl, v);
  return v;
}

// A small pool so a long list of areas does not open dozens of calls at once.
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = { ok: true, v: await fn(items[k], k) }; } catch (e) { out[k] = { ok: false, e }; } }
  }));
  return out;
}
