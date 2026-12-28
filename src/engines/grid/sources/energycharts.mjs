// Energy-Charts (Fraunhofer ISE). Fallback and cross check only, it often answers 503.
import { getJson } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
const NAME = 'Energy-Charts (Fraunhofer ISE)';
export async function energycharts({ zone, startMs, latest, nowMs }) {
  try {
    const t = latest ? nowMs : startMs;
    const url = `https://api.energy-charts.info/price?bzn=${zone}&start=${new Date(t - 86400000).toISOString().slice(0, 10)}&end=${new Date(t + 86400000).toISOString().slice(0, 10)}`;
    const { json } = await getJson(url, { ttlMs: 300000 });
    const ts = json.unix_seconds.map((s) => s * 1000);
    let i = -1;
    for (let k = 0; k < ts.length; k++) if (ts[k] <= t && json.price[k] != null) i = k;
    if (i < 0) throw noData('Energy-Charts has no published price for that interval.');
    const step = ts[i + 1] ? ts[i + 1] - ts[i] : 900000;
    if (!latest && t >= ts[i] + step) throw noData('Energy-Charts has no published price for that interval.');
    return { startMs: ts[i], endMs: ts[i] + step, value: json.price[i], unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: step / 60000,
      source: { name: NAME, url }, raw: `${url} -> ${ts[i]} ${json.price[i]}` };
  } catch (e) { throw wrapNet(e, NAME); }
}
