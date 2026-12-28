// US dollar value of a price in another currency, at the European Central Bank reference rate
// for the day of the interval (or the last business day before it). Read through frankfurter.dev,
// which republishes the ECB rates and needs no key. Never estimated: no rate means no conversion.
import { getJson, getText, DAY } from '../../lib/http.mjs';

// The ECB series starts on 4 January 1999. The Australian market is older by three weeks, so for those days the
// US Federal Reserve daily rate (H.10, noon buying rate in New York) is read from FRED, which needs no key.
const ECB_FROM = '1999-01-04';
const FED_SERIES = { AUD: 'DEXUSAL' }; // US dollars per one unit of the currency
const ECB_LABEL = 'European Central Bank reference rate';

async function fedRate(currency, day) {
  const id = FED_SERIES[currency];
  if (!id) throw new Error('no rate');
  const from = new Date(Date.parse(day) - 10 * DAY).toISOString().slice(0, 10);
  const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${from}&coed=${day}`;
  const { text } = await getText(url, { ttlMs: 30 * DAY, timeoutMs: 15000 });
  const rows = text.trim().split(/\r?\n/).slice(1).map((l) => l.split(',')).filter((c) => /^\d{4}-\d\d-\d\d$/.test(c[0]) && c[0] <= day && Number(c[1]) > 0);
  if (!rows.length) throw new Error('no rate');
  const [date, v] = rows[rows.length - 1];
  return { rate: Number(v), date, label: 'US Federal Reserve daily rate (H.10)', source: { name: 'US Federal Reserve H.10 daily rate (via FRED)', url } };
}

export async function usdRate(currency, atMs) {
  if (currency === 'USD') return { rate: 1, date: new Date(atMs).toISOString().slice(0, 10), source: null };
  const day = new Date(Math.min(atMs, Date.now())).toISOString().slice(0, 10);
  if (day < ECB_FROM) return fedRate(currency, day);
  const url = `https://api.frankfurter.dev/v1/${day}?base=${currency}&symbols=USD`;
  const old = Date.now() - atMs > 3 * DAY;
  const { json } = await getJson(url, { ttlMs: old ? 30 * DAY : 3600000, timeoutMs: 10000 });
  const rate = json?.rates?.USD;
  if (typeof rate !== 'number' || !(rate > 0)) throw new Error('no rate');
  return { rate, date: json.date, label: ECB_LABEL, source: { name: 'European Central Bank reference rate (via frankfurter.dev)', url } };
}
