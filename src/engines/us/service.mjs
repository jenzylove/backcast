// US share price. Answers with the last regular session trade of a security that trades in US dollars on a US exchange,
// read from the public Yahoo Finance chart feed. The public Nasdaq quote feed is read next to it as a cross check
// (published as check_price) and, if the main feed does not answer, as a labelled fallback.
// It never averages and never estimates. Market state comes from the NYSE and Nasdaq trading calendar.
import { getQuote, YAHOO_URL } from './feed.mjs';
import { resolveRequest, resolveName } from './resolve.mjs';
import { localParts, isoZ } from '../../lib/time.mjs';
import { TZ, CALENDAR_URL, sessionAt, lastClose } from './calendar.mjs';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

const REFUSAL = {
  missing: [400, 'Name a company or a ticker traded on a US exchange, for example AAPL, MSFT or Apple.'],
  unknown_name: [404, 'No company on a US exchange matched that name, so there is no price to give. Try the ticker.'],
  class_missing: [404, 'That company has no listed share class like that. Try the ticker of the class you want.'],
  unknown_symbol: [404, 'No security on a US exchange has that ticker, so there is no price to give.'],
  no_price: [404, 'That security has no trade price right now, so there is nothing to give.'],
  asx: [404, 'That is an ASX code. Australian share prices are answered by the ASX price service, not this one.'],
  foreign: [404, 'That code belongs to an exchange outside the US, so this service has no US dollar price for it.'],
  not_us_exchange: [404, 'That security does not trade on a US exchange such as NYSE or Nasdaq, so there is no price to give.'],
  not_usd: [404, 'That security is not quoted in US dollars, so there is no US dollar share price to give.'],
  index: [404, 'That is an index, not a share or a fund, and an index has no share price.'],
  pair: [404, 'That is a currency or crypto pair, not a share or a fund, so there is no share price to give.'],
  future: [404, 'That is a futures contract, not a share or a fund, so there is no share price to give.'],
  fund: [404, 'That is a fund with no trade price during the day, so there is no share price to give. Exchange traded funds do work.'],
  other_type: [404, 'That is not a share or an exchange traded fund, so there is no share price to give.'],
  unreachable: [503, 'The US price service did not respond. Please try again shortly.'],
};
export const refusal = (reason, extra) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason, ...(extra || {}) } }; };

const round = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;
const fmtPrice = (v) => { let s = round(v, 4).toFixed(4).replace(/0+$/, ''); const dot = s.indexOf('.'); return s.length - dot - 1 < 2 ? v.toFixed(2) : s; };
// Hyphens inside a name read as dashes in a sentence, so the sentence spells them as spaces. The name field keeps its own spelling.
const say = (s) => String(s).replace(/(?<=[A-Za-z])-(?=[A-Za-z]{2,})/g, ' ');

const EXCHANGES = { NMS: 'Nasdaq', NGM: 'Nasdaq', NCM: 'Nasdaq', NAS: 'Nasdaq', NYQ: 'NYSE', NYS: 'NYSE', PCX: 'NYSE Arca', ASE: 'NYSE American', BTS: 'Cboe BZX', BATS: 'Cboe BZX' };
const NASDAQ_EX = (s) => (/^NASDAQ/i.test(s) ? 'Nasdaq' : /^PSE|ARCA/i.test(s) ? 'NYSE Arca' : /^AMEX|AMERICAN/i.test(s) ? 'NYSE American' : /^NYSE/i.test(s) ? 'NYSE' : /^BATS|CBOE/i.test(s) ? 'Cboe BZX' : null);

function fmtWhen(ms) {
  const p = localParts(TZ, ms), u = new Date(ms);
  const abbr = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'short' }).formatToParts(ms).find((x) => x.type === 'timeZoneName')?.value || '';
  return `${pad(p.h)}:${pad(p.mi)} New York time${abbr ? ` (${abbr})` : ''} on ${p.d} ${MON[p.mo - 1]} ${p.y} (${pad(u.getUTCHours())}:${pad(u.getUTCMinutes())} UTC)`;
}
const quotePage = (sym) => `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}`;
const nasdaqPage = (sym, cls) => `https://www.nasdaq.com/market-activity/${cls === 'etf' ? 'etf' : 'stocks'}/${sym.replace(/-([A-Z])$/, '.$1').toLowerCase()}`;
const niceNasdaqName = (n) => String(n || '').replace(/\s+(?:Common Stock|Class [A-Z] Common Stock|Common Shares|Ordinary Shares|American Depositary Shares|ETF Shares)\b.*$/i, '').replace(/\s+Class [A-Z]$/i, '').trim();

// q: plain object of query params. Supported: ticker, question (the full request, verbatim)
export async function usPrice(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  let r;
  try { r = await resolveRequest(q); } catch { return { ...refusal('unreachable'), internal: 'symbol lookup threw' }; }
  if (r.refuse) return { ...refusal(r.refuse), internal: `resolve refused: ${r.refuse}` };
  if (r.ambiguous) return { status: 404, body: { error: `That name fits more than one company: ${r.ambiguous.join(', ')}. Ask again with the ticker.`, reason: 'ambiguous_name', matches: r.ambiguous }, internal: 'ambiguous name' };
  let sym = r.sym, entity = r.entity || null, others = r.others || [];
  let got;
  try {
    got = await getQuote(sym, nowMs);
    // The text looked like a code but the feed has no such code, so the same text is read as a company name.
    if (got.yh.kind === 'notfound' && r.nameTry) {
      let n = null;
      try { n = await resolveName(r.nameTry, null); } catch { /* keep the first answer */ }
      if (n && n.sym && n.sym !== sym) { sym = n.sym; entity = n.entity; others = n.others || []; got = await getQuote(sym, nowMs); }
    }
  } catch { return { ...refusal('unreachable'), internal: 'quote fetch threw' }; }
  const { yh, nd } = got;
  const limitations = [];
  const session = sessionAt(nowMs);
  let price, name, prev, source, url, exchange, asOfMs = null, fallback = false, checkPrice = null, ndOk = nd && nd.kind === 'ok' ? nd : null;

  if (yh.kind === 'notfound') {
    if (ndOk) { /* the main feed does not know it but Nasdaq does: use Nasdaq below as the labelled fallback */ fallback = true; } else return { ...refusal('unknown_symbol'), internal: `feed said not found for ${sym}` };
  } else if (yh.kind === 'down') {
    if (!ndOk) return { ...refusal('unreachable'), internal: `main feed down and Nasdaq gave ${nd ? nd.kind : 'nothing'} for ${sym}` };
    fallback = true;
  } else {
    const m = yh.meta;
    const type = String(m.instrumentType || '');
    if (type === 'ECNQUOTE' || typeof m.regularMarketPrice !== 'number') return { ...refusal('no_price'), internal: `feed has ${sym} (${type || 'no type'}) with no price` };
    if (type === 'INDEX') return { ...refusal('index'), internal: sym };
    if (type === 'CRYPTOCURRENCY' || type === 'CURRENCY') return { ...refusal('pair'), internal: sym };
    if (type === 'FUTURE') return { ...refusal('future'), internal: sym };
    if (type === 'MUTUALFUND') return { ...refusal('fund'), internal: sym };
    if (type !== 'EQUITY' && type !== 'ETF') return { ...refusal('other_type'), internal: `${sym} is ${type}` };
    if (m.currency !== 'USD') return { ...refusal('not_usd'), internal: `${sym} quoted in ${m.currency}` };
    exchange = EXCHANGES[m.exchangeName];
    if (!exchange) return { ...refusal('not_us_exchange'), internal: `${sym} on ${m.exchangeName} / ${m.fullExchangeName}` };
    if (!(m.regularMarketPrice > 0)) return { ...refusal('no_price'), internal: `${sym} price ${m.regularMarketPrice}` };
    price = round(m.regularMarketPrice, 4);
    const pc = typeof m.chartPreviousClose === 'number' ? m.chartPreviousClose : (typeof m.previousClose === 'number' ? m.previousClose : null);
    prev = pc != null ? round(pc, 4) : null;
    name = entity && !m.longName ? entity : (m.longName || m.shortName || entity || sym);
    source = 'Yahoo Finance public chart feed';
    url = quotePage(sym);
    if (typeof m.regularMarketTime === 'number' && m.regularMarketTime * 1000 <= nowMs + 120000) asOfMs = m.regularMarketTime * 1000;
    if (ndOk) checkPrice = round(ndOk.price, 4);
  }

  if (fallback) {
    price = round(ndOk.price, 4);
    prev = ndOk.netChange != null ? round(ndOk.price - ndOk.netChange, 4) : null;
    exchange = NASDAQ_EX(ndOk.exchange) || 'a US exchange';
    name = niceNasdaqName(ndOk.company) || entity || sym;
    source = 'Nasdaq public quote feed (fallback, not the main feed)';
    url = nasdaqPage(sym, ndOk.cls);
    limitations.push('The main price feed did not answer, so this price comes from the Nasdaq public quote feed. It may include a pre market or after hours trade.');
    if (session.calendarKnown && !session.open) asOfMs = lastClose(nowMs).closeMs;
    else limitations.push('The Nasdaq feed does not give the time of the last trade, so no time is shown.');
  }
  const change = prev ? round(((price - prev) / prev) * 100, 2) : null;
  let gap = null;
  if (checkPrice != null) {
    gap = round((Math.abs(price - checkPrice) / price) * 100, 2);
    if (gap > 1) limitations.push('The Nasdaq page shows a price more than 1 percent different. It can include a pre market or after hours trade. The figure given is the last regular session trade.');
  }
  if (others.length) limitations.push(`This company has more than one listed class of shares. This is the price for ${sym}. Ask with a ticker such as ${others[0]} for another class.`);

  // Market state comes from the exchange calendar, never from how old the last trade is.
  const open = session.open;
  const market_state = open === null ? 'unknown' : open ? 'open' : 'closed';
  if (!session.calendarKnown) limitations.push('The trading calendar is not loaded for this year, so the market state is not given.');
  let tradedToday = true;
  if (open && asOfMs != null) tradedToday = asOfMs >= session.openMs;
  if (open) limitations.push('Public quotes can be a few minutes behind while the market is open.');
  if (open && asOfMs != null && tradedToday && nowMs - asOfMs > 45 * 60000) limitations.push('The last trade in this security was more than 45 minutes ago, so it may be paused or thinly traded.');
  if (open === false && asOfMs != null && session.openMs != null && asOfMs < session.openMs) limitations.push('This security did not trade in the most recent session. The figure is its last regular session trade.');

  const state = open === null ? ''
    : open ? (tradedToday ? ' The market is open, so this is the latest trade.' : ' The market is open, but there is no trade yet today, so this is the price from the previous session.')
      : session.extended ? ' The regular session is closed, so this is the last regular session trade, not an extended hours trade.'
        : ' The market is closed, so this is the most recent closing trade.';
  const when = asOfMs != null ? ` at ${fmtWhen(asOfMs)}` : '';
  const answer = `${say(name)} (${sym}) last traded at ${fmtPrice(price)} US dollars on ${exchange}${when}.${state}${fallback ? ' This price is from the fallback source, Nasdaq.' : ''}`;
  return {
    status: 200,
    body: {
      answer,
      verdict: answer.split(/(?<=\.)\s/)[0],
      // confidence by a fixed rule: 0.95 for the main feed with a Nasdaq reading within 1 percent, 0.9 for the main feed alone or with a wider gap,
      // 0.8 for the Nasdaq fallback alone. Never set by feel.
      confidence: fallback ? 0.8 : (gap != null && gap <= 1 ? 0.95 : 0.9),
      price_usd: price,
      ticker: sym,
      name,
      exchange,
      as_of: asOfMs != null ? isoZ(asOfMs) : null,
      market_state,
      previous_close_usd: prev,
      change_percent: change,
      currency: 'USD',
      check_price: checkPrice,
      check_gap_percent: gap,
      source_name: source,
      source_url: url,
      calendar_url: CALENDAR_URL,
      fetched_at: isoZ(got.fetchedMs),
      limitations,
    },
  };
}

export async function warmUs() { /* nothing to load: every read is on demand */ }
export const warm = warmUs;
export { YAHOO_URL };
