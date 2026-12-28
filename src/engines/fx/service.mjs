// Foreign exchange. Two handlers: fxRate (how many of a currency one US dollar buys) and fxConvert (an amount from one
// currency into another). The European Central Bank daily reference rate leads. The live market quote is given beside it,
// and leads only for a currency the daily list does not carry or when the daily list cannot be read. The two are never
// averaged. Any national currency either source quotes, by code or by name.
import { liveQuote, ecbQuote, quotePage, ecbUrl, ecbOn, erRates } from './feed.mjs';
import { scan, classify, currencyName, fractionDigits } from './resolve.mjs';
import { isoZ } from '../../lib/time.mjs';

const DAY = 86400000;
const MAX_AGE_MS = 4 * DAY;      // an older live quote is not used
const REF_OLD_MS = 5 * DAY;      // a daily rate older than this gives way to a fresh live quote
const LIVE_WAIT_MS = 350;        // when the daily rate leads, a first live quote is waited for only this long
const WARM_CODES = ['EUR', 'SEK', 'CAD', 'GBP', 'JPY'];
const WARM_EVERY_MS = 4 * 60000; // under the 10 minute life of a daily list read, so these never go cold
const DISAGREE_PCT = 2;          // live and daily rate further apart than this: say so
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

const REFUSAL = {
  missing_currency: [400, 'Name a currency by its code or its name, for example CAD, EUR or SEK.'],
  missing_pair: [400, 'Name the currency to convert from and the one to convert into, for example USD and EUR.'],
  bad_amount: [400, 'The amount must be a plain number from 0 up, for example 25.'],
  two_currencies: [400, 'This route quotes one currency against the US dollar. Name one currency, or use the convert route for two.'],
  unknown_currency: [404, 'That is not a currency code or name this service knows. Try a three letter code such as CAD, EUR, SEK, JPY or NGN.'],
  ambiguous_currency: [404, 'More than one currency goes by that name. Use a three letter code such as MXN, ARS, CHF or INR.'],
  retired_currency: [404, 'That currency was replaced by the euro, so it has no live rate. Ask for EUR instead.'],
  not_national: [404, 'This service covers national currencies only, so metals, crypto assets and fund units are not covered. Use a code such as EUR or JPY.'],
  no_quote: [404, 'No current rate is published for that currency, so there is nothing to give. Try a major currency such as EUR, GBP or JPY.'],
  bad_date: [400, 'That date could not be read. Give it as 2024-03-15 or 15 March 2024.'],
  too_early: [404, 'The European Central Bank daily rates start on 4 Jan 1999, so there is no rate for that date.'],
  no_rate_that_day: [404, 'The European Central Bank published no rate for that currency on that date, so there is nothing to give.'],
  unreachable: [503, 'The exchange rate sources did not answer. Please try again shortly.'],
};
const refusal = (reason, internal) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason }, internal }; };

// ---- number and time words
const dpFor = (v) => Math.max(4, 3 - Math.floor(Math.log10(Math.abs(v) || 1)));
const rateDp = (v) => Math.min(dpFor(v), 12);
const roundTo = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;
const rateNum = (v) => roundTo(v, rateDp(v));
const fmtRate = (v) => rateNum(v).toLocaleString('en-US', { minimumFractionDigits: Math.abs(v) >= 100 ? 2 : rateDp(v), maximumFractionDigits: rateDp(v) });
// Money amounts: the currency's own decimals (2 for most, 0 for yen), with more places only when the value is small.
const moneyDp = (code, v) => Math.min(10, v === 0 ? fractionDigits(code) : Math.max(fractionDigits(code), 3 - Math.floor(Math.log10(Math.abs(v)))));
const fmtMoney = (v, dp) => v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const fmtAmt = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 8 });
const fmtWhen = (ms) => { const u = new Date(ms); return `${pad(u.getUTCHours())}:${pad(u.getUTCMinutes())} UTC on ${u.getUTCDate()} ${MON[u.getUTCMonth()]} ${u.getUTCFullYear()}`; };
const fmtDate = (d) => { const [y, m, dd] = d.split('-').map(Number); return `${dd} ${MON[m - 1]} ${y}`; };

// The foreign exchange market runs from Sunday 22:00 UTC to Friday 22:00 UTC (about, it moves an hour with US clocks).
export function marketOpenAt(ms) {
  const u = new Date(ms), day = u.getUTCDay(), min = u.getUTCHours() * 60 + u.getUTCMinutes();
  if (day === 6) return false;
  if (day === 5 && min >= 22 * 60) return false;
  if (day === 0 && min < 22 * 60) return false;
  return true;
}

const firstSentence = (a) => a.split(/\.\s/)[0].replace(/\.$/, '') + '.';
const str = (v) => (v == null ? '' : String(Array.isArray(v) ? v[0] : v)).trim().slice(0, 400);

// ---- reading what was asked
// Resolves one piece of text to { code } or a refusal reason.
function resolveCode(m) {
  if (!m) return { reason: 'unknown_currency' };
  if (m.ambiguous) return { reason: 'ambiguous_currency' };
  const c = classify(m.code);
  if (c === 'ok') return { code: m.code, alias: m.alias };
  return { reason: c === 'retired' ? 'retired_currency' : c === 'not_national' ? 'not_national' : 'unknown_currency' };
}
// Text typed into a code box: the first currency in it.
function fromParam(text) {
  const { mentions } = scan(text);
  if (!mentions.length) return { reason: 'unknown_currency' };
  return resolveCode(mentions[0]);
}
const BUY = /\b(buy|buys|get|gets|fetch|fetches)\b/;
function inverseAsked(text) {
  const { mentions, tokens } = scan(text);
  if (mentions.length < 2) return false;
  const [a, b] = mentions;
  const aUsd = a.code === 'USD', bUsd = b.code === 'USD';
  const between = tokens.slice(a.end, b.start);
  if (between.includes('per')) return aUsd && !bUsd;
  const t = tokens.join(' ');
  if (BUY.test(t)) return false;
  if (/\bhow many\b/.test(t) && /\b(is|are|equal|in)\b/.test(t)) return aUsd && !bUsd;
  return !aUsd && bUsd;
}

function parseRate(q) {
  let cur = str(q.currency ?? q.currency_code ?? q.code ?? q.symbol);
  // "USDCAD" written as one word is the pair USD/CAD, when both halves are currency codes.
  if (/^[A-Za-z]{6}$/.test(cur) && classify(cur.slice(0, 3).toUpperCase()) === 'ok' && classify(cur.slice(3).toUpperCase()) === 'ok') cur = `${cur.slice(0, 3)}/${cur.slice(3)}`;
  const question = str(q.question);
  const text = question || cur;
  const notes = [];
  let r;
  if (cur) {
    // A code box can hold a pair such as "USD per EUR" or "USD/SEK": the currency asked is the one that is not the dollar.
    const { mentions } = scan(cur);
    const others = mentions.filter((m) => m.code !== 'USD');
    if (new Set(others.map((m) => m.code || m.word)).size > 1) return { error: refusal('two_currencies') };
    r = mentions.length ? resolveCode(others[0] || mentions[0]) : fromParam(cur);
  } else {
    const { mentions } = scan(question);
    const others = mentions.filter((m) => m.code !== 'USD');
    const distinct = new Set(others.map((m) => m.code || m.word));
    if (distinct.size > 1) return { error: refusal('two_currencies') };
    if (!mentions.length) return { error: refusal(question ? 'unknown_currency' : 'missing_currency') };
    r = resolveCode(others[0] || mentions[0]);
  }
  if (r.reason) return { error: refusal(r.reason) };
  if (r.alias) notes.push(`Read "${r.alias}" as the ${currencyName(r.code, 1)} (${r.code}).`);
  return { code: r.code, inverse: inverseAsked(text), notes };
}

// ---- a date in the question
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const MON_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec)[a-z]*\\.?';
const DATE_RES = [
  [new RegExp('\\b(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})\\b'), (m) => [m[1], m[2], m[3]]],
  [new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?' + MON_RE + ',?\\s+(\\d{4})\\b', 'i'), (m) => [m[3], MONTHS[m[2].toLowerCase()], m[1]]],
  [new RegExp('\\b' + MON_RE + '\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b', 'i'), (m) => [m[3], MONTHS[m[1].toLowerCase()], m[2]]],
];
const realDay = (y, mo, d) => {
  const Y = Number(y), M = Number(mo), D = Number(d);
  if (!(Y >= 1900 && Y <= 2200 && M >= 1 && M <= 12 && D >= 1 && D <= 31)) return null;
  const dt = new Date(Date.UTC(Y, M - 1, D));
  return dt.getUTCMonth() === M - 1 ? `${Y}-${pad(M)}-${pad(D)}` : null;
};
// -> { day: 'YYYY-MM-DD' | null, rest: the question with the date taken out, bad?: true }
export function readDay(q) {
  const given = str(q.date ?? q.as_of ?? q.on);
  if (given) {
    for (const [re, pick] of DATE_RES) { const m = given.match(re); if (m) { const d = realDay(...pick(m)); return d ? { day: d, rest: str(q.question) } : { bad: true }; } }
    return { bad: true };
  }
  const question = str(q.question);
  for (const [re, pick] of DATE_RES) {
    const m = question.match(re);
    if (m) { const d = realDay(...pick(m)); if (d) return { day: d, rest: question.replace(m[0], ' ') }; }
  }
  return { day: null, rest: question };
}

function parseAmount(q) {
  const given = q.amount ?? q.value ?? q.quantity;
  if (given != null && str(given) !== '') {
    const s = str(given).replace(/[,\s_]/g, '');
    if (!/^\d*\.?\d+$|^\d+\.?$/.test(s)) return { bad: true };
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 && n <= 1e15 ? { amount: n } : { bad: true };
  }
  const m = str(q.question).match(/(\d[\d,]*(?:\.\d+)?|\.\d+)\s*(thousand|million|billion|k|m|bn)?\b/i);
  if (!m) return { amount: 1 };
  let n = Number(m[1].replace(/,/g, ''));
  const mult = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, billion: 1e9, bn: 1e9 }[(m[2] || '').toLowerCase()];
  if (mult) n *= mult;
  return Number.isFinite(n) && n <= 1e15 ? { amount: n } : { bad: true };
}

function parseConvert(q) {
  const f = str(q.from_currency ?? q.from ?? q.base), t = str(q.to_currency ?? q.to ?? q.target);
  // A date is read first and taken out, so its words are never read as a currency or an amount.
  const when = readDay(q);
  if (when.bad) return { error: refusal('bad_date') };
  const question = when.rest;
  const notes = [];
  let from, to;
  if (f) from = fromParam(f);
  if (t) to = fromParam(t);
  if (!from || !to) {
    const { mentions, tokens } = scan(question);
    const swap = /^how many\b/.test(tokens.join(' '));
    let pool = mentions.slice();
    if (swap && pool.length >= 2) pool = [pool[1], pool[0], ...pool.slice(2)];
    if (!from && !to) { from = pool[0] && resolveCode(pool[0]); to = pool[1] && resolveCode(pool[1]); }
    else if (!from) { const m = pool.find((x) => !to.code || x.code !== to.code) || pool[0]; from = m && resolveCode(m); }
    else { const m = pool.find((x) => !from.code || x.code !== from.code) || pool[1] || pool[0]; to = m && resolveCode(m); }
    // "100 euros" with no second currency: only a plain miss, never a guess.
    if (!from || !to) {
      if (!mentions.length && !f && !t) return { error: refusal(question ? 'unknown_currency' : 'missing_pair') };
      return { error: refusal('missing_pair') };
    }
  }
  for (const r of [from, to]) if (r.reason) return { error: refusal(r.reason) };
  for (const r of [from, to]) if (r.alias) notes.push(`Read "${r.alias}" as the ${currencyName(r.code, 1)} (${r.code}).`);
  const a = parseAmount({ ...q, question: when.rest });
  if (a.bad) return { error: refusal('bad_amount') };
  return { from: from.code, to: to.code, amount: a.amount, day: when.day, notes };
}

// ---- reading the sources
// Which source leads. The daily rate leads. A fresh live quote takes its place only when the daily rate is missing
// (the list does not carry the currency, or did not answer) or is more than five days old. Pure, so it can be tested
// without the network. -> { mode: 'ecb', old } | { mode: 'live', why: 'unlisted' | 'down' | 'old' } | null (nothing usable)
export function pickLead({ refOk, liveOk, refOld, refFailed }) {
  if (refOk && !(refOld && liveOk)) return { mode: 'ecb', old: !!refOld };
  if (liveOk) return { mode: 'live', why: refOk ? 'old' : refFailed ? 'down' : 'unlisted' };
  return null;
}
// Gets what each of these currencies needs. Everything is "per one US dollar".
const lateAfter = (ms) => new Promise((r) => { const t = setTimeout(() => r({ e: { kind: 'slow' } }), ms); t.unref?.(); });

// Keeps the daily rates of the most asked currencies in memory, so a request does not wait for the list.
export function warm() {
  const go = (fresh) => { for (const c of WARM_CODES) ecbQuote(c, { fresh }).catch(() => {}); };
  go(false);
  // Start up is a busy moment, so a read that failed then is tried again shortly after.
  for (const ms of [15000, 45000]) { const again = setTimeout(() => go(false), ms); again.unref?.(); }
  const t = setInterval(() => go(true), WARM_EVERY_MS);
  t.unref?.();
}

// -> { mode: 'ecb' | 'live', legs, refs, lives, why?, old? } or { error }
//    legs: what the answer is worked out from, { CODE: { perUsd, date? , timeMs?, url } }.
//    refs: the daily rates for every currency asked, or null. lives: the live quotes for every currency asked, or null.
async function gather(codes, nowMs, { waitLive = false } = {}) {
  const need = [...new Set(codes.filter((c) => c !== 'USD'))];
  const got = await Promise.all(need.map(async (c) => {
    const t0 = Date.now();
    const liveP = liveQuote(c).then((v) => ({ v }), (e) => ({ e }));
    const ref = await ecbQuote(c).then((v) => ({ v }), (e) => ({ e }));
    // With the daily rate in hand the answer does not wait long for the live quote: it is a cross check, not the answer.
    const live = ref.v && !waitLive ? await Promise.race([liveP, lateAfter(Math.max(0, LIVE_WAIT_MS - (Date.now() - t0)))]) : await liveP;
    return [c, live, ref];
  }));
  const liveOk = got.every(([, l]) => l.v && nowMs - l.v.timeMs <= MAX_AGE_MS);
  const refOk = got.every(([, , r]) => r.v);
  const refs = refOk ? Object.fromEntries(got.map(([c, , r]) => [c, r.v])) : null;
  const lives = liveOk ? Object.fromEntries(got.map(([c, l]) => [c, l.v])) : null;
  const refOld = refOk && got.some(([, , r]) => nowMs - Date.parse(`${r.v.date}T00:00:00Z`) > REF_OLD_MS);
  const lead = pickLead({ refOk, liveOk, refOld, refFailed: got.some(([, , r]) => r.e) });
  if (lead?.mode === 'ecb') return { mode: 'ecb', legs: refs, refs, lives, old: lead.old };
  if (lead?.mode === 'live') return { mode: 'live', legs: lives, refs, lives, why: lead.why };
  const kinds = got.map(([, l]) => (l.v ? 'old' : l.e?.kind));
  if (kinds.includes('net') || got.some(([, , r]) => r.e)) return { error: refusal('unreachable', `live ${kinds.join(',')}, daily rate ${got.some(([, , r]) => r.e) ? 'did not answer' : 'not listed'}`) };
  return { error: refusal('no_quote', `kinds ${kinds.join(',')}`) };
}

function checkFields(g, nowMs) {
  const open = marketOpenAt(nowMs);
  const out = { market_state: open ? 'open' : 'closed', limitations: [] };
  if (g.mode === 'live') {
    if (g.why !== 'now') out.limitations.push(g.why === 'unlisted'
      ? 'The European Central Bank daily list does not carry every currency asked for, so this is the live market quote.'
      : g.why === 'old'
        ? 'The latest European Central Bank daily rate is more than five days old, so this is the live market quote.'
        : 'The European Central Bank daily rate could not be read, so this is the live market quote.');
  } else if (g.old) {
    out.limitations.push('The latest European Central Bank daily rate is more than five days old, and no fresh live quote was there to use in its place.');
  }
  return out;
}

// Common closing steps for both handlers. rateOf(perUsd) gives the pair rate from the per USD numbers.
function stamp(g, codes, nowMs, rateOf, who) {
  const other = codes.filter((c) => c !== 'USD');
  const base = checkFields(g, nowMs);
  const rate = rateOf((c) => g.legs[c]?.perUsd ?? 1);
  // Both sources, whichever one leads: the daily rate and the live quote for the same pair.
  let ref = null, refDate = null, live = null, liveAtMs = null;
  if (g.refs) { ref = rateOf((c) => g.refs[c]?.perUsd ?? 1); refDate = other.map((c) => g.refs[c].date).sort()[0]; }
  if (g.lives) { live = rateOf((c) => g.lives[c]?.perUsd ?? 1); liveAtMs = Math.min(...other.map((c) => g.lives[c].timeMs)); }
  let asOf, asOfMs = null;
  if (g.mode === 'live') {
    asOfMs = liveAtMs;
    asOf = isoZ(asOfMs);
    const age = nowMs - asOfMs;
    if (!marketOpenAt(nowMs)) base.limitations.push(`The foreign exchange market is closed for the weekend, so this is the last quote, from ${fmtWhen(asOfMs)}.`);
    else if (age > 90 * 60000) base.limitations.push(`The latest quote is ${Math.round(age / 3600000)} hours old, so the market may be quiet for this currency.`);
  } else {
    asOf = refDate;
  }
  // gap_percent is always the live quote against the daily rate.
  let gap = null;
  if (live != null && ref != null) {
    gap = roundTo(((live - ref) / ref) * 100, 2);
    if (Math.abs(gap) > DISAGREE_PCT) base.limitations.push(g.mode === 'live'
      ? `The live quote and the European Central Bank daily rate differ by ${Math.abs(gap)} percent. The live quote is given, but the two sources disagree.`
      : `The live market quote and the European Central Bank daily rate differ by ${Math.abs(gap)} percent. The daily rate is given, but the two sources disagree.`);
  }
  // Confidence is set by the kind of source, never by feel:
  // daily rate with a live quote within 2 percent of it 0.97; daily rate with no live quote to check 0.9;
  // daily rate with a live quote more than 2 percent away 0.7; daily rate more than five days old 0.6;
  // live quote leading (currency not on the daily list, or the list unread) 0.85; live quote more than 2 percent
  // from an old daily rate 0.6.
  const far = gap != null && Math.abs(gap) > DISAGREE_PCT;
  const confidence = g.mode === 'ecb' ? (g.old ? 0.6 : gap == null ? 0.9 : far ? 0.7 : 0.97) : far ? 0.6 : 0.85;
  const when = g.mode === 'live' ? `quoted ${fmtWhen(asOfMs)}` : `European Central Bank reference rate for ${fmtDate(asOf)}`;
  const urls = other.map((c) => (g.mode === 'live' ? g.legs[c].url : ecbUrl(c)));
  return { base, rate, asOf, ref, refDate, gap, live, liveAt: liveAtMs == null ? null : isoZ(liveAtMs), confidence, when, urls, who };
}

const sourceName = (mode) => (mode === 'live' ? 'Public foreign exchange quote feed (Yahoo Finance chart data), mid market' : 'European Central Bank reference rate (via frankfurter.dev)');

export async function fxRate(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const p = parseRate(q);
  if (p.error) return p.error;
  const { code, inverse } = p;
  const fetchedAt = isoZ(Date.now());
  if (code === 'USD') {
    const answer = 'One US dollar buys 1 US dollar (USD/USD), so the rate is 1.';
    return { status: 200, body: { answer, verdict: answer, confidence: 1, rate: 1, currency: 'USD', base: 'USD', pair: 'USD/USD', inverse_rate: 1, as_of: isoZ(nowMs), market_state: marketOpenAt(nowMs) ? 'open' : 'closed', reference_rate: null, reference_date: null, live_rate: null, live_quoted_at: null, gap_percent: null, source_name: 'Same currency, no source needed', source_url: quotePage('EUR'), fetched_at: fetchedAt, limitations: ['Both sides are the US dollar, so the rate is one by definition.', ...p.notes] } };
  }
  let g;
  try { g = await gather([code], nowMs); } catch (e) { return refusal('unreachable', String(e?.message)); }
  if (g.error) return g.error;
  const s = stamp(g, [code], nowMs, (per) => per(code));
  const rate = rateNum(s.rate), invRaw = 1 / s.rate;
  const nm = currencyName(code, rate === 1 ? 1 : 2), nm1 = currencyName(code, 1);
  const lead = `One US dollar buys ${fmtRate(s.rate)} ${nm}`;
  const tag = `USD/${code}${g.mode === 'live' ? ' mid market' : ''}, ${s.when}`;
  const answer = inverse
    ? `One ${nm1} is ${fmtRate(invRaw)} US dollars, so one US dollar buys ${fmtRate(s.rate)} ${nm} (${tag}).`
    : `${lead} (${tag}).`;
  return {
    status: 200,
    body: {
      answer, verdict: firstSentence(answer), confidence: s.confidence,
      rate, currency: code, base: 'USD', pair: `USD/${code}`, inverse_rate: rateNum(invRaw),
      as_of: s.asOf, market_state: s.base.market_state,
      reference_rate: s.ref == null ? null : rateNum(s.ref), reference_date: s.refDate,
      live_rate: s.live == null ? null : rateNum(s.live), live_quoted_at: s.liveAt, gap_percent: s.gap,
      source_name: sourceName(g.mode), source_url: s.urls[0], fetched_at: fetchedAt,
      limitations: [...p.notes, ...s.base.limitations],
    },
  };
}

export async function fxConvert(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const p = parseConvert(q);
  if (p.error) return p.error;
  const { from, to, amount } = p;
  const fetchedAt = isoZ(Date.now());
  const fmtOut = (code, v) => fmtMoney(v, moneyDp(code, v));
  if (from === to) {
    const answer = `${fmtAmt(amount)} ${currencyName(from, amount === 1 ? 1 : 2)} is ${fmtAmt(amount)} ${currencyName(to, amount === 1 ? 1 : 2)}, the same currency, so the rate is 1.`;
    return { status: 200, body: { answer, verdict: answer, confidence: 1, converted_amount: amount, amount, from_currency: from, to_currency: to, rate: 1, as_of: isoZ(nowMs), market_state: marketOpenAt(nowMs) ? 'open' : 'closed', reference_rate: null, reference_date: null, live_rate: null, live_quoted_at: null, gap_percent: null, source_name: 'Same currency, no source needed', source_url: quotePage('EUR'), fetched_at: fetchedAt, limitations: p.notes } };
  }
  // A date before today: that day's daily rate, never today's.
  if (p.day && p.day < isoZ(nowMs).slice(0, 10)) return pastConvert(p, fetchedAt);
  let g;
  // A conversion about now: the ExchangeRate-API daily rate leads when it carries both currencies; the bank's daily rate and
  // the live quote are given beside it. Without it, the live quote leads, and the bank's daily rate after that.
  let er = null;
  try { er = await erRates(); } catch (e) { er = null; }
  try { g = await gather([from, to], nowMs, { waitLive: true }); } catch (e) { return refusal('unreachable', String(e?.message)); }
  if (g.error) return g.error;
  const erHas = (c) => c === 'USD' || (er && typeof er.rates[c] === 'number' && er.rates[c] > 0);
  // It updates once a day; a rate more than three days old does not lead.
  if (er && nowMs - er.timeMs <= 3 * DAY && erHas(from) && erHas(to)) return erConvert(p, er, g, nowMs, fetchedAt);
  // No ExchangeRate-API rate: a fresh live quote leads, with the daily rate beside it.
  if (g.lives && g.mode === 'ecb') g = { ...g, mode: 'live', legs: g.lives, why: 'now' };
  const s = stamp(g, [from, to], nowMs, (per) => per(to) / per(from));
  const rate = s.rate;
  const rawOut = amount * rate;
  const dp = moneyDp(to, rawOut);
  const out = roundTo(rawOut, dp);
  const limits = [...p.notes, ...s.base.limitations];
  if (from !== 'USD' && to !== 'USD') limits.push('Neither currency is the US dollar, so the rate is worked out from each currency against the US dollar.');
  const answer = g.mode === 'live'
    ? `${fmtAmt(amount)} ${currencyName(from, amount === 1 ? 1 : 2)} is ${fmtOut(to, out)} ${currencyName(to, out === 1 ? 1 : 2)} at the mid market rate of ${fmtRate(rate)} (${s.when}).`
    : `${fmtAmt(amount)} ${currencyName(from, amount === 1 ? 1 : 2)} is ${fmtOut(to, out)} ${currencyName(to, out === 1 ? 1 : 2)} at the European Central Bank reference rate of ${fmtRate(rate)} for ${fmtDate(s.asOf)}.`;
  return {
    status: 200,
    body: {
      answer, verdict: firstSentence(answer), confidence: s.confidence,
      converted_amount: out, amount, from_currency: from, to_currency: to, rate: rateNum(rate),
      route: from === 'USD' || to === 'USD' ? 'direct' : 'through USD',
      as_of: s.asOf, market_state: s.base.market_state,
      reference_rate: s.ref == null ? null : rateNum(s.ref), reference_date: s.refDate,
      live_rate: s.live == null ? null : rateNum(s.live), live_quoted_at: s.liveAt, gap_percent: s.gap,
      source_name: sourceName(g.mode), source_url: s.urls[s.urls.length - 1], source_urls: s.urls, fetched_at: fetchedAt,
      limitations: limits,
    },
  };
}

// An amount converted at the European Central Bank reference rate of a past day.
async function pastConvert(p, fetchedAt) {
  const { from, to, amount, day } = p;
  if (day < '1999-01-04') return refusal('too_early');
  const codes = [from, to].filter((c) => c !== 'USD');
  let list;
  try { list = await ecbOn(day, codes); } catch (e) { return refusal('unreachable', 'daily list for ' + day + ' did not answer'); }
  if (!list.date || codes.some((c) => !list.rates[c])) return refusal('no_rate_that_day', 'not on the list of ' + day);
  const per = (c) => (c === 'USD' ? 1 : list.rates[c]);
  const rate = per(to) / per(from);
  const rawOut = amount * rate;
  const out = roundTo(rawOut, moneyDp(to, rawOut));
  const fmtOut = (code, v) => fmtMoney(v, moneyDp(code, v));
  const limits = [...p.notes];
  if (list.date !== day) limits.push(`The European Central Bank publishes no rate on ${fmtDate(day)}, so this is the rate of the last business day before it, ${fmtDate(list.date)}.`);
  if (from !== 'USD' && to !== 'USD') limits.push('Neither currency is the US dollar, so the rate is worked out from each currency against the US dollar.');
  const answer = `${fmtAmt(amount)} ${currencyName(from, amount === 1 ? 1 : 2)} was ${fmtOut(to, out)} ${currencyName(to, out === 1 ? 1 : 2)} at the European Central Bank reference rate of ${fmtRate(rate)} for ${fmtDate(list.date)}.`;
  return {
    status: 200,
    body: {
      answer, verdict: firstSentence(answer), confidence: list.date === day ? 0.97 : 0.93,
      converted_amount: out, amount, from_currency: from, to_currency: to, rate: rateNum(rate),
      route: from === 'USD' || to === 'USD' ? 'direct' : 'through USD',
      date_asked: day, as_of: list.date, market_state: null,
      reference_rate: rateNum(rate), reference_date: list.date,
      live_rate: null, live_quoted_at: null, gap_percent: null,
      source_name: 'European Central Bank reference rate (via frankfurter.dev)', source_url: list.url, source_urls: [list.url], fetched_at: fetchedAt,
      limitations: limits,
    },
  };
}

// An amount converted now at the ExchangeRate-API daily rate, with the bank's daily rate and the live quote beside it.
function erConvert(p, er, g, nowMs, fetchedAt) {
  const { from, to, amount } = p;
  const per = (c) => (c === 'USD' ? 1 : er.rates[c]);
  const rate = per(to) / per(from);
  const rawOut = amount * rate;
  const out = roundTo(rawOut, moneyDp(to, rawOut));
  const fmtOut = (code, v) => fmtMoney(v, moneyDp(code, v));
  const pair = (src) => (src ? (src[to]?.perUsd ?? 1) / (src[from]?.perUsd ?? 1) : null);
  const withUsd = (src) => (src ? { ...src, USD: { perUsd: 1 } } : null);
  const ref = g && !g.error ? pair(withUsd(g.refs)) : null;
  const live = g && !g.error ? pair(withUsd(g.lives)) : null;
  const refDate = g?.refs ? [from, to].filter((c) => c !== 'USD').map((c) => g.refs[c].date).sort()[0] : null;
  const liveAt = g?.lives ? Math.min(...[from, to].filter((c) => c !== 'USD').map((c) => g.lives[c].timeMs)) : null;
  const gap = ref != null ? roundTo(((rate - ref) / ref) * 100, 2) : null;
  const limits = [...p.notes];
  if (gap != null && Math.abs(gap) > DISAGREE_PCT) limits.push(`This rate and the European Central Bank daily rate differ by ${Math.abs(gap)} percent.`);
  if (from !== 'USD' && to !== 'USD') limits.push('Neither currency is the US dollar, so the rate is worked out from each currency against the US dollar.');
  const confidence = gap == null ? 0.9 : Math.abs(gap) > DISAGREE_PCT ? 0.7 : 0.97;
  const answer = `${fmtAmt(amount)} ${currencyName(from, amount === 1 ? 1 : 2)} is ${fmtOut(to, out)} ${currencyName(to, out === 1 ? 1 : 2)} at the ExchangeRate API daily rate of ${fmtRate(rate)} (updated ${fmtWhen(er.timeMs)}).`;
  return {
    status: 200,
    body: {
      answer, verdict: firstSentence(answer), confidence,
      converted_amount: out, amount, from_currency: from, to_currency: to, rate: rateNum(rate),
      route: from === 'USD' || to === 'USD' ? 'direct' : 'through USD',
      as_of: isoZ(er.timeMs), market_state: marketOpenAt(nowMs) ? 'open' : 'closed',
      reference_rate: ref == null ? null : rateNum(ref), reference_date: refDate,
      live_rate: live == null ? null : rateNum(live), live_quoted_at: liveAt == null ? null : isoZ(liveAt), gap_percent: gap,
      source_name: 'ExchangeRate-API open access daily rates (Rates By Exchange Rate API, https://www.exchangerate-api.com)', source_url: er.url, source_urls: [er.url, 'https://www.exchangerate-api.com'], fetched_at: fetchedAt,
      limitations: limits,
    },
  };
}
