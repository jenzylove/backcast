// Bank lending rates for each euro area country, from the European Central Bank's MFI interest rate statistics (MIR),
// monthly, new business: loans to households for consumption, loans to households for house purchase, and loans to
// businesses (non financial corporations). Read from the ECB data service. Never converts or estimates.
import { getJson, DAY } from '../../lib/http.mjs';

const COUNTRIES = [
  ['AT', 'Austria', /\baustria(n)?\b/], ['BE', 'Belgium', /\bbelgi(um|an)\b/], ['CY', 'Cyprus', /\bcyprus\b|\bcypriot\b/],
  ['DE', 'Germany', /\bgerman(y)?\b/], ['EE', 'Estonia', /\beston(ia|ian)\b/], ['ES', 'Spain', /\bspain\b|\bspanish\b/],
  ['FI', 'Finland', /\bfin(land|nish)\b/], ['FR', 'France', /\bfrance\b|\bfrench\b/], ['GR', 'Greece', /\bgree(ce|k)\b/],
  ['HR', 'Croatia', /\bcroat(ia|ian)\b/], ['IE', 'Ireland', /\bireland\b|\birish\b/], ['IT', 'Italy', /\bital(y|ian)\b/],
  ['LT', 'Lithuania', /\blithuan(ia|ian)\b/], ['LU', 'Luxembourg', /\bluxemb(o|ou)rg\b/], ['LV', 'Latvia', /\blatvi(a|an)\b/],
  ['MT', 'Malta', /\bmalt(a|ese)\b/], ['NL', 'the Netherlands', /\bnetherlands\b|\bdutch\b|\bholland\b/], ['PT', 'Portugal', /\bportug(al|uese)\b/],
  ['SI', 'Slovenia', /\bsloven(ia|ian|e)\b/], ['SK', 'Slovakia', /\bslovak(ia)?\b/], ['U2', 'the euro area', /\beuro ?(area|zone)\b/],
];
const KINDS = {
  consumption: { code: 'A2B', sector: '2250', say: 'new loans to households for consumption', rx: /\b(consum(er|ption)|personal)\b/ },
  house: { code: 'A2C', sector: '2250', say: 'new loans to households for house purchase', rx: /\b(house purchase|home|homes|housing|mortgages?|residential)\b/ },
  business: { code: 'A2A', sector: '2240', say: 'new loans to businesses (non financial corporations)', rx: /\b(business(es)?|compan(y|ies)|corporat(e|ions?)|non ?financial|firms?|enterprises?)\b/ },
};
const LOAN = /\b(loans?|lending|credit|borrowing)\b/;
const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const mirKey = (iso, kind, aprc) => `M.${iso}.B.${KINDS[kind].code}.A.${aprc ? 'C' : 'R'}.A.${KINDS[kind].sector}.EUR.N`;
const dataUrl = (key, q) => `https://data-api.ecb.europa.eu/service/data/MIR/${key}?format=jsondata&${q}`;
export const mirPage = (key) => `https://data.ecb.europa.eu/data/datasets/MIR/MIR.${key}`;

// Which country and kind of loan a request means, from its normalised words. -> { iso, place, kind, aprc } or null
export function mirWhat(t) {
  if (!LOAN.test(t)) return null;
  const c = COUNTRIES.filter(([, , rx]) => rx.test(t));
  if (c.length !== 1) return null;
  const kinds = Object.keys(KINDS).filter((k) => KINDS[k].rx.test(t));
  if (kinds.length !== 1) return null;
  const aprc = /\baprc\b|\bannual percentage rate of charge\b/.test(t);
  return { iso: c[0][0], place: c[0][1], kind: kinds[0], aprc };
}

// The month a request names: from the date given (YYYY-MM-DD), else a month name and year in the text.
function monthOf(raw, date) {
  if (date) return date.slice(0, 7);
  const m = String(raw).toLowerCase().match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(19\d\d|20\d\d)\b/);
  if (m) return `${m[2]}-${String(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1]) + 1).padStart(2, '0')}`;
  return null;
}

function rowsOf(json) {
  const s = json && json.dataSets && json.dataSets[0] && json.dataSets[0].series;
  const first = s && Object.values(s)[0];
  const times = json && json.structure && json.structure.dimensions && json.structure.dimensions.observation && json.structure.dimensions.observation[0] && json.structure.dimensions.observation[0].values;
  if (!first || !times) return [];
  return Object.entries(first.observations || {}).map(([i, v]) => ({ period: times[+i] && times[+i].id, value: v && v[0] })).filter((r) => r.period && typeof r.value === 'number').sort((a, b) => (a.period < b.period ? -1 : 1));
}

// Returns null when the request is not a euro area country lending rate, a refusal shape, or { body, internal }.
export async function mirRate(raw, t, { date } = {}) {
  const w = mirWhat(t);
  if (!w) return null;
  const k = KINDS[w.kind];
  const key = mirKey(w.iso, w.kind, w.aprc);
  const month = monthOf(raw, date);
  let rows;
  try {
    const { json } = await getJson(dataUrl(key, month ? `startPeriod=${month}&endPeriod=${month}` : 'lastNObservations=1'), { ttlMs: month ? 30 * DAY : DAY / 4, timeoutMs: 8000 });
    rows = rowsOf(json);
  } catch (e) {
    return { refuse: 'unreachable', internal: `ecb mir ${key}: ${e && e.message}` };
  }
  const what = w.aprc ? 'annual percentage rate of charge' : 'annualised agreed rate';
  if (!rows.length) return { refuse: 'no_value', sentence: `The European Central Bank publishes no ${what} on ${k.say} in ${w.place}${month ? ` for ${MON[+month.slice(5) - 1]} ${month.slice(0, 4)}` : ''}.`, internal: `ecb mir ${key} ${month || 'latest'} empty` };
  const row = rows[rows.length - 1];
  const when = `${MON[+row.period.slice(5) - 1]} ${row.period.slice(0, 4)}`;
  const v = Number(row.value).toFixed(2);
  const s1 = `The ${what} on ${k.say} in ${w.place} was ${v} percent for ${when}, as published by the European Central Bank.`;
  const limitations = ['This is the average rate banks in that country agreed on new loans of this kind in that month, from the European Central Bank interest rate statistics. A single bank may charge more or less.'];
  if (!month) limitations.push('No month was named, so this is the latest month published.');
  return {
    body: {
      answer: s1, verdict: s1, confidence: 0.93, rate_pct: Number(row.value),
      rate_name: `MFI interest rate, ${k.say}, ${what}`, instrument: `ecb_mir_${w.iso.toLowerCase()}_${w.kind}`,
      country: w.place.replace(/^the /, ''), as_of: `${row.period}-01`, frequency: 'monthly', publisher: 'European Central Bank',
      source_name: `European Central Bank, MFI interest rate statistics, series MIR.${key}`, source_url: mirPage(key),
      data_url: dataUrl(key, month ? `startPeriod=${month}&endPeriod=${month}` : 'lastNObservations=1'), series: `MIR.${key}`,
      fetched_at: new Date().toISOString(), limitations,
    },
    internal: `ecb mir ${key} ${row.period}`,
  };
}
