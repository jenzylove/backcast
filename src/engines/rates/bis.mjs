// Central bank policy rates for every central bank the Bank for International Settlements (BIS) publishes, for today and
// for any past day. Source: the BIS "Central bank policy rates" data set (WS_CBPOL), read from its public bulk file.
// The file is read once, kept in memory and read again about every 12 hours. An answer never waits on a download for
// more than about 4 seconds. Only the days on which a rate changes are kept, so the whole data set stays small.
// Never converts, estimates or fills in a figure that the file does not carry. No figure is ever written in this file.
import { listZip, readEntry } from '../../lib/zip.mjs';

const FILE_URL = 'https://data.bis.org/static/bulk/WS_CBPOL_csv_col.zip';
const UA = 'backcast/0.1 (public data client)';
const REFRESH_MS = 12 * 3600000;
const WAIT_MS = 4000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- names: the central bank and the words people use for each country (language only, no figures) ----
// [iso2, name used in a sentence, central bank, country words, central bank words]
const BANKS = [
  ['AR', 'Argentina', 'Central Bank of Argentina', ['argentina', 'argentine', 'argentinian'], ['bcra', 'central bank of argentina', 'banco central de la republica argentina']],
  ['AT', 'Austria', 'Oesterreichische Nationalbank', ['austria', 'austrian'], ['oesterreichische nationalbank', 'austrian national bank']],
  ['AU', 'Australia', 'Reserve Bank of Australia', ['australia', 'australian', 'aussie'], ['rba', 'reserve bank of australia']],
  ['BE', 'Belgium', 'National Bank of Belgium', ['belgium', 'belgian'], ['national bank of belgium']],
  ['CH', 'Switzerland', 'Swiss National Bank', ['switzerland', 'swiss'], ['snb', 'swiss national bank']],
  ['CL', 'Chile', 'Central Bank of Chile', ['chile', 'chilean'], ['bcch', 'central bank of chile', 'banco central de chile']],
  ['CN', 'China', 'People\u2019s Bank of China', ['china', 'chinese'], ['pboc', 'pbc', 'people bank of china', 'peoples bank of china']],
  ['CO', 'Colombia', 'Bank of the Republic of Colombia', ['colombia', 'colombian'], ['banrep', 'banco de la republica', 'bank of the republic', 'central bank of colombia']],
  ['CZ', 'Czechia', 'Czech National Bank', ['czechia', 'czech republic', 'czech'], ['cnb', 'czech national bank']],
  ['DE', 'Germany', 'Deutsche Bundesbank', ['germany', 'german'], ['bundesbank', 'deutsche bundesbank']],
  ['DK', 'Denmark', 'Danmarks Nationalbank', ['denmark', 'danish'], ['danmarks nationalbank', 'nationalbanken']],
  ['ES', 'Spain', 'Bank of Spain', ['spain', 'spanish'], ['banco de espana', 'bank of spain']],
  ['FR', 'France', 'Bank of France', ['france', 'french'], ['banque de france', 'bank of france']],
  ['GR', 'Greece', 'Bank of Greece', ['greece', 'greek'], ['bank of greece']],
  ['HK', 'Hong Kong', 'Hong Kong Monetary Authority', ['hong kong'], ['hkma', 'hong kong monetary authority']],
  ['HR', 'Croatia', 'Croatian National Bank', ['croatia', 'croatian'], ['hnb', 'croatian national bank']],
  ['HU', 'Hungary', 'Magyar Nemzeti Bank', ['hungary', 'hungarian'], ['mnb', 'magyar nemzeti bank', 'national bank of hungary']],
  ['ID', 'Indonesia', 'Bank Indonesia', ['indonesia', 'indonesian'], ['bank indonesia']],
  ['IL', 'Israel', 'Bank of Israel', ['israel', 'israeli'], ['bank of israel']],
  ['IN', 'India', 'Reserve Bank of India', ['india', 'indian'], ['rbi', 'reserve bank of india']],
  ['IS', 'Iceland', 'Central Bank of Iceland', ['iceland', 'icelandic'], ['central bank of iceland', 'sedlabanki islands']],
  ['IT', 'Italy', 'Bank of Italy', ['italy', 'italian'], ['banca d italia', 'banca ditalia', 'bank of italy']],
  ['JP', 'Japan', 'Bank of Japan', ['japan', 'japanese'], ['boj', 'bank of japan']],
  ['KR', 'South Korea', 'Bank of Korea', ['south korea', 'south korean', 'korea', 'korean'], ['bok', 'bank of korea']],
  ['KW', 'Kuwait', 'Central Bank of Kuwait', ['kuwait', 'kuwaiti'], ['central bank of kuwait']],
  ['MA', 'Morocco', 'Bank Al Maghrib', ['morocco', 'moroccan'], ['bank al maghrib']],
  ['MK', 'North Macedonia', 'National Bank of North Macedonia', ['north macedonia', 'macedonia', 'macedonian'], ['national bank of north macedonia', 'nbrm']],
  ['MX', 'Mexico', 'Bank of Mexico', ['mexico', 'mexican'], ['banxico', 'bank of mexico', 'banco de mexico']],
  ['MY', 'Malaysia', 'Bank Negara Malaysia', ['malaysia', 'malaysian'], ['bnm', 'bank negara malaysia', 'bank negara']],
  ['NL', 'the Netherlands', 'De Nederlandsche Bank', ['netherlands', 'dutch', 'holland'], ['dnb', 'de nederlandsche bank']],
  ['NO', 'Norway', 'Norges Bank', ['norway', 'norwegian'], ['norges bank', 'norges']],
  ['NZ', 'New Zealand', 'Reserve Bank of New Zealand', ['new zealand', 'kiwi'], ['rbnz', 'reserve bank of new zealand']],
  ['PE', 'Peru', 'Central Reserve Bank of Peru', ['peru', 'peruvian'], ['bcrp', 'central reserve bank of peru']],
  ['PH', 'the Philippines', 'Bangko Sentral ng Pilipinas', ['philippines', 'philippine', 'filipino'], ['bsp', 'bangko sentral ng pilipinas', 'bangko sentral']],
  ['PL', 'Poland', 'National Bank of Poland', ['poland', 'polish'], ['nbp', 'national bank of poland']],
  ['PT', 'Portugal', 'Bank of Portugal', ['portugal', 'portuguese'], ['banco de portugal', 'bank of portugal']],
  ['RO', 'Romania', 'National Bank of Romania', ['romania', 'romanian'], ['national bank of romania']],
  ['RS', 'Serbia', 'National Bank of Serbia', ['serbia', 'serbian'], ['national bank of serbia']],
  ['RU', 'Russia', 'Bank of Russia', ['russia', 'russian'], ['bank of russia', 'central bank of russia', 'cbr']],
  ['SA', 'Saudi Arabia', 'Saudi Central Bank', ['saudi arabia', 'saudi'], ['sama', 'saudi central bank', 'saudi arabian monetary authority']],
  ['TH', 'Thailand', 'Bank of Thailand', ['thailand', 'thai'], ['bank of thailand']],
  ['TR', 'Turkey', 'Central Bank of the Republic of Turkey', ['turkey', 'turkish', 'turkiye'], ['cbrt', 'central bank of turkey', 'central bank of turkiye', 'central bank of the republic of turkey', 'central bank of the republic of turkiye']],
  ['ZA', 'South Africa', 'South African Reserve Bank', ['south africa', 'south african'], ['sarb', 'south african reserve bank']],
];
// Countries in the file that use the euro today. Their own central bank series ends the day before they joined, and from
// then on their policy rate is the European Central Bank's.
// The day each one joined the euro.
const EURO = new Map([['AT', '1999-01-01'], ['BE', '1999-01-01'], ['DE', '1999-01-01'], ['ES', '1999-01-01'], ['FR', '1999-01-01'], ['IT', '1999-01-01'], ['NL', '1999-01-01'], ['PT', '1999-01-01'], ['GR', '2001-01-01'], ['HR', '2023-01-01']]);
const BY_ISO = new Map(BANKS.map((b) => [b[0], { iso2: b[0], place: b[1], bank: b[2] }]));
// Longest words first, so "south korea" is read before "korea".
const WORDS = [];
for (const [iso, , , cw, bw] of BANKS) {
  for (const w of bw) WORDS.push({ w, iso, kind: 'bank' });
  for (const w of cw) WORDS.push({ w, iso, kind: 'country' });
}
WORDS.sort((a, b) => b.w.length - a.w.length);
for (const x of WORDS) x.rx = new RegExp(`(?<![a-z0-9])${x.w}(?![a-z0-9])`, 'g');
// Places that must never be read as a neighbour (North Korea is not Korea, Taiwan is not China).
const NOT_THESE = /\b(north korea|north korean|taiwan|taiwanese|macau|macao|chinese taipei|west bank)\b/;

const strip = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2019']/g, ' ');

// Finds the central banks and countries named in normalised text.
// -> { isos: [iso2 ...], viaBank, rest } where rest is the text with the names taken out.
export function namesIn(t) {
  let s = ' ' + strip(t).replace(/\bpeople s\b/g, 'people') + ' ';
  if (NOT_THESE.test(s)) return { isos: [], viaBank: false, rest: s.trim() };
  const isos = [];
  let viaBank = false;
  for (const x of WORDS) {
    x.rx.lastIndex = 0;
    if (!x.rx.test(s)) continue;
    x.rx.lastIndex = 0;
    s = s.replace(x.rx, ' ');
    if (!isos.includes(x.iso)) isos.push(x.iso);
    if (x.kind === 'bank') viaBank = true;
  }
  return { isos, viaBank, rest: s.replace(/\s+/g, ' ').trim() };
}

// ---- reading the file ----
const data = { at: 0, fileUpdated: null, byIso: new Map(), newest: null };
let loadP = null;

// Splits the first 13 fields of a line (some are quoted and hold commas). -> [fields, index where the rest starts]
function head(line, n = 13) {
  const f = [];
  let i = 0;
  while (f.length < n && i <= line.length) {
    if (line[i] === '"') {
      let j = i + 1, v = '';
      for (; j < line.length; j++) { if (line[j] === '"') { if (line[j + 1] === '"') { v += '"'; j++; } else break; } else v += line[j]; }
      f.push(v);
      i = j + 2;
    } else {
      let j = line.indexOf(',', i);
      if (j < 0) j = line.length;
      f.push(line.slice(i, j));
      i = j + 1;
    }
  }
  return [f, i];
}
const lastOfMonth = (ym) => { const y = +ym.slice(0, 4), m = +ym.slice(5, 7); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };

// Reads the file one line at a time, so a very large file is never turned into one string.
function parseFile(buf) {
  let pos = 0;
  const next = () => {
    if (pos >= buf.length) return null;
    let e = buf.indexOf(10, pos);
    if (e < 0) e = buf.length;
    let line = buf.toString('utf8', pos, e);
    pos = e + 1;
    // A quoted field that holds a line break: join the next line.
    while ((line.split('"').length - 1) % 2 === 1 && pos < buf.length) {
      let e2 = buf.indexOf(10, pos);
      if (e2 < 0) e2 = buf.length;
      line += '\n' + buf.toString('utf8', pos, e2);
      pos = e2 + 1;
    }
    return line.replace(/\r$/, '');
  };
  const header = next();
  if (!header || !header.startsWith('FREQ,')) throw new Error('unexpected header');
  const [hf, hi] = head(header);
  if (hf[2] !== 'REF_AREA' || hf[12] !== 'Series') throw new Error('unexpected columns');
  const cols = header.slice(hi).split(',');
  const dayAt = [], monthAt = [];
  cols.forEach((c, k) => { if (/^\d{4}-\d\d-\d\d$/.test(c)) dayAt.push(k); else if (/^\d{4}-\d\d$/.test(c)) monthAt.push(k); });
  if (dayAt.length < 1000) throw new Error('no day columns');
  const found = new Map(); // iso2 -> { D?, M? }
  for (let line = next(); line !== null; line = next()) {
    if (!line) continue;
    const [f, i] = head(line);
    const freq = f[0], iso2 = f[2];
    if ((freq !== 'D' && freq !== 'M') || !/^[A-Z]{2}$/.test(iso2)) continue;
    const cells = line.slice(i).split(',');
    const at = freq === 'D' ? dayAt : monthAt;
    const dates = [], vals = [];
    let prev, first = null, last = null, gapStart = null;
    for (const k of at) {
      const raw = cells[k];
      const v = raw === undefined || raw === '' ? null : Number(raw);
      if (v !== null && !Number.isFinite(v)) continue;
      const day = freq === 'D' ? cols[k] : lastOfMonth(cols[k]);
      // Blank days after a figure. A short run (a weekend, a holiday) is not a gap, because a policy rate stays in
      // force until it is changed. A run of more than ten days is kept as a gap and no figure is carried across it.
      if (v === null) { if (first !== null && gapStart === null) gapStart = day; continue; }
      if (first === null) first = day;
      if (gapStart !== null) {
        if (Date.parse(day) - Date.parse(gapStart) > 10 * 86400000) { dates.push(gapStart); vals.push(null); prev = null; }
        gapStart = null;
      }
      if (v !== prev) { dates.push(day); vals.push(v); prev = v; }
      last = day;
    }
    if (first === null) continue;
    const rec = { iso2, name: f[3], freq, dates, vals, first, last, series: f[12] || `${freq}:${iso2}` };
    const slot = found.get(iso2) || {};
    slot[freq] = rec;
    found.set(iso2, slot);
  }
  const byIso = new Map();
  let newest = null;
  for (const [iso2, s] of found) {
    const rec = s.D || s.M;
    byIso.set(iso2, rec);
    if (!newest || rec.last > newest) newest = rec.last;
  }
  if (byIso.size < 20) throw new Error('file read short');
  return { byIso, newest };
}

async function download() {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(FILE_URL, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error('http ' + res.status);
      const lm = res.headers.get('last-modified');
      const bytes = Buffer.from(await res.arrayBuffer());
      return { bytes, updated: lm && !Number.isNaN(Date.parse(lm)) ? new Date(lm).toISOString().slice(0, 10) : null };
    } catch (e) { lastErr = e; await sleep(2000); }
  }
  throw lastErr;
}

function load() {
  if (loadP) return loadP;
  loadP = (async () => {
    const { bytes, updated } = await download();
    const list = listZip(bytes);
    const ent = list.find((e) => /\.csv$/i.test(e.name)) || list[0];
    if (!ent) throw new Error('empty zip');
    const { byIso, newest } = parseFile(readEntry(bytes, ent));
    data.byIso = byIso; data.newest = newest; data.fileUpdated = updated; data.at = Date.now();
    return true;
  })().finally(() => { loadP = null; });
  return loadP;
}

// Waits for the data for at most WAIT_MS. True when it is in memory (an old copy counts when a refresh fails).
async function ready() {
  const fresh = data.byIso.size && Date.now() - data.at < REFRESH_MS;
  if (fresh) return true;
  const p = load();
  p.catch(() => {});
  if (data.byIso.size) return true; // an old copy answers while the new one is read in the background
  await Promise.race([p.catch(() => null), sleep(WAIT_MS)]);
  return data.byIso.size > 0;
}

let timer = null;
// Called once when the service starts.
export async function warmBis() {
  try { await load(); } catch { /* the next round, or the first question, tries again */ }
  if (!timer) { timer = setInterval(() => { load().catch(() => {}); }, REFRESH_MS); timer.unref(); }
}
export function bisStats() {
  let changes = 0;
  for (const r of data.byIso.values()) changes += r.dates.length;
  return { countries: data.byIso.size, changes, newest: data.newest, fileUpdated: data.fileUpdated, loadedAt: data.at };
}

export const bisPageUrl = (series) => `https://data.bis.org/topics/CBPOL/BIS,WS_CBPOL,1.0/${String(series).replace(':', '.')}`;

// The index of the last change on or before the day, or -1.
function indexAt(rec, day) {
  let lo = 0, hi = rec.dates.length - 1, ans = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (rec.dates[mid] <= day) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

// bisRate('JP' or 'Bank of Japan', { date: 'YYYY-MM-DD' | null })
// -> { status: 'unavailable' | 'unknown' | 'before_start' | 'no_figure' | 'ok', ... }
// 'ok' carries value, asOf (the day the figure is for), since (the day the figure first appears), sinceIsStart,
// last (the last day the file covers for the country), shifted (the day asked is after the last day covered),
// ended (the series stopped long before the day asked), fileUpdated, name, bank, series, page, dataUrl.
export async function bisRate(who, { date = null, nowMs = Date.now() } = {}) {
  let iso = /^[A-Za-z]{2}$/.test(String(who).trim()) ? String(who).trim().toUpperCase() : null;
  if (!iso) { const n = namesIn(who); iso = n.isos.length === 1 ? n.isos[0] : null; }
  if (!iso) return { status: 'unknown' };
  if (!(await ready())) return { status: 'unavailable' };
  const rec = data.byIso.get(iso);
  if (!rec) return { status: 'unknown', iso2: iso };
  const nm = BY_ISO.get(iso) || { place: rec.name, bank: null };
  const base = { iso2: iso, place: nm.place, bank: nm.bank, country: rec.name, first: rec.first, last: rec.last, fileUpdated: data.fileUpdated, newest: data.newest, series: rec.series, freq: rec.freq === 'D' ? 'daily' : 'monthly', page: bisPageUrl(rec.series), dataUrl: FILE_URL };
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const day = date || null;
  if (day && day < rec.first) return { status: 'before_start', ...base };
  const daysOld = Math.round((Date.parse(today) - Date.parse(rec.last)) / 86400000);
  const beyond = !day || day > rec.last; // no day asked means the latest figure
  if (beyond && daysOld > 400) return { status: 'ended', ...base };
  const shifted = !!day && day > rec.last;
  const at = beyond ? rec.last : day;
  const k = indexAt(rec, at);
  const v = k >= 0 ? rec.vals[k] : null;
  if (v === null) return { status: 'no_figure', day: at, ...base };
  return { status: 'ok', value: v, asOf: at, since: rec.dates[k], sinceIsStart: k === 0, shifted, stale: !day && daysOld > 10, daysOld, ...base };
}

// ---- reading a request and writing the answer ----
// Words that make a request about some other rate: a loan, a deposit, a bond, a market rate, a price index.
const NOT_POLICY = /\b(lending|loan|loans|borrowing|deposit|deposits|savings|saving|mortgage|mortgages|home|housing|student|car|auto|credit|personal|business|commercial|treasury|treasuries|bond|bonds|bill|bills|gilt|gilts|yield|yields|interbank|ibor|libor|euribor|tibor|hibor|mibor|wibor|pribor|bubor|jibar|tonar|sofr|sonia|estr|corra|selic|prime|lpr|real|inflation|exchange|fx|tax|gdp|unemployment|growth|swap|swaps|forward|futures|term|reverse|discount|lombard|standing|marginal|msf|facility|facilities|bitcoin|crypto)\b/;
// Words that are the rate itself or plain filler. Anything else left over means the request is about something else.
const ALLOWED = new Set(('the a an what whats is was are were current currently today latest now recent rate rates interest policy key benchmark base official cash repo target reference refinancing main headline leading overnight call central bank banks national of for in on at by as to from since please tell me give show quote published percent pct and level its their this country standard set sets setting ocr announced does do did how much high low last close closing end it s s').split(' '));
const EXPLICIT = /\b(ocr|policy|key|benchmark|cash|repo|official|base|bank|central|target|reference|refinancing|overnight|call|headline|main)\b/;
const STRONG = /\b(policy|key|benchmark|cash|repo|official|base|bank|central bank|target|reference|refinancing|main|headline|leading)( interest)? rates?\b/;

// The figure as the file prints it. A rate below zero keeps its minus sign, as in the rest of this engine.
const pctWord = (v) => String(v);

// text: the request as written; t: the same text, normalised, with any date taken out.
// date: 'YYYY-MM-DD' | null; span: 'month' when a month alone was named.
// -> null when the request is not a policy rate question about a central bank the BIS carries,
//    { refuse, sentence, internal } or { body, internal }.
export async function bisAnswer(text, t, { date, span = null, nowMs = Date.now() } = {}) {
  if (NOT_POLICY.test(t)) return null;
  if (!/\b(rates?|interest|ocr)\b/.test(t)) return null;
  const n = namesIn(t);
  if (!n.isos.length) return null;
  let rest = n.rest;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  // A year on its own means the last day of that year, and never a day after today.
  let day = date, yearOnly = null;
  const ym = rest.match(/\b(19[4-9]\d|20\d\d)\b/);
  if (ym) {
    rest = rest.replace(ym[0], ' ');
    if (!day) {
      yearOnly = +ym[1];
      if (ym[1] > today.slice(0, 4)) return { refuse: 'future_date', internal: `future year ${ym[1]}` };
      day = `${ym[1]}-12-31`;
      if (day > today) day = today;
      span = 'year';
    }
  }
  const left = rest.split(' ').filter((w) => w && !ALLOWED.has(w) && !/^\d+$/.test(w));
  if (left.length && !STRONG.test(t)) return null;
  if (n.isos.length > 1) return { refuse: 'ambiguous', sentence: 'That names more than one central bank, so ask for one at a time, such as the Bank of Japan policy rate.', internal: `several banks ${n.isos.join(' ')}` };
  const r = await bisRate(n.isos[0], { date: day, nowMs });
  if (r.status === 'unavailable' || r.status === 'unknown') return null;
  const who = r.bank || `the central bank of ${r.place}`;
  if (r.status === 'before_start') return { refuse: 'no_value', sentence: `The BIS record of the ${who} policy rate starts on ${r.first}, so ask for that day or a later one.`, internal: `bis ${r.iso2} before start ${day}` };
  if (r.status === 'ended' && EURO.has(r.iso2) && (day || today) >= EURO.get(r.iso2)) return { euro: true, place: r.place, bank: r.bank, last: r.last, day, span, internal: `bis ${r.iso2} uses the euro since ${EURO.get(r.iso2)}` };
  if (r.status === 'ended') return { refuse: 'no_value', sentence: `The BIS record of the ${who} policy rate ends on ${r.last}, so ask for that day or an earlier one.`, internal: `bis ${r.iso2} ended ${r.last}` };
  if (r.status === 'no_figure') return { refuse: 'no_value', sentence: `The BIS record has no policy rate for ${r.place} on ${r.day}.`, internal: `bis ${r.iso2} gap ${r.day}` };
  const defaulted = !n.viaBank && !EXPLICIT.test(t);
  const limits = [];
  if (defaulted) limits.push(`No rate was named, so this is the ${who} policy rate.`);
  if (span && day) limits.push(`You named a ${span}, so this is the figure in force on its last day, ${r.asOf}.`);
  if (r.shifted) limits.push(`The file has no figure for ${day}, so this is the last one before it, for ${r.asOf}.`);
  if (r.stale) limits.push(`The latest figure is for ${r.last}. The source has not published a newer one yet.`);
  limits.push(r.sinceIsStart ? `The BIS series starts on ${r.since}, so this figure may have been in force earlier.` : `This figure has been in force since ${r.since}, the first day the BIS file shows it.`);
  if (r.freq === 'monthly') limits.push('The BIS carries only a monthly series for this country, so the figure is for the end of the month.');
  limits.push(`This is the Bank for International Settlements record of the ${who} policy rate. ${r.fileUpdated ? `The file was last updated on ${r.fileUpdated}, and it` : 'The file'} covers days up to ${r.last} for ${r.place}.`);
  // Confidence, a fixed rule: 0.90 for the BIS republication of a central bank figure; minus 0.10 when no rate was
  // named and the policy rate was taken; minus 0.05 when the figure is for an earlier day than the one asked, or late.
  const conf = Math.round((0.9 - (defaulted ? 0.1 : 0) - (r.shifted ? 0.05 : 0) - (r.stale ? 0.05 : 0)) * 100) / 100;
  const s1 = `The ${who} policy rate was ${pctWord(r.value)} percent on ${r.asOf}, as published by the Bank for International Settlements (central bank policy rates).`;
  return {
    body: {
      answer: s1,
      verdict: s1,
      confidence: conf,
      rate_pct: r.value,
      rate_name: `Policy rate, ${r.country}`,
      instrument: `bis_policy_${r.iso2.toLowerCase()}`,
      country: r.country,
      as_of: r.asOf,
      ...(day ? { asked_date: day } : {}),
      frequency: r.freq,
      publisher: 'Bank for International Settlements',
      source_name: `Bank for International Settlements, central bank policy rates (WS_CBPOL), series ${r.series}`,
      source_url: r.page,
      data_url: r.dataUrl,
      series: r.series,
      fetched_at: new Date(data.at).toISOString(),
      limitations: limits,
    },
    internal: `bis_policy_${r.iso2.toLowerCase()} ${r.asOf}${day ? ` asked ${day}` : ''}${yearOnly ? ' (year)' : ''}`,
  };
}
