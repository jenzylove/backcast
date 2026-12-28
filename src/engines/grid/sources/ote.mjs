// OTE, the Czech market operator. Public chart data behind its own website, no key.
// Point x counts quarter hours (or hours) from local midnight in elapsed time, so x 1 starts at local 00:00.
import { getJson } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { localDateStr, localToUtc } from '../../../lib/time.mjs';

const NAME = 'OTE (Czech market operator)';
export async function ote({ zone, startMs, latest, nowMs }) {
  if (zone !== 'CZ') throw noData(`OTE only carries the Czech zone, not ${zone}.`);
  try {
    const target = latest ? nowMs : startMs;
    const date = localDateStr('Europe/Prague', target);
    const [y, m, d] = date.split('-').map(Number);
    const t0 = localToUtc('Europe/Prague', y, m, d, 0, 0);
    const mk = async (res) => {
      const url = `https://www.ote-cr.cz/en/short-term-markets/electricity/day-ahead-market/@@chart-data?report_date=${date}&time_resolution=${res}`;
      const { json } = await getJson(url, { ttlMs: latest ? 300000 : 7 * 86400000 });
      return { url, lines: json.data.dataLine };
    };
    const q = await mk('PT15M');
    const line15 = q.lines.find((l) => /^15min price/.test(l.title));
    if (line15 && line15.point.length) {
      const pts = line15.point.map((p) => ({ t: t0 + (Number(p.x) - 1) * 900000, v: p.y }));
      const row = latest ? pts.filter((p) => p.t <= nowMs && p.v != null).at(-1) : pts.find((p) => p.t <= startMs && startMs < p.t + 900000);
      if (!row || row.v == null) throw noData('OTE has no published price for that interval.');
      return { startMs: row.t, endMs: row.t + 900000, value: row.v, unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: 15,
        source: { name: NAME, url: q.url }, raw: `${q.url} -> point x=${(row.t - t0) / 900000 + 1} y=${row.v} (15min price, x counts quarter hours from local midnight ${date})` };
    }
    const h = await mk('PT60M');
    const line = h.lines.find((l) => /price/i.test(l.title));
    const pts = (line?.point || []).map((p) => ({ t: t0 + (Number(p.x) - 1) * 3600000, v: p.y }));
    const row = latest ? pts.filter((p) => p.t <= nowMs).at(-1) : pts.find((p) => p.t <= startMs && startMs < p.t + 3600000);
    if (!row) throw noData('OTE has no published price for that interval.');
    return { startMs: row.t, endMs: row.t + 3600000, value: row.v, unit: 'EUR/MWh', currency: 'EUR', market: 'day ahead', grainMin: 60,
      source: { name: NAME, url: h.url }, raw: `${h.url} -> x=${(row.t - t0) / 3600000 + 1} y=${row.v}` };
  } catch (e) { throw wrapNet(e, NAME); }
}
