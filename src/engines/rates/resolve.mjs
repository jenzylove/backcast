// Reads a free text rate request by fixed rules, no language model: pulls out a date, normalises the words,
// finds the country or issuer named, and scores every row of the instrument table.
import { INSTRUMENTS } from './instruments.mjs';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => {
  const t = Date.UTC(+y, +m - 1, +d);
  const dt = new Date(t);
  return dt.getUTCFullYear() === +y && dt.getUTCMonth() === +m - 1 && dt.getUTCDate() === +d ? `${y}-${pad(m)}-${pad(d)}` : null;
};

// Returns { date: 'YYYY-MM-DD' | null, bad: true when a date was written but is not a real day, rest: text without it }.
export function takeDate(text) {
  const tries = [
    [/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/, (m) => ymd(m[1], m[2], m[3])],
    [/\b(\d{4})\/(\d{1,2})\/(\d{1,2})\b/, (m) => ymd(m[1], m[2], m[3])],
    [/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/, (m) => ymd(m[3], m[1], m[2])], // US order, month first
    [new RegExp(`\\b${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'i'), (m) => ymd(m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], m[2])],
    [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON}\\.?,?\\s+(\\d{4})\\b`, 'i'), (m) => ymd(m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], m[1])],
  ];
  for (const [rx, f] of tries) {
    const m = text.match(rx);
    if (m) { const d = f(m); return { date: d, bad: !d, rest: (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).trim() }; }
  }
  // A month and year alone ("May 2026", "2026-05") is read as the last day of that month.
  const mm = text.match(new RegExp(`\\b${MON}\\.?,?\\s+(\\d{4})\\b`, 'i')) || text.match(/\b(\d{4})-(\d{2})\b(?!-)/);
  if (mm) {
    const y = mm[2] && /^\d{4}$/.test(mm[2]) ? +mm[2] : +mm[1];
    const mo = mm[2] && /^\d{4}$/.test(mm[2]) ? MONTHS[mm[1].slice(0, 3).toLowerCase()] : +mm[2];
    if (mo >= 1 && mo <= 12 && y > 1900) {
      const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      return { date: ymd(y, mo, last), month: true, bad: false, rest: (text.slice(0, mm.index) + ' ' + text.slice(mm.index + mm[0].length)).trim() };
    }
  }
  return { date: null, bad: false, rest: text };
}

const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, ninety: 90 };

export function normalise(raw) {
  let t = ' ' + String(raw).toLowerCase() + ' ';
  t = t.replace(/€\s*str/g, ' estr ').replace(/\be\s*str\b/g, ' estr ');
  t = t.replace(/\bu\.\s*s\.(\s*a\.)?/g, ' us ').replace(/\bu\.k\./g, ' uk ');
  t = t.replace(/[’']s\b/g, '').replace(/[%(),.:;!?"“”’'`/\\_\-–—+]/g, ' ');
  t = t.replace(/\bone hundred (and )?eighty\b/g, '180');
  t = t.replace(/\b(one|two|three|four|five|six|seven|ten|twelve|fifteen|twenty|thirty|ninety)\b(?= ?(years?|yrs?|months?|mos?|days?|weeks?)\b)/g, (w) => NUM[w]);
  t = t.replace(/\b(\d+)\s*(years?|yrs?|y)\b/g, '$1 year').replace(/\b(\d+)\s*(months?|mos?|mths?|m)\b/g, '$1 month');
  t = t.replace(/\b(\d+)\s*(days?|d)\b/g, '$1 day').replace(/\b(\d+)\s*(weeks?|wks?|w)\b/g, '$1 week');
  t = t.replace(/\bfed funds\b/g, 'federal funds').replace(/\bfed fund\b/g, 'federal funds').replace(/\bff rate\b/g, 'federal funds rate');
  t = t.replace(/\bfederal funds rates\b/g, 'federal funds rate');
  t = t.replace(/\beuropean central bank\b/g, 'ecb').replace(/\bunited states\b|\bamerica\b|\bamerican\b|\busa\b/g, 'us');
  t = t.replace(/\bunited kingdom\b|\bgreat britain\b|\bbritain\b|\bbritish\b/g, 'uk').replace(/\btbill/g, 't bill').replace(/\btsy\b/g, 'treasury');
  t = t.replace(/\btri party\b/g, 'tri party').replace(/\bauto loan\b/g, 'auto loan');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

// Countries and issuers. "US" is read from the original text in capitals so that the word "us" does not count.
const GEO = {
  us: /\bus\b(?= (bank|prime|treasury|mortgage|policy|federal|fed|rate|interest|government|debt|10|2|30|5|3|1|7|20|6|consumer|credit|car|auto|personal))|\bfederal reserve\b|\bfed\b|\bfomc\b|\bfreddie mac\b|\bfreddie\b|\bwsj\b|\bwall street journal\b|\bnew york fed\b|\bny fed\b|\bnyfed\b|\bfred\b|\bh 15\b|\bh15\b|\bg 19\b|\bg19\b|\bfiscal data\b/,
  ea: /\becb\b|\beuro ?(area|zone)\b|\beurosystem\b|\beuropean\b|\beuro\b|\bestr\b/,
  uk: /\buk\b|\bsonia\b|\bengland\b|\bboe\b|\bsterling\b|\bgilts?\b|\bbritish\b|\bpound\b/,
  ca: /\bcanada\b|\bcanadian\b|\bboc\b|\bcorra\b/,
  se: /\bsweden\b|\bswedish\b|\briksbank\b|\bsveriges\b/,
  br: /\bbrazil\b|\bbrasil\b|\bbrazilian\b|\bbcb\b|\bselic\b|\bcopom\b/,
};
export const GEO_NAMES = { us: 'United States', ea: 'Euro area', uk: 'United Kingdom', ca: 'Canada', se: 'Sweden', br: 'Brazil' };
export const GEO_PLACE = { us: 'the United States', ea: 'the euro area', uk: 'the United Kingdom', ca: 'Canada', se: 'Sweden', br: 'Brazil' };
export const GEO_ADJ = { us: 'US', ea: 'euro area', uk: 'UK', ca: 'Canadian', se: 'Swedish', br: 'Brazilian' };
// Places and central banks we do not carry. Naming one of these, and none of ours, is refused plainly.
const OTHER = /\b(japan|japanese|boj|bank of japan|australia|australian|rba|new zealand|rbnz|india|indian|rbi|china|chinese|pboc|lpr|switzerland|swiss|snb|norway|norwegian|norges|denmark|danish|mexico|mexican|banxico|south africa|sarb|nigeria|nigerian|cbn|kenya|kenyan|ghana|turkey|turkish|russia|russian|korea|korean|indonesia|fiji|philippines|chile|colombia|peru|argentina|poland|polish|hungary|czech|israel|saudi|uae|egypt|pakistan|bangladesh|vietnam|thailand|malaysia|singapore|hong kong|hibor|tibor|euribor|libor|germany|german|bund|france|french|italy|italian|spain|spanish|bitcoin|crypto)\b/;

export function geosIn(raw, t) {
  const out = new Set();
  if (/\bU\.?S\.?A?\b/.test(raw)) out.add('us');
  for (const [g, rx] of Object.entries(GEO)) if (rx.test(t)) out.add(g);
  return out;
}

// Scores every row. Returns { best, ties, geos, other }.
export function match(raw) {
  const t = normalise(raw);
  const geos = geosIn(raw, t);
  const scored = [];
  for (const r of INSTRUMENTS) {
    if (geos.size && !geos.has(r.geo)) continue;
    if (r.needGeo && !geos.has(r.geo)) continue;
    let w = 0, ok = true;
    for (const rx of r.all) { const m = t.match(rx); if (!m) { ok = false; break; } w += m[0].length; }
    if (!ok) continue;
    if (r.none.some((rx) => rx.test(t))) continue;
    for (const rx of r.any) { const m = t.match(rx); if (m) w += m[0].length; }
    if (geos.has(r.geo)) w += 10;
    scored.push({ r, w });
  }
  scored.sort((a, b) => b.w - a.w);
  const best = scored[0] || null;
  const ties = best ? scored.filter((s) => s.w === best.w && s.r.id !== best.r.id).map((s) => s.r) : [];
  const other = OTHER.test(t) && ![...geos].length;
  return { t, best: best && best.r, ties, geos, other: other || (OTHER.test(t) && !best) };
}

// Words that name a kind of rate but not which one. Checked only when no row matched.
export const VAGUE = [
  { rx: /\b(treasury|treasuries|t bill|t note|t bond|ust|government bond)\b/, geos: ['us'], reason: 'need_term', say: 'Name the term of the US Treasury yield you want, such as 3 month, 2 year, 10 year or 30 year, or ask for the average interest rate on Treasury bills, notes or bonds.' },
  { rx: /\bsofr\b/, geos: ['us'], reason: 'need_term', say: 'We carry overnight SOFR and its 30, 90 and 180 day averages, so ask for one of those.' },
  { rx: /\bbank rate\b/, geos: [], reason: 'ambiguous', say: 'Bank Rate is set by both the Bank of England and the Bank of Canada, so name the one you want.' },
];

// True when the request is only general rate words, so it names no rate at all ("interest rate", "the policy rate").
const GENERIC = new Set('the a an what whats is was are current currently today latest now recent rate rates interest policy key benchmark base official central bank banks lending loan loans deposit overnight cash of for in on please tell me us give show quote published percent and level main headline its their this country national standard reference'.split(' '));
const GEO_WORDS = /\b(us|federal reserve|fed|ecb|euro area|eurozone|euro|uk|england|bank of england|boe|canada|canadian|bank of canada|boc|sweden|swedish|riksbank|brazil|brazilian|bcb)\b/g;
export function isGeneric(t) {
  const words = t.replace(GEO_WORDS, ' ').split(' ').filter(Boolean);
  return words.every((w) => GENERIC.has(w));
}

// What each place carries, named in refusals.
export const GEO_EXAMPLES = {
  us: 'SOFR, the bank prime loan rate or the federal funds target range',
  ea: 'the ECB deposit facility rate, the main refinancing operations rate or €STR',
  uk: 'Bank Rate or SONIA',
  ca: 'the target for the overnight rate, the prime rate or CORRA',
  se: 'the Riksbank policy rate',
  br: 'the Selic target rate',
};
