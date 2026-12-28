// MISO day ahead ex ante LMP, one csv per operating day. Hours are Hour Ending in Eastern STANDARD time
// (fixed UTC minus 5, no daylight saving, as the file itself states). HE 18 covers 17:00 to 18:00 EST.
import { getText } from '../../../lib/http.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { splitCsvLine } from '../../../lib/csv.mjs';
const NAME = 'MISO market reports';
const EST = 5 * 3600000;
export async function miso({ zone, startMs, latest, nowMs }) {
  try {
    const t = (latest ? nowMs : startMs);
    const local = t - EST; // shifted clock: UTC fields now read as EST wall time
    const hourIdx = Math.floor((local % 86400000) / 3600000); // 0 to 23, interval begins at this EST hour
    const dayStartLocal = Math.floor(local / 86400000) * 86400000;
    const d = new Date(dayStartLocal);
    const ymd = d.toISOString().slice(0, 10).replaceAll('-', '');
    const url = `https://docs.misoenergy.org/marketreports/${ymd}_da_exante_lmp.csv`;
    const { text } = await getText(url, { ttlMs: latest ? 600000 : 7 * 86400000, timeoutMs: 20000 });
    const lines = text.split(/\r?\n/);
    const hi = lines.findIndex((l) => l.startsWith('Node,Type,Value'));
    if (hi < 0) throw noData('MISO file did not have the expected layout.');
    const header = splitCsvLine(lines[hi]);
    const col = header.indexOf('HE ' + (hourIdx + 1));
    const rowLine = lines.slice(hi + 1).find((l) => l.startsWith(zone + ',') && splitCsvLine(l)[2] === 'LMP');
    if (!rowLine) throw noData(`MISO has no node called ${zone} in that day's file.`);
    const cells = splitCsvLine(rowLine);
    const v = cells[col];
    if (v === undefined || v === '') throw noData('MISO has no price in that hour.');
    const startUtc = dayStartLocal + hourIdx * 3600000 + EST;
    return { startMs: startUtc, endMs: startUtc + 3600000, value: Number(v), unit: 'USD/MWh', currency: 'USD', market: 'day ahead', grainMin: 60,
      source: { name: NAME, url }, raw: `${url} -> header ${header[col]}: ${rowLine.split(',').slice(0, 3).join(',')},...,${header[col]}=${v}` };
  } catch (e) {
    if (e.status === 404 && latest) {
      // today's file not out yet is not expected (today's file is published the day before), report plainly
    }
    throw wrapNet(e, NAME);
  }
}
