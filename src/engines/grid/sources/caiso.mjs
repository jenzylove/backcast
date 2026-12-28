// CAISO OASIS PRC_LMP, day ahead market. Returns a zip with a csv. Interval times are given in GMT.
// Hours are hour beginning in the file (INTERVALSTARTTIME_GMT to INTERVALENDTIME_GMT). OASIS asks for
// about 5 seconds between calls, so calls are spaced out here.
import { getBytes, cachedFresh } from '../../../lib/http.mjs';
import { listZip, readEntry } from '../../../lib/zip.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { splitCsvLine } from '../../../lib/csv.mjs';
import { floorTo } from '../../../lib/time.mjs';
const NAME = 'CAISO OASIS';
export const CAISO_NODES = { NP15: 'TH_NP15_GEN-APND', SP15: 'TH_SP15_GEN-APND', ZP26: 'TH_ZP26_GEN-APND' };
let last = 0;
const fmt = (ms) => { const s = new Date(ms).toISOString(); return `${s.slice(0, 4)}${s.slice(5, 7)}${s.slice(8, 10)}T${s.slice(11, 16)}-0000`; };

export async function caiso({ zone, startMs, latest, nowMs }) {
  const node = CAISO_NODES[zone] || zone;
  try {
    const t = floorTo(latest ? nowMs : startMs, 3600000);
    // One call covers the whole UTC day for the node, so more questions about that day need no new call.
    const day = floorTo(t, 86400000);
    const url = `https://oasis.caiso.com/oasisapi/SingleZip?resultformat=6&queryname=PRC_LMP&version=12&startdatetime=${fmt(day)}&enddatetime=${fmt(day + 86400000)}&market_run_id=DAM&node=${encodeURIComponent(node)}`;
    const ttlMs = nowMs - day > 2 * 86400000 ? 7 * 86400000 : 600000;
    let bytes;
    for (let attempt = 0; ; attempt++) {
      if (!cachedFresh(url, ttlMs)) {
        const wait = last + 5500 - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        last = Date.now();
      }
      try { ({ bytes } = await getBytes(url, { ttlMs, timeoutMs: 20000 })); break; }
      catch (e) { if (e.status !== 429 || attempt >= 2) throw e; }
    }
    let ent;
    try { ent = listZip(bytes); } catch { throw noData('CAISO sent back something that was not a data file.'); }
    const csvEnt = ent.find((e) => e.name.endsWith('.csv'));
    if (!csvEnt) throw noData('CAISO has no published day ahead price for that node and hour.');
    const lines = readEntry(bytes, csvEnt).toString().split(/\r?\n/).filter(Boolean);
    const h = splitCsvLine(lines[0]);
    const ix = Object.fromEntries(h.map((n, i) => [n, i]));
    const rows = lines.slice(1).map(splitCsvLine).filter((c) => c[ix.LMP_TYPE] === 'LMP' && Date.parse(c[ix.INTERVALSTARTTIME_GMT]) === t);
    if (!rows.length) throw noData('CAISO has no published day ahead price for that node and hour.');
    const c = rows[0];
    return { startMs: t, endMs: Date.parse(c[ix.INTERVALENDTIME_GMT]), value: Number(c[ix.MW]), unit: 'USD/MWh', currency: 'USD', market: 'day ahead', grainMin: 60,
      source: { name: NAME, url }, raw: `${csvEnt.name}: ${lines[1] === undefined ? '' : rows[0].join(',')}` };
  } catch (e) { throw wrapNet(e, NAME); }
}
