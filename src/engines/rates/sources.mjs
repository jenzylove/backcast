// Readers for each publisher. Every reader returns { raw, date, api } for one series:
// raw is the value string exactly as the publisher sent it, date is the observation date (YYYY-MM-DD),
// api is the machine readable URL that was read. With `date`, the last observation on or before that day is returned.
// One attempt per read with an 8 second limit; replies are kept in memory (daily series 30 minutes, weekly and
// slower 6 hours, past windows 7 days) and repeated reads of the same URL share one request.
import { noData, unreachable, SourceError } from '../../lib/errors.mjs';

const UA = 'backcast/0.1 (public data client)';
const TIMEOUT = 8000;
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const memo = new Map();
const inflight = new Map();

async function fetchText(url, ttlMs, name, timeoutMs = TIMEOUT) {
  const hit = memo.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.text;
  if (inflight.has(url)) return inflight.get(url);
  const work = (async () => {
    let res;
    try {
      res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw unreachable(`${name} could not be reached.`);
    }
    if (res.status === 404 || res.status === 400 || res.status === 204) throw noData(`${name} has no record for that request.`);
    if (!res.ok) throw unreachable(`${name} did not answer.`);
    let text;
    try { text = await res.text(); } catch { throw unreachable(`${name} stopped sending.`); }
    memo.set(url, { at: Date.now(), text });
    if (memo.size > 500) memo.delete(memo.keys().next().value);
    return text;
  })();
  // A hard stop as well, so no read can outlive its limit even if the abort signal is not honoured.
  let timer;
  const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(unreachable(`${name} took too long.`)), timeoutMs + 500); });
  const p = Promise.race([work, guard]).finally(() => clearTimeout(timer));
  work.catch(() => {});
  inflight.set(url, p);
  try { return await p; } finally { inflight.delete(url); }
}

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const back = (date, days) => iso(Date.parse(date + 'T00:00:00Z') - days * DAY);
const ttl = (freq, date, nowMs) => (date && nowMs - Date.parse(date) > 10 * DAY) ? 7 * DAY : freq === 'daily' ? 30 * MIN : 6 * HOUR;
const isNum = (s) => typeof s === 'string' ? /^-?\d+(\.\d+)?$/.test(s.trim()) : typeof s === 'number' && Number.isFinite(s);

function splitCsv(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}

// Picks the last observation with a number, on or before `date` when given.
function lastObs(list, date) {
  const ok = list.filter((o) => o.date && isNum(o.raw) && (!date || o.date <= date)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return ok.length ? ok[ok.length - 1] : null;
}

// ---------- New York Fed Markets API ----------
export async function nyfed(inst, { date, nowMs }) {
  const base = `https://markets.newyorkfed.org/api/rates/${inst.key}`;
  const api = date ? `${base}/search.json?startDate=${back(date, 12)}&endDate=${date}` : `${base}/last/1.json`;
  const j = JSON.parse(await fetchText(api, ttl(inst.freq, date, nowMs), 'The New York Fed'));
  const list = (j.refRates || []).map((r) => ({ date: r.effectiveDate, raw: r[inst.field] == null ? null : String(r[inst.field]) }));
  const o = lastObs(list, date || iso(nowMs));
  if (!o) throw noData('The New York Fed has no figure for that date.');
  return { ...o, api };
}

// ---------- FRED public CSV (no key) ----------
async function fredSeries(key, freq, { date, nowMs }) {
  const from = date ? back(date, freq === 'daily' ? 60 : 200) : iso(nowMs - 400 * DAY);
  const base = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${key}`;
  const parse = (text) => text.split(/\r?\n/).slice(1).map((l) => { const [d, v] = l.split(','); return { date: d, raw: v }; });
  const api = `${base}&cosd=${from}${date ? `&coed=${date}` : ''}`;
  let o = lastObs(parse(await fetchText(api, ttl(freq, date, nowMs), 'FRED')), date || iso(nowMs));
  if (!o) {
    // FRED now and then sends only the header for a short window. The full file is the same record.
    o = lastObs(parse(await fetchText(base, ttl(freq, date, nowMs), 'FRED')), date || iso(nowMs));
  }
  if (!o) throw noData('FRED has no figure for that date.');
  return { ...o, api };
}
export async function fred(inst, opts) {
  const main = await fredSeries(inst.key, inst.freq, opts);
  const otherKey = inst.keyLow || inst.keyHigh;
  if (!otherKey) return main;
  const other = await fredSeries(otherKey, inst.freq, { ...opts, date: main.date });
  if (other.date !== main.date) throw noData('FRED has only one bound of the target range for that date.');
  return inst.keyLow ? { ...main, low: other.raw, high: main.raw } : { ...main, low: main.raw, high: other.raw };
}

// ---------- US Treasury Fiscal Data, average interest rates ----------
export async function fiscal(inst, { date, nowMs }) {
  const filter = [`security_desc:eq:${inst.key}`, `security_type_desc:eq:${inst.type}`, ...(date ? [`record_date:lte:${date}`] : [])].join(',');
  const api = `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?fields=record_date,security_type_desc,security_desc,avg_interest_rate_amt&filter=${encodeURIComponent(filter)}&sort=-record_date&page%5Bsize%5D=3`;
  const j = JSON.parse(await fetchText(api, ttl(inst.freq, date, nowMs), 'Treasury Fiscal Data'));
  const o = lastObs((j.data || []).map((r) => ({ date: r.record_date, raw: r.avg_interest_rate_amt })), date || iso(nowMs));
  if (!o) throw noData('Treasury Fiscal Data has no figure for that date.');
  return { ...o, api };
}

// ---------- European Central Bank Data Portal ----------
// Shorter limit: the ECB often takes four to six seconds, and FRED holds the same series as a spare.
const ECB_TIMEOUT = 6000;
export async function ecb(inst, { date, nowMs }) {
  const base = `https://data-api.ecb.europa.eu/service/data/${inst.key}`;
  const api = date ? `${base}?startPeriod=${back(date, 40)}&endPeriod=${date}&format=csvdata` : `${base}?lastNObservations=1&format=csvdata`;
  const lines = (await fetchText(api, ttl(inst.freq, date, nowMs), 'The European Central Bank', ECB_TIMEOUT)).split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw noData('The European Central Bank has no figure for that date.');
  const head = splitCsv(lines[0]);
  const it = head.indexOf('TIME_PERIOD'), iv = head.indexOf('OBS_VALUE');
  const o = lastObs(lines.slice(1).map((l) => { const c = splitCsv(l); return { date: c[it], raw: c[iv] }; }), date || iso(nowMs));
  if (!o) throw noData('The European Central Bank has no figure for that date.');
  return { ...o, api };
}

// ---------- Bank of England Database ----------
const BOE_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const boeDay = (d) => `${d.slice(8, 10)}/${BOE_MON[+d.slice(5, 7) - 1]}/${d.slice(0, 4)}`;
const fromBoe = (s) => { const m = s.match(/^(\d{1,2}) (\w{3}) (\d{4})$/); return m ? `${m[3]}-${String(BOE_MON.indexOf(m[2]) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null; };
export async function boe(inst, { date, nowMs }) {
  const from = date ? back(date, 30) : iso(nowMs - 30 * DAY);
  const api = `https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=${boeDay(from)}&Dateto=${date ? boeDay(date) : 'now'}&SeriesCodes=${inst.key}&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N`;
  const text = await fetchText(api, ttl(inst.freq, date, nowMs), 'The Bank of England');
  if (/<html/i.test(text.slice(0, 200))) throw unreachable('The Bank of England database did not return data.');
  const o = lastObs(text.split(/\r?\n/).slice(1).map((l) => { const [d, v] = l.split(','); return { date: d && fromBoe(d.trim()), raw: v && v.trim() }; }), date || iso(nowMs));
  if (!o) throw noData('The Bank of England has no figure for that date.');
  return { ...o, api };
}

// ---------- Bank of Canada Valet ----------
export async function boc(inst, { date, nowMs }) {
  const base = `https://www.bankofcanada.ca/valet/observations/${inst.key}/json`;
  const api = date ? `${base}?start_date=${back(date, 40)}&end_date=${date}` : `${base}?recent=5`;
  const j = JSON.parse(await fetchText(api, ttl(inst.freq, date, nowMs), 'The Bank of Canada'));
  const o = lastObs((j.observations || []).map((r) => ({ date: r.d, raw: r[inst.key] && r[inst.key].v })), date || iso(nowMs));
  if (!o) throw noData('The Bank of Canada has no figure for that date.');
  return { ...o, api };
}

// ---------- Sveriges Riksbank SWEA ----------
export async function riks(inst, { date, nowMs }) {
  const api = date ? `https://api.riksbank.se/swea/v1/Observations/${inst.key}/${back(date, 40)}/${date}` : `https://api.riksbank.se/swea/v1/Observations/Latest/${inst.key}`;
  const j = JSON.parse(await fetchText(api, ttl(inst.freq, date, nowMs), 'The Riksbank'));
  const list = (Array.isArray(j) ? j : [j]).map((r) => ({ date: r.date, raw: r.value == null ? null : String(r.value) }));
  const o = lastObs(list, date || iso(nowMs));
  if (!o) throw noData('The Riksbank has no figure for that date.');
  return { ...o, api };
}

// ---------- Banco Central do Brasil SGS ----------
const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
export async function bcb(inst, { date, nowMs }) {
  const end = date || iso(nowMs);
  const url = (days) => `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${inst.key}/dados?formato=json&dataInicial=${br(back(end, days))}&dataFinal=${br(end)}`;
  // The bank's server now and then answers one exact address with 304 and no body, though no cache header was sent.
  // The same window asked from one day earlier is answered in full, and the figure on or before the date is the same.
  let api = url(40), text;
  try { text = await fetchText(api, ttl(inst.freq, date, nowMs), 'The Banco Central do Brasil'); }
  catch { api = url(41); text = await fetchText(api, ttl(inst.freq, date, nowMs), 'The Banco Central do Brasil'); }
  const j = JSON.parse(text);
  // The Selic target series also lists the days up to the next meeting, so anything after today is dropped.
  const list = (Array.isArray(j) ? j : []).map((r) => ({ date: r.data && `${r.data.slice(6, 10)}-${r.data.slice(3, 5)}-${r.data.slice(0, 2)}`, raw: r.valor }));
  const o = lastObs(list, end);
  if (!o) throw noData('The Banco Central do Brasil has no figure for that date.');
  return { ...o, api };
}

export const READERS = { nyfed, fred, fiscal, ecb, boe, boc, riks, bcb };
export { SourceError };
