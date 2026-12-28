// ASX trading days and hours, Sydney time.
// The closed days and the early closes are copied from the exchange's own published trading calendar
// for 2026 and 2027. For later years only the weekday rule applies and the answer says so.
import { localParts, localToUtc } from '../../lib/time.mjs';

export const TZ = 'Australia/Sydney';
export const CALENDAR_URL = 'https://www.asx.com.au/markets/market-resources/trading-hours-calendar/cash-market-trading-hours/trading-calendar';

const CLOSED = new Set([
  '2026-01-01', '2026-01-26', '2026-04-03', '2026-04-06', '2026-06-08', '2026-12-25', '2026-12-28',
  '2027-01-01', '2027-01-26', '2027-03-26', '2027-03-29', '2027-06-14', '2027-12-27', '2027-12-28',
]);
const EARLY = new Set(['2026-12-24', '2026-12-31', '2027-12-24', '2027-12-31']);
const KNOWN_YEARS = new Set([2026, 2027]);

const pad = (n) => String(n).padStart(2, '0');
const key = (p) => `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
const OPEN_MIN = 10 * 60;            // 10:00, the opening auction starts
const CLOSE_PRICE_MIN = 16 * 60 + 10; // 16:10, the closing auction sets the closing price
const EARLY_CLOSE_PRICE_MIN = 14 * 60 + 10;
const AFTER_AUCTION = 2;              // the auction can run to 16:12

function dayInfo(p) {
  const dow = new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay();
  const k = key(p);
  const trading = dow >= 1 && dow <= 5 && !CLOSED.has(k);
  const closeMin = EARLY.has(k) ? EARLY_CLOSE_PRICE_MIN : CLOSE_PRICE_MIN;
  return { trading, closeMin, early: EARLY.has(k) };
}

// -> { open, openMs, closeMs, early, calendarKnown }
// open: the exchange is trading at nowMs. openMs and closeMs: today's session when open,
// otherwise the most recent finished session. closeMs is the time the closing price is set.
export function sessionAt(nowMs) {
  const p = localParts(TZ, nowMs);
  const today = dayInfo(p);
  const minute = p.h * 60 + p.mi;
  const calendarKnown = KNOWN_YEARS.has(p.y);
  if (today.trading && minute >= OPEN_MIN && minute < today.closeMin + AFTER_AUCTION) {
    return {
      open: true, early: today.early, calendarKnown,
      openMs: localToUtc(TZ, p.y, p.mo, p.d, 10, 0),
      closeMs: localToUtc(TZ, p.y, p.mo, p.d, Math.floor(today.closeMin / 60), today.closeMin % 60),
    };
  }
  const last = lastClose(nowMs);
  return { open: false, early: last.early, calendarKnown, openMs: last.openMs, closeMs: last.closeMs };
}

// The most recent session whose closing price is already set at nowMs.
export function lastClose(nowMs) {
  for (let back = 0; back < 12; back++) {
    const p = localParts(TZ, nowMs - back * 86400000);
    const d = dayInfo(p);
    if (!d.trading) continue;
    const closeMs = localToUtc(TZ, p.y, p.mo, p.d, Math.floor(d.closeMin / 60), d.closeMin % 60);
    if (closeMs != null && closeMs <= nowMs) return { closeMs, openMs: localToUtc(TZ, p.y, p.mo, p.d, 10, 0), early: d.early };
  }
  return { closeMs: nowMs, openMs: nowMs, early: false };
}

// The session before the one that is open at nowMs.
export function previousClose(session) {
  return lastClose(session.openMs - 1);
}
