// Two public rate sources.
//  1. Daily: the European Central Bank reference rates, read through frankfurter.dev, per one US dollar. This is the
//     rate that leads. A read is kept for 10 minutes (the list changes once a business day).
//  2. Live: the public foreign exchange quote feed behind Yahoo Finance charts. Symbol XXX=X is XXX per one US dollar.
//     A quote is kept for 20 seconds. It is given beside the daily rate, and it leads only for a currency the daily
//     list does not carry, or when the daily list cannot be read.
// The two are never averaged.
// Both keep their last good read. When a kept read has run out, it is still given at once for a short while and a new
// read is started behind it, so an answer does not wait on a source it has already heard from. A repeated read while
// one is under way shares that read. Every quote carries its own date or time, so an answer always says how old it is.
import { fetchJson } from '../cap/net.mjs';

export const LIVE_TTL_MS = 20000;
export const LIVE_STALE_OK_MS = 5 * 60000;   // a live quote this old is still given while a new one is read
export const REF_TTL_MS = 10 * 60000;
export const REF_STALE_OK_MS = 6 * 3600000;  // a daily list read this old is still given while a new one is read

export const quoteUrl = (code) => `https://query1.finance.yahoo.com/v8/finance/chart/${code}=X?interval=1m&range=1d`;
export const quotePage = (code) => `https://finance.yahoo.com/quote/${code}%3DX/`;
export const ecbUrl = (code) => `https://api.frankfurter.dev/v1/latest?base=USD&symbols=${code}`;

// One kept value and one read under way per code.
function keeper(read, ttlMs, staleOkMs) {
  const good = new Map(); // code -> { at, v }
  const busy = new Map(); // code -> promise of the read under way
  const refresh = (code) => {
    let p = busy.get(code);
    if (!p) {
      p = read(code).then((v) => { good.set(code, { at: Date.now(), v }); return v; }).finally(() => { busy.delete(code); });
      busy.set(code, p);
    }
    return p;
  };
  // fresh: read again now and wait for it. The kept value stays in use for everyone else until the new read is back good.
  return (code, { fresh = false } = {}) => {
    const kept = good.get(code), age = kept ? Date.now() - kept.at : Infinity;
    if (!fresh && age < ttlMs) return Promise.resolve(kept.v);
    const p = refresh(code);
    if (!fresh && age < staleOkMs) { p.catch(() => {}); return Promise.resolve(kept.v); }
    return p;
  };
}

async function readLive(code) {
  let got;
  try { got = await fetchJson(quoteUrl(code), 6000); }
  catch { throw Object.assign(new Error('net'), { kind: 'net' }); }
  const r = got.json?.chart?.result?.[0];
  if (got.status === 404 || got.json?.chart?.error?.code === 'Not Found') throw Object.assign(new Error('noquote'), { kind: 'noquote' });
  if (got.status >= 400 || !r) throw Object.assign(new Error('net'), { kind: 'net' });
  const m = r.meta || {};
  const price = m.regularMarketPrice, t = m.regularMarketTime;
  if (m.currency !== code || !(typeof price === 'number' && price > 0 && Number.isFinite(price)) || !(t > 0)) throw Object.assign(new Error('noquote'), { kind: 'noquote' });
  return { perUsd: price, timeMs: t * 1000, url: quotePage(code) };
}

async function readRef(code) {
  let got;
  try { got = await fetchJson(ecbUrl(code), 6000); }
  catch { throw Object.assign(new Error('net'), { kind: 'net' }); }
  if (got.status === 404) return null; // the daily list does not carry this currency
  const v = got.json?.rates?.[code], date = got.json?.date;
  if (got.status >= 400 || !(typeof v === 'number' && v > 0 && Number.isFinite(v)) || !/^\d{4}-\d\d-\d\d$/.test(String(date))) throw Object.assign(new Error('net'), { kind: 'net' });
  return { perUsd: v, date, url: ecbUrl(code) };
}

// The European Central Bank reference rates of a past day, per one US dollar. The bank publishes on business days only;
// for a day without a list, the source gives the last business day before it, and its own date says which day that was.
// A past day's list never changes, so a good read is kept (up to 500 days).
// -> { date, rates: { CODE: perUsd }, url } with only the codes the list carries. Throws an Error with kind 'net'.
export const ecbDayUrl = (day, codes) => `https://api.frankfurter.dev/v1/${day}?base=USD&symbols=${codes.join(',')}`;
const dayKept = new Map();
export async function ecbOn(day, codes) {
  const key = day + ':' + [...codes].sort().join(',');
  if (dayKept.has(key)) return dayKept.get(key);
  const url = ecbDayUrl(day, codes);
  let got;
  try { got = await fetchJson(url, 6000); }
  catch { throw Object.assign(new Error('net'), { kind: 'net' }); }
  if (got.status === 404 || got.status === 422) return { date: null, rates: {}, url };
  const rates = got.json?.rates, date = got.json?.date;
  if (got.status >= 400 || !rates || typeof rates !== 'object' || !/^\d{4}-\d\d-\d\d$/.test(String(date))) throw Object.assign(new Error('net'), { kind: 'net' });
  const clean = {};
  for (const c of codes) if (typeof rates[c] === 'number' && rates[c] > 0 && Number.isFinite(rates[c])) clean[c] = rates[c];
  const v = { date, rates: clean, url };
  if (dayKept.size >= 500) dayKept.delete(dayKept.keys().next().value);
  dayKept.set(key, v);
  return v;
}

// The open ExchangeRate-API daily rates per one US dollar (https://www.exchangerate-api.com, open access, updated once a
// day). One read carries every currency. Kept 30 minutes, given while a new read runs for up to 6 hours.
// -> { rates: { CODE: perUsd }, timeMs, url }. Throws an Error with kind 'net'.
export const erUrl = 'https://open.er-api.com/v6/latest/USD';
async function readEr() {
  let got;
  try { got = await fetchJson(erUrl, 6000); }
  catch { throw Object.assign(new Error('net'), { kind: 'net' }); }
  const j = got.json || {};
  if (got.status >= 400 || j.result !== 'success' || !j.rates || !(j.time_last_update_unix > 0)) throw Object.assign(new Error('net'), { kind: 'net' });
  return { rates: j.rates, timeMs: j.time_last_update_unix * 1000, url: erUrl };
}
const erKeep = keeper(() => readEr(), 30 * 60000, 6 * 3600000);
export const erRates = () => erKeep('USD');

// The live quote. -> { perUsd, timeMs, url }; throws an Error with kind 'noquote' or 'net'
export const liveQuote = keeper(readLive, LIVE_TTL_MS, LIVE_STALE_OK_MS);

// The latest European Central Bank reference rate, per one US dollar, as the public list gives it.
// -> { perUsd, date, url }, or null when the list does not carry this currency. Throws an Error with kind 'net'
// when the list does not answer.
export const ecbQuote = keeper(readRef, REF_TTL_MS, REF_STALE_OK_MS);
