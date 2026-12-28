// Two public relays of the ENTSO-E day ahead record, no key. Each serves one static file per local day.
// Sweden SE1 to SE4: elprisetjustnu.se. Norway NO1 to NO5: hvakosterstrommen.no. Both say they take the
// prices from ENTSO-E in euro. Prices come as EUR per kWh with five decimals, so EUR/MWh to the cent.
// These are used only for dates the Nord Pool portal no longer shows, and never named as the operator's record.
//
// Two limits found by comparing every interval (docs/spikes/grid-history.md):
// 1. The Norwegian relay gives hourly rows even after 1 October 2025, when the market moved to 15 minute
//    prices. Those rows are averages it made, not published prices. On every hour compared they were within a
//    cent of the average of the four published quarter hour prices. So after that date the relay answers only a
//    time on the hour, the answer says it is an hourly average, and a quarter hour is still refused.
// 2. On the October 2024 clock change the Norwegian relay labelled NO1, NO3, NO4 and NO5 one hour late from
//    the repeated hour on. So a day file is used only if its rows run without a gap or overlap from the start
//    of the local day to its end, one row per interval.
import { getJson, ttlFor, cachedFresh } from '../../../lib/http.mjs';
import { noData, wrapNet, SourceError } from '../../../lib/errors.mjs';
import { localParts, localToUtc, localDateStr } from '../../../lib/time.mjs';
import { QUARTER_FROM } from './smard.mjs';

const TZ = 'Europe/Stockholm'; // Sweden and Norway keep the same clock
const SITES = {
  se: { host: 'https://www.elprisetjustnu.se', zones: new Set(['SE1', 'SE2', 'SE3', 'SE4']), name: 'elprisetjustnu.se, a relay of the ENTSO-E day ahead record', quarters: true },
  no: { host: 'https://www.hvakosterstrommen.no', zones: new Set(['NO1', 'NO2', 'NO3', 'NO4', 'NO5']), name: 'hvakosterstrommen.no, a relay of the ENTSO-E day ahead record', quarters: false },
};
const last = {};
async function gentle(host) {
  const wait = (last[host] || 0) + 350 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last[host] = Date.now();
}
function dayBounds(ms) {
  const p = localParts(TZ, ms);
  const n = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
  return [localToUtc(TZ, p.y, p.mo, p.d), localToUtc(TZ, n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate())];
}
const toMwh = (perKwh) => Math.round(perKwh * 100000) / 100;

const AVG_NOTE = 'This market has priced every 15 minutes since 1 October 2025. The 15 minute prices for that date are not open without a login, so this is the average price of the whole hour, as the relay publishes it. On the days compared it was within a cent of the average of the four quarter hour prices.';
async function dayRows(site, zone, ms, ttlMs, hourAvg = false) {
  const [a, b] = dayBounds(ms);
  const d = localDateStr(TZ, ms);
  const url = `${site.host}/api/v1/prices/${d.slice(0, 4)}/${d.slice(5)}_${zone}.json`;
  if (!cachedFresh(url, ttlMs)) await gentle(site.host);
  const { json } = await getJson(url, { ttlMs });
  if (!Array.isArray(json) || !json.length) throw noData('The relay has no prices for that day.');
  // Only the start times are read. On clock change days a row's end time can be written wrong (2024-10-27 has
  // a row from 02:00+02:00 to 03:00+01:00, two hours), while the start times are right.
  const step = json.length > 1 ? Date.parse(json[1].time_start) - Date.parse(json[0].time_start) : 0;
  const rows = json.map((x) => ({ s: Date.parse(x.time_start), v: x.EUR_per_kWh, x })).map((r) => ({ ...r, e: r.s + step }));
  // The day must be whole and in order: one row for every interval from the start of the local day to its end.
  const whole = (step === 900000 || step === 3600000) && rows.length === (b - a) / step
    && rows.every((r, i) => r.s === a + i * step && typeof r.v === 'number');
  if (!whole) throw noData('The relay file for that day has gaps or overlaps in its times, so it is not used.');
  // Before 1 October 2025 the published price was hourly, after it every 15 minutes. Anything else is not the published grain.
  const published = a >= QUARTER_FROM ? 900000 : 3600000;
  if (step !== published && !(hourAvg && step === 3600000)) {
    throw new SourceError('outofreach', 'This relay gives only hourly averages after the move to 15 minute prices, so it is not used for that date.');
  }
  return { url, rows, step, averaged: step !== published };
}

function make(key) {
  const site = SITES[key];
  const fn = async ({ zone, startMs, latest, nowMs }) => {
    if (!site.zones.has(zone)) throw noData(`This relay does not carry the ${zone} zone.`);
    try {
      // After the move to 15 minute prices this relay answers only a time on the hour, as an hourly average.
      if (!site.quarters && (latest ? nowMs : startMs) >= QUARTER_FROM && (latest || startMs % 3600000 !== 0)) {
        throw new SourceError('outofreach', 'This relay gives only hourly averages after the move to 15 minute prices, so it is not used for that date.');
      }
      if (latest) {
        for (const off of [0, -1]) {
          try {
            const d = await dayRows(site, zone, nowMs + off * 86400000, 300000);
            const r = d.rows.filter((x) => x.s <= nowMs).at(-1);
            if (r) return mk(r, d, site);
          } catch (e) { if (!(e instanceof SourceError) && e.status !== 404) throw e; }
        }
        throw noData('The relay has no recent published price for that zone.');
      }
      const d = await dayRows(site, zone, startMs, ttlFor(dayBounds(startMs)[1]), !site.quarters);
      const r = d.rows.find((x) => x.s <= startMs && startMs < x.e);
      if (!r) throw noData('The relay has no published price for that interval.');
      return mk(r, d, site);
    } catch (e) {
      if (e.status === 404) throw noData('The relay has no published file for that date.');
      throw wrapNet(e, 'The relay');
    }
  };
  Object.defineProperty(fn, 'name', { value: key === 'se' ? 'relaySe' : 'relayNo' });
  return fn;
}
export const relaySe = make('se');
export const relayNo = make('no');

function mk(r, d, site) {
  return { startMs: r.s, endMs: r.e, value: toMwh(r.v), unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: d.step / 60000,
    source: { name: d.averaged ? `${site.name} (hourly average)` : site.name, url: d.url }, ...(d.averaged ? { notes: [AVG_NOTE] } : {}), raw: `${d.url} -> ${JSON.stringify(r.x)} (EUR per kWh, times 1000 gives EUR/MWh)` };
}
