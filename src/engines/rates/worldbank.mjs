// World Bank yearly interest rates for any country it reports: the lending rate, the deposit rate and the real
// interest rate. The World Bank republishes these from the IMF International Financial Statistics, one figure a year.
// Used for countries and rates the main table does not carry. Never converts or estimates.
import { getJson, DAY } from '../../lib/http.mjs';
import { warmMarkets, findPlace, place } from '../cap/markets.mjs';

export const WB_SERIES = {
  lending: { code: 'FR.INR.LEND', say: 'lending interest rate', name: 'Lending interest rate' },
  deposit: { code: 'FR.INR.DPST', say: 'deposit interest rate', name: 'Deposit interest rate' },
  real: { code: 'FR.INR.RINR', say: 'real interest rate', name: 'Real interest rate' },
};
const DATA_URL = (iso, code) => `https://api.worldbank.org/v2/country/${iso}/indicator/${code}?format=json&per_page=200`;
const ALL_URL = (code) => `https://api.worldbank.org/v2/country/all/indicator/${code}?format=json&per_page=20000`;
const PAGE_URL = (iso2, code) => `https://data.worldbank.org/indicator/${code}?locations=${iso2}`;

// One read returns a series for every country and year (about 17,500 rows). It is kept in memory for a day, so an
// answer does not wait on the World Bank. Only the country code, the year and the value are kept.
const mem = new Map(); // code -> { at, byIso: Map(iso3 -> [{ year, value }] oldest first) }
const loading = new Map();
function loadAll(code) {
  const m = mem.get(code);
  if (m && Date.now() - m.at < DAY) return Promise.resolve(m);
  if (loading.has(code)) return loading.get(code);
  const p = (async () => {
    const { json } = await getJson(ALL_URL(code), { ttlMs: DAY, timeoutMs: 25000 });
    const rows = (json && json[1]) || [];
    if (rows.length < 1000) throw new Error('short series');
    const byIso = new Map();
    for (const r of rows) {
      if (!r || typeof r.value !== 'number' || !r.countryiso3code) continue;
      if (!byIso.has(r.countryiso3code)) byIso.set(r.countryiso3code, []);
      byIso.get(r.countryiso3code).push({ year: +r.date, value: r.value });
    }
    for (const list of byIso.values()) list.sort((a, b) => a.year - b.year);
    const got = { at: Date.now(), byIso };
    mem.set(code, got);
    return got;
  })().finally(() => loading.delete(code));
  loading.set(code, p);
  return p;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Rows for one country: from memory when loaded, else wait up to 4 seconds for the whole series, else read the
// one country alone. An old copy in memory is used when a refresh fails.
async function rowsFor(iso, code) {
  const all = loadAll(code);
  all.catch(() => {});
  const got = await Promise.race([all.catch(() => null), sleep(4000).then(() => null)]);
  const use = got || mem.get(code);
  if (use) return use.byIso.get(iso) || [];
  const { json } = await getJson(DATA_URL(iso, code), { ttlMs: DAY, timeoutMs: 6000 });
  return ((json && json[1]) || []).filter((r) => r && typeof r.value === 'number').map((r) => ({ year: +r.date, value: r.value })).sort((a, b) => a.year - b.year);
}
// Called once when the service starts.
export async function warmWorldBank() {
  await warmMarkets().catch(() => {});
  for (const k of Object.keys(WB_SERIES)) await loadAll(WB_SERIES[k].code).catch(() => {});
}

// Words that name a different product or a different kind of rate. The World Bank series is none of these.
const NOT_THIS = /\b(policy|central bank|bank of|repo|overnight|discount|interbank|ibor|libor|euribor|tibor|hibor|treasury|bond|bonds|bill|bills|gilt|gilts|yield|mortgage|home|housing|student|car|auto|vehicle|credit card|personal|business|sba|heloc|equity|payday|microfinance|sofr|sonia|estr|corra|selic|prime)\b/;

// Which series a request means, from its normalised words. Returns { kind, assumed } or null.
export function wbKind(t) {
  if (NOT_THIS.test(t)) return null;
  if (/\breal\b/.test(t) && /\b(interest|rate|lending)\b/.test(t)) return { kind: 'real', assumed: false };
  if (/\b(deposit|deposits|savings|saving)\b/.test(t)) return { kind: 'deposit', assumed: false };
  if (/\b(lending|loan|loans|borrowing|commercial bank|commercial banks)\b/.test(t)) return { kind: 'lending', assumed: false };
  if (/\binterest rates?\b/.test(t)) return { kind: 'lending', assumed: true };
  return null;
}

// True when the request names one of the three World Bank series in so many words and a year, so a yearly figure
// is what is being asked for, even for a country the main table carries.
export const wbExplicit = (t) => !NOT_THIS.test(t) && /\b(lending|deposit|real) (interest )?rates?\b/.test(t) && /\b(19[6-9]\d|20\d\d)\b/.test(t);

// The year a request names, if any: a four digit year in the text, else the year of the date given.
export function wbYear(raw, date) {
  const m = String(raw).match(/\b(19[6-9]\d|20\d\d)\b/);
  if (m) return +m[1];
  return date ? +date.slice(0, 4) : null;
}

const TAKES_THE = /^(united|bahamas|gambia|netherlands|philippines|maldives|seychelles|comoros|solomon|marshall|czech|dominican|central african|democratic|republic|kyrgyz|slovak|russian|syrian|lao|euro|world)/i;
const inPlace = (name) => (TAKES_THE.test(name) ? `the ${name}` : name);
const two = (v) => Number(v).toFixed(2);

// Returns null when the request names no country, a refusal shape, or the answer body.
// refusal shapes: { refuse: 'no_value' | 'unreachable', sentence, internal }
export async function wbRate(raw, t, { date, nowMs = Date.now() } = {}) {
  const k = wbKind(t);
  if (!k) return null;
  try { await warmMarkets(); } catch { return null; }
  const f = findPlace(raw) || findPlace(raw, { codes: true });
  const p = f && place(f.id);
  if (!p || p.agg) return null;
  const s = WB_SERIES[k.kind];
  const url = DATA_URL(p.id, s.code);
  let held;
  try { held = await rowsFor(p.id, s.code); } catch (e) {
    return { refuse: 'unreachable', internal: `world bank ${p.id} ${s.code}: ${e && e.message}` };
  }
  const pname = p.display || p.name;
  const where = inPlace(pname);
  if (!held.length) return { refuse: 'no_value', sentence: `The World Bank holds no ${s.say} for ${where}.`, internal: `wb ${p.id} ${s.code} empty` };
  const first = held[0], last = held[held.length - 1];
  const asked = wbYear(raw, date);
  let row, note = null, shifted = false;
  if (asked == null) row = last;
  else {
    row = held.find((r) => r.year === asked);
    if (!row && asked > last.year) { row = last; shifted = true; note = `The World Bank has no ${s.say} for ${where} for ${asked} yet, so this is the latest figure, for ${last.year}.`; }
    if (!row) return { refuse: 'no_value', sentence: `The World Bank has no ${s.say} for ${where} for ${asked}. It holds ${first.year} to ${last.year}, with some years missing.`, internal: `wb ${p.id} ${s.code} no ${asked}` };
  }
  const limitations = [];
  if (k.assumed) limitations.push(`No rate was named, so this is the ${s.say} the World Bank publishes for ${where}. It is not the central bank policy rate.`);
  if (note) limitations.push(note);
  limitations.push('This is one figure for the whole year, as the country reported it to the IMF. A bank may charge more or less.');
  if (asked == null && nowMs && new Date(nowMs).getUTCFullYear() - last.year > 2) limitations.push(`The latest year the World Bank holds for this is ${last.year}.`);
  const v = two(row.value);
  const s1 = asked == null
    ? `The ${s.say} in ${where} was ${v} percent in ${row.year}, the latest year the World Bank publishes (series ${s.code}).`
    : shifted
      ? `The latest ${s.say} the World Bank publishes for ${where} is ${v} percent, for ${row.year} (series ${s.code}).`
      : `The ${s.say} in ${where} in ${row.year} was ${v} percent (World Bank series ${s.code}).`;
  // Confidence, fixed rule: 0.9 for a World Bank republication of IMF figures, minus 0.1 when the kind of rate was
  // assumed, minus 0.05 when the figure is for an earlier year than the one asked.
  const confidence = Math.round((0.9 - (k.assumed ? 0.1 : 0) - (shifted ? 0.05 : 0)) * 100) / 100;
  return {
    body: {
      answer: s1,
      verdict: s1,
      confidence,
      rate_pct: row.value,
      rate_name: `${s.name}, ${pname}`,
      instrument: `wb_${k.kind}`,
      country: pname,
      as_of: String(row.year),
      ...(asked != null ? { asked_year: asked } : {}),
      frequency: 'yearly',
      publisher: 'World Bank, from the IMF International Financial Statistics',
      source_name: `World Bank, series ${s.code}`,
      source_url: PAGE_URL(p.iso2 || p.id, s.code),
      data_url: url,
      series: s.code,
      fetched_at: new Date().toISOString(),
      limitations,
    },
    internal: `wb_${k.kind} ${p.id} ${row.year}${asked != null ? ` asked ${asked}` : ''}`,
  };
}
