// Published interest rates, in annual percent, exactly as their publisher prints them, with the observation date.
// Sources: New York Fed Markets API, FRED public CSV (Federal Reserve H.15 and G.19, Freddie Mac PMMS), Treasury
// Fiscal Data, ECB Data Portal, Bank of England Database, Bank of Canada Valet, Riksbank SWEA, Banco Central do Brasil SGS, and for any other central bank the BIS central bank policy rates file.
// Never converts, averages or estimates. A rate that is not in the table is refused in one plain sentence.
import { INSTRUMENTS, byId } from './instruments.mjs';
import { takeDate, match, VAGUE, GEO_NAMES, GEO_PLACE, GEO_ADJ, GEO_EXAMPLES, isGeneric } from './resolve.mjs';
import { READERS, SourceError } from './sources.mjs';
import { wbRate, wbExplicit, warmWorldBank } from './worldbank.mjs';
import { bisAnswer, warmBis, namesIn } from './bis.mjs';
import { mirRate } from './ecbmir.mjs';
import { STATES } from '../air/states.mjs';

// A US state named in the question, by its full name. Two letter codes are not read: they are also plain words.
const STATE_RE = new RegExp(`\\b(${Object.values(STATES).sort((a, b) => b.length - a.length).join('|')})\\b`, 'i');
const RETAIL = /\b(mortgage|home loan|car loan|auto loan|credit card|personal loan)s?\b/i;
const stateIn = (text) => { const m = STATE_RE.exec(String(text || '')); return m ? Object.values(STATES).find((s) => s.toLowerCase() === m[1].toLowerCase()) : null; };

const REFUSAL = {
  missing_rate: [400, 'Name the published rate you want, such as SOFR, the US bank prime loan rate or the Freddie Mac 30 year mortgage average.'],
  bad_date: [400, 'That date is not a real day, so write it like 2026-12-01.'],
  future_date: [404, 'That date has not happened yet, so ask for today or an earlier day.'],
  not_covered: [404, 'We do not carry that rate, so ask for one we do, such as SOFR, the US bank prime loan rate or the Freddie Mac 30 year mortgage average.'],
  country_not_covered: [404, 'We do not carry that rate for that country or issuer, so ask for its central bank policy rate, its yearly lending or deposit rate, or a US, euro area, UK, Canadian, Swedish or Brazilian rate such as SOFR.'],
  ambiguous: [404, 'That could mean several published rates, so name one, such as the federal funds target range, the ECB deposit facility rate or the Bank of England Bank Rate.'],
  need_term: [404, 'Name the term you want, such as 3 month, 2 year, 10 year or 30 year.'],
  no_value: [404, 'The publisher has no figure for that rate on or before that date.'],
  unreachable: [503, 'The publisher of that rate did not answer, so please try again shortly.'],
};
const refusal = (reason, sentence, internal) => {
  const [status, error] = REFUSAL[reason] || REFUSAL.not_covered;
  return { status, body: { error: sentence || error, reason }, ...(internal ? { internal } : {}) };
};

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthWords = (d) => `${MONTH_NAMES[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
const show = (inst, raw) => (inst.dp != null ? Number(raw).toFixed(inst.dp) : String(raw).trim());
const tag = (inst) => inst.short.replace(/^the /, '').replace(/ \((.*)\)$/, ' $1');
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPARE_AFTER = 1500, SPARE_SOON = 150, SLOW_FOR = 10 * 60000;
const slowUntil = {}; // publisher -> time until which its spare is used almost at once, set when it was late
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
// How old the latest figure may be before the answer says it is late, by how often the rate is published.
const STALE_DAYS = { daily: 7, weekly: 10, monthly: 75, quarterly: 200 };

// Confidence, a fixed rule on the kind of source, never by feel:
// 0.95 when read from the publisher's own data service, 0.90 when read from FRED (an unchanged republication);
// minus 0.10 when the request did not say which variant and a default was taken;
// minus 0.05 when the figure is for an earlier day than the one asked, or the latest figure is late.
function confidenceFor(inst, { defaulted, shifted, stale }) {
  let c = inst.src === 'fred' ? 0.9 : 0.95;
  if (defaulted) c -= 0.1;
  if (shifted) c -= 0.05;
  if (stale) c -= 0.05;
  return Math.round(c * 100) / 100;
}

function sentence(inst, v, d, { asked, low, high }) {
  const past = !!asked;
  if (inst.range) {
    if (inst.low) return `The lower limit of the federal funds target range ${past ? 'was' : 'is'} ${low} percent (the range ${past ? 'was' : 'is'} ${low} to ${high} percent) ${past ? 'on' : 'as of'} ${d}, as set by the Federal Reserve.`;
    return `The federal funds target range ${past ? 'was' : 'is'} ${low} to ${high} percent ${past ? 'on' : 'as of'} ${d}, so the upper limit ${past ? 'was' : 'is'} ${high} percent, as set by the Federal Reserve.`;
  }
  if (inst.freq === 'weekly') return `${inst.say} was ${v} percent in the week of ${d}, as published by ${inst.short}.`;
  if (inst.freq === 'monthly' || inst.freq === 'quarterly') return `${inst.say} was ${v} percent for ${monthWords(d)}, as published by ${inst.short}.`;
  if (inst.kind === 'set') return past ? `${inst.say} was ${v} percent on ${d} (${tag(inst)}).` : `${inst.say} is ${v} percent, last published for ${d} (${tag(inst)}).`;
  return `${inst.say} was ${v} percent on ${d}, as published by ${inst.short}.`;
}

async function answer(inst, { date, month, t, nowMs, note, state }) {
  let r, viaFallback = false;
  // The ECB data service is slow at times. FRED republishes the same ECB series unchanged, so it is read at the same
  // time and used only when the ECB does not answer within its shorter time limit.
  const spare = inst.fallback ? READERS.fred({ ...inst, key: inst.fallback, keyLow: null, keyHigh: null }, { date, nowMs }).catch(() => null) : null;
  const mainP = READERS[inst.src](inst, { date, nowMs });
  try {
    if (spare) {
      // The spare is used when the publisher has not answered within SPARE_AFTER. The publisher's own read still
      // finishes in the background and fills the cache for the next question.
      const wait = (slowUntil[inst.src] || 0) > Date.now() ? SPARE_SOON : SPARE_AFTER;
      const first = await Promise.race([mainP.then((v) => ({ v })), sleep(wait).then(() => ({ late: true }))]);
      if (first.late) slowUntil[inst.src] = Date.now() + SLOW_FOR;
      if (first.late) { const s = await spare; if (s) { r = s; viaFallback = true; mainP.catch(() => {}); } else r = await mainP; }
      else r = first.v;
    } else r = await mainP;
  } catch (e) {
    if (e instanceof SourceError && e.kind === 'nodata') return refusal('no_value', date ? `${inst.short.replace(/^the /, 'The ')} has no figure for that rate on or before ${date}.` : undefined, `${inst.id}: ${e.message}`);
    if (spare) { r = await spare; viaFallback = !!r; }
    if (!r) return refusal('unreachable', undefined, `${inst.id}: ${e && e.message}`);
  }
  const v = show(inst, r.raw);
  const low = r.low != null ? show(inst, r.low) : null, high = r.high != null ? show(inst, r.high) : null;
  const ratePct = inst.range ? Number(inst.low ? r.low : r.high) : Number(r.raw);
  const limitations = [];
  const dfltText = note || (inst.dflt ? inst.dflt(t) : null);
  if (dfltText) limitations.push(dfltText);
  const shifted = !!date && r.date !== date;
  if (shifted && month) limitations.push(`You named a month, so this is the last figure published on or before ${date}, for ${r.date}.`);
  else if (shifted) {
    limitations.push(inst.freq === 'daily'
      ? `No figure was published for ${date}, so this is the last one before it, for ${r.date}.`
      : `This rate is published ${inst.freq === 'weekly' ? 'once a week' : inst.freq === 'monthly' ? 'once a month' : 'once a quarter'}, so this is the last figure on or before ${date}.`);
  }
  const stale = !date && daysBetween(r.date, iso(nowMs)) > STALE_DAYS[inst.freq];
  if (stale) limitations.push(`The latest figure is for ${r.date}. The source has not published a newer one yet.`);
  if (inst.range) limitations.push(`The rate given is the ${inst.low ? 'lower' : 'upper'} limit of the range. The other limit is in range_${inst.low ? 'high' : 'low'}_pct.`);
  if (viaFallback) limitations.push(`The ${inst.srcName} did not answer in time, so this figure was read from FRED, which republishes the same series unchanged.`);
  if (inst.src === 'fred' && inst.pub === 'tsy') limitations.push('FRED posts the Treasury daily yields a day or two after the Treasury does.');
  if (inst.freq === 'quarterly') limitations.push('The Federal Reserve publishes this rate for one month in each quarter.');
  if (inst.src === 'fiscal') limitations.push('This is the average across all such securities still outstanding at the end of the month, not the rate on a new one.');
  if (inst.id === 'ca_prime') limitations.push('Each Canadian bank sets its own prime rate. This is the typical rate the Bank of Canada publishes each week.');
  const s1 = sentence(inst, v, r.date, { asked: date, low, high });
  // The mortgage averages are national. A question that names a state still gets the national figure, and is told so.
  const who = inst.pub === 'freddie' ? 'Freddie Mac' : inst.pub === 'g19' ? 'the Federal Reserve' : null;
  const named = who ? state : null;
  const s2 = named ? `It is the average for the whole United States; ${who} publishes no figure for ${named} alone.` : null;
  if (named) limitations.push(inst.pub === 'freddie'
    ? `The question names ${named}. Freddie Mac surveys lenders across the country and publishes one national average, so no state figure exists in this source.`
    : `The question names ${named}. The Federal Reserve publishes this rate as one national average, so no state figure exists in this source.`);
  const body = {
    answer: s2 ? `${s1} ${s2}` : s1,
    verdict: s1,
    confidence: confidenceFor(viaFallback ? { ...inst, src: 'fred' } : inst, { defaulted: !!dfltText, shifted, stale }),
    rate_pct: ratePct,
    rate_name: inst.name,
    instrument: inst.id,
    country: GEO_NAMES[inst.geo],
    as_of: r.date,
    ...(date ? { asked_date: date } : {}),
    frequency: inst.freq,
    ...(inst.range ? { range_low_pct: Number(r.low), range_high_pct: Number(r.high) } : {}),
    publisher: inst.publisher,
    source_name: viaFallback ? `FRED, Federal Reserve Bank of St. Louis, series ${inst.fallback}` : inst.src === 'fiscal' ? `${inst.srcName}, Average Interest Rates on US Treasury Securities` : `${inst.srcName}, series ${inst.key}`,
    source_url: inst.page,
    data_url: r.api,
    series: viaFallback ? inst.fallback : inst.key,
    fetched_at: new Date().toISOString(),
    limitations,
  };
  return { status: 200, body, internal: `${inst.id} ${r.date}${date ? ` asked ${date}` : ''}` };
}

// A request that names a kind of rate but not which one is answered with the usual one of that kind, and the answer
// says so. Only an honest default is taken: a request for a rate we do not carry is still refused.
const POLICY = { us: 'us_fed_target', ea: 'ea_deposit_facility', uk: 'uk_bank_rate', ca: 'ca_overnight_target', se: 'se_policy_rate', br: 'br_selic_target' };
function usualFor(t, geos) {
  const onlyUs = geos.every((g) => g === 'us');
  if (/\bterm sofr\b/.test(t)) return null;
  if (onlyUs && /\bt bills?\b/.test(t)) return { id: 'us_treasury_3month', note: 'No term was named, so this is the 3 month Treasury yield. Name a term such as 1 month, 6 month or 1 year for another.' };
  // An average rate asked of Treasury debt or securities, with no term and no yield named, is the Fiscal Data average
  // on all interest bearing debt, not a market yield.
  if (onlyUs && /\b(average|avg|mean)\b/.test(t) && /\b(treasury|treasuries|us government|federal government)\b/.test(t) && /\b(debt|securities|borrowing|pays?|paid)\b/.test(t)
    && !/\byields?\b|\b\d+ (year|month|week|day)\b/.test(t)) return { id: 'us_avg_total_debt', note: 'No kind of security was named, so this is the average on all interest bearing Treasury debt. Bills, notes, bonds, TIPS and floating rate notes are also carried.' };
  if (onlyUs && /\b(treasury|treasuries|t notes?|t bonds?|ust|government bonds?)\b/.test(t)) return { id: 'us_treasury_10year', note: 'No term was named, so this is the 10 year Treasury yield, the usual benchmark. Name a term such as 3 month, 2 year or 30 year for another.' };
  if (!geos.length && /\bbank rate\b/.test(t)) return { id: 'uk_bank_rate', note: 'Bank Rate is the name of the Bank of England policy rate, so that is the one given. The Bank of Canada also publishes a rate called the Bank Rate.' };
  if (isGeneric(t)) {
    if (geos.length === 1) return { id: POLICY[geos[0]], note: `No rate was named, so this is the policy rate of ${GEO_PLACE[geos[0]]}.` };
    if (!geos.length) return { id: 'us_fed_target', note: 'No rate or country was named, so this is the policy rate of the United States.' };
  }
  return null;
}

// A country or a rate the table does not carry: the World Bank yearly lending, deposit or real interest rate, when
// the request means one of those. Returns a handler result, or null when the request does not mean one of them.
async function worldBank(raw, t, { date, nowMs }) {
  // A euro area country's bank lending rate for consumption, house purchase or business, monthly from the ECB, first.
  const e = await mirRate(raw, t, { date });
  if (e) return e.refuse ? refusal(e.refuse, e.sentence, e.internal) : { status: 200, body: e.body, internal: e.internal };
  const w = await wbRate(raw, t, { date, nowMs });
  if (!w) return null;
  if (w.refuse) return refusal(w.refuse, w.sentence, w.internal);
  return { status: 200, body: w.body, internal: w.internal };
}

async function tryText(raw, { date: dateIn, nowMs, allowUsual = true, stateHint = null }) {
  const text = String(raw || '').trim();
  if (!text) return refusal('missing_rate', undefined, 'empty');
  if (text.length > 300) return refusal('not_covered', undefined, 'text longer than 300');
  const d = takeDate(text);
  if (d.bad) return refusal('bad_date', undefined, 'date not a real day');
  let date = d.date || dateIn || null;
  // A month on its own ("May 2026") means the last figure in that month, and never a day after today.
  if (d.month && date > iso(nowMs)) date = d.date.slice(0, 7) <= iso(nowMs).slice(0, 7) ? iso(nowMs) : date;
  if (date && date > iso(nowMs)) return refusal('future_date', undefined, `future ${date}`);
  if (!/[a-z]/i.test(d.rest)) return refusal('missing_rate', undefined, 'no words');
  // A US state named in a question about a home, car, card or personal loan means the United States. It is taken out
  // before places are read, so that New Mexico is not Mexico and Georgia is not the country. The answer says the
  // figure is national.
  const own = RETAIL.test(d.rest) ? stateIn(d.rest) : null;
  const state = own || stateHint;
  const m = match(own ? d.rest.replace(STATE_RE, ' US ') : d.rest);
  // A yearly lending, deposit or real interest rate asked for by name and year is the World Bank figure, also for a
  // country the table carries. If the World Bank holds none, the table gets its turn.
  if (wbExplicit(m.t)) { const w = await worldBank(text, m.t, { date, nowMs }); if (w && w.status === 200) return w; }
  // A policy rate of a central bank the table does not carry is answered from the BIS record, for any day it covers.
  if (!m.geos.size) {
    const b = await bisAnswer(text, m.t, { date, span: d.month ? 'month' : null, nowMs });
    // A country that uses the euro: its policy rate is the European Central Bank's, read from the ECB itself.
    if (b && b.euro) {
      const e = await tryText('ECB deposit facility rate', { date: b.day || date, nowMs, allowUsual: false });
      if (e && e.status === 200) {
        const first = `${b.place} uses the euro, so its policy rate is set by the European Central Bank. The BIS record for the ${b.bank} ends on ${b.last}.`;
        return { status: 200, body: { ...e.body, limitations: [first, 'The ECB sets three key rates. This is the deposit facility rate, the one that steers its policy.', ...(e.body.limitations || []).filter((l) => !/three key rates/.test(l))], confidence: Math.min(e.body.confidence ?? 0.85, 0.85) }, internal: `${b.internal} | ${e.internal}` };
      }
      return refusal('no_value', `${b.place} uses the euro, so ask for a European Central Bank rate, such as the ECB deposit facility rate.`, b.internal);
    }
    if (b) return b.refuse ? refusal(b.refuse, b.sentence, b.internal) : { status: 200, body: b.body, internal: b.internal };
    // Another country or its central bank is named but the rate asked is not its policy rate (a bond yield, a discount
    // rate, a mortgage rate). It is never answered with a rate from the table, which belongs to a different country.
    if (namesIn(m.t).isos.length) m.other = true;
  }
  if (m.other) {
    const w = await worldBank(text, m.t, { date, nowMs });
    return w || refusal('country_not_covered', undefined, `other place in "${m.t}"`);
  }
  if (!m.best) {
    // A euro area country's bank lending rate, even when the text also says ECB or euro area.
    const e = await mirRate(text, m.t, { date });
    if (e) return e.refuse ? refusal(e.refuse, e.sentence, e.internal) : { status: 200, body: e.body, internal: e.internal };
    const geos = [...m.geos];
    // A country outside the table with a lending, deposit or real interest rate asked for.
    if (!geos.length) { const w = await worldBank(text, m.t, { date, nowMs }); if (w && w.status === 200) return w; }
    const usual = allowUsual ? usualFor(m.t, geos) : null;
    if (usual) return answer(byId(usual.id), { date, month: !!d.month, t: m.t, nowMs, note: usual.note, state });
    for (const v of VAGUE) {
      if (!v.rx.test(m.t)) continue;
      if (v.geos.length ? geos.some((g) => !v.geos.includes(g)) : geos.length) continue;
      return refusal(v.reason, v.say, `vague "${m.t}"`);
    }
    const examples = geos.map((g) => GEO_EXAMPLES[g]).join(', or ');
    if (isGeneric(m.t)) {
      return geos.length
        ? refusal('ambiguous', `Name which ${geos.map((g) => GEO_ADJ[g]).join(' or ')} rate you want, such as ${examples}.`, `generic with place "${m.t}"`)
        : refusal('ambiguous', undefined, `generic "${m.t}"`);
    }
    return geos.length
      ? refusal('not_covered', `We do not carry that rate for ${geos.map((g) => GEO_PLACE[g]).join(' or ')}, so ask for ${examples}.`, `no row for "${m.t}"`)
      : refusal('not_covered', undefined, `no row for "${m.t}"`);
  }
  // Several Treasury averages named in one question ("bills, notes and bonds"): each is answered, in the order asked.
  if (m.ties.length && [m.best, ...m.ties].every((r) => r.src === 'fiscal')) {
    const asked = [m.best, ...m.ties].map((r) => ({ r, at: m.t.search(r.all[1]) })).sort((x, y) => x.at - y.at).map((x) => x.r);
    const parts = await Promise.all(asked.map((r) => answer(r, { date, month: !!d.month, t: m.t, nowMs, state })));
    if (parts.every((p) => p.status === 200)) {
      const b = parts.map((p) => p.body);
      const when = monthWords(b[0].as_of);
      const list = b.map((x, i) => `${show(asked[i], x.rate_pct)} percent on ${asked[i].say.replace(/^The average interest rate on /, '')}`);
      const s1 = `The average interest rates for ${when}, as published by Treasury Fiscal Data, were ${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}.`;
      const body = { ...b[0], answer: s1, verdict: s1, rate_name: asked.map((r) => r.name).join('; '), instrument: asked.map((r) => r.id).join(','),
        rates: b.map((x, i) => ({ name: asked[i].name, rate_pct: x.rate_pct, as_of: x.as_of })),
        confidence: Math.min(...b.map((x) => x.confidence)),
        limitations: [`The question names ${b.length} rates, so each is given; rate_pct is the first one named, ${asked[0].name.replace(/^Average Interest Rate on /, '')}.`, ...new Set(b.flatMap((x) => x.limitations))] };
      return { status: 200, body, internal: `several ${asked.map((r) => r.id).join(' ')} ${b[0].as_of}` };
    }
  }
  if (m.ties.length) {
    const names = [m.best, ...m.ties].map((r) => r.say.replace(/^The /, 'the ').replace(/,$/, ''));
    return refusal('ambiguous', `That could mean ${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}, so name the one you want.`, `tie ${[m.best, ...m.ties].map((r) => r.id).join(' ')}`);
  }
  return answer(m.best, { date, month: !!d.month, t: m.t, nowMs, state });
}

// q: plain object of query params. Reads `rate`, then question, query, prompt, q, text. Optional `date` (YYYY-MM-DD).
export async function rateQuote(q, opts = {}) {
  q = q || {};
  const all = ['rate', 'question', 'query', 'prompt', 'q', 'text'].map((k) => (typeof q[k] === 'string' ? q[k] : '')).join(' \n ');
  const given = fromGivenList(q);
  const r = given || (await rateQuoteCore(q, opts));
  // Asked in basis points: the answer says the rate both ways. rate_pct stays in percent, as the file states.
  if (r.status === 200 && r.body && typeof r.body.rate_pct === 'number' && /\bbasis points?\b|\bbps\b|\bbips\b/i.test(all)) {
    const bps = Math.round(r.body.rate_pct * 100 * 100) / 100;
    const add = (x) => (typeof x === 'string' ? x.replace(/ percent\b/, ` percent (${bps.toLocaleString('en-US')} basis points)`) : x);
    r.body = { ...r.body, answer: add(r.body.answer), verdict: add(r.body.verdict), rate_bps: bps };
  }
  return r;
}

// A list of rates given in the question itself ("24 months 4.75%, 48 months 5.90%") and a term asked for ("pay it off
// in 4 years"): the rate on the list for that term. Only an exact term on the list is answered; nothing is worked out.
const TERM_RX = /(\d+(?:\.\d+)?)\s*[- ]?\s*(months?|mos?|years?|yrs?)\b\s*[:=,]?\s*(?:at\s+)?(\d+(?:\.\d+)?)\s*%/gi;
function fromGivenList(q) {
  const parts = ['rate', 'question'].map((k) => (typeof q[k] === 'string' ? q[k] : ''));
  const listText = parts.find((p) => (p.match(TERM_RX) || []).length >= 2);
  if (!listText) return null;
  const rows = [...listText.matchAll(TERM_RX)].map((m) => ({ months: /^y/i.test(m[2]) ? Number(m[1]) * 12 : Number(m[1]), pct: Number(m[3]), text: m[0] }));
  const ask = parts.join(' \n ').replace(TERM_RX, ' ');
  const t = ask.match(/(\d+(?:\.\d+)?)\s*[- ]?\s*(months?|years?|yrs?)\b/i);
  if (!t) return null;
  const months = /^y/i.test(t[2]) ? Number(t[1]) * 12 : Number(t[1]);
  const row = rows.find((r) => r.months === months);
  if (!row) return null;
  const v = row.pct.toFixed(2);
  const term = months % 12 === 0 ? `${months} month (${months / 12} year)` : `${months} month`;
  const s1 = `For a ${term} term, the rate on the list given is ${v} percent.`;
  return { status: 200, internal: `given list, ${months} months`, body: {
    answer: s1, verdict: s1, confidence: 0.95, rate_pct: row.pct, rate_name: `Rate given in the question for ${months} months`, instrument: 'given_list',
    term_months: months, given: rows.map((r) => ({ months: r.months, rate_pct: r.pct })), source_name: 'The rates given in the question', source_url: null,
    fetched_at: new Date().toISOString(), limitations: ['This rate is read from the list given in the question, not from a published source.'] } };
}

async function rateQuoteCore(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const pick = (k) => (typeof q[k] === 'string' ? q[k].trim() : '');
  const question = pick('question') || pick('query') || pick('prompt');
  const text = pick('rate') || question || pick('q') || pick('text');
  if (!text) return refusal('missing_rate', undefined, 'no rate param');
  let dateIn = /^\d{4}-\d{2}-\d{2}$/.test(pick('date')) ? pick('date') : null;
  if (!dateIn && question && question !== text) { const qd = takeDate(question); if (qd.date) dateIn = qd.date; }
  let r;
  // When a fuller question came with the rate text, a vague rate text does not take its default until the question
  // has had its turn, because the question may name the rate.
  const hasQuestion = !!question && question !== text;
  // The rate text may be short ("mortgage rate") while the fuller question names a US state. The state is carried over.
  const stateHint = hasQuestion && RETAIL.test(question) ? stateIn(question) : null;
  try { r = await tryText(text, { date: dateIn, nowMs, allowUsual: !hasQuestion, stateHint }); } catch (e) { r = refusal('unreachable', undefined, `threw: ${e && e.message}`); }
  // The rate text gave no answer, but a fuller question is present: try once more on that.
  if (r.status !== 200 && r.status !== 503 && question && question !== text) {
    let r2;
    try { r2 = await tryText(question, { date: dateIn, nowMs }); } catch { r2 = null; }
    if (r2 && r2.status === 200) return { ...r2, internal: `${r2.internal}; rate text refused (${r.internal}), answered from question` };
    let r3;
    try { r3 = await tryText(text, { date: dateIn, nowMs, stateHint }); } catch { r3 = null; }
    if (r3 && r3.status === 200) return r3;
  }
  return r;
}

// Reads the latest figure of every rate in the table, four at a time, so a question about a current rate is answered
// from memory. Runs when the service starts and again every 20 minutes, inside the 30 minute life of a daily figure.
async function refreshAll() {
  const list = [...INSTRUMENTS];
  const worker = async () => { for (let inst = list.shift(); inst; inst = list.shift()) { try { await READERS[inst.src](inst, { nowMs: Date.now() }); } catch { /* the next round tries again */ } } };
  await Promise.all([worker(), worker(), worker(), worker()]);
}
let refreshTimer = null;
export async function warm() {
  await Promise.allSettled([refreshAll(), warmWorldBank(), warmBis()]);
  if (!refreshTimer) { refreshTimer = setInterval(() => { refreshAll().catch(() => {}); }, 20 * 60000); refreshTimer.unref(); }
}
