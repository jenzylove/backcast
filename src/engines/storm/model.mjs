// Forecast figures for every place: the Open-Meteo weather model forecast (its "best match" blend of national
// weather models, for the US mostly NOAA models), hourly wind gusts at 10 metres, precipitation and weather code.
// Modelled forecast figures, not an official warning. Docs: https://open-meteo.com/en/docs
// One request serves a whole list of points. A copy is kept for 15 minutes, and the last good copy for 6 hours
// for when the service is slow; an answer built on that older copy says so.
import { getJson } from '../../lib/http.mjs';
import { SourceError, unreachable } from '../../lib/errors.mjs';
import { deadline, windowFigures } from './nws.mjs';

const FC = 'https://api.open-meteo.com/v1/forecast';
export const MODEL_SOURCE = { name: 'Open-Meteo weather model forecast', url: 'https://open-meteo.com/en/docs' };
export const MODEL_MS = 1400; // the longest a request waits for the model service
const FRESH_MS = 15 * 60000, KEEP_MS = 6 * 3600000;
// 11 days from today's midnight always reach 240 hours past the current hour.
const DAYS = 11;

const memo = new Map(); // "lat,lon" -> { ms, series }
const key = (p) => `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
export const modelUrl = (pts) => `${FC}?latitude=${pts.map((p) => p.lat.toFixed(3)).join(',')}&longitude=${pts.map((p) => p.lon.toFixed(3)).join(',')}&hourly=wind_gusts_10m,precipitation,weather_code&wind_speed_unit=kmh&precipitation_unit=mm&timezone=GMT&forecast_days=${DAYS}`;

// Hourly values at time t cover the hour before t: precipitation is the sum over [t - 1 hour, t), the gust the
// highest in that hour and the weather code the most severe weather in that hour.
function toSeries(h) {
  const gusts = [], rain = [], codes = [];
  (h.time || []).forEach((t, i) => {
    const end = Date.parse(t + 'Z'), start = end - 3600000;
    if (h.wind_gusts_10m?.[i] != null) gusts.push({ start, end, value: h.wind_gusts_10m[i] });
    if (h.precipitation?.[i] != null) rain.push({ start, end, value: h.precipitation[i] });
    if (h.weather_code?.[i] != null) codes.push({ start, end, value: h.weather_code[i] });
  });
  return { gusts, rain, codes };
}

// pts: [{ lat, lon }]. Returns [{ series, url, ms, old }] in the same order; old is true when the last good copy
// (over 15 minutes old) was used because the service did not answer in time. Throws when nothing can be given.
export async function modelSeries(pts, { waitMs = MODEL_MS } = {}) {
  const now = Date.now();
  const out = pts.map((p) => { const m = memo.get(key(p)); return m && now - m.ms < FRESH_MS ? { ...m, old: false } : null; });
  const need = [...new Set(pts.filter((_, i) => !out[i]).map(key))];
  if (need.length) {
    const asked = need.map((k) => { const [lat, lon] = k.split(',').map(Number); return { lat, lon }; });
    const url = modelUrl(asked);
    try {
      const { json } = await deadline(getJson(url, { ttlMs: FRESH_MS, timeoutMs: 5000 }), waitMs, 'The weather model service');
      const list = Array.isArray(json) ? json : [json];
      list.forEach((j, i) => { if (j && j.hourly && asked[i]) memo.set(need[i], { ms: Date.now(), series: toSeries(j.hourly), url: modelUrl([asked[i]]) }); });
      if (memo.size > 3000) for (const k of [...memo.keys()].slice(0, 500)) memo.delete(k);
    } catch (e) { if (!(e instanceof SourceError)) e = unreachable('The weather model service could not be reached.'); if (!pts.some((p) => memo.has(key(p)))) throw e; }
    pts.forEach((p, i) => {
      if (out[i]) return;
      const m = memo.get(key(p));
      if (m && Date.now() - m.ms < KEEP_MS) out[i] = { ...m, old: Date.now() - m.ms >= FRESH_MS };
    });
  }
  if (!out.some(Boolean)) throw unreachable('The weather model service gave an empty reply.');
  return out;
}

// Weather codes (WMO 4677 as used by Open-Meteo): 95 thunderstorm, 96 and 99 thunderstorm with hail.
// Returns { gust, total, max24, gustUntil, rainUntil, thunderHours, hailHours } for the window.
export function modelFigures(series, winStart, winEnd) {
  const f = windowFigures(series.gusts, series.rain, winStart, winEnd);
  let thunder = 0, hail = 0, anyCode = false;
  for (const c of series.codes || []) {
    if (!(c.start < winEnd && c.end > winStart)) continue;
    anyCode = true;
    if (c.value >= 95) thunder++;
    if (c.value === 96 || c.value === 99) hail++;
  }
  return { ...f, thunderHours: anyCode ? thunder : null, hailHours: anyCode ? hail : null };
}
