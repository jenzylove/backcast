// Nord Pool data portal, day ahead prices. No key, but only a rolling window of recent days is open (measured at
// 62 days on 25 Dec 2026, see docs/spikes/grid-sources.md). Older dates answer 401 and that is never worked around.
import { getJson } from '../../../lib/http.mjs';
import { noData, wrapNet, SourceError } from '../../../lib/errors.mjs';
import { localDateStr, floorTo } from '../../../lib/time.mjs';
import { elexon } from './elexon.mjs';

export const NP_ZONES = new Set(['FI', 'SE1', 'SE2', 'SE3', 'SE4', 'DK1', 'DK2', 'NO1', 'NO2', 'NO3', 'NO4', 'NO5', 'FR', 'NL', 'PL', 'BE', 'AT', 'EE', 'LV', 'LT']);
const NAME = 'Nord Pool data portal';

async function day(zone, dateCet, ttl, cfg) {
  const url = `https://dataportal-api.nordpoolgroup.com/api/DayAheadPrices?date=${dateCet}&market=${cfg.market}&deliveryArea=${cfg.area || zone}&currency=${cfg.currency}`;
  const r = await getJson(url, { ttlMs: ttl }).catch((e) => {
    if (e instanceof SyntaxError) return { json: null };
    throw e;
  });
  return { url, j: r.json };
}

const EUR = { market: 'DayAhead', currency: 'EUR' };
const GBP = { market: 'N2EX_DayAhead', currency: 'GBP', area: 'UK' };

export async function nordpool({ zone, startMs, latest, nowMs }) {
  if (!NP_ZONES.has(zone)) throw noData(`Nord Pool does not carry the ${zone} zone.`);
  return portal({ zone, startMs, latest, nowMs }, EUR);
}

// Great Britain, N2EX day ahead auction, hourly, in pounds. The Elexon Market Index price for the asked half hour
// is read beside it and carried in `marketIndex`. When the portal does not answer, the chain moves on to Elexon.
export async function n2ex({ zone, startMs, latest, nowMs }) {
  if (zone !== 'GB') throw noData(`The N2EX day ahead auction only carries Great Britain, not ${zone}.`);
  const r = await portal({ zone, startMs, latest, nowMs }, GBP);
  let marketIndex = null;
  try {
    const e = await elexon({ zone, startMs: latest ? undefined : floorTo(startMs, 1800000), latest, nowMs });
    marketIndex = { value: e.value, unit: e.unit, startMs: e.startMs, endMs: e.endMs, source: e.source, raw: e.raw };
  } catch { /* the field stays empty */ }
  return { ...r, operator: 'N2EX day ahead auction', marketIndex,
    notes: ['This is the N2EX day ahead auction price for the hour. The Elexon Market Index price for the half hour is in the market_index fields.'] };
}

async function portal({ zone, startMs, latest, nowMs }, cfg) {
  try {
    if (latest) {
      for (const off of [1, 0, -1]) {
        const date = localDateStr('Europe/Oslo', nowMs + off * 86400000);
        const { url, j } = await day(zone, date, 600000, cfg);
        const rows = (j?.multiAreaEntries || []).filter((e) => Date.parse(e.deliveryStart) <= nowMs && e.entryPerArea?.[cfg.area || zone] != null);
        if (rows.length) return mk(rows.at(-1), zone, url, cfg);
      }
      throw noData('Nord Pool has no recent published price for that zone.');
    }
    // Delivery day is a central European date; the day starting 23:00 or 22:00 UTC belongs to the next date.
    const date = localDateStr('Europe/Oslo', startMs);
    const { url, j } = await day(zone, date, 7 * 86400000, cfg);
    if (!j) throw noData('Nord Pool has no published price for that day.');
    const row = j.multiAreaEntries.find((e) => Date.parse(e.deliveryStart) <= startMs && startMs < Date.parse(e.deliveryEnd));
    if (!row || row.entryPerArea?.[cfg.area || zone] == null) throw noData('Nord Pool has no published price for that interval.');
    return mk(row, zone, url, cfg);
  } catch (e) {
    if (e.status === 401) throw new SourceError('outofreach', 'Nord Pool only shows its most recent days without a login, so that date is out of reach.');
    throw wrapNet(e, NAME);
  }
}
function mk(e, zone, url, cfg) {
  const s = Date.parse(e.deliveryStart), en = Date.parse(e.deliveryEnd);
  return { startMs: s, endMs: en, value: e.entryPerArea[cfg.area || zone], unit: `${cfg.currency}/MWh`, currency: cfg.currency, market: 'day ahead', grainMin: (en - s) / 60000,
    source: { name: NAME, url }, raw: `${url} -> ${JSON.stringify(e)}` };
}
