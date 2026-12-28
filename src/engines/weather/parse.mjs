// Rule based reader for past weather questions. No language model.
// readDate finds the day asked; readPlace finds the place; splitHint pulls a US state or a country off a name.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
export const validDate = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return y >= 1000 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
const mon = (s) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;

// Returns { date: { kind: 'abs', iso, note? } | { kind: 'rel', days } | { kind: 'bad' } | null, rest }.
// rel days: 0 is today, 1 is yesterday, minus 1 is tomorrow. Settled later on the place's own calendar.
export function readDate(text) {
  let s = ' ' + String(text || '') + ' ';
  let date = null, m;
  const cut = () => { s = s.replace(m[0], ' '); };
  const abs = (y, mo, d, note) => (validDate(y, mo, d) ? { kind: 'abs', iso: ymd(y, mo, d), note } : { kind: 'bad' });
  if ((m = /\b(\d{4})-(\d{1,2})-(\d{1,2})(?:[tT ][\d:.]+(?:z|Z|[+-]\d{2}:?\d{2})?)?(?!\d)/.exec(s))) { date = abs(+m[1], +m[2], +m[3]); cut(); }
  else if ((m = /\b(\d{4})[/.](\d{1,2})[/.](\d{1,2})\b/.exec(s))) { date = abs(+m[1], +m[2], +m[3]); cut(); }
  else if ((m = new RegExp(`\\b${MON_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'i').exec(s))) { date = abs(+m[3], mon(m[1]), +m[2]); cut(); }
  else if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+(?:of\\s+)?${MON_RE}\\.?,?[\\s-]+(\\d{4})\\b`, 'i').exec(s))) { date = abs(+m[3], mon(m[2]), +m[1]); cut(); }
  else if ((m = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/.exec(s))) { date = abs(+m[3], +m[2], +m[1]); cut(); }
  else if ((m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(s))) {
    // Written with slashes: month first, the US way, unless the first number cannot be a month.
    let mo = +m[1], d = +m[2], note;
    if (mo > 12) [mo, d] = [d, mo];
    else if (d <= 12 && d !== mo) note = 'The date was written with slashes and read month first.';
    date = abs(+m[3], mo, d, note); cut();
  } else if ((m = /\b(\d{4})(\d{2})(\d{2})\b/.exec(s)) && +m[1] >= 1900 && +m[1] <= 2100) { date = abs(+m[1], +m[2], +m[3]); cut(); }
  else if ((m = /\b(?:the\s+)?day\s+before\s+yesterday\b/i.exec(s))) { date = { kind: 'rel', days: 2 }; cut(); }
  else if ((m = /\byesterday(?:'s)?\b/i.exec(s))) { date = { kind: 'rel', days: 1 }; cut(); }
  else if ((m = /\b(\d{1,3})\s+days?\s+ago\b/i.exec(s))) { date = { kind: 'rel', days: +m[1] }; cut(); }
  else if ((m = /\b(?:the\s+)?day\s+after\s+tomorrow\b/i.exec(s))) { date = { kind: 'rel', days: -2 }; cut(); }
  else if ((m = /\btomorrow(?:'s)?\b/i.exec(s))) { date = { kind: 'rel', days: -1 }; cut(); }
  else if ((m = /\b(today|tonight|this (?:morning|afternoon|evening))(?:'s)?\b/i.exec(s))) { date = { kind: 'rel', days: 0 }; cut(); }
  else if ((m = /\b(?:in\s+)?(\d{1,2})\s+days?(?:\s+from\s+(?:now|today))?\b/i.exec(s)) && /\bin\s+\d|from (now|today)/i.test(m[0])) { date = { kind: 'rel', days: -m[1] }; cut(); }
  return { date, rest: s.replace(/\s+/g, ' ').trim() };
}

// "51.5, -0.12", "51.5074 N, 0.1278 W", "lat 51.5 lon -0.12". Returns { lat, lon } or null.
export function readCoords(text) {
  const s = String(text || '');
  let m = /(?:lat(?:itude)?\s*[:=]?\s*)?([+-]?\d{1,2}(?:\.\d+)?)\s*°?\s*([NSns])?\s*[,;/ ]\s*(?:lon(?:g(?:itude)?)?\s*[:=]?\s*)?([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([EWew])?(?![\d.])/.exec(s);
  if (!m) return null;
  // Two bare whole numbers are not coordinates ("12, 2026"); ask for a decimal point or a compass letter.
  if (!/\./.test(m[1] + m[3]) && !m[2] && !m[4] && !/lat/i.test(m[0])) return null;
  let lat = +m[1], lon = +m[3];
  if (m[2] && /s/i.test(m[2])) lat = -Math.abs(lat);
  if (m[4] && /w/i.test(m[4])) lon = -Math.abs(lon);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return { bad: true };
  return { lat, lon, text: m[0] };
}

const STOP = /\s+(?:on|during|as of|according|from|using|based|per|by|when|was|were|is|did|does|had|has|be|recorded|reported|measured|last|this|that|yesterday|today|tomorrow|compared|versus|vs|and what|and how|with|between|weather|temperature|high|low|rain|rainfall|precipitation)\b|\?|;|!|\.(?:\s|$)|\s+\(|$/i;
const NOT_PLACE = /^(the )?(weather|temperature|high|low|max|min|rain|rainfall|precipitation|record|date|day|forecast|celsius|fahrenheit|degrees|open.?meteo|era5|reanalysis|archive|history|historical|it|there|that|this|general|terms|my area|the area|the city|a city)$/i;
const NOT_LEAD = /^(the (?:day|date|record|weather|high|low|maximum|minimum|temperature|past|last|next)|a |an |which|what|whom|order|terms|general|celsius|fahrenheit|degrees|total|millimetres|millimeters|mm\b)/i;

function clean(p) {
  return p.replace(/^(the\s+)?(city|town|village|area|region) of\s+/i, '')
    .replace(/\bD\.\s?C\.?/g, 'DC')
    .replace(/[\s,.;:!?'"]+$/, '').replace(/^[\s,'"]+/, '').trim();
}

// Words that end a place in a question that carries a forecast ("for Moscow said it would ..."). Small letters only,
// so "Port Said" stays a place. Used only when the caller says the question holds a forecast, so a plain question
// is read exactly as before.
const FORECAST_STOP = /\s+(?:said|says|called|calls|predicted|predicts|showed|shows|forecast|forecasts|expected|would|will|gave|gives|promised|had|was forecast|were forecast)\b/;

// Leading words that are never the place in "X would reach 30C".
const SUBJECT_NOT_PLACE = /^(?:the|a|an|it|i|we|they|he|she|someone|somebody|people|verify|check|confirm|was|did|is|does|forecast|forecasts|forecasters|forecaster|my|our|their|app|claim|claims|prediction|predictions|weather|apps?|that|this|so|and|but|if|true|right|accurate|correct|yesterday|today|last|on|in|at)$/i;

// Finds the place words in a question that has had its date taken out.
export function readPlace(rest, { forecast = false } = {}) {
  const s = String(rest || '').replace(/\bWashington,?\s+D\.\s?C\.?/g, 'Washington DC').replace(/\bSt\.\s+(?=[A-Z])/g, 'St ').replace(/\bMt\.?\s+(?=[A-Z])/g, 'Mount ').replace(/\bFt\.?\s+(?=[A-Z])/g, 'Fort ');
  const cands = [];
  for (const prep of ['in', 'for', 'at', 'near', 'around', 'over', 'of']) {
    const re = new RegExp(`\\b${prep}\\s+(.{2,100})`, 'gi');
    let x;
    while ((x = re.exec(s))) {
      let c = x[1];
      const stop = STOP.exec(c);
      c = stop ? c.slice(0, stop.index) : c;
      if (forecast) { const s2 = FORECAST_STOP.exec(c); if (s2) c = c.slice(0, s2.index); }
      c = clean(c);
      if (!c || NOT_PLACE.test(c) || /^\d/.test(c) || NOT_LEAD.test(c)) continue;
      cands.push(c);
    }
  }
  const pick = cands.find((c) => /^[A-Z\u00C0-\u024F]/.test(c)) || cands[0];
  if (pick) return pick;
  // A forecast with the place as its subject: "Madrid would reach 30C", "that London would hit 20 degrees".
  if (forecast) {
    const re = /(?:^|[\s,])([A-Z\u00C0-\u024F][\p{L}.'-]*(?:,?\s+[A-Z\u00C0-\u024F][\p{L}.'-]*){0,3})\s+(?:would|will|was|were|is|had|hit|reached|got|saw|topped|stayed)\b/gu;
    let x;
    while ((x = re.exec(s))) {
      const words = x[1].split(/,?\s+/);
      while (words.length && SUBJECT_NOT_PLACE.test(words[0])) words.shift();
      const c = clean(words.join(' '));
      if (c && !NOT_PLACE.test(c) && !NOT_LEAD.test(c)) return c;
    }
  }
  // The whole text may be just the place ("Lagos", "Paris, France").
  const t = clean(s);
  if (t && t.length <= 80 && t.split(/\s+/).length <= 6 && !/\b(what|how|which|weather|temperature|high|low|rain)\b/i.test(t)) return t;
  return null;
}

const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine',
  MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
const BY_NAME = Object.fromEntries(Object.entries(STATES).map(([a, n]) => [n.toLowerCase(), a]));
// A US state code from a name or a two letter code, or null.
export function stateCode(x) {
  const t = String(x || '').replace(/\./g, '').trim();
  if (/^[A-Za-z]{2}$/.test(t) && STATES[t.toUpperCase()]) return t.toUpperCase();
  return BY_NAME[t.toLowerCase()] || null;
}
const STATE_NAMES_DESC = Object.values(STATES).sort((a, b) => b.length - a.length);

// "Portland, Maine" -> { name: 'Portland', hints: [{ state: 'ME' }, { country: 'Maine' }] }.
// Each hint is tried in order. A name with no hint gives hints: [].
export function splitHint(p) {
  p = clean(String(p || ''));
  const parts = p.split(/\s*,\s*/).filter(Boolean);
  const name = parts[0] || '';
  const hints = [];
  if (parts.length > 1) {
    const tail = parts.slice(1);
    for (const t of tail) { const st = stateCode(t); if (st) hints.push({ state: st }); }
    for (const t of tail.slice().reverse()) hints.push({ country: t });
    return { name, hints };
  }
  // "Houston Texas" or "Austin TX" without a comma.
  for (const n of STATE_NAMES_DESC) {
    const m = new RegExp(`^(.+?)\\s+${n}$`, 'i').exec(p);
    if (m) return { name: m[1], hints: [{ state: stateCode(n) }], loose: true };
  }
  const m = /^(.+?)\s+([A-Z]{2})$/.exec(p);
  if (m && STATES[m[2]]) return { name: m[1], hints: [{ state: m[2] }], loose: true };
  return { name, hints };
}
