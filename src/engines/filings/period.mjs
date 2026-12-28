// Reads a period in plain words into an inclusive window of UTC calendar dates.
// Rolling periods ("last 12 months", "past 90 days") end today in UTC and start the same calendar day
// N units back, both ends counted. Calendar periods (2024, 2024-Q3, March 2024) use their first and last day.
// A bare fiscal year is read as that calendar year, and the result says so.
// -> { ok: true, start, end, kind: 'rolling'|'calendar'|'range'|'since', label, notes: [] }
//  | { ok: false, reason, sentence }
export const EARLIEST = '1994-01-01';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const todayOf = (nowMs) => new Date(nowMs).toISOString().slice(0, 10);
const parts = (s) => s.split('-').map(Number);
function addDays(s, n) { const [y, m, d] = parts(s); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
// Same calendar day N months back; a day that month does not have becomes its last day.
function backMonths(s, n) {
  const [y, m, d] = parts(s);
  const t = (y * 12 + (m - 1)) - n;
  const yy = Math.floor(t / 12), mm = (t % 12) + 1;
  return ymd(yy, mm, Math.min(d, dim(yy, mm)));
}
const validDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= dim(y, m);

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, eighteen: 18, twenty: 20, thirty: 30, sixty: 60, ninety: 90 };
const NUM = `(?:\\d{1,4}|${Object.keys(NUMW).join('|')})`;
const UNIT = '(day|week|month|quarter|year)s?';

// One date expression: a day, a month, a quarter, a half year or a year.
export const ATOM = [
  '\\d{4}-\\d{2}-\\d{2}',
  '\\d{1,2}\\/\\d{1,2}\\/\\d{4}',
  `${MON}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}`,
  `\\d{1,2}(?:st|nd|rd|th)?\\s+${MON},?\\s+\\d{4}`,
  `${MON},?\\s+\\d{4}`,
  '\\d{4}-\\d{2}(?!\\d)',
  'q[1-4]\\s*[-\\/ ]?\\s*(?:fy|cy)?\\s*\\d{4}',
  '(?:fy|cy)?\\s*\\d{4}\\s*[-\\/ ]?\\s*q[1-4]',
  'h[12]\\s*[-\\/ ]?\\s*\\d{4}',
  '\\d{4}\\s*[-\\/ ]?\\s*h[12]',
  "(?:fy|fiscal(?:\\s+year)?|cy|calendar(?:\\s+year)?)\\s*'?(?:\\d{4}|\\d{2})",
  '\\d{4}',
].map((s) => `(?:${s})`).join('|');

// -> { start, end, fiscal? } or null
function atom(t) {
  t = t.trim().replace(/\s+/g, ' ');
  let m;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) { const [y, mo, d] = [+m[1], +m[2], +m[3]]; return validDate(y, mo, d) ? { start: t, end: t } : null; }
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t))) { const [mo, d, y] = [+m[1], +m[2], +m[3]]; return validDate(y, mo, d) ? { start: ymd(y, mo, d), end: ymd(y, mo, d) } : null; }
  if ((m = new RegExp(`^(${MON})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})$`).exec(t))) { const mo = MONTHS[m[1].slice(0, 3)], d = +m[2], y = +m[3]; return validDate(y, mo, d) ? { start: ymd(y, mo, d), end: ymd(y, mo, d) } : null; }
  if ((m = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MON}),?\\s+(\\d{4})$`).exec(t))) { const mo = MONTHS[m[2].slice(0, 3)], d = +m[1], y = +m[3]; return validDate(y, mo, d) ? { start: ymd(y, mo, d), end: ymd(y, mo, d) } : null; }
  if ((m = new RegExp(`^(${MON}),?\\s+(\\d{4})$`).exec(t))) { const mo = MONTHS[m[1].slice(0, 3)], y = +m[2]; return { start: ymd(y, mo, 1), end: ymd(y, mo, dim(y, mo)) }; }
  if ((m = /^(\d{4})-(\d{2})$/.exec(t))) { const y = +m[1], mo = +m[2]; return mo >= 1 && mo <= 12 ? { start: ymd(y, mo, 1), end: ymd(y, mo, dim(y, mo)) } : null; }
  if ((m = /^q([1-4])\s*[-/ ]?\s*(fy|cy)?\s*(\d{4})$/.exec(t)) || (m = /^(fy|cy)?\s*(\d{4})\s*[-/ ]?\s*q([1-4])$/.exec(t))) {
    const q = /^q/.test(t) ? +m[1] : +m[3], y = /^q/.test(t) ? +m[3] : +m[2], fy = /^q/.test(t) ? m[2] : m[1];
    const m0 = (q - 1) * 3 + 1;
    return { start: ymd(y, m0, 1), end: ymd(y, m0 + 2, dim(y, m0 + 2)), fiscal: fy === 'fy' };
  }
  if ((m = /^h([12])\s*[-/ ]?\s*(\d{4})$/.exec(t)) || (m = /^(\d{4})\s*[-/ ]?\s*h([12])$/.exec(t))) {
    const h = /^h/.test(t) ? +m[1] : +m[2], y = /^h/.test(t) ? +m[2] : +m[1];
    return h === 1 ? { start: ymd(y, 1, 1), end: ymd(y, 6, 30) } : { start: ymd(y, 7, 1), end: ymd(y, 12, 31) };
  }
  if ((m = /^(fy|fiscal(?: year)?|cy|calendar(?: year)?)\s*'?(\d{4}|\d{2})$/.exec(t))) {
    let y = +m[2]; if (m[2].length === 2) y += y > 50 ? 1900 : 2000;
    return { start: ymd(y, 1, 1), end: ymd(y, 12, 31), fiscal: /^f/.test(m[1]) };
  }
  if ((m = /^(\d{4})$/.exec(t))) { const y = +m[1]; return { start: ymd(y, 1, 1), end: ymd(y, 12, 31) }; }
  return null;
}

const QWORD = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4 };
// Lower case, one kind of dash, and word forms turned into the short forms the patterns read.
export function normPeriod(s) {
  return String(s || '').toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\b(first|1st|second|2nd|third|3rd|fourth|4th)\s+quarter\s+(?:of\s+)?(?:(fy|fiscal(?:\s+year)?|cy)\s*)?(\d{4})\b/g, (_, q, f, y) => `q${QWORD[q]} ${f ? (/^f/.test(f) ? 'fy' : 'cy') : ''}${y}`)
    .replace(/\b(first|1st|second|2nd)\s+half\s+(?:of\s+)?(\d{4})\b/g, (_, h, y) => `h${/^(first|1st)$/.test(h) ? 1 : 2} ${y}`)
    .replace(/\bq([1-4])\s*'(\d{2})\b/g, (_, q, y) => `q${q} 20${y}`)
    .replace(/\s*\.\.\s*/g, ' to ')
    .replace(/\s+(?:through|thru|until|till|up to|and)\s+/g, ' to ')
    .replace(/(\d{4}-\d{2}-\d{2}|\d{4})\s+-\s+/g, '$1 to ')
    .replace(/^(\d{4})-(\d{4})$/, '$1 to $2')
    .replace(/\s+/g, ' ')
    .trim();
}

const FILLER_LEAD = /^(?:(?:in|during|for|over|within|across|covering|period|the|of|filed|published|filings?|date|dates|window|:)\s+)+/;
const FILLER_TAIL = /(?:\s+(?:inclusive|utc|period|window))+$/;

function unitBack(today, n, unit) {
  if (unit === 'day') return addDays(today, -n);
  if (unit === 'week') return addDays(today, -7 * n);
  if (unit === 'month') return backMonths(today, n);
  if (unit === 'quarter') return backMonths(today, 3 * n);
  return backMonths(today, 12 * n);
}
const num = (x) => (/^\d+$/.test(x) ? +x : NUMW[x]);

// The rules, in order. Each gets the normalised text (already trimmed of filler) and today.
const RULES = [
  [new RegExp(`^(?:the\\s+)?(?:last|past|previous|prior|trailing|preceding|recent)\\s+(${NUM})\\s+${UNIT}$`), (m, today) => ({ start: unitBack(today, num(m[1]), m[2]), end: today, kind: 'rolling', label: `last ${num(m[1])} ${m[2]}${num(m[1]) === 1 ? '' : 's'}` })],
  [new RegExp(`^(${NUM})\\s+${UNIT}$`), (m, today) => ({ start: unitBack(today, num(m[1]), m[2]), end: today, kind: 'rolling', label: `last ${num(m[1])} ${m[2]}${num(m[1]) === 1 ? '' : 's'}` })],
  [/^(?:the\s+)?(?:past|trailing|preceding)\s+(day|week|month|quarter|year)$/, (m, today) => ({ start: unitBack(today, 1, m[1]), end: today, kind: 'rolling', label: `last 1 ${m[1]}` })],
  [/^(?:ttm|ltm|trailing twelve months|last twelve months)$/, (m, today) => ({ start: backMonths(today, 12), end: today, kind: 'rolling', label: 'last 12 months' })],
  [/^(?:the\s+)?(?:last|past|previous|prior)\s+week$/, (m, today) => ({ start: addDays(today, -7), end: today, kind: 'rolling', label: 'last 7 days', notes: ['"Last week" was read as the last 7 days.'] })],
  [/^(?:the\s+)?(?:last|previous|prior)\s+(?:calendar\s+)?year$/, (m, today) => { const y = +today.slice(0, 4) - 1; return { start: ymd(y, 1, 1), end: ymd(y, 12, 31), kind: 'calendar', label: `calendar year ${y}`, notes: [`"Last year" was read as calendar year ${y}. Ask for the last 12 months for a rolling year.`] }; }],
  [/^(?:the\s+)?(?:last|previous|prior)\s+(?:calendar\s+)?month$/, (m, today) => { const [y, mo] = parts(today); const t = y * 12 + mo - 2; const yy = Math.floor(t / 12), mm = (t % 12) + 1; return { start: ymd(yy, mm, 1), end: ymd(yy, mm, dim(yy, mm)), kind: 'calendar', label: 'previous calendar month', notes: ['"Last month" was read as the previous calendar month.'] }; }],
  [/^(?:the\s+)?(?:last|previous|prior)\s+(?:calendar\s+)?quarter$/, (m, today) => { const [y, mo] = parts(today); let q = Math.floor((mo - 1) / 3), yy = y; if (q === 0) { q = 4; yy--; } const m0 = (q - 1) * 3 + 1; return { start: ymd(yy, m0, 1), end: ymd(yy, m0 + 2, dim(yy, m0 + 2)), kind: 'calendar', label: `${yy}-Q${q}` }; }],
  [/^(?:this year|the year to date|year to date|year-to-date|ytd|so far this year|current year|this calendar year)$/, (m, today) => ({ start: today.slice(0, 4) + '-01-01', end: today, kind: 'calendar', label: 'year to date' })],
  [/^(?:this month|month to date|month-to-date|mtd|current month|so far this month)$/, (m, today) => ({ start: today.slice(0, 8) + '01', end: today, kind: 'calendar', label: 'month to date' })],
  [/^(?:this quarter|quarter to date|quarter-to-date|qtd|current quarter|so far this quarter)$/, (m, today) => { const [y, mo] = parts(today); const m0 = Math.floor((mo - 1) / 3) * 3 + 1; return { start: ymd(y, m0, 1), end: today, kind: 'calendar', label: 'quarter to date' }; }],
  [/^(?:this week|week to date)$/, (m, today) => { const [y, mo, d] = parts(today); const wd = (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() + 6) % 7; return { start: addDays(today, -wd), end: today, kind: 'calendar', label: 'week to date (from Monday)' }; }],
  [/^today$/, (m, today) => ({ start: today, end: today, kind: 'calendar', label: 'today' })],
  [/^yesterday$/, (m, today) => ({ start: addDays(today, -1), end: addDays(today, -1), kind: 'calendar', label: 'yesterday' })],
  [new RegExp(`^(?:since|from|starting|beginning|on or after)\\s+(${ATOM})(?:\\s+to\\s+(?:today|now|date|present))?$`), (m, today) => { const a = atom(m[1]); return a && { start: a.start, end: today, kind: 'since', label: `since ${a.start}`, fiscal: a.fiscal }; }],
  [new RegExp(`^after\\s+(${ATOM})$`), (m, today) => { const a = atom(m[1]); return a && { start: addDays(a.end, 1), end: today, kind: 'since', label: `after ${a.end}`, fiscal: a.fiscal }; }],
  [new RegExp(`^(?:from\\s+|between\\s+)?(${ATOM})\\s*(?:to|-)\\s*(${ATOM}|today|now|present|date)$`), (m, today) => {
    const a = atom(m[1]); const b = /^(today|now|present|date)$/.test(m[2]) ? { start: today, end: today } : atom(m[2]);
    return a && b && { start: a.start, end: b.end, kind: 'range', label: `${a.start} to ${b.end}`, fiscal: a.fiscal || b.fiscal };
  }],
  [new RegExp(`^(${ATOM})$`), (m) => { const a = atom(m[1]); return a && { start: a.start, end: a.end, kind: 'calendar', label: m[1].replace(/\b([qh])(\d)/g, (x, l, d) => l.toUpperCase() + d).replace(/^(fy|cy)/, (x) => x.toUpperCase()), fiscal: a.fiscal }; }],
];

const FUTURE = 'That period has not started yet, so there are no filings to count. Ask for a period that has begun.';
const UNREAD = 'Give the period as a year, a quarter, a date range or a rolling window, for example 2024, 2024-Q3, 2024-01-01 to 2024-03-31 or last 12 months.';

export function parsePeriod(text, nowMs = Date.now()) {
  const raw = String(text || '').trim();
  if (!raw) return { ok: false, reason: 'missing_period', sentence: 'Say which period to search, for example last 12 months or 2024.' };
  if (raw.length > 256) return { ok: false, reason: 'bad_period', sentence: UNREAD };
  const today = todayOf(nowMs);
  let t = normPeriod(raw).replace(/[?.!,;]+$/, '').replace(FILLER_LEAD, '').replace(FILLER_TAIL, '').trim();
  let got = null;
  for (const [rx, fn] of RULES) { const m = rx.exec(t); if (m) { got = fn(m, today); if (got) break; } }
  if (!got) return { ok: false, reason: 'bad_period', sentence: UNREAD };
  const notes = [...(got.notes || [])];
  if (got.fiscal) notes.push('A fiscal period was read as the same calendar period. Company fiscal years can start in another month.');
  if (got.end < got.start) { [got.start, got.end] = [got.end, got.start]; notes.push('The two dates were given the wrong way round, so the earlier one was taken as the start.'); }
  if (got.end < EARLIEST) return { ok: false, reason: 'too_early', sentence: 'Electronic filing records start in 1994, so ask for a period from 1994 to today.' };
  if (got.start < EARLIEST) { got.start = EARLIEST; notes.push('Electronic filing records start in 1994, so the count starts there.'); }
  let clamped = false;
  if (got.start > today) notes.push('That period has not started yet, so no filings have been made in it.');
  else if (got.end > today) { notes.push(`The period runs past today, so it was counted to today, ${today}.`); got.end = today; clamped = true; }
  return { ok: true, start: got.start, end: got.end, kind: got.kind, label: got.label, notes, clamped, today, future: got.start > today };
}

// Finds a period inside a longer question. -> { text, parsed } or null
const FIND = [
  new RegExp(`(?:from|between)\\s+(?:${ATOM})\\s*(?:to|-)\\s*(?:${ATOM}|today|now|present)`),
  new RegExp(`(?:${ATOM})\\s*(?:to|-)\\s*(?:${ATOM}|today|now|present)`),
  new RegExp(`(?:since|after|starting|beginning)\\s+(?:${ATOM})`),
  new RegExp(`(?:last|past|previous|prior|trailing|preceding)\\s+${NUM}\\s+${UNIT}`),
  /(?:last|past|previous|prior)\s+(?:calendar\s+)?(?:day|week|month|quarter|year)\b/,
  /\b(?:ttm|ltm|trailing twelve months|last twelve months|year to date|ytd|so far this year|this year|this month|this quarter|month to date|quarter to date|this week|today|yesterday)\b/,
  new RegExp(`\\b(?:${ATOM})\\b`),
];
export function findPeriodIn(text, nowMs = Date.now()) {
  const t = normPeriod(text);
  for (const rx of FIND) {
    const m = rx.exec(t);
    if (!m) continue;
    const p = parsePeriod(m[0], nowMs);
    if (p.ok || p.reason !== 'bad_period') return { text: m[0], parsed: p, norm: t };
  }
  return null;
}

// Words that mean "the newest filing" and not a stretch of time.
const LATEST_WORDS = new Set(['latest', 'most', 'recent', 'recently', 'newest', 'current', 'currently', 'now', 'today', 'present', 'last', 'available', 'filing', 'filings', 'filed', 'the', 'a', 'as', 'of', 'to', 'date', 'up', 'ever', 'any', 'all', 'time', 'so', 'far', 'one', 'new', 'at', 'this', 'moment', 'point']);
export function isLatestWord(text) {
  const t = String(text || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  const w = t.split(' ');
  if (!w.every((x) => LATEST_WORDS.has(x))) return false;
  return w.some((x) => ['latest', 'recent', 'recently', 'newest', 'current', 'currently', 'now', 'today', 'present', 'ever', 'available', 'last', 'date', 'far', 'new', 'moment', 'point', 'any', 'all'].includes(x));
}
