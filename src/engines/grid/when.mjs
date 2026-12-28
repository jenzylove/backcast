// Reads the date and the hour written inside a plain question, with its time zone, and turns them into one
// UTC instant. Rule based, no language model. Forms read:
//   dates  2026-12-20, 2026/12/20, 20/12/2026, December 20, 2026, 20 December 2026, Dec 20, today, yesterday, tomorrow
//   times  12:00, 3 pm, 3:30 p.m., noon, midnight, hour ending 15, HE15, hour beginning 14, between 12:00 and 13:00
//   zones  UTC, GMT, Z, UTC+1, +01:00, CET, CEST, EET, EEST, WET, WEST, BST, EST, EDT, CST, CDT, MST, MDT, PST, PDT,
//          AEST, AEDT, ET, CT, PT, Eastern, Central or Pacific time, UK or London time, local time, market time
// A time with no zone is read as UTC, except an hour ending or hour beginning, which is the market's local time.
import { localToUtc, localParts } from '../../lib/time.mjs';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const monthOf = (w) => MONTHS.findIndex((m) => m.startsWith(w.slice(0, 3))) + 1;
const pad = (n) => String(n).padStart(2, '0');

// Abbreviations. A fixed offset in minutes, or a named zone whose clock changes with the season.
const ABBR = {
  UTC: { off: 0 }, UT: { off: 0 }, GMT: { off: 0 }, Z: { off: 0 },
  CET: { tz: 'Europe/Berlin', label: 'Central European time' }, CEST: { off: 120 },
  EET: { tz: 'Europe/Helsinki', label: 'Eastern European time' }, EEST: { off: 180 },
  WET: { tz: 'Europe/Lisbon', label: 'Western European time' }, WEST: { off: 60 }, BST: { off: 60 },
  EST: { off: -300 }, EDT: { off: -240 }, CST: { off: -360 }, CDT: { off: -300 },
  MST: { off: -420 }, MDT: { off: -360 }, PST: { off: -480 }, PDT: { off: -420 },
  AEST: { off: 600 }, AEDT: { off: 660 }, ACST: { off: 570 }, AWST: { off: 480 },
  ET: { tz: 'America/New_York', label: 'Eastern time' }, EPT: { tz: 'America/New_York', label: 'Eastern time' },
  CT: { tz: 'America/Chicago', label: 'Central time' }, CPT: { tz: 'America/Chicago', label: 'Central time' },
  PT: { tz: 'America/Los_Angeles', label: 'Pacific time' }, PPT: { tz: 'America/Los_Angeles', label: 'Pacific time' },
};
// Abbreviations that are also zone codes or common words count only right after the time.
const ADJACENT_ONLY = new Set(['Z', 'UT', 'WEST', 'ET', 'CT', 'PT', 'PPT', 'EPT', 'CPT']);
// Spelled out zones, read anywhere in the question.
const WORDS = [
  [/\b(?:local|market|prevailing local|local prevailing|local market)\s+time\b|\blocal\b/, 'local'],
  [/\bcentral\s+(?:prevailing\s+|standard\s+|daylight\s+)?time\b/, { tz: 'America/Chicago', label: 'Central time' }],
  [/\beastern\s+(?:prevailing\s+|standard\s+|daylight\s+)?time\b/, { tz: 'America/New_York', label: 'Eastern time' }],
  [/\bpacific\s+(?:prevailing\s+|standard\s+|daylight\s+)?time\b/, { tz: 'America/Los_Angeles', label: 'Pacific time' }],
  [/\b(?:uk|london|british)\s+time\b/, { tz: 'Europe/London', label: 'UK time' }],
  [/\b(?:central european|cet|berlin|paris|brussels|amsterdam|german)\s+time\b/, { tz: 'Europe/Berlin', label: 'Central European time' }],
  [/\b(?:coordinated universal time|universal time|zulu)\b/, { off: 0 }],
];

function offsetZone(sign, h, m) {
  const off = (sign === '-' ? -1 : 1) * (+h * 60 + +(m || 0));
  return off >= -720 && off <= 840 ? { off } : null;
}

// The zone token right at the start of text (after a time), or null.
function zoneAt(text) {
  const t = text.replace(/^\s*\(?\s*/, '');
  let m = /^(?:UTC|GMT|UT)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?\b/i.exec(t);
  if (m && (/^(UTC|GMT|UT)/i.test(t) || /^[+-]\d{2}:?\d{2}/.test(t))) return offsetZone(m[1], m[2], m[3]);
  m = /^([A-Za-z]{1,4})\b/.exec(t);
  if (m && m[1] === m[1].toUpperCase() && ABBR[m[1]]) return { ...ABBR[m[1]], abbr: m[1] };
  // Written in small letters it counts only when it cannot be a word or a zone code.
  if (m && ABBR[m[1].toUpperCase()] && m[1].length >= 3 && !ADJACENT_ONLY.has(m[1].toUpperCase())) return { ...ABBR[m[1].toUpperCase()], abbr: m[1].toUpperCase() };
  if (/^z\b/i.test(t)) return { off: 0, abbr: 'Z' };
  return null;
}

// A zone written anywhere in the text, or null.
function zoneAnywhere(raw, low) {
  for (const [re, z] of WORDS) if (re.test(low)) return z;
  let m = /\b(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?\b/i.exec(raw);
  if (m) return offsetZone(m[1], m[2], m[3]);
  for (const w of raw.match(/\b[A-Z]{2,4}\b/g) || []) if (ABBR[w] && !ADJACENT_ONLY.has(w)) return { ...ABBR[w], abbr: w };
  if (/\butc\b/i.test(raw)) return { off: 0, abbr: 'UTC' };
  return null;
}

function readDate(raw, low, nowMs, usStyle) {
  let m = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(low);
  if (m) return { y: +m[1], mo: +m[2], d: +m[3], at: m.index, end: m.index + m[0].length };
  m = /\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/.exec(low);
  if (m) {
    let a = +m[1], b = +m[2];
    const dayFirst = a > 12 || (b <= 12 && !usStyle);
    return dayFirst ? { y: +m[3], mo: b, d: a, at: m.index, end: m.index + m[0].length } : { y: +m[3], mo: a, d: b, at: m.index, end: m.index + m[0].length };
  }
  const withYear = (mo, d, y, at, end) => {
    if (y) return { y: +y, mo, d, at, end };
    // No year: the latest such day that is not more than two days ahead.
    const n = new Date(nowMs);
    let yy = n.getUTCFullYear();
    if (Date.UTC(yy, mo - 1, d) > nowMs + 2 * 86400000) yy--;
    return { y: yy, mo, d, at, end, noYear: true };
  };
  m = new RegExp(`\\b${MON_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s*(\\d{4})\\b)?`).exec(low);
  if (m) return withYear(monthOf(m[1]), +m[2], m[3], m.index, m.index + m[0].length);
  m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON_RE}\\.?\\b(?:,?\\s*(\\d{4})\\b)?`).exec(low);
  if (m) return withYear(monthOf(m[2]), +m[1], m[3], m.index, m.index + m[0].length);
  m = /\b(today|yesterday|tomorrow)\b/.exec(low);
  if (m) return { rel: { today: 0, yesterday: -1, tomorrow: 1 }[m[1]], at: m.index, end: m.index + m[0].length };
  return null;
}

// The hour written in the text: { h, mi, kind, at, end, text }.
function readTime(low, dateSpan) {
  const inDate = (i) => dateSpan && i >= dateSpan.at && i < dateSpan.end;
  let m = /\b(?:hour[\s-]+ending|he)\s*(\d{1,2})(?::00)?\b/.exec(low);
  if (m && +m[1] >= 1 && +m[1] <= 24) return { h: +m[1] - 1, mi: 0, kind: 'ending', n: +m[1], at: m.index, end: m.index + m[0].length };
  m = /\bhour[\s-]+(?:beginning|starting|start)\s*(\d{1,2})(?::00)?\b/.exec(low);
  if (m && +m[1] <= 23) return { h: +m[1], mi: 0, kind: 'beginning', n: +m[1], at: m.index, end: m.index + m[0].length };
  const found = [];
  const re = /\b(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(a\.?\s?m\.?|p\.?\s?m\.?)(?![a-z])|\b(\d{1,2}):(\d{2})(?::\d{2})?(?![\d])|\b(noon|midday|midnight)\b/g;
  for (const x of low.matchAll(re)) {
    if (inDate(x.index)) continue;
    let h, mi;
    if (x[3]) {
      h = +x[1]; mi = +(x[2] || 0);
      if (h < 1 || h > 12) continue;
      if (/^p/.test(x[3])) h = h === 12 ? 12 : h + 12; else if (h === 12) h = 0;
    } else if (x[4]) { h = +x[4]; mi = +x[5]; if (h === 24 && mi === 0) h = 24; else if (h > 23) continue; }
    else { h = x[6] === 'midnight' ? 0 : 12; mi = 0; }
    if (mi > 59) continue;
    found.push({ h, mi, kind: 'clock', at: x.index, end: x.index + x[0].length });
  }
  return found[0] || null;
}

// def: the zone table entry (its tz is the market's local clock). Returns null when no date or time is written.
// { ms, dateOnly, notes } or { error: true }.
export function readWhen(text, def, nowMs = Date.now()) {
  const raw = String(text || '');
  const low = raw.toLowerCase();
  const usStyle = /^America\//.test(def?.tz || '') || /^Etc\/GMT\+/.test(def?.tz || '');
  // A full ISO timestamp is read as written, with its offset.
  const iso = /\b(\d{4})-(\d{2})-(\d{2})t(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(z|[+-]\d{2}:?\d{2})?/.exec(low);
  if (iso) {
    const ms = Date.UTC(+iso[1], +iso[2] - 1, +iso[3], +iso[4], +iso[5], +(iso[6] || 0));
    if (Number.isNaN(ms) || +iso[2] < 1 || +iso[2] > 12) return { error: true };
    const z = iso[7] ? (iso[7] === 'z' ? { off: 0 } : offsetZone(iso[7][0], iso[7].slice(1, 3), iso[7].replace(':', '').slice(3, 5))) : zoneAt(raw.slice(iso.index + iso[0].length));
    if (!z) return { ms, notes: [] };
    const at = toUtc(z, def, +iso[1], +iso[2], +iso[3], +iso[4], +iso[5]);
    return at == null ? { error: true } : { ms: at + (+(iso[6] || 0)) * 1000, notes: [] };
  }
  const date = readDate(raw, low, nowMs, usStyle);
  const time = readTime(low, date);
  if (!date && !time) return null;
  if (date && !time) {
    if (date.rel != null) {
      const p = new Date(nowMs + date.rel * 86400000);
      return { ms: Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate()), dateOnly: true, notes: [] };
    }
    const ms = Date.UTC(date.y, date.mo - 1, date.d);
    if (Number.isNaN(ms) || date.mo < 1 || date.mo > 12 || date.d < 1 || date.d > 31) return { error: true };
    return { ms, dateOnly: true, notes: [] };
  }

  // The zone: right after the time (or after the end of a range such as 12:00 to 13:00), else anywhere.
  const after = raw.slice(time.end);
  const range = /^\s*(?:and|to|until|till|-|–|—)\s*(?:\d{1,2}(?::\d{2})?(?::\d{2})?\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)?|noon|midnight)/i.exec(after);
  let z = (range ? zoneAt(after.slice(range[0].length)) : zoneAt(after)) || zoneAnywhere(raw, low);
  const notes = [];
  if (z === 'local') z = { local: true };
  if (!z) z = time.kind === 'clock' ? { off: 0, assumed: true } : { local: true };

  // The day, on the clock of the zone the time is written in.
  let y, mo, d;
  if (date && date.rel == null) ({ y, mo, d } = date);
  else {
    const tz = z.local ? def.tz : z.tz || null;
    const base = nowMs + (date?.rel || 0) * 86400000;
    const p = tz ? localParts(tz, base) : (() => { const t = new Date(base + (z.off || 0) * 60000); return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() }; })();
    ({ y, mo, d } = p);
    if (!date) notes.push('No date was given, so today was used.');
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return { error: true };
  let h = time.h;
  let extraDay = 0;
  if (h === 24) { h = 0; extraDay = 1; }
  let ms = toUtc(z, def, y, mo, d, h, time.mi);
  if (ms == null) return { error: true };
  ms += extraDay * 86400000;

  const said = time.kind === 'ending' ? `hour ending ${time.n}` : time.kind === 'beginning' ? `hour beginning ${time.n}` : `${pad(time.h)}:${pad(time.mi)}`;
  const zoneName = z.local ? 'local time of the market' : z.abbr || z.label || (z.off === 0 ? 'UTC' : `UTC ${z.off < 0 ? 'minus' : 'plus'} ${pad(Math.floor(Math.abs(z.off) / 60))}:${pad(Math.abs(z.off) % 60)}`);
  const utcText = `${pad(new Date(ms).getUTCHours())}:${pad(new Date(ms).getUTCMinutes())} UTC`;
  if (time.kind === 'ending') notes.push(`Hour ending ${time.n} is the hour from ${pad(time.h)}:00 to ${pad(time.n)}:00 ${zoneName}, which starts at ${utcText}.`);
  else if (z.assumed) notes.push(`The time ${said} was given without a time zone, so it was read as UTC.`);
  else if (!(z.off === 0 && !z.tz)) notes.push(`The time ${said} ${zoneName} was read as ${utcText}.`);
  return { ms, notes, read: said };
}

function toUtc(z, def, y, mo, d, h, mi) {
  if (z.off != null && !z.tz && !z.local) return Date.UTC(y, mo - 1, d, h, mi) - z.off * 60000;
  const tz = z.local ? def.tz : z.tz;
  return localToUtc(tz, y, mo, d, h, mi);
}
