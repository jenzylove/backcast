// Reads a forecast out of a past weather question and checks it against the day's record.
// Pure functions: no network, no clock, no language model.
//   readClaim(question)   -> null when the question carries no forecast figure or forecast condition, else a claim
//   checkClaim(claim, rec) -> the check of every forecast item against the record { max, min, precip, code, condition }
//   checkSentence(check)   -> one plain sentence that leads the answer
// A figure only counts as a forecast when the text ties it to a forecast word ("forecast", "predicted", "called for",
// "expected", "the app showed" and the like). When unsure, readClaim returns null, so a plain question is answered
// exactly as before.

// ------------------------------------------------------------------ rules (every rule in one place)
// Margins used when the question gives none, and the lines that decide rain or no rain.
export const RULES = {
  temp_margin_c: 2,          // a temperature forecast holds when it is within 2 degrees Celsius of the record
  temp_margin_f: 3.6,        // the same margin when the forecast is given in Fahrenheit (2 x 1.8)
  precip_margin_pct: 25,     // a rain amount holds within 25 percent of the forecast amount
  precip_margin_floor_mm: 1, // or within 1 mm, whichever is larger
  wet_mm: 0.1,               // 0.1 mm or more counts as rain having fallen; less counts as a dry day
  chance_rain_pct: 50,       // a chance of rain of 50 percent or more is read as a forecast of rain, under 50 as no rain
  bare_f_above: 60,          // a temperature with no unit at all above 60 is read as Fahrenheit: no day on record is that hot in Celsius
  wind_margin_kmh: 10,       // a wind or gust speed holds within 10 km/h of the record (about 6 mph)
};
// A margin from the question wins over the defaults. Exactly on the margin counts as held. A held or missed verdict is
// worked out on the same rounded figures the sentence states (temperatures to 0.1 degree, amounts to 0.01).
// A degree margin given without Celsius or Fahrenheit is read in the unit of the forecast. A percent margin with no
// amount is read as a share of the forecast figure. A range ("28 to 31 degrees") holds when the record falls inside it;
// a limit ("above 30 degrees", "below freezing") holds when the record is on the stated side. The default margin is not
// added to a range or a limit, a margin from the question is.

// WMO daily weather codes (the most severe weather of the day) that make each forecast condition hold.
const RAIN_CODES = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99];
const SNOW_CODES = [71, 73, 75, 77, 85, 86];
export const CONDITIONS = {
  // word        codes that hold                 wet: holds when >= wet_mm fell OR the code is a rain code
  sunny:    { codes: [0, 1], phrase: 'sunny weather' },
  clear:    { codes: [0, 1], phrase: 'clear skies' },
  partly:   { codes: [1, 2], phrase: 'partly cloudy skies' },
  cloudy:   { codes: [2, 3], phrase: 'cloudy skies' },
  overcast: { codes: [2, 3], phrase: 'overcast skies' },
  fog:      { codes: [45, 48], phrase: 'fog' },
  thunder:  { codes: [95, 96, 99], phrase: 'thunderstorms' },
  snow:     { codes: SNOW_CODES, phrase: 'snow' },
  rain:     { codes: RAIN_CODES, wet: true, phrase: 'rain' },
  showers:  { codes: RAIN_CODES, wet: true, phrase: 'showers' },
  drizzle:  { codes: RAIN_CODES, wet: true, phrase: 'drizzle' },
  // dry: holds when less than wet_mm fell and the code is neither a rain code nor a snow code
  dry:      { dry: true, phrase: 'a dry day' },
};

// ------------------------------------------------------------------ small helpers
const round = (x, n) => { const p = 10 ** n; const v = Math.round(x * p + (x >= 0 ? 1e-9 : -1e-9)) / p; return Object.is(v, -0) ? 0 : v; };
const r1 = (x) => round(x, 1);
const r2 = (x) => round(x, 2);
const cToF = (c) => (c * 9) / 5 + 32;
const fToC = (f) => ((f - 32) * 5) / 9;
const EPS = 1e-9;
const MM_PER = { mm: 1, cm: 10, in: 25.4 };
// Wind speeds: km/h per unit. The record gives km/h.
export const KMH_PER = { 'km/h': 1, mph: 1.609344, 'm/s': 3.6, kn: 1.852 };
const WIND_WORD = { 'km/h': 'km/h', mph: 'mph', 'm/s': 'metres per second', kn: 'knots' };
function unitOfWind(u) {
  if (/^m(?:ph|iles)/.test(u)) return 'mph';
  if (/^m\/s|^met/.test(u)) return 'm/s';
  if (/^kn|^kt/.test(u)) return 'kn';
  return 'km/h';
}

// ------------------------------------------------------------------ reading the question
const N = '(?<![\\w.])(?<!\\d-)(-?\\d+(?:\\.\\d+)?)(?![\\d])';
// The second number of a range ("28-31"), which follows the dash directly.
const N2 = '(-?\\d+(?:\\.\\d+)?)(?![\\d])';
const TU = '(°\\s*[cf](?![a-z])|°|degrees?(?:\\s*(?:celsius|centigrade|fahrenheit|c(?![a-z])|f(?![a-z])))?|degs?\\.?(?:\\s*(?:c|f)(?![a-z]))?|celsius|centigrade|fahrenheit|c(?![a-z])|f(?![a-z]))';
const PU = '(mm|millimet(?:er|re)s?|cm|centimet(?:er|re)s?|inch(?:es)?|in\\.?(?=\\s*(?:of\\s+)?(?:rain|precip|snow|showers|water)|\\s*[,;.?!)]|\\s*$)|")';
const OPS = '(above|over|exceed(?:ing|s)?|at least|more than|higher than|warmer than|greater than|in excess of|below|under|at most|less than|lower than|colder than|cooler than|no more than|no higher than|not above|up to)';
const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

// Spans that hold numbers but never a forecast figure: dates, years, times, durations, coordinates, ordinals.
const NOISE = [
  /\b\d{4}-\d{1,2}-\d{1,2}(?:[t ][\d:.]+(?:z|[+-]\d{2}:?\d{2})?)?/g,
  /\b\d{4}[/.]\d{1,2}[/.]\d{1,2}\b/g,
  /\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/g,
  new RegExp(`\\b${MON}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`, 'g'),
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?(?:\\s+of)?[\\s-]+${MON}\\b\\.?(?:,?[\\s-]+\\d{4})?`, 'g'),
  /\b\d{8}\b/g,
  /\b(?:1[89]|20|21)\d{2}s?\b/g,
  /\b\d+(?:st|nd|rd|th)\b/g,
  /\b\d+(?:\.\d+)?\s*-?\s*(?:hours?|hrs?|h|minutes?|mins?|days?|weeks?|months?|years?|yrs?|km|kilomet(?:er|re)s?|miles?|metres?|meters?|m|feet|ft|kph|km\/h|mph|knots?|kt|hpa|mb|people|times)\b/g,
  /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)/g,
  /\b\d{1,2}:\d{2}\b/g,
  /(?:lat(?:itude)?\s*[:=]?\s*)-?\d{1,3}(?:\.\d+)?/g,
  /(?:lon(?:g(?:itude)?)?\s*[:=]?\s*)-?\d{1,3}(?:\.\d+)?/g,
  /-?\d{1,3}\.\d+\s*°?\s*[ns](?![a-z])\s*,?\s*-?\d{1,3}\.\d+\s*°?\s*[ew](?![a-z])/g,
  /-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+/g,
  /\d+(?:\.\d+)?\s*°\s*[nsew](?![a-z])/g,
  /(?<!\b(?:would|will|to|'d)\s+)\b(?:top|number|no\.|#)\s*\d+\b/g,
  /\b\d+\s+in\s+\d+\b/g,
];

// Words that tie a figure to a forecast. Weak words count only when a strong one is in the text.
// A claim about what a day would bring ("would reach 30 C", "was going to hit 85 F", "to top 40") is a forecast too.
const WILL_VERB = '(?:reach|hit|top|climb(?: to)?|get(?: up)? to|be|stay|remain|see|bring|drop(?: to)?|fall(?: to)?|dip(?: to)?|peak(?: at)?|soar(?: to)?|max out at|struggle to)';
const STRONG = new RegExp(`\\b(forecast(?:s|ed|er|ers|ing)?|predict(?:s|ed|ion|ions|ing)?|projected|projection|outlook|prognosis|call(?:ed|s|ing)? for|supposed to|said (?:it|there|we) would(?:\\s+${WILL_VERB})?|expected|anticipated|meant to|promised|(?:the|my|a|our|weather|phone) app|apps?|meteorologists?|weatherman|weather ?man|weather service|met office|claim(?:s|ed)?|supposedly|(?:would|will|was going to|were going to|is going to|was set to|were set to|was due to)\\s+${WILL_VERB}|to (?:reach|hit|top|climb to|peak at|get to|soar to|max out at))\\b`, 'g');
const WEAK = /\b(said|says|showed|shows|gave|gives|claimed|claims|went with|went for|stated|indicated|listed|put it at|another|the other|other one|second one)\b/g;
// Words that tie a figure to what happened, not to the forecast. "claimed it was 35" is still the claim.
const OBSERVED = /\b(actual(?:ly)?|recorded|observed|measured|real(?:ly)?|in reality|turned out|reach(?:ed|es)?|hit|got to|climbed|came in|topped out|what was|what were|how (?:much|many|high|low|hot|cold|warm|wet)|was it|were there|did it|is it|in fact|(?<!(?:claim(?:s|ed)?|said|says|stated|reported|posted|insisted)\s+(?:that\s+)?)it was(?! going| supposed| meant| expected| forecast| predicted| set))\b/g;
const TRAIL_FORECAST = /^[^.?!;]{0,40}?\b(?:as (?:the )?(?:forecast|predicted|expected|projected)|(?:was|were|had been|is|are) (?:forecast|predicted|expected|projected|called for))\b/;
// "highs near 25 in Rome on 1 May, was that forecast right?": the figure is the forecast the question asks about.
const TRAIL_REF = /^[^.?!;]{0,70}?\b(?:was|is) (?:that|this|the) (?:forecast|prediction|claim)\b/;
// "Madrid hit 40 C as claimed": a claim named right after the figure.
const TRAIL_CLAIM = /^[^.?!;]{0,40}?\bas (?:was )?(?:claimed|reported|stated|posted|said)\b/;
// "the 86 °F high forecast", "the 12 mm rain forecast": the figure names the forecast it belongs to.
const TRAIL_NOUN = /^\s*(?:(?:high|low|maximum|minimum|daytime|overnight)\s+)?(?:(?:of\s+)?(?:rain|rainfall|precipitation|snow)\s+)?(?:forecast|prediction|projection|outlook)\b/;
const TRAIL_OBSERVED = /^\s*(?:of\s+\w+\s+)?(?:actually\s+)?(?:fell|was recorded|were recorded|was observed|was measured|came down|in reality)\b/;

function normalize(q) {
  return String(q || '').slice(0, 800)
    .replace(/[\u2212\u2010\u2011\u2012\u2013\u2014]/g, '-').replace(/\u00a0/g, ' ').replace(/[º˚]/g, '°')
    .replace(/\u2103/g, '°C').replace(/\u2109/g, '°F').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/\bplus\s+or\s+minus\s*/gi, '±').replace(/\b(?:minus|negative)\s+(?=\d)/gi, '-');
}
const blank = (s, a, b) => s.slice(0, a) + ' '.repeat(b - a) + s.slice(b);

function sentenceBounds(t, pos) {
  let a = 0, b = t.length;
  const re = /[.?!;](?=\s|$)|\n/g;
  let m;
  while ((m = re.exec(t))) { if (m.index < pos) a = m.index + 1; else { b = m.index; break; } }
  return [a, b];
}
function lastMatch(rx, s) { let m, last = null; rx.lastIndex = 0; while ((m = rx.exec(s))) { last = m; if (m[0] === '') rx.lastIndex++; } return last; }

// A figure at [start, end) counts as a forecast when the nearest tie word before it, in its own sentence, is a forecast
// word, or when the words right after it say it was forecast. A figure followed by "fell" or "was recorded" never counts.
function tiedToForecast(t, start, end, hasStrong) {
  const [a, b] = sentenceBounds(t, start);
  const before = t.slice(a, start);
  const after = t.slice(end, b);
  if (TRAIL_OBSERVED.test(after)) return false;
  const cue = lastMatch(STRONG, before);
  const weak = hasStrong ? lastMatch(WEAK, before) : null;
  const obs = lastMatch(OBSERVED, before);
  const cueEnd = Math.max(cue ? cue.index + cue[0].length : -1, weak ? weak.index + weak[0].length : -1);
  const obsEnd = obs ? obs.index + obs[0].length : -1;
  // Equal ends mean the cue holds the observed word itself ("would reach").
  if (cueEnd >= 0 && cueEnd >= obsEnd) return true;
  if (TRAIL_CLAIM.test(after)) return true;
  // "... compared with the 12 mm that was forecast" counts; "how much rain was expected" does not.
  if (obsEnd >= 0 && before.length - obsEnd < 25) return false;
  return TRAIL_FORECAST.test(after) || TRAIL_NOUN.test(after) || TRAIL_REF.test(after);
}

function unitOfTemp(u, textUnit) {
  const s = String(u || '').replace(/[\s.]+/g, '');
  if (/fahrenheit|°f$|degreesf$|degreef$|degsf$|degf$|^f$/.test(s)) return 'F';
  if (/celsius|centigrade|°c$|degreesc$|degreec$|degsc$|degc$|^c$/.test(s)) return 'C';
  return textUnit;
}
function unitOfAmount(u) {
  if (/^mm|^millimet/.test(u)) return 'mm';
  if (/^cm|^centimet/.test(u)) return 'cm';
  return 'in';
}
function opOf(w) {
  if (!w) return 'point';
  if (/at least/.test(w)) return 'at_least';
  if (/at most|no more than|no higher than|not above|up to/.test(w)) return 'at_most';
  if (/below|under|less than|lower than|colder than|cooler than/.test(w)) return 'below';
  return 'above';
}

const HIGH_W = /\b(high|highs|max(?:imum)?|peak|daytime|day ?time|warmest|hottest|top temperature)\b/g;
const LOW_W = /\b(low|lows|min(?:imum)?|overnight|night(?:time)?|coldest|coolest)\b/g;
function elementOf(t, start, end) {
  const [a, b] = sentenceBounds(t, start);
  const before = t.slice(Math.max(a, start - 60), start);
  const h = lastMatch(HIGH_W, before), l = lastMatch(LOW_W, before);
  if (h || l) return { element: !l || (h && h.index > l.index) ? 'high' : 'low', assumed: false };
  const after = t.slice(end, Math.min(b, end + 30));
  const h2 = /\b(high|max(?:imum)?|peak)\b/.exec(after), l2 = /\b(low|min(?:imum)?|overnight)\b/.exec(after);
  if (h2 || l2) return { element: !l2 || (h2 && h2.index < l2.index) ? 'high' : 'low', assumed: false };
  // One kind of element named anywhere in the sentence ("... 20°C and 23°C for the high").
  const whole = t.slice(a, b);
  const hs = lastMatch(HIGH_W, whole), ls = lastMatch(LOW_W, whole);
  if (hs && !ls) return { element: 'high', assumed: false };
  if (ls && !hs) return { element: 'low', assumed: false };
  // "would reach 30" names the day's peak; "would drop to minus 5" names its low.
  const near = t.slice(Math.max(a, start - 30), start);
  if (/\b(?:reach|hit|top|climb(?:ed)?|peak|soar|max out|get(?: up)? to)\b[^.?!;]{0,12}$/.test(near)) return { element: 'high', assumed: false };
  if (/\b(?:drop|fall|dip|sink|plunge)\b[^.?!;]{0,12}$/.test(near)) return { element: 'low', assumed: false };
  return { element: 'high', assumed: true };
}

function nounOf(after) {
  const m = /^\s*(?:of\s+)?(rain(?:fall)?|precipitation|precip|showers|drizzle|snow(?:fall)?|water)/.exec(after);
  if (!m) return 'rain';
  if (/^precip/.test(m[1])) return 'precipitation';
  if (/^snow/.test(m[1])) return 'snow';
  return 'rain';
}

function condKey(w) {
  if (/^partly/.test(w)) return 'partly';
  if (/^(?:mostly cloudy|cloudy|clouds?)$/.test(w)) return 'cloudy';
  if (/^overcast/.test(w)) return 'overcast';
  if (/^(?:sunny|sunshine|sun)$/.test(w)) return 'sunny';
  if (/^clear/.test(w)) return 'clear';
  if (/^(?:fog|foggy|mist|misty)$/.test(w)) return 'fog';
  if (/^(?:thunder|thunderstorms?|thundershowers?|storms?|stormy)$/.test(w)) return 'thunder';
  if (/^snow/.test(w)) return 'snow';
  if (/^showers?$/.test(w)) return 'showers';
  if (/^drizzle/.test(w)) return 'drizzle';
  return 'rain';
}

// Labels for two or more forecasts of the same thing: a named source ("the Met Office said ...") or "first", "second".
const NOT_LABEL = /^(?:the|one|another|it|a|an|my|this|that|their|our|your|then|and|but|if|forecast|forecasts|what|which|was|did|i|we|they|he|she|weather|so|while|also)$/i;
function labelOf(orig, start) {
  const [a] = sentenceBounds(orig, start);
  let clauseStart = a;
  const cut = /,|\band\b|\bbut\b|\bwhile\b|\bwhereas\b|\bthough\b/g;
  let m;
  const seg = orig.slice(a, start);
  while ((m = cut.exec(seg))) clauseStart = a + m.index + m[0].length;
  const clause = orig.slice(clauseStart, start);
  let x = /(?:^|\s)(?:the\s+|The\s+)?([A-Z][A-Za-z0-9.&']*(?:[ -][A-Z0-9][A-Za-z0-9.&']*){0,3})(?:'s)?(?:\s+(?:forecast|app|model|website|site|outlook))?\s+(?:had\s+)?(?:said|says|predicted|forecast|called for|showed|shows|gave|had|went with|expected|put it at|projected|was at|was)\b/.exec(clause);
  if (x && !x[1].split(/[ -]/).every((w) => NOT_LABEL.test(w))) {
    const words = x[1].split(/\s+/);
    while (words.length && NOT_LABEL.test(words[0]) && !/^forecast$/i.test(words[0])) words.shift();
    if (words.length) return words.join(' ').replace(/-/g, ' ');
  }
  x = /\b(?:the|a|an|my|one)\s+([a-z]+)\s+forecast\b/.exec(clause.toLowerCase());
  if (x && !/^(?:first|second|third|other|weather|daily|one|same|official|actual|old|new)$/.test(x[1])) return `${x[1]} forecast`;
  const after = orig.slice(start, Math.min(orig.length, start + 80));
  x = /^[^.?!;,]*?\baccording to\s+(?:the\s+)?([A-Z][A-Za-z0-9.&']*(?:[ -][A-Z][A-Za-z0-9.&']*){0,3})/.exec(after);
  if (x) return x[1].replace(/-/g, ' ');
  return null;
}

export function readClaim(question) {
  const orig = normalize(question);
  let t = orig.toLowerCase();
  if (!t.trim()) return null;
  const found = []; // { kind, start, end, ... }
  const take = (rx, fn) => {
    rx.lastIndex = 0;
    let m;
    const hits = [];
    while ((m = rx.exec(t))) hits.push(m);
    for (const h of hits) { const r = fn(h); if (r) { found.push({ ...r, start: h.index, end: h.index + h[0].length }); t = blank(t, h.index, h.index + h[0].length); } }
  };
  // 0. Wind speeds, read before the noise pass, which blanks speeds. Only in a sentence that talks about wind.
  const WU = '(km\\/h|kmh|kph|km per hour|kilomet(?:er|re)s per hour|mph|miles per hour|m\\/s|met(?:er|re)s per second|knots?|kts?)(?![a-z])';
  const windEl = (m) => {
    const [a] = sentenceBounds(t, m.index);
    const sent = t.slice(a, Math.min(t.length, m.index + m[0].length + 40));
    if (!/\b(wind|winds|windy|gust|gusts|gusting|gale|breeze|breezes|blow|blowing)\b/.test(sent)) return null;
    return /\bgust/.test(t.slice(Math.max(a, m.index - 50), Math.min(t.length, m.index + m[0].length + 12))) ? 'gust' : 'wind';
  };
  take(new RegExp(`${N}\\s*(?:-|to)\\s*${N2}\\s*${WU}`, 'g'), (m) => { const el = windEl(m); return el && { kind: 'wind', el, value: +m[1], hi: +m[2], unit: unitOfWind(m[3]), op: 'range' }; });
  take(new RegExp(`(?:${OPS}\\s+)?${N}\\s*${WU}`, 'g'), (m) => { const el = windEl(m); return el && { kind: 'wind', el, value: +m[2], hi: null, unit: unitOfWind(m[3]), op: opOf(m[1]) }; });
  for (const rx of NOISE) t = t.replace(rx, (s) => ' '.repeat(s.length));
  STRONG.lastIndex = 0;
  const hasStrong = STRONG.test(t);
  const hasChance = /(?:chance|probability|likelihood|odds|\bpop\b)/.test(t) && /\d\s*(?:%|percent|per cent)/.test(t);
  if (!hasStrong && !hasChance) return null;
  const textUnit = /fahrenheit|°\s*f(?![a-z])|\d\s*f(?![a-z])|degrees f(?![a-z])/.test(t) && !/celsius|centigrade|°\s*c(?![a-z])|\d\s*c(?![a-z])|degrees c(?![a-z])/.test(t) ? 'F' : 'C';

  // 1. Margins.
  const margins = [];
  const MU = '(%|percent|per cent|°\\s*[cf](?![a-z])|°|degrees?(?:\\s*(?:celsius|centigrade|fahrenheit|c(?![a-z])|f(?![a-z])))?|celsius|fahrenheit|c(?![a-z])|f(?![a-z])|mm|millimet(?:er|re)s?|cm|centimet(?:er|re)s?|inch(?:es)?|in(?![a-z]))?';
  const TAIL = `(?:\\s*(?:or|and)\\s*${N}\\s*${MU})?(?:\\s*,?\\s*whichever\\s+is\\s+(larger|greater|bigger|more|higher|smaller|less|lower))?`;
  const marginRx = [
    new RegExp(`(?:to\\s+)?within\\s+(?:a\\s+margin\\s+of\\s+|±\\s*|\\+\\/-\\s*|plus or minus\\s+)?${N}\\s*${MU}${TAIL}`, 'g'),
    new RegExp(`(?:±|\\+\\/-|plus or minus)\\s*${N}\\s*${MU}${TAIL}`, 'g'),
    new RegExp(`(?:margin|tolerance|leeway|allowance|error|room)\\s+(?:of\\s+)?(?:up\\s+to\\s+|at\\s+most\\s+|no\\s+more\\s+than\\s+)?${N}\\s*${MU}${TAIL}`, 'g'),
    new RegExp(`off\\s+by\\s+(?:no\\s+more\\s+than|less\\s+than|at\\s+most|up\\s+to|under)\\s+${N}\\s*${MU}${TAIL}`, 'g'),
  ];
  for (const rx of marginRx) {
    rx.lastIndex = 0;
    let m;
    const hits = [];
    while ((m = rx.exec(t))) hits.push(m);
    for (const h of hits) {
      const parts = [[h[1], h[2]], [h[3], h[4]]].filter((p) => p[0] != null);
      if (!h[2] && !h[3]) {
        const after = t.slice(h.index + h[0].length);
        if (!/^\s*(?:$|[,.;?!)]|of\b|either\b|on\b|and\b|or\b|for\b|as\b|to\b|from\b|in\b|each\b|either way)/.test(after)) continue;
      }
      const mode = h[5] && /smaller|less|lower/.test(h[5]) ? 'smaller' : 'larger';
      for (const [v, u] of parts) margins.push({ v: Math.abs(+v), u: u || '', mode });
      t = blank(t, h.index, h.index + h[0].length);
    }
  }

  // 2. Chance of rain.
  const RAINW = '(rain|showers?|precipitation|drizzle|thunderstorms?|storms?|wet weather)';
  const PCT = '(?:%|percent|per cent)';
  take(new RegExp(`${N}\\s*${PCT}\\s*(?:chance|probability|likelihood|risk|odds|pop)\\s+(?:of|for)\\s+(?:some\\s+|any\\s+)?${RAINW}`, 'g'), (m) => ({ kind: 'chance', value: +m[1] }));
  take(new RegExp(`(?:chance|probability|likelihood|risk|odds)\\s+(?:of|for)\\s+(?:some\\s+|any\\s+)?${RAINW}\\s+(?:[a-z]+\\s+){0,3}?${N}\\s*${PCT}`, 'g'), (m) => ({ kind: 'chance', value: +m[2] }));
  take(new RegExp(`(?:rain|precipitation|shower)\\s+(?:chance|probability)\\s*(?:of|was|at|:|is|=)?\\s*${N}\\s*${PCT}`, 'g'), (m) => ({ kind: 'chance', value: +m[1] }));
  take(new RegExp(`\\bpop\\s*(?:of|was|at|:|=)?\\s*${N}\\s*${PCT}`, 'g'), (m) => ({ kind: 'chance', value: +m[1] }));
  take(new RegExp(`${N}\\s*${PCT}\\s*(?:rain|precipitation|showers)\\b`, 'g'), (m) => ({ kind: 'chance', value: +m[1] }));

  // 3. A dry day.
  take(/\b(no rain|no precipitation|no showers|zero rain|without rain|rain[\s-]?free|rainless|(?:stay|staying|remain|remaining|be|a|mostly)\s+dry|dry (?:day|weather|conditions|skies)|completely dry|totally dry)\b/g, () => ({ kind: 'cond', key: 'dry', word: 'dry' }));

  // 4. Amounts of rain (or snow).
  const amount = (v, u, after, op, hi) => {
    const unit = unitOfAmount(u);
    const noun = nounOf(after);
    return { kind: 'amount', value: +v, hi: hi == null ? null : +hi, unit, op, noun };
  };
  take(new RegExp(`between\\s+${N}\\s*(?:${PU}\\s*)?and\\s+${N2}\\s*${PU}`, 'g'), (m) => amount(m[1], m[4], t.slice(m.index + m[0].length), 'range', m[3]));
  take(new RegExp(`${N}\\s*(?:${PU}\\s*)?(?:-|to)\\s*${N2}\\s*${PU}`, 'g'), (m) => amount(m[1], m[4], t.slice(m.index + m[0].length), 'range', m[3]));
  take(new RegExp(`(?:${OPS}\\s+)?${N}\\s*${PU}`, 'g'), (m) => amount(m[2], m[3], t.slice(m.index + m[0].length), opOf(m[1])));
  take(/(?:(above|over|more than|at least|less than|under|below|up to)\s+)?(half an|a quarter of an|a quarter inch|an|one)\s+inch(?:es)?\b/g, (m) => {
    const v = /half/.test(m[2]) ? 0.5 : /quarter/.test(m[2]) ? 0.25 : 1;
    return { kind: 'amount', value: v, hi: null, unit: 'in', op: opOf(m[1]), noun: nounOf(t.slice(m.index + m[0].length)) };
  });

  // 5. Temperatures.
  const temp = (v, u, op, hi) => ({ kind: 'temp', value: +v, hi: hi == null ? null : +hi, unit: unitOfTemp(u, textUnit), op });
  take(new RegExp(`${N}\\s*(?:°\\s*[cf]?)?\\s*\\/\\s*${N2}\\s*${TU}`, 'g'), (m) => ({ kind: 'pair', a: +m[1], b: +m[2], unit: unitOfTemp(m[3], textUnit) }));
  take(new RegExp(`between\\s+${N}\\s*(?:${TU}\\s*)?and\\s+${N2}\\s*${TU}`, 'g'), (m) => temp(m[1], m[4] || m[2], 'range', m[3]));
  take(new RegExp(`${N}\\s*(?:${TU}\\s*)?(?:-|to|through)\\s*${N2}\\s*${TU}`, 'g'), (m) => temp(m[1], m[4] || m[2], 'range', m[3]));
  take(new RegExp(`(?:${OPS}\\s+)?${N}\\s*${TU}`, 'g'), (m) => temp(m[2], m[3], opOf(m[1])));
  take(/\b(above|over|below|under)\s+(freezing|zero)\b/g, (m) => ({ kind: 'temp', value: 0, hi: null, unit: 'C', op: opOf(m[1]) }));
  take(new RegExp(`\\b(?:high|highs|max(?:imum)?|low|lows|min(?:imum)?|peak|temperature|temp)(?:(?:\\s+temperature)?(?:\\s+(?:of|at|near|around|about|was|is|would be|will be|to be|reaching|hitting|set at|as|:|be))*|[^.?!;\\d]{0,60}?\\s(?:of|at|was|is|would be|will be|to be|be|near|around|about|as|:))\\s*(?:${OPS}\\s+)?${N}(?!\\s*(?:mm|%|percent|cm|in(?:\\b|\\.)(?=\\s*(?:of\\s+)?(?:rain|precip|snow|showers|water)|\\s*[,;.?!)"]|\\s*$)|inch|km|kph|mph|knots?|m\\/s|\\d|\\.\\d)|[a-z])`, 'g'),
    (m) => ({ kind: 'temp', value: +m[2], hi: null, unit: textUnit === 'C' && Math.abs(+m[2]) > RULES.bare_f_above ? 'F' : textUnit, op: opOf(m[1]), shift: m[0].length - m[2].length, bare: true }));
  // "would drop to minus 20", "will hit 95": a bare figure right after a forecast verb is a temperature.
  take(new RegExp(`\\b(?:would|will|to|'d)\\s+(?:reach|hit|top|climb to|peak at|soar to|get(?: up)? to|max out at|drop to|fall to|dip to|sink to|plunge to)\\s+(?:about\\s+|around\\s+|near\\s+|roughly\\s+)?${N}(?!\\s*(?:mm|%|percent|cm|in(?:\\b|\\.)(?=\\s*(?:of\\s+)?(?:rain|precip|snow|showers|water)|\\s*[,;.?!)"]|\\s*$)|inch|km|kph|mph|knots?|m\\/s|\\d|\\.\\d)|[a-z])`, 'g'),
    (m) => ({ kind: 'temp', value: +m[1], hi: null, unit: textUnit === 'C' && Math.abs(+m[1]) > RULES.bare_f_above ? 'F' : textUnit, op: 'point', shift: m[0].length - m[1].length, bare: true }));

  // 6. Condition words.
  take(/\b(partly cloudy|partly sunny|mostly cloudy|sunny|sunshine|clear skies|clear sky|clear|cloudy|clouds|overcast|rainy|rain|showers?|drizzle|snow(?:y|fall|ing)?|thunderstorms?|thundershowers?|thunder|storms?|stormy|fog(?:gy)?|mist(?:y)?)\b/g,
    (m) => {
      const after = t.slice(m.index + m[0].length);
      if (/^\s*(?:fell|was recorded|were recorded|came down)\b/.test(after)) return null;
      if (/\b(?:no|not|any)\s+$/.test(t.slice(Math.max(0, m.index - 6), m.index))) return null;
      return { kind: 'cond', key: condKey(m[1]), word: m[1] };
    });

  // Keep only figures tied to a forecast. A chance of rain is a forecast by its nature.
  const kept = found.filter((f) => {
    if (f.kind === 'chance') return true;
    const s = f.start + (f.shift || 0);
    return tiedToForecast(t, s, f.end, hasStrong);
  });
  if (!kept.length) return null;
  kept.sort((a, b) => a.start - b.start);

  const items = [];
  const seenCond = new Set();
  for (const f of kept) {
    if (f.kind === 'pair') {
      const hi = Math.max(f.a, f.b), lo = Math.min(f.a, f.b);
      items.push(mkTemp('high', hi, f.unit, 'point', null, f.start));
      items.push(mkTemp('low', lo, f.unit, 'point', null, f.start));
    } else if (f.kind === 'temp') {
      const el = elementOf(orig.toLowerCase(), f.start + (f.shift || 0), f.end);
      const it = mkTemp(el.element, f.value, f.unit, f.op, f.hi, f.start);
      if (el.assumed) it.element_assumed = true;
      if (f.bare) it.unit_assumed = true;
      items.push(it);
    } else if (f.kind === 'amount') {
      if (f.noun === 'snow') {
        if (!seenCond.has('snow')) { seenCond.add('snow'); items.push({ element: 'condition', word: 'snow', key: 'snow', amount: { value: f.value, unit: f.unit }, pos: f.start }); }
      } else {
        const lo = Math.min(f.value, f.hi ?? f.value), hi = f.hi == null ? null : Math.max(f.value, f.hi);
        const it = { element: 'precip', value: lo, unit: f.unit, mm: r2(lo * MM_PER[f.unit]), op: f.op, noun: f.noun, pos: f.start };
        if (f.op === 'range') { it.hi = hi; it.hi_mm = r2(hi * MM_PER[f.unit]); }
        items.push(it);
      }
    } else if (f.kind === 'wind') {
      const lo = f.op === 'range' ? Math.min(f.value, f.hi) : f.value, hi = f.op === 'range' ? Math.max(f.value, f.hi) : null;
      const it = { element: f.el, value: lo, unit: f.unit, kmh: r1(lo * KMH_PER[f.unit]), op: f.op, pos: f.start };
      if (hi != null) { it.hi = hi; it.hi_kmh = r1(hi * KMH_PER[f.unit]); }
      items.push(it);
    } else if (f.kind === 'chance') {
      if (f.value >= 0 && f.value <= 100) items.push({ element: 'rain_chance', value: f.value, unit: 'percent', pos: f.start });
    } else if (f.kind === 'cond') {
      if (seenCond.has(f.key)) continue;
      // A rain word next to a rain amount or a chance of rain adds nothing.
      if (CONDITIONS[f.key].wet && items.some((i) => i.element === 'precip' || i.element === 'rain_chance')) continue;
      seenCond.add(f.key);
      items.push({ element: 'condition', word: f.word, key: f.key, pos: f.start });
    }
  }
  // A rain word that came before its amount in the text.
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.element === 'condition' && CONDITIONS[it.key].wet && items.some((x) => x.element === 'precip' || x.element === 'rain_chance')) items.splice(i, 1);
  }
  if (!items.length) return null;

  // Two or more plain forecasts of the same element are a comparison.
  const groups = {};
  for (const it of items) if ((it.element === 'high' || it.element === 'low' || it.element === 'precip') && it.op === 'point') (groups[it.element] ||= []).push(it);
  let compare = false;
  for (const g of Object.values(groups)) {
    if (g.length < 2) continue;
    compare = true;
    const labels = g.map((it) => labelOf(orig, it.pos));
    const named = labels.every(Boolean) && new Set(labels.map((l) => l.toLowerCase())).size === labels.length;
    const ord = ['first', 'second', 'third', 'fourth', 'fifth'];
    g.forEach((it, k) => { it.label = named ? labels[k] : ord[k] || `number ${k + 1}`; });
  }

  // Margins: degrees, a percent, an amount. A bare number takes the kind of figure the claim holds.
  let margin = null;
  if (margins.length) {
    margin = { deg: null, unit: null, pct: null, floor_mm: null, mode: 'larger', source: 'question' };
    const hasTemp = items.some((i) => i.element === 'high' || i.element === 'low');
    for (const g of margins) {
      margin.mode = g.mode;
      if (/%|percent|per cent/.test(g.u)) margin.pct = g.v;
      else if (/^(?:mm|millimet|cm|centimet|inch|in)/.test(g.u)) margin.floor_mm = r2(g.v * MM_PER[unitOfAmount(g.u)]);
      else if (g.u) { margin.deg = g.v; const u = unitOfTemp(g.u, null); margin.unit = u; }
      else if (hasTemp) margin.deg = g.v;
      else margin.floor_mm = g.v;
    }
  }
  for (const it of items) delete it.pos;
  return { items, margin, compare };
}

function mkTemp(element, value, unit, op, hi, pos) {
  const lo = op === 'range' ? Math.min(value, hi) : value;
  const it = { element, value: lo, unit, c: unit === 'F' ? r1(fToC(lo)) : lo, op, pos };
  if (op === 'range') { const h = Math.max(value, hi); it.hi = h; it.hi_c = unit === 'F' ? r1(fToC(h)) : h; }
  return it;
}

// ------------------------------------------------------------------ checking against the record
function tempMargin(it, margin) {
  if (margin && margin.deg != null) {
    let m = margin.deg;
    if (margin.unit && margin.unit !== it.unit) m = margin.unit === 'C' ? m * 1.8 : m / 1.8;
    return { m: r2(m), source: 'question' };
  }
  if (margin && margin.pct != null && margin.floor_mm == null) return { m: r2((Math.abs(it.value) * margin.pct) / 100), source: 'question' };
  return { m: it.unit === 'F' ? RULES.temp_margin_f : RULES.temp_margin_c, source: 'default' };
}
function precipMarginMm(fmm, margin) {
  if (margin && (margin.pct != null || margin.floor_mm != null)) {
    const a = margin.pct != null ? (fmm * margin.pct) / 100 : null, b = margin.floor_mm;
    const m = a == null ? b : b == null ? a : margin.mode === 'smaller' ? Math.min(a, b) : Math.max(a, b);
    return { mm: m, source: 'question' };
  }
  return { mm: Math.max((fmm * RULES.precip_margin_pct) / 100, RULES.precip_margin_floor_mm), source: 'default' };
}
const toUnit = (mm, unit) => (unit === 'mm' ? r1(mm) : r2(mm / MM_PER[unit]));
const isWet = (rec) => (rec.precip != null ? rec.precip >= RULES.wet_mm : rec.code != null ? RAIN_CODES.includes(rec.code) : null);

// For a range or a limit: whether the record satisfies it, and the signed distance from the nearest bound to the record
// (forecast minus record; 0 when the record satisfies it, and also when it sits exactly on a strict limit it had to pass).
function bound(op, lo, hi, obs, m) {
  let held;
  if (op === 'range') { held = obs >= lo - m - EPS && obs <= hi + m + EPS; return { held, error: held ? 0 : r2((obs < lo ? lo : hi) - obs) }; }
  if (op === 'above') held = obs > lo - m + EPS;
  else if (op === 'at_least') held = obs >= lo - m - EPS;
  else if (op === 'below') held = obs < lo + m - EPS;
  else held = obs <= lo + m + EPS;
  return { held, error: held ? 0 : r2(lo - obs) };
}

export function checkClaim(claim, rec) {
  rec = rec || {};
  const margin = claim && claim.margin;
  const out = [];
  for (const it of (claim && claim.items) || []) {
    if (it.element === 'high' || it.element === 'low') {
      const oc = it.element === 'high' ? rec.max : rec.min;
      const { m, source } = tempMargin(it, margin);
      const r = { element: it.element, forecast: it.value, unit: it.unit, forecast_c: it.c, op: it.op };
      if (it.op === 'range') { r.forecast_high_end = it.hi; }
      if (it.label) r.label = it.label;
      if (it.element_assumed) r.element_assumed = true;
      if (it.unit_assumed) r.unit_assumed = true;
      if (oc == null) { out.push({ ...r, observed: null, observed_c: null, error: null, error_c: null, margin: m, margin_unit: it.unit, margin_source: source, held: null }); continue; }
      const obs = it.unit === 'F' ? r1(cToF(oc)) : oc;
      if (it.op === 'point') {
        const error = r2(it.value - obs);
        const error_c = r2(it.c - oc);
        out.push({ ...r, observed: obs, observed_c: oc, error, error_c, margin: m, margin_unit: it.unit, margin_source: source, held: Math.abs(error) <= m + EPS });
      } else {
        const bm = source === 'question' ? m : 0;
        const { error, held } = bound(it.op, it.value, it.hi, obs, bm);
        out.push({ ...r, observed: obs, observed_c: oc, error, error_c: it.unit === 'F' ? r2(error / 1.8) : error, margin: bm, margin_unit: it.unit, margin_source: source === 'question' ? 'question' : 'default', held });
      }
    } else if (it.element === 'precip') {
      const r = { element: 'precip', forecast: it.value, unit: it.unit, forecast_mm: it.mm, op: it.op, noun: it.noun };
      if (it.op === 'range') r.forecast_high_end = it.hi;
      if (it.label) r.label = it.label;
      const pm = precipMarginMm(it.mm, margin);
      const mUnit = r2(pm.mm / MM_PER[it.unit]);
      if (rec.precip == null) { out.push({ ...r, observed: null, observed_mm: null, error: null, error_mm: null, margin: mUnit, margin_unit: it.unit, margin_source: pm.source, held: null }); continue; }
      const obs = toUnit(rec.precip, it.unit);
      if (it.op === 'point') {
        const error = r2(it.value - obs);
        out.push({ ...r, observed: obs, observed_mm: rec.precip, error, error_mm: r2(it.mm - rec.precip), margin: mUnit, margin_unit: it.unit, margin_source: pm.source, held: Math.abs(error) <= mUnit + EPS });
      } else {
        const bm = pm.source === 'question' ? mUnit : 0;
        const { error, held } = bound(it.op, it.value, it.hi, obs, bm);
        out.push({ ...r, observed: obs, observed_mm: rec.precip, error, error_mm: r2(error * MM_PER[it.unit]), margin: bm, margin_unit: it.unit, margin_source: pm.source, held });
      }
    } else if (it.element === 'wind' || it.element === 'gust') {
      const okh = it.element === 'wind' ? rec.wind : rec.gust;
      const r = { element: it.element, forecast: it.value, unit: it.unit, forecast_kmh: it.kmh, op: it.op };
      if (it.op === 'range') r.forecast_high_end = it.hi;
      const per = KMH_PER[it.unit];
      const qm = margin && margin.pct != null ? r2((Math.abs(it.value) * margin.pct) / 100) : null;
      const m = qm != null ? qm : r1(RULES.wind_margin_kmh / per);
      const source = qm != null ? 'question' : 'default';
      if (okh == null) { out.push({ ...r, observed: null, observed_kmh: null, error: null, margin: m, margin_unit: it.unit, margin_source: source, held: null }); continue; }
      const obs = it.unit === 'km/h' ? okh : r1(okh / per);
      if (it.op === 'point') {
        const error = r2(it.value - obs);
        out.push({ ...r, observed: obs, observed_kmh: okh, error, margin: m, margin_unit: it.unit, margin_source: source, held: Math.abs(error) <= m + EPS });
      } else {
        const bm = source === 'question' ? m : 0;
        const { error, held } = bound(it.op, it.value, it.hi, obs, bm);
        out.push({ ...r, observed: obs, observed_kmh: okh, error, margin: bm, margin_unit: it.unit, margin_source: source, held });
      }
    } else if (it.element === 'rain_chance') {
      const wet = isWet(rec);
      const r = { element: 'rain_chance', forecast: it.value, unit: 'percent', observed: rec.precip ?? null, observed_unit: 'mm', rained: wet, error: null, margin: null, margin_source: 'default' };
      r.held = wet == null ? null : (it.value >= RULES.chance_rain_pct) === wet;
      out.push(r);
    } else if (it.element === 'condition') {
      const rule = CONDITIONS[it.key];
      const r = { element: 'condition', forecast: it.key, word: it.word, observed: rec.condition ?? null, observed_code: rec.code ?? null, observed_mm: rec.precip ?? null, error: null, margin: null, margin_source: 'default' };
      if (it.amount) { r.forecast_amount = it.amount.value; r.forecast_amount_unit = it.amount.unit; r.amount_checked = false; }
      let held = null;
      if (rule.dry) {
        if (rec.precip != null || rec.code != null) held = (rec.precip == null || rec.precip < RULES.wet_mm) && !(rec.code != null && (RAIN_CODES.includes(rec.code) || SNOW_CODES.includes(rec.code)));
      } else if (rule.wet) {
        const w = rec.precip != null && rec.precip >= RULES.wet_mm, c = rec.code != null && RAIN_CODES.includes(rec.code);
        held = rec.precip == null && rec.code == null ? null : w || c;
      } else if (rec.code != null) held = rule.codes.includes(rec.code);
      if (it.amount && it.key === 'snow') r.snow_fell = held;
      r.held = it.amount ? null : held;
      out.push(r);
    }
  }
  // Which of two or more forecasts of the same element was closer.
  let closer = null;
  if (claim && claim.compare) {
    for (const el of ['high', 'low', 'precip']) {
      const g = out.filter((r) => r.element === el && r.op === 'point' && r.label && r.error != null);
      if (g.length < 2) continue;
      const dist = g.map((r) => (el === 'precip' ? Math.abs(r.error_mm) : Math.abs(r.error_c)));
      const best = Math.min(...dist);
      const winners = g.filter((r, k) => Math.abs(dist[k] - best) < 0.05 + EPS);
      closer = { element: el, label: winners.length === 1 ? winners[0].label : null, tie: winners.length > 1, labels: g.map((r) => r.label), distances: dist.map(r2) };
      break;
    }
  }
  const verdicts = out.filter((r) => r.element !== 'rain_chance').map((r) => r.held);
  // Overall: false when any item missed, true when every item held, null for a comparison, a chance or an unchecked item.
  let held = null;
  if (!closer && !out.some((r) => r.element === 'rain_chance')) {
    if (verdicts.includes(false)) held = false;
    else if (verdicts.length && verdicts.every((v) => v === true)) held = true;
  }
  return { items: out, closer, held };
}

// ------------------------------------------------------------------ the sentence
const fmt = (v) => (v < 0 ? `minus ${Math.abs(v)}` : String(v));
const UW = { C: 'degrees Celsius', F: 'degrees Fahrenheit' };
const degs = (n) => `${fmt(Math.abs(n))} degree${Math.abs(n) === 1 ? '' : 's'}`;
const amt = (v, unit) => (unit === 'mm' ? `${fmt(v)} mm` : unit === 'cm' ? `${fmt(v)} cm` : `${fmt(v)} inch${v === 1 ? '' : 'es'}`);
const tempObs = (r) => (r.unit === 'F' ? `${fmt(r.observed)} degrees Fahrenheit (${fmt(r.observed_c)} degrees Celsius)` : `${fmt(r.observed)} degrees Celsius`);
const amtObs = (r) => (r.unit === 'mm' ? `${fmt(r.observed)} mm` : `${amt(r.observed, r.unit)} (${fmt(r.observed_mm)} mm)`);
const OPW = { above: 'above', at_least: 'at least', below: 'below', at_most: 'at most' };
const WIND_NAME = { wind: 'top wind speed', gust: 'top gust' };
const spd = (v, unit) => `${fmt(v)} ${WIND_WORD[unit]}`;
const windObs = (r) => (r.unit === 'km/h' ? spd(r.observed, r.unit) : `${spd(r.observed, r.unit)} (${fmt(r.observed_kmh)} km/h)`);
function windName(r, long) {
  const w = WIND_NAME[r.element], pre = long ? 'the forecast ' : 'the ';
  if (r.op === 'point') return `${pre}${w} of ${spd(r.forecast, r.unit)}`;
  if (r.op === 'range') return `${pre}${w} of ${fmt(r.forecast)} to ${spd(r.forecast_high_end, r.unit)}`;
  return long ? `the forecast of a ${w} ${OPW[r.op]} ${spd(r.forecast, r.unit)}` : `the ${w} ${OPW[r.op]} ${spd(r.forecast, r.unit)}`;
}

function forecastName(r) {
  if (r.element === 'wind' || r.element === 'gust') return windName(r, true);
  if (r.element === 'high' || r.element === 'low') {
    const u = UW[r.unit];
    if (r.op === 'point') return `the forecast ${r.element} of ${fmt(r.forecast)} ${u}`;
    if (r.op === 'range') return `the forecast ${r.element} of ${fmt(r.forecast)} to ${fmt(r.forecast_high_end)} ${u}`;
    return `the forecast of a ${r.element} ${OPW[r.op]} ${fmt(r.forecast)} ${u}`;
  }
  if (r.element === 'precip') {
    const n = r.noun === 'precipitation' ? 'precipitation' : 'rain';
    if (r.op === 'point') return `the forecast of ${amt(r.forecast, r.unit)} of ${n}`;
    if (r.op === 'range') return `the forecast of ${fmt(r.forecast)} to ${amt(r.forecast_high_end, r.unit)} of ${n}`;
    return `the forecast of ${OPW[r.op]} ${amt(r.forecast, r.unit)} of ${n}`;
  }
  if (r.element === 'condition') {
    if (r.forecast_amount != null) return `the forecast of ${amt(r.forecast_amount, r.forecast_amount_unit)} of snow`;
    return `the forecast of ${CONDITIONS[r.forecast].phrase}`;
  }
  return 'the forecast';
}
// The same names in the short form used inside a sentence about several forecasts.
function shortName(r) {
  if (r.element === 'wind' || r.element === 'gust') return windName(r, false);
  if (r.element === 'high' || r.element === 'low') {
    const u = UW[r.unit];
    if (r.op === 'point') return `the ${r.element} of ${fmt(r.forecast)} ${u}`;
    if (r.op === 'range') return `the ${r.element} of ${fmt(r.forecast)} to ${fmt(r.forecast_high_end)} ${u}`;
    return `the ${r.element} ${OPW[r.op]} ${fmt(r.forecast)} ${u}`;
  }
  if (r.element === 'precip') {
    const n = r.noun === 'precipitation' ? 'precipitation' : 'rain';
    if (r.op === 'point') return `the ${amt(r.forecast, r.unit)} of ${n}`;
    if (r.op === 'range') return `the ${fmt(r.forecast)} to ${amt(r.forecast_high_end, r.unit)} of ${n}`;
    return `the ${n} of ${OPW[r.op]} ${amt(r.forecast, r.unit)}`;
  }
  if (r.forecast_amount != null) return `the ${amt(r.forecast_amount, r.forecast_amount_unit)} of snow`;
  return `the ${CONDITIONS[r.forecast].phrase.replace(/^a /, '')}`;
}
// words: 'held' gives held or did not hold; 'right' gives was right or was wrong.
const verdictWord = (h, words = 'held') => (words === 'right'
  ? (h === true ? 'was right' : h === false ? 'was wrong' : 'could not be checked')
  : (h === true ? 'held' : h === false ? 'did not hold' : 'could not be checked'));

// The evidence after the colon, for one item. `long` gives the lead sentence form, else the short clause form.
function evidence(r, long) {
  if (r.element === 'wind' || r.element === 'gust') {
    const w = WIND_NAME[r.element];
    if (r.observed == null) return `the record holds no ${w} for that day`;
    const rec = long ? `the recorded ${w} was ${windObs(r)}` : `with ${windObs(r)} recorded`;
    if (r.op === 'point') {
      const miss = r.error === 0 ? 'exactly as forecast' : `${spd(Math.abs(r.error), r.unit)} ${r.error < 0 ? 'above' : 'below'} the forecast`;
      return r.margin_source === 'question' ? `${rec}, ${miss} and ${r.held ? 'inside' : 'outside'} the margin of ${spd(r.margin, r.unit)}` : `${rec}, ${miss}`;
    }
    if (r.held) return r.op === 'range' ? `${rec}, inside that range` : rec;
    if (r.error === 0) return `${rec}, right on that mark`;
    const side = r.op === 'range' ? (r.error < 0 ? 'above the top of that range' : 'below the bottom of that range') : (r.error < 0 ? 'above that mark' : 'below that mark');
    return `${rec}, ${spd(Math.abs(r.error), r.unit)} ${side}`;
  }
  if (r.element === 'high' || r.element === 'low') {
    if (r.observed == null) return `the record holds no daily ${r.element} for that day`;
    const rec = long ? `the recorded ${r.element} was ${tempObs(r)}` : `with ${tempObs(r)} recorded`;
    if (r.op === 'point') {
      const miss = r.error === 0 ? 'exactly as forecast' : `${degs(r.error)} ${r.error < 0 ? 'above' : 'below'} the forecast`;
      // The margin is named only when the question set it; the default margin is stated in the notes.
      // (Offline judge, 39 cases: the default margin clause scored lower on rain amounts and never higher.)
      return r.margin_source === 'question' ? `${rec}, ${miss} and ${r.held ? 'inside' : 'outside'} the ${fmt(r.margin)} degree margin` : `${rec}, ${miss}`;
    }
    if (r.held) return r.op === 'range' ? `${rec}, inside that range` : rec;
    if (r.error === 0) return `${rec}, right on that mark`;
    const side = r.op === 'range' ? (r.error < 0 ? 'above the top of that range' : 'below the bottom of that range') : (r.error < 0 ? 'above that mark' : 'below that mark');
    return `${rec}, ${degs(r.error)} ${side}`;
  }
  if (r.element === 'precip') {
    if (r.observed == null) return 'the record holds no precipitation total for that day';
    const fell = long ? `${amtObs(r)} fell` : `with ${amtObs(r)} recorded`;
    if (r.op === 'point') {
      const miss = r.error === 0 ? 'exactly as forecast' : `${amt(Math.abs(r.error), r.unit)} ${r.error > 0 ? 'less' : 'more'} than forecast`;
      return r.margin_source === 'question' ? `${fell}, ${miss} and ${r.held ? 'inside' : 'outside'} the margin of ${amt(r.margin, r.unit)}` : `${fell}, ${miss}`;
    }
    if (r.held) return r.op === 'range' ? `${fell}, inside that range` : fell;
    if (r.error === 0) return `${fell}, right on that mark`;
    const side = r.op === 'range' ? (r.error < 0 ? 'above the top of that range' : 'below the bottom of that range') : (r.error < 0 ? 'more than that' : 'less than that');
    return `${fell}, ${amt(Math.abs(r.error), r.unit)} ${side}`;
  }
  if (r.element === 'condition') {
    const p = r.observed_mm;
    if (r.forecast === 'dry') {
      if (p == null) return r.observed ? `the recorded weather was ${r.observed}` : 'the record holds no precipitation for that day';
      if (p >= RULES.wet_mm) return `${fmt(p)} mm of precipitation fell`;
      return r.held === false && r.observed ? `the recorded weather was ${r.observed}, though under 0.1 mm fell` : 'no precipitation fell';
    }
    if (CONDITIONS[r.forecast].wet) {
      if (p != null && p >= RULES.wet_mm) return `${fmt(p)} mm fell${r.observed ? ` (${r.observed})` : ''}`;
      if (p != null) return r.held ? `the recorded weather was ${r.observed}, though under 0.1 mm fell` : `no precipitation fell${r.observed ? ` (${r.observed})` : ''}`;
      return r.observed ? `the recorded weather was ${r.observed}` : 'the record holds no precipitation for that day';
    }
    if (r.forecast_amount != null) {
      const base = 'the record read here holds no snow depth';
      if (r.snow_fell === true) return `${base}, but snow did fall (${r.observed})`;
      if (r.snow_fell === false) return `${base}, and no snow was recorded${r.observed ? ` (${r.observed})` : ''}`;
      return base;
    }
    return r.observed ? `the recorded weather was ${r.observed}` : 'the record holds no weather code for that day';
  }
  return '';
}

function chanceSentence(r, long) {
  const lead = `${long ? 'The forecast gave' : 'the forecast gave'} a ${fmt(r.forecast)} percent chance of rain`;
  if (r.rained == null) return `${lead}, and the record holds no precipitation for that day`;
  const high = r.forecast >= RULES.chance_rain_pct;
  if (r.rained) return `${lead}, ${high ? 'and' : 'but'} rain did fall${r.observed != null ? `: ${fmt(r.observed)} mm` : ''}`;
  return `${lead}, ${high ? 'but' : 'and'} no rain fell`;
}

function compareSentence(check) {
  const c = check.closer;
  const g = check.items.filter((r) => r.element === c.element && r.op === 'point' && r.label);
  const show = (r) => (r.element === 'precip' ? amt(r.forecast, r.unit) : `${fmt(r.forecast)} ${UW[r.unit]}`);
  const away = (r) => (r.element === 'precip' ? amt(Math.abs(r.error), r.unit) : degs(r.error));
  const ref = g[0];
  const recorded = ref.element === 'precip' ? `the ${amtObs(ref)} that fell` : `the recorded ${ref.element} of ${tempObs(ref)}`;
  const name = (l) => (/^(?:first|second|third|fourth|fifth|number)/.test(l) ? `the ${l} forecast` : /forecast/i.test(l) ? (/^forecast/i.test(l) ? l : `the ${l}`) : `the ${l} forecast`);
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  if (c.tie) {
    const vals = g.map(show);
    return `The ${g.length === 2 ? 'two' : g.length} forecasts were equally close: ${vals.slice(0, -1).join(', ')} and ${vals[vals.length - 1]} were each ${away(g[0])} from ${recorded}`;
  }
  const win = g.find((r) => r.label === c.label);
  const rest = g.filter((r) => r !== win);
  const others = rest.map((r) => `${show(r)} was ${away(r)} away`);
  return `${cap(name(win.label))} was closer: ${show(win)} was ${away(win)} from ${recorded}, and ${others.join(', and ')}`;
}

export function checkSentence(check, { words = 'held' } = {}) {
  const items = check.items;
  if (!items.length) return '';
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  let main;
  const rest = check.closer ? items.filter((r) => !(r.element === check.closer.element && r.op === 'point' && r.label)) : items;
  if (check.closer) main = compareSentence(check);
  else if (items.length === 1) {
    const r = items[0];
    if (r.element === 'rain_chance') return `${chanceSentence(r, true)}.`;
    return `${cap(forecastName(r))} ${verdictWord(r.held, words)}: ${evidence(r, true)}.`;
  }
  const clauses = (check.closer ? rest : items).map((r) => (r.element === 'rain_chance' ? chanceSentence(r, false) : `${shortName(r)} ${verdictWord(r.held, words)}, ${((e) => (/^with /.test(e) ? e : `as ${e}`))(evidence(r, false))}`));
  if (check.closer) return clauses.length ? `${main}; ${joinAnd(clauses)}.` : `${main}.`;
  const vs = items.filter((r) => r.element !== 'rain_chance').map((r) => r.held).filter((v) => v != null);
  const R = words === 'right';
  const lead = !vs.length ? 'The forecast could not be fully checked' : vs.every(Boolean) ? (R ? 'The forecast was right' : 'The forecast held') : vs.every((v) => !v) ? (R ? 'The forecast was wrong' : 'The forecast did not hold') : (R ? 'The forecast was partly right' : 'The forecast held in part');
  return `${lead}: ${joinAnd(clauses)}.`;
}
const joinAnd = (a) => (a.length === 1 ? a[0] : `${a.slice(0, -1).join('; ')}; and ${a[a.length - 1]}`);
