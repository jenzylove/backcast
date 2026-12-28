// AEMO NEM dispatch prices (RRP) per region, 5 minute intervals. NEMweb files come from CURRENT (about 2 days)
// and ARCHIVE (daily zips holding one zip per 5 minutes, about one year back).
// Time convention: SETTLEMENTDATE is the END of the interval in NEM time, which is AEST, fixed UTC plus 10,
// with no daylight saving. So a row stamped 17:40 covers 17:35 to 17:40 AEST.
import { getBytes, getText } from '../../../lib/http.mjs';
import { listZip, readEntry } from '../../../lib/zip.mjs';
import { noData, wrapNet } from '../../../lib/errors.mjs';
import { splitCsvLine } from '../../../lib/csv.mjs';
import { floorTo } from '../../../lib/time.mjs';
const NAME = 'AEMO NEMweb';
const AEST = 10 * 3600000;
const REGIONS = new Set(['NSW1', 'VIC1', 'QLD1', 'SA1', 'TAS1']);
const pad = (n) => String(n).padStart(2, '0');
const ymdhm = (localMs) => { const d = new Date(localMs); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`; };

function priceFromCsv(text, zone) {
  const lines = text.split(/\r?\n/);
  let hdr = null;
  for (const l of lines) {
    if (l.startsWith('I,DISPATCH,PRICE,')) hdr = splitCsvLine(l);
    else if (hdr && l.startsWith('D,DISPATCH,PRICE,')) {
      const c = splitCsvLine(l);
      if (c[hdr.indexOf('REGIONID')] === zone && c[hdr.indexOf('INTERVENTION')] === '0') return { rrp: Number(c[hdr.indexOf('RRP')]), settle: c[hdr.indexOf('SETTLEMENTDATE')], line: c.slice(0, 10).join(',') };
    }
  }
  return null;
}

export async function aemo({ zone, startMs, latest, nowMs }) {
  if (!REGIONS.has(zone)) throw noData(`AEMO does not carry the region ${zone}.`);
  try {
    let csv, url, innerName;
    if (latest) {
      const dir = 'https://nemweb.com.au/Reports/CURRENT/DispatchIS_Reports/';
      const html = (await getText(dir, { ttlMs: 60000 })).text;
      const names = [...html.matchAll(/PUBLIC_DISPATCHIS_(\d{12})_\d+\.zip/g)].map((m) => m[0]).sort();
      const nowKey = ymdhm(nowMs + AEST);
      const pick = names.filter((n) => n.slice(18, 30) <= nowKey).at(-1);
      if (!pick) throw noData('AEMO has no recent dispatch file.');
      url = dir + pick; innerName = pick;
      const b = (await getBytes(url, { ttlMs: 3600000 })).bytes;
      const e = listZip(b)[0];
      csv = readEntry(b, e).toString();
    } else {
      const start = floorTo(startMs, 300000), end = start + 300000;
      const key = ymdhm(end + AEST);
      const dayKey = ymdhm(start + AEST).slice(0, 8);
      const dir = 'https://nemweb.com.au/Reports/CURRENT/DispatchIS_Reports/';
      const html = (await getText(dir, { ttlMs: 60000 })).text;
      const m = html.match(new RegExp(`PUBLIC_DISPATCHIS_${key}_\\d+\\.zip`));
      if (m) {
        url = dir + m[0]; innerName = m[0];
        const b = (await getBytes(url, { ttlMs: 7 * 86400000 })).bytes;
        csv = readEntry(b, listZip(b)[0]).toString();
      } else {
        url = `https://nemweb.com.au/Reports/ARCHIVE/DispatchIS_Reports/PUBLIC_DISPATCHIS_${dayKey}.zip`;
        const outer = (await getBytes(url, { ttlMs: 7 * 86400000, timeoutMs: 20000 })).bytes;
        const ent = listZip(outer).find((x) => x.name.startsWith(`PUBLIC_DISPATCHIS_${key}_`));
        if (!ent) throw noData('AEMO has no dispatch file for that 5 minute interval.');
        innerName = ent.name;
        const inner = readEntry(outer, ent);
        csv = readEntry(inner, listZip(inner)[0]).toString();
      }
    }
    const p = priceFromCsv(csv, zone);
    if (!p) throw noData(`AEMO has no price row for ${zone} in that interval.`);
    const [d, t] = p.settle.split(' ');
    const [yy, mm, dd] = d.split('/').map(Number), [hh, mi] = t.split(':').map(Number);
    const endUtc = Date.UTC(yy, mm - 1, dd, hh, mi) - AEST;
    return { startMs: endUtc - 300000, endMs: endUtc, value: p.rrp, unit: 'AUD/MWh', currency: 'AUD', market: 'regional dispatch price (5 minute)', grainMin: 5,
      source: { name: NAME, url }, raw: `${innerName} -> ${p.line}` };
  } catch (e) { throw wrapNet(e, NAME); }
}
