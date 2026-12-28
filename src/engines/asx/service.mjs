// ASX share price. Answers with the exchange's own last price, from the public feed behind asx.com.au.
// A second public source is used only to check the price and, if the exchange feed is down, as a labelled fallback.
// It never averages and never estimates.
import { getList, getQuote, HEADER_URL } from './feed.mjs';
import { resolveRequest } from './resolve.mjs';
import { localParts, isoZ } from '../../lib/time.mjs';
import { TZ, sessionAt, previousClose, CALENDAR_URL } from './calendar.mjs';

const DELAY_MIN = 20;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

const REFUSAL = {
  missing_security: [400, 'Name a company or a share code listed on the ASX, for example BHP or Commonwealth Bank.'],
  unknown_security: [404, 'That security is not listed on the ASX, so there is no price to give.'],
  no_price: [404, 'The ASX has no price for that security.'],
  unreachable: [503, 'The ASX price service did not respond. Please try again shortly.'],
};
export const refusal = (reason) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason } }; };

const round = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;
const fmtPrice = (v) => { let s = round(v, 4).toFixed(4); s = s.replace(/0+$/, ''); const dot = s.indexOf('.'); return s.length - dot - 1 < 2 ? v.toFixed(2) : s; };

// Exchange names come in capitals. Short words such as BHP and ETF stay in capitals.
function niceName(n) {
  return String(n || '').replace(/[.\s]+$/g, '').split(/(\s+)/).map((w) => {
    if (!/[A-Za-z]/.test(w) || /^(and|of|the)$/i.test(w)) return w.toLowerCase();
    const letters = w.replace(/[^A-Za-z]/g, '');
    if (letters.length <= 3 || /\d/.test(w) || /[&\/]/.test(w)) return w;
    return w[0] + w.slice(1).toLowerCase();
  }).join('').replace(/^./, (c) => c.toUpperCase()).replace(/^Ishares/, 'iShares');
}

function fmtWhen(ms) {
  const p = localParts(TZ, ms), u = new Date(ms);
  const abbr = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, timeZoneName: 'short' }).formatToParts(ms).find((x) => x.type === 'timeZoneName')?.value || '';
  return `${pad(p.h)}:${pad(p.mi)} Sydney time${abbr ? ` (${abbr})` : ''} on ${p.d} ${MON[p.mo - 1]} ${p.y} (${pad(u.getUTCHours())}:${pad(u.getUTCMinutes())} UTC)`;
}

// q: plain object of query params. Supported: ticker, question (the full request, verbatim)
export async function asxPrice(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const rows = await getList();
  const r = resolveRequest(q, rows);
  if (r.none) return refusal('missing_security');
  let code = r.code || r.directTry;
  let got;
  try {
    got = await getQuote(code, nowMs);
    // The text looked like a code but the exchange has no such code, so the best name match is asked instead.
    if (got.ex.kind === 'notfound' && r.directTry && r.fallbackCode) { code = r.fallbackCode; got = await getQuote(code, nowMs); }
  } catch { return { ...refusal('unreachable'), internal: 'quote fetch threw' }; }
  const { ex, ck } = got;
  const limitations = [];
  let price, name, prev, pct, source, url, fallback = false;

  if (ex.kind === 'notfound') {
    // On the official company list but not on the price feed: listed, with no price to give.
    const listed = rows.some((x) => x.code === code);
    return { ...refusal(listed ? 'no_price' : 'unknown_security'), internal: `feed said not found for ${code}${listed ? ' (on the company list)' : ''}` };
  }
  if (ex.kind === 'noprice') return { ...refusal('no_price'), internal: `feed has the code ${code} but no last price` };
  if (ex.kind === 'ok') {
    price = round(ex.last, 4);
    prev = typeof ex.change === 'number' ? round(ex.last - ex.change, 4) : null;
    pct = typeof ex.changePct === 'number' ? round(ex.changePct, 2) : null;
    name = niceName(ex.name);
    source = 'ASX';
    url = HEADER_URL(code);
    if (ck && ck.price > 0 && Math.abs(ck.price - price) / price > 0.01) limitations.push('A second public source showed a different price for this security. The figure given is the exchange figure.');
  } else {
    // exchange feed did not respond
    if (!ck) return { ...refusal('unreachable'), internal: `feed down and fallback failed for ${code}` };
    fallback = true;
    price = round(ck.price, 4);
    prev = ck.prev != null ? round(ck.prev, 4) : null;
    pct = ck.changePct != null ? round(ck.changePct, 2) : (prev ? round(((price - prev) / prev) * 100, 2) : null);
    const row = rows.find((x) => x.code === code);
    name = row ? niceName(row.name) : (ck.name || code);
    source = 'Second public source (not the exchange)';
    url = `https://query1.finance.yahoo.com/v8/finance/chart/${code}.AX`;
    limitations.push('The ASX price service did not respond, so this price comes from a second public source that quotes the ASX. It may differ slightly from the exchange figure.');
  }

  // Market state comes from the exchange's own trading calendar, never from how old the last trade is.
  const session = sessionAt(nowMs);
  const open = session.open;
  if (!session.calendarKnown) limitations.push('Public holidays for this year are not loaded, so the market state follows the weekday rule only.');

  // Time of the price. The exchange feed does not give one. The second source gives the time of the last trade.
  const agrees = ck && Math.abs(ck.price - price) / price <= 0.01;
  let asOfMs, timeKnown = false;
  if (ck && (agrees || fallback) && ck.timeMs <= nowMs + 60000) { asOfMs = ck.timeMs; timeKnown = true; }
  // During the first minutes of a session the delayed feed still shows the previous session.
  let tradedToday = true;
  if (open) tradedToday = timeKnown ? asOfMs >= session.openMs : nowMs - DELAY_MIN * 60000 >= session.openMs;
  if (!timeKnown) {
    if (open && tradedToday) {
      asOfMs = nowMs - DELAY_MIN * 60000;
      limitations.push('The exchange does not give the time of the last trade, so the time shown is the current time less the usual 20 minute delay.');
    } else {
      asOfMs = open ? previousClose(session).closeMs : session.closeMs;
      limitations.push('The exchange does not give the time of the last trade, so the time shown is the close of the most recent finished trading day.');
    }
  }
  if (open && timeKnown && tradedToday && nowMs - asOfMs > 45 * 60000) limitations.push('The last trade in this security was more than 45 minutes ago, so it may be paused or thinly traded.');
  const market_state = open ? 'open' : 'closed';

  const when = fmtWhen(asOfMs);
  const state = !open ? 'The market is closed, so this is the most recent traded price.'
    : tradedToday ? 'The market is open and the quote is about 20 minutes delayed.'
      : 'The market is open, but the delayed feed shows no trade for today yet, so this is the price from the previous session.';
  const answer = `${name} (${code}) last traded at ${fmtPrice(price)} Australian dollars on the ASX at ${when}. ${state} Source: ${source}.`;
  return {
    status: 200,
    body: {
      answer,
      price_aud: price,
      ticker: code,
      name,
      as_of: isoZ(asOfMs),
      market_state,
      previous_close_aud: prev,
      change_percent: pct,
      currency: 'AUD',
      delayed_minutes: DELAY_MIN,
      source_name: source,
      source_url: url,
      calendar_url: CALENDAR_URL,
      fetched_at: isoZ(got.fetchedMs),
      limitations,
    },
  };
}

// Optional. Call once at start up so the first request does not wait for the list of companies.
export async function warmAsx() { await getList(); }
export const warm = warmAsx;
