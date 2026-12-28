// Economy figures by country and year, read from the World Bank World Development Indicators (percent and rate series),
// and central bank or market interest rates handed to the published rates engine.
// Series are chosen by fixed rules from the table in series.mjs (no language model). A World Bank code typed in the request
// is honoured for any series whose unit is a percent. Whole series for every country are read once and kept for a day
// (data.mjs), so an answer rarely waits for the World Bank. Never fills a gap with a figure from another year, except the
// plain case of a year that has not been published yet, which is answered with the latest year and says so.
import { warmMarkets, findPlace, place, findCapital } from '../cap/markets.mjs';
import { rateQuote } from '../rates/service.mjs';
import { warmBis, bisStats } from '../rates/bis.mjs';
import { SERIES, BY_CODE, WARM, pickSeries, pickDetail, prep, codeIn, flat, JOBS_RX, NOT_JOBS_RX, CENTRAL_BANK_RX, GENERIC_INTEREST_RX, NOT_PERCENT_RX, SAMPLE } from './series.mjs';
import { readSeries, seriesMeta, warmSeries, memoryReport } from './data.mjs';
import { catalogueMatch, listedName, leftOver } from './catalogue.mjs';

const REFUSAL = {
  missing_country: [400, 'Name a country or a World Bank group of countries, for example Nigeria or the euro area.'],
  unknown_country: [404, 'We could not tell which country or World Bank group that is. Use the full country name or its three letter ISO code.'],
  bad_year: [400, 'Give one year from 1960 to 2100, for example 2022, or leave the year out for the latest.'],
  many_years: [400, 'Ask for one year at a time.'],
  unsupported_indicator: [404, `That indicator is not covered. We cover many World Bank percent series, such as ${SAMPLE}.`],
  no_value_year: [404, 'The World Bank has no figure for that year.'],
  no_value: [404, 'The World Bank publishes no figure for that indicator and place.'],
  unreachable: [503, 'The World Bank did not respond in time. Please try again shortly.'],
};
const refuse = (reason, internal, sentence) => { const [status, error] = REFUSAL[reason]; return { status, body: { error: sentence || error, reason }, internal }; };

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const plainName = (s) => String(s).replace(/[\u2010-\u2015-]/g, ' ').replace(/\s+/g, ' ').trim();
// Two places, three when the value is under 0.1, rounded away from zero on the digits as published.
const num = (v) => { const a = Math.abs(v); const d = a !== 0 && a < 0.1 ? 3 : 2; return (Math.round(a * 10 ** d + 1e-7) / 10 ** d).toFixed(d); };
const words = (v) => (v < 0 && Number(num(v)) !== 0 ? `minus ${num(v)}` : num(v));

// ---------- places, with "the" where English takes it ----------
const AGG_WORDS = { WLD: 'the world', EMU: 'the euro area', EUU: 'the European Union', OED: 'the OECD member countries', ARB: 'the Arab World', LDC: 'the least developed countries', HPC: 'the heavily indebted poor countries' };
const NO_THE = /^(sub|africa|east asia|south asia|europe and|latin america|north america|middle east|central|caribbean|pacific|small|fragile|ida|ibrd|late|early|post|pre|not|other|south|east|west|north)/i;
const THE_IDS = new Set(['NLD', 'PHL', 'ARE', 'BHS', 'GMB', 'MDV', 'COM', 'USA', 'GBR', 'COD', 'COG', 'CAF', 'DOM']);
const THE_RX = /\b(Islands?|Republic|States|Kingdom|Emirates)\b/;
const SHORT = { RUS: 'Russia', IRN: 'Iran', EGY: 'Egypt', VEN: 'Venezuela', YEM: 'Yemen', TUR: 'Turkey', VNM: 'Vietnam', LAO: 'Laos', KGZ: 'the Kyrgyz Republic', SVK: 'the Slovak Republic' };
export function inWhere(p) {
  if (AGG_WORDS[p.id]) return AGG_WORDS[p.id];
  let d = plainName(p.display).replace(/\s*&\s*/g, ' and ');
  if (p.agg) {
    if (/income$/i.test(d)) return `the ${d.toLowerCase()} group`;
    return NO_THE.test(d) ? d : `the ${d}`;
  }
  if (SHORT[p.id]) return SHORT[p.id];
  if (/^the /i.test(d)) return d;
  return THE_IDS.has(p.id) || THE_RX.test(d) ? `the ${d}` : d;
}

// ---------- country ----------
const SKIP3 = new Set(['GDP', 'CPI', 'THE', 'AND', 'FOR', 'WAS', 'WHAT', 'ILO', 'GNI', 'GNP', 'ECB', 'FED', 'BOE', 'FDI', 'NPL', 'USD', 'EUR']);
function resolveCountry(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  // A code in brackets, such as "Iran, Islamic Rep. (IRN)", is exact. The name outside the brackets is the second choice.
  const inBr = [...t.matchAll(/\(([^()]*)\)/g)].map((m) => m[1].trim());
  const base = t.replace(/\([^()]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  for (const c of inBr) { const up = c.toUpperCase(); if (/^[A-Z]{3}$/.test(up) && place(up)) return place(up); }
  const tryOne = (s) => {
    const cleaned = s.replace(/[.,;:!?]+$/, '').trim();
    if (!cleaned) return null;
    if (/^[A-Za-z]{2,3}$/.test(cleaned)) {
      const up = cleaned.toUpperCase();
      if (up.length === 3 && place(up)) return place(up);
      const f = findPlace(up, { codes: true }) || findPlace(cleaned);
      return f ? place(f.id) : null;
    }
    const f = findPlace(s) || findPlace(s, { codes: true });
    return f ? place(f.id) : null;
  };
  return tryOne(base) || tryOne(t.replace(/[()]/g, ' ')) || inBr.map((c) => tryOne(c)).find(Boolean) || null;
}
function countryFromQuestion(text) {
  const f = findPlace(text);
  if (f) return place(f.id);
  for (const m of String(text).matchAll(/\b[A-Z]{3}\b/g)) { if (SKIP3.has(m[0])) continue; const p = place(m[0]); if (p) return p; }
  return null;
}

// ---------- the indicator ----------
const famOf = (s) => s.id.split('_')[0];
// -> { kind: 'wb', S, defaulted?, note? } | { kind: 'code', code } | { kind: 'listed', code, name } | { kind: 'rate', generic } | { refuse: ... }
// drop: words that are not part of the indicator, such as the name of the country.
const listed = (c) => (BY_CODE.has(c.code) ? { kind: 'wb', S: BY_CODE.get(c.code) } : { kind: 'listed', code: c.code, name: c.name });
function decideIndicator(ind, question, drop = []) {
  const texts = [];
  if (ind) texts.push(ind);
  if (question && question !== ind) texts.push(question);
  // 1 a World Bank code typed in the request
  for (const t of texts) { const c = codeIn(t); if (c) return BY_CODE.has(c) ? { kind: 'wb', S: BY_CODE.get(c) } : { kind: 'code', code: c }; }
  // 2 a central bank or market rate
  for (const t of texts) {
    const f = flat(t);
    const s = pickSeries(t);
    if (CENTRAL_BANK_RX.test(f) && !(s && s.rateKind === 'wb')) return { kind: 'rate', generic: false };
  }
  // 3 a series named in the words. The indicator field leads; the question may name a closer variant of the same family.
  const a = ind ? pickSeries(ind) : null;
  const b = question ? pickSeries(question) : null;
  let S = a || b;
  if (a && b && a !== b && famOf(a) === famOf(b) && flatLen(question, b) > flatLen(ind, a)) S = b;
  if (S) {
    // A general row can take a request that names something narrower ("debt service" read as services). When the row
    // leaves a word of the request unexplained and the World Bank's own list has exactly one series that carries every
    // word, that series is given instead.
    const src = S === a ? ind : question;
    const d = pickDetail(src);
    if (d && d.S === S && leftOver(src, [d.hit, S.name, S.unit, listedName(S.code)], drop)) {
      const c = catalogueMatch(src, drop);
      if (c && c.code !== S.code) return listed(c);
      // No better series, and a word of a short indicator text went unused: the answer says so.
      if (src === ind) return { kind: 'wb', S, unsure: true };
    }
    return { kind: 'wb', S };
  }
  // 4 a plain "interest rate"
  for (const t of texts) if (GENERIC_INTEREST_RX.test(flat(t))) return { kind: 'rate', generic: true };
  // 4b a series the table does not carry, found by its words in the World Bank's own list of percent series
  for (const t of texts) { const c = catalogueMatch(t, drop); if (c) return listed(c); }
  // 5 nothing named: work and jobs mean unemployment, and so does no indicator at all
  const un = SERIES.find((s) => s.id === 'unemp');
  const all = flat(texts.join(' '));
  if (!texts.length) return { kind: 'wb', S: un, defaulted: true, dfltNote: 'No indicator was named, so the unemployment rate is given.' };
  if (JOBS_RX.test(all) && !NOT_PERCENT_RX.test(all) && !NOT_JOBS_RX.test(all)) return { kind: 'wb', S: un, defaulted: true, dfltNote: 'The indicator was not clear but it is about work, so the unemployment rate is given.' };
  if (!ind && !NOT_PERCENT_RX.test(all) && !NOT_JOBS_RX.test(all)) return { kind: 'wb', S: un, defaulted: true, dfltNote: 'No indicator was named, so the unemployment rate is given.' };
  return { refuse: true };
}
function flatLen(text, S) { const t = prep(text); let best = 0; for (const rx of S.pats) { const m = t.match(rx); if (m && m[0].length > best) best = m[0].length; } return best; }

// "(% of GDP)" in a World Bank series name becomes the words "percent of GDP".
function unitFromName(name) {
  const m = name.match(/\(([^()]*%[^()]*)\)/);
  const unit = m ? plainName(m[1].replace(/annual\s*%/i, 'percent a year').replace(/%/g, 'percent').replace(/(\d)\s*[\u2010-\u2015-]\s*(\d)/g, '$1 to $2')) : 'percent';
  const base = plainName(name.replace(/\s*\([^()]*\)/g, '')).replace(/,\s*total$/i, '');
  return { unit, base };
}

// ---------- central bank rates ----------
const todayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
async function viaRates({ indText, question, cRaw, p, year, nowMs, generic }) {
  const today = todayOf(nowMs);
  const cur = +today.slice(0, 4);
  let date = null, yearNote = null;
  if (year != null) {
    if (year > cur) { date = today; yearNote = `${year} has not come yet, so this is the latest figure.`; }
    else if (year === cur) { date = today; yearNote = `This is the last figure published so far in ${year}.`; }
    else { date = `${year}-12-31`; yearNote = `This is the last figure published in ${year}.`; }
  }
  const place_ = cRaw ? cRaw.replace(/\([^()]*\)/g, ' ').replace(/\s+/g, ' ').trim() : '';
  const tries = [];
  const namesBank = /\b(ecb|european central bank|bank of england|bank of canada|boe|riksbank|selic|federal funds|fed funds|fomc|sofr|sonia|corra|estr|federal reserve|fed)\b/i.test(indText);
  if (place_) tries.push(`${indText} ${place_}`);
  // Without a country, or when the rate text names its own bank, the rate text alone says where it is.
  if (!place_ || namesBank) tries.push(indText);
  if (place_ && p && !p.agg && /\b(ecb|european central bank|euro)\b/i.test(indText)) tries.push(`${indText} euro area`);
  let r = null;
  for (const text of [...new Set(tries)]) {
    try { r = await rateQuote({ rate: text, ...(date ? { date } : {}) }, { nowMs }); } catch { r = null; }
    if (r && r.status === 200) break;
    if (r && r.status === 503) break;
  }
  if (!r) return null;
  if (r.status !== 200) return { refused: r };
  const b = r.body;
  const asOfYear = +String(b.as_of).slice(0, 4);
  // The rates engine also reads the World Bank lending rate for places with no published central bank rate. That is a
  // whole year figure, so no last day wording is added for it.
  const wb = /^wb_/.test(String(b.instrument));
  const answer = year != null && !wb ? `${b.answer} ${yearNote}` : b.answer;
  const limitations = [...(b.limitations || [])];
  if (year != null && !wb) limitations.push(`A year with no day was asked, so the figure for the last day of ${year > cur ? 'now' : year === cur ? 'the year so far' : year} is given.`);
  if (generic && !wb) limitations.push('No named rate was given, so the usual policy rate of that place is given.');
  // Fixed rule: the rates engine's own confidence, minus 0.05 when a whole year was turned into its last day.
  const confidence = Math.round((b.confidence - (year != null ? 0.05 : 0)) * 100) / 100;
  return {
    status: 200,
    body: {
      answer,
      verdict: answer,
      confidence,
      rate_pct: b.rate_pct,
      indicator: b.rate_name,
      series_code: b.series,
      country_name: b.country,
      country_code: p ? p.id : null,
      year: asOfYear,
      latest: year == null,
      ...(b.range_low_pct != null ? { range_low_pct: b.range_low_pct, range_high_pct: b.range_high_pct } : {}),
      as_of: b.as_of,
      source_name: b.source_name,
      source_url: b.source_url,
      data_url: b.data_url,
      fetched_at: new Date(nowMs).toISOString(),
      limitations,
    },
    internal: `rate ${b.instrument} ${b.as_of}`,
  };
}

// q: query params. indicator, country, year, and question (the whole request in words).
export async function macroIndicator(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const str = (k) => (typeof q[k] === 'string' ? q[k].trim() : typeof q[k] === 'number' ? String(q[k]) : '');
  const question = str('question') || str('query') || str('prompt');
  try { await warmMarkets(); } catch { return refuse('unreachable', 'country list did not load'); }

  // country (read first, so its name is never taken for a word of the indicator)
  const cRaw = str('country');
  let p = null, capital = null;
  if (cRaw) p = resolveCountry(cRaw);
  if (!p && question) p = countryFromQuestion(question);
  // No country was named, but a capital city was: the series is national, so the city stands for its country.
  if (!p) {
    const c = (cRaw && findCapital(cRaw)) || (question && findCapital(question, { sentence: true })) || null;
    if (c) { p = place(c.id); capital = c.city; }
  }
  const capNote = capital ? `${capital} is the capital of ${p.display}. This series is published for the whole country, not for a city, so the figure for ${p.display} is given.` : null;
  const capSay = capital ? `${capital} is the capital of ${p.display}, so the national figure is given.` : '';
  const withCap = (r) => (capNote && r && r.status === 200 ? { ...r, body: { ...r.body, answer: `${r.body.answer} ${capSay}`, verdict: `${r.body.answer} ${capSay}`, confidence: Math.round(Math.max(0.1, (r.body.confidence ?? 0.9) - 0.1) * 100) / 100, limitations: [capNote, ...(r.body.limitations || [])] } } : r);

  const ind = str('indicator');
  const dec = decideIndicator(ind, question, [cRaw, p && p.name, p && p.display].filter(Boolean));
  if (dec.refuse) return refuse('unsupported_indicator', 'indicator not placed');

  // year
  let year = null;
  const yRaw = str('year');
  if (yRaw) {
    if (!/^\d{4}$/.test(yRaw.replace(/\.0+$/, ''))) {
      if (!/^(latest|current|now|recent|most recent|last|newest|n\/a|none|null|any)$/i.test(yRaw)) return refuse('bad_year', 'year not a four digit number');
    } else {
      year = +yRaw.replace(/\.0+$/, '');
      if (year < 1960 || year > 2100) return refuse('bad_year', 'year out of range');
    }
  } else if (question) {
    const ys = [...new Set([...question.matchAll(/\b(19[6-9]\d|20\d\d|2100)\b/g)].map((m) => +m[1]))];
    if (ys.length > 1) return refuse('many_years', 'question names several years');
    if (ys.length === 1) year = ys[0];
  }

  // central bank and market rates
  let dflt = null;
  if (dec.kind === 'rate') {
    if (dec.generic && !p) return cRaw ? refuse('unknown_country', 'country text not placed') : refuse('missing_country', 'no country given');
    const indText = ind && !codeIn(ind) ? ind : question || ind;
    const hit = await viaRates({ indText, cRaw: capital ? p.name : cRaw || (p ? p.name : ''), p, year, nowMs, generic: dec.generic });
    if (hit && hit.status === 200) return withCap(hit);
    if (!dec.generic) {
      if (hit && hit.refused) return { status: hit.refused.status, body: { error: hit.refused.body.error, reason: hit.refused.body.reason }, internal: hit.refused.internal };
      return refuse('unreachable', 'rates engine gave nothing');
    }
    // A plain "interest rate" that the published rates do not carry for that place: the World Bank lending rate, said plainly.
    dec.kind = 'wb';
    dec.S = SERIES.find((s) => s.id === 'rate_lend');
    dec.defaulted = true;
    dec.dfltNote = 'No named rate was given and no published central bank rate is held for this place, so the World Bank lending interest rate is given. It is the rate banks charge on loans, not the central bank rate.';
  }

  if (!p) return cRaw ? refuse('unknown_country', 'country text not placed') : refuse('missing_country', 'no country given');

  // a code typed in the request that is not in our table
  let S = dec.S;
  let typedUnit = null;
  if (dec.kind === 'code' || dec.kind === 'listed') {
    let full = dec.name;
    if (dec.kind === 'code') {
      let meta;
      try { meta = await seriesMeta(dec.code); } catch { return refuse('unreachable', `meta read failed for ${dec.code}`); }
      if (!meta.exists) return refuse('unsupported_indicator', 'typed code not found', `That World Bank series code was not found. Check the code, or ask by name, for example ${SAMPLE}.`);
      if (!/%|percent/i.test(meta.name)) return refuse('unsupported_indicator', `typed code ${dec.code} not a percent`, `That World Bank series is not a percent or a rate, so we cannot give it. We cover many percent series, such as ${SAMPLE}.`);
      full = meta.name;
    }
    const { unit, base } = unitFromName(full);
    typedUnit = { unit, base, full };
    const ilo = /modeled ILO estimate/i.test(full);
    S = { id: dec.kind === 'listed' ? 'listed' : 'typed', code: dec.code, name: base, unit, pats: [], typed: true, ...(ilo ? { tag: 'modelled ILO estimate', labour: true } : {}) };
  }

  const keys = [p.id, p.iso2].filter(Boolean);
  let rd;
  try { rd = await readSeries(S.code, keys); } catch (e) { return refuse('unreachable', `World Bank read failed for ${p.id}: ${e && e.message}`); }
  const where = inWhere(p);
  // A World Bank name starts with a capital. Inside a sentence it takes a small letter, unless it is an acronym.
  const nameLow = S.typed && /^[A-Z][a-z]/.test(S.name) ? S.name.charAt(0).toLowerCase() + S.name.slice(1) : S.name;
  // "were" for a plural name. Our own rows carry a mark; a World Bank name is read by its first and last word.
  const head = S.name.split(',')[0].trim().split(' ');
  const many = S.typed ? [head[0], head[head.length - 1]].some((w) => /^(children|people)$/i.test(w) || (/[a-z]s$/i.test(w) && !/(ss|us|is)$/i.test(w))) : !!S.pl;
  const was = many ? 'were' : 'was';
  if (!rd.row) return refuse('no_value', `no ${S.code} values at all for ${p.id}`, `The World Bank publishes no figure for ${nameLow} in ${where}.`);
  const { y: ys, v: vs } = rd.row;
  const first = ys[0], last = ys[ys.length - 1];
  const idx = new Map(); for (let i = 0; i < ys.length; i++) idx.set(ys[i], i);
  let y = year, beyond = false;
  if (year == null) y = last;
  else if (year > last) { y = last; beyond = true; }
  else if (!idx.has(year)) {
    return refuse('no_value_year', `no ${year} value for ${p.id} ${S.code}`, `The World Bank has no figure for ${nameLow} in ${where} in ${year}. The record it does hold for ${where} runs from ${first} to ${last}.`);
  }
  const value = vs[idx.get(y)];
  // A record that stopped years before the year asked is said to have ended, not to be late.
  const ended = beyond && Math.min(year, new Date(nowMs).getUTCFullYear()) - y > 3;
  const tag = S.tag ? `, ${S.tag}` : '';
  const vtxt = words(value);
  const lead = S.typed ? `${cap(S.name)} for ${where}` : `${cap(S.name)} in ${where}`;
  const answer = ended
    ? `The World Bank record for ${nameLow} in ${where} ends in ${y}, so it has no ${year} figure. The last one, for ${y}, was ${vtxt} ${S.unit} (World Bank series ${S.code}${tag}).`
    : beyond
    ? `The World Bank has no ${year} figure yet for ${nameLow} in ${where}. The latest, for ${y}, was ${vtxt} ${S.unit} (World Bank series ${S.code}${tag}).`
    : `${lead} in ${y} ${was} ${vtxt} ${S.unit} (World Bank series ${S.code}${tag}).`;
  const limitations = [S.labour
    ? 'This is the World Bank modelled estimate based on International Labour Organization data, one annual figure. It can differ from a national statistics office figure.'
    : 'This is one annual figure as the World Bank publishes it, so it can differ from a national statistics office figure.'];
  if (S.note) limitations.push(S.note);
  if (typedUnit) limitations.push(`The series is named by the World Bank as: ${typedUnit.full}.`);
  if (dec.unsure) limitations.push('Not every word of the request was matched, so check that this series is the one you meant.');
  if (dec.kind === 'listed') limitations.push('Your words were matched to this World Bank series by its name. If you meant another series, name it more fully or give its World Bank code.');
  if (year == null) limitations.push(`No year was asked, so the latest year with a value (${y}) is given.`);
  if (ended) limitations.push(`The World Bank record ends in ${y}, well before ${year}, so this is an old figure and not one for ${year}.`);
  else if (beyond) limitations.push(`The World Bank has not published a figure for ${year} yet, so the latest year it holds (${y}) is given.`);
  if (dec.dfltNote) limitations.push(dec.dfltNote);
  if (p.agg) limitations.push('This is a World Bank group of countries, not a single country.');
  if (ys.length < last - first + 1) limitations.push(`The record has gaps, so not every year from ${first} to ${last} has a value.`);
  if (rd.source === 'stale copy') limitations.push('The World Bank could not be reached for a refresh, so this is the last copy we hold.');
  // Fixed rule: 0.95 when the asked year has a published value, 0.9 when the latest year was chosen,
  // 0.6 when the asked year is not published yet and the latest year is given, 0.3 when the record ended more than
  // three years before the asked year; minus 0.1 for a group total,
  // minus 0.15 when the indicator was taken by default (work and jobs read as unemployment, or a plain interest rate)
  // or was matched by its words to a series outside our own table, or a school level was not named; minus 0.1 when a
  // word of the indicator text went unused.
  let confidence = ended ? 0.3 : beyond ? 0.6 : year != null ? 0.95 : 0.9;
  if (p.agg) confidence -= 0.1;
  if (dec.defaulted || dec.kind === 'listed' || S.loose) confidence -= 0.15;
  else if (dec.unsure) confidence -= 0.1;
  confidence = Math.round(confidence * 100) / 100;
  const ans = answer;
  return withCap({
    status: 200,
    body: {
      answer: ans,
      verdict: ans,
      confidence,
      rate_pct: value,
      indicator: S.name,
      series_code: S.code,
      country_name: p.name,
      country_code: p.id,
      year: y,
      ...(beyond ? { year_asked: year } : {}),
      latest: year == null,
      last_updated: rd.updated,
      as_of: String(y),
      source_name: `World Bank, World Development Indicators, ${S.code}`,
      source_url: `https://data.worldbank.org/indicator/${S.code}?locations=${p.id}`,
      fetched_at: new Date(nowMs).toISOString(),
      limitations,
    },
    internal: `${S.id} ${p.id} ${y}${year == null ? ' (latest)' : beyond ? ' (beyond)' : ' (asked)'} ${rd.source}${capital ? ' via capital ' + capital : ''}`,
  });
}

let warmed = null;
// Loads the country list, then the most asked series for every country in the background, a few at a time.
export async function warm() {
  await warmMarkets();
  // The central bank file is read here too, so a plain interest rate question never finds it cold.
  if (!warmed) warmed = Promise.allSettled([warmSeries(WARM, 2), bisStats().countries ? null : warmBis()]);
  return true;
}
export const warmFinished = () => warmed || Promise.resolve();
export { memoryReport };
