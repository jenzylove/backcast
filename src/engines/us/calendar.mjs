// NYSE and Nasdaq regular session: trading days and hours, New York time.
// The closed days and the early closes are copied from the exchange's own published calendar
// (2026, 2027 and 2028 from the page below, 2025 from the exchange's earlier notice).
// For any other year the calendar is not loaded and the answer says so instead of guessing.
import { localParts, localToUtc } from '../../lib/time.mjs';

export const TZ = 'America/New_York';
export const CALENDAR_URL = 'https://www.nyse.com/markets/hours-calendars';

const CLOSED = new Set([
  // 2025 (includes the one day national day of mourning on 9 Jan)
  '2025-01-01', '2025-01-09', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26', '2025-06-19', '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25',
  // 2026
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  // 2027 (Christmas Day falls on a Saturday, so Friday 24 Dec is the holiday)
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  // 2028 (New Year's Day falls on a Saturday and is not observed)
  '2028-01-17', '2028-02-21', '2028-04-14', '2028-05-29', '2028-06-19', '2028-07-04', '2028-09-04', '2028-11-23', '2028-12-25',
]);
const EARLY = new Set(['2025-07-03', '2025-11-28', '2025-12-24', '2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24']);
export const KNOWN_YEARS = new Set([2025, 2026, 2027, 2028]);

const pad = (n) => String(n).padStart(2, '0');
const key = (p) => `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
const OPEN_MIN = 9 * 60 + 30;
const CLOSE_MIN = 16 * 60;
const EARLY_CLOSE_MIN = 13 * 60;
const PRE_START_MIN = 4 * 60;   // extended hours are 04:00 to 20:00
const POST_END_MIN = 20 * 60;

export const calendarKnownFor = (y) => KNOWN_YEARS.has(y);

function dayInfo(p) {
  const dow = new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay();
  const k = key(p);
  const trading = dow >= 1 && dow <= 5 && !CLOSED.has(k);
  return { trading, closeMin: EARLY.has(k) ? EARLY_CLOSE_MIN : CLOSE_MIN, early: EARLY.has(k) };
}

const openMsOf = (p) => localToUtc(TZ, p.y, p.mo, p.d, 9, 30);
const closeMsOf = (p, d) => localToUtc(TZ, p.y, p.mo, p.d, Math.floor(d.closeMin / 60), d.closeMin % 60);

// -> { calendarKnown, open, extended, openMs, closeMs, early }
// open: the regular session is running at nowMs (true or false; null when the calendar is not loaded for that year).
// extended: not open, but inside the 04:00 to 20:00 window of a trading day (pre market or after hours).
// openMs and closeMs: today's session when open, otherwise the most recent finished session (null when not loaded).
export function sessionAt(nowMs) {
  const p = localParts(TZ, nowMs);
  if (!calendarKnownFor(p.y)) return { calendarKnown: false, open: null, extended: false, openMs: null, closeMs: null, early: false };
  const today = dayInfo(p);
  const minute = p.h * 60 + p.mi;
  if (today.trading && minute >= OPEN_MIN && minute < today.closeMin) {
    return { calendarKnown: true, open: true, extended: false, early: today.early, openMs: openMsOf(p), closeMs: closeMsOf(p, today) };
  }
  const extended = today.trading && ((minute >= PRE_START_MIN && minute < OPEN_MIN) || (minute >= today.closeMin && minute < POST_END_MIN));
  const last = lastClose(nowMs);
  return { calendarKnown: true, open: false, extended, early: last.early, openMs: last.openMs, closeMs: last.closeMs };
}

// The most recent session whose close has already passed at nowMs.
export function lastClose(nowMs) {
  for (let back = 0; back < 14; back++) {
    const p = localParts(TZ, nowMs - back * 86400000);
    const d = dayInfo(p);
    if (!d.trading) continue;
    const closeMs = closeMsOf(p, d);
    if (closeMs != null && closeMs <= nowMs) return { closeMs, openMs: openMsOf(p), early: d.early };
  }
  return { closeMs: nowMs, openMs: nowMs, early: false };
}
