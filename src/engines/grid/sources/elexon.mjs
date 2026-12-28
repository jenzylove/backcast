// Elexon BMRS, Great Britain. Market Index Data (MID): the price of power traded in the hour
// ahead market, from the APX provider. N2EX rows carry no volume and a zero price, so they are skipped.
import { getJson } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { floorTo, isoZ } from '../../../lib/time.mjs';
const NAME = 'Elexon BMRS (Great Britain)';
export async function elexon({ zone, startMs, latest, nowMs }) {
  if (zone !== 'GB') throw noData(`Elexon only carries Great Britain, not ${zone}.`);
  try {
    const t = floorTo(latest ? nowMs : startMs, 1800000);
    const from = latest ? t - 6 * 3600000 : t - 1800000, to = t + 1800000;
    const url = `https://data.elexon.co.uk/bmrs/api/v1/balancing/pricing/market-index?from=${isoZ(from).slice(0, 16)}Z&to=${isoZ(to).slice(0, 16)}Z&format=json`;
    const { json } = await getJson(url, { ttlMs: latest ? 300000 : 7 * 86400000 });
    const rows = json.data.filter((r) => r.dataProvider === 'APXMIDP' && r.volume > 0).map((r) => ({ t: Date.parse(r.startTime), r }));
    const row = latest ? rows.filter((x) => x.t <= nowMs).sort((a, b) => a.t - b.t).at(-1) : rows.find((x) => x.t === t);
    if (!row) throw noData('Elexon has no traded market index price for that half hour.');
    return { startMs: row.t, endMs: row.t + 1800000, value: row.r.price, unit: 'GBP/MWh', currency: 'GBP', market: 'market index price (hour ahead traded)', grainMin: 30,
      source: { name: NAME, url }, raw: `${url} -> ${JSON.stringify(row.r)}`,
      notes: ['The day ahead record for Great Britain is public only for recent dates. This is the Elexon Market Index price, the volume weighted price of traded power for that half hour.'] };
  } catch (e) { throw wrapNet(e, NAME); }
}
