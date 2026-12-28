// Rule based reader for air quality questions. No language model. It finds the time asked (now, a
// date or an hour), the place, and what one thing the question wants first.
import { stateAbbr, STATE_NAMES_DESC } from './states.mjs';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const validDate = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };

// Returns { when, rest } where rest is the text with the date and time removed.
export function readTime(text, nowMs) {
  let s = ' ' + text + ' ';
  let date = null, hour = null, minute = 0, utc = false, bad = false, rel = null;
  const cut = (m) => { s = s.replace(m[0], ' '); };
  let m;
  if ((m = /(\d{4})-(\d{1,2})-(\d{1,2})(?:[t ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?\s*(z\b|utc\b|gmt\b|[+-]\d{2}:?\d{2})?/i.exec(s))) {
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    if (!validDate(y, mo, d)) bad = true; else date = ymd(y, mo, d);
    if (m[4] != null) { hour = +m[4]; minute = +m[5]; }
    if (m[6]) {
      if (/^[+-]/.test(m[6]) && m[4] != null) {
        const sign = m[6][0] === '-' ? -1 : 1, hh = +m[6].slice(1, 3), mm = +m[6].replace(':', '').slice(3, 5);
        const ms = Date.UTC(y, mo - 1, d, hour, minute) - sign * (hh * 60 + mm) * 60000;
        const t = new Date(ms); date = ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); hour = t.getUTCHours(); minute = t.getUTCMinutes();
      }
      utc = true;
    }
    cut(m);
  } else if ((m = new RegExp(`\\b${MON_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'i').exec(s))) {
    const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
    if (!validDate(+m[3], mo, +m[2])) bad = true; else date = ymd(+m[3], mo, +m[2]);
    cut(m);
  } else if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON_RE}\\.?,?\\s+(\\d{4})\\b`, 'i').exec(s))) {
    const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    if (!validDate(+m[3], mo, +m[1])) bad = true; else date = ymd(+m[3], mo, +m[1]);
    cut(m);
  } else if ((m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(s))) {
    // Written month first, the US way, unless the first number cannot be a month.
    let mo = +m[1], d = +m[2];
    if (mo > 12) [mo, d] = [d, mo];
    if (!validDate(+m[3], mo, d)) bad = true; else date = ymd(+m[3], mo, d);
    cut(m);
  } else if ((m = /\byesterday\b/i.exec(s))) {
    const t = new Date(nowMs - 86400000); date = ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); rel = 1; cut(m);
  } else if ((m = /\b(\d{1,3}) days? ago\b/i.exec(s))) {
    const t = new Date(nowMs - +m[1] * 86400000); date = ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); rel = +m[1]; cut(m);
  }
  if (hour == null) {
    // "at 14:00 UTC", "3 pm", "15:30 local time", "noon". PM2.5 is not a time.
    if ((m = /\b(?:at\s+|around\s+)?(\d{1,2}):(\d{2})\s*(am|pm|a\.m\.|p\.m\.)?(?![\d.])\s*(utc|gmt|z\b|local(?: time)?)?/i.exec(s))) {
      hour = +m[1] % 24; minute = +m[2];
      if (m[3] && /p/i.test(m[3]) && hour < 12) hour += 12;
      if (m[3] && /a/i.test(m[3]) && hour === 12) hour = 0;
      utc = !!m[4] && !/local/i.test(m[4]); cut(m);
    } else if ((m = /\b(?:at\s+|around\s+)?(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)(?![\d.a-z])\s*(utc|gmt|local(?: time)?)?/i.exec(s))) {
      hour = +m[1] % 12; if (/p/i.test(m[2])) hour += 12; minute = 0;
      utc = !!m[3] && !/local/i.test(m[3]); cut(m);
    } else if ((m = /\b(?:at\s+)?(noon|midday|midnight)\b/i.exec(s))) {
      hour = /night/i.test(m[1]) ? 0 : 12; cut(m);
    } else if ((m = /\b(?:at\s+)?(\d{1,2})(?:00)?\s*(utc|gmt)\b/i.exec(s))) {
      hour = +m[1]; utc = true; cut(m);
    }
  }
  if (hour != null && (hour > 23 || minute > 59)) bad = true;
  let when;
  if (bad) when = { kind: 'bad' };
  else if (date && hour != null) when = { kind: 'hour', date, hour, minute, utc };
  else if (date) when = { kind: 'date', date };
  else if (hour != null) {
    // An hour with no date means today in that time (UTC if said, else the place's own clock, settled later).
    const t = new Date(nowMs); when = { kind: 'hour', date: ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()), hour, minute, utc, today: true };
  } else when = { kind: 'now' };
  // "yesterday" and "3 days ago" are counted on the place's own calendar once the place is known.
  if (rel != null && (when.kind === 'date' || when.kind === 'hour')) when.rel = rel;
  s = s.replace(/\b(right now|currently|current|now|today|at the moment|at present|latest|live|this (morning|afternoon|evening|hour))\b/gi, ' ');
  return { when, rest: s.replace(/\s+/g, ' ').trim() };
}

const STOP = /\s+(?:on|at|during|according|as of|from|using|based|measured|reported|in terms|last|this|over the|with|and what|and how|including|by the|per|when|if|which|that|was|is|were|are|had|has|good|bad|safe|healthy|unhealthy|like|look|looking|clean|polluted|now|today|tonight|yesterday)\b|\?|;|\.(?:\s|$)|\s+\(|$/i;
const GENERIC = /^(the )?(air|air quality|aqi|us|usa|u\.s\.?|united states|general|terms|it|there|this|that|that day|that date|that time|that hour|time|day|date|place|location|area|city|region|county|the area|the city|a city|my area|the world|world|europe|asia|africa)$/i;
const NOT_PLACE = /^(us|u\.s\.?|epa|the us epa|us epa|european|europe|the european|uk|daqi|aqi|pm2\.5|pm10|ozone|no2|so2|co|nitrogen dioxide|carbon monoxide|sulphur dioxide|sulfur dioxide|fine particles?|particulate matter|the epa|utc|gmt|zulu|local time|open.?meteo|airnow|airdata|cams|copernicus|iqair|purpleair|waqi|nea|defra|µg|ug|ppb|ppm|micrograms?)\b/i;
// A text in small letters that starts with one of these is part of the sentence, not a place.
const LEAD_BAD = /^(which|what|whom|whose|who|where|when|why|how|that|this|these|those|it|its|their|there|here|a|an|any|each|every|all|some|both|my|your|our|his|her|order|case|general|addition|fact|total|question|particular|comparison|contrast|response|short|brief|detail|full|utc|gmt|hours?|days?|µg|ug|ppb|ppm|micrograms?|the (last|past|next|same|following|previous|current|air|us|daily|hourly|day|hour|morning|afternoon|evening|night|week|month|year|index|scale|table|reading|value|data|record|model|source|official|highest|lowest|maximum|minimum|mean|average|peak))\b/i;
// Capitalised words that are not a place even when they stand like one.
const NOT_NAME = /^(AQI|EPA|US|USA|UK|EU|PM|PM2\.5|PM10|UTC|GMT|PSI|DAQI|CAMS|NEA|AQS|NO2|SO2|CO|O3|I|Open|Meteo|Open-Meteo|AirNow|AirData|European|American|Index|Air|Quality|Good|Moderate|Unhealthy|Hazardous|Sensitive|Groups|Very|January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Celsius|Fahrenheit)$/;
// Who or what an answer is for ("safe for children", "mean for health", "for outdoor exercise"): never a place.
const AUDIENCE = /^(the )?(human |public |my |your |our |their |young |small )?(health|people|persons?|children|child|kids|adults?|older adults|elderly|seniors?|sensitive (groups?|people|individuals?|persons?)|everyone|everybody|anyone|residents?|outdoor \w+|outdoors|exercise|exercising|running|jogging|walking|cycling|sports?|activity|activities|asthma|asthmatics?|athletes?|runners?|pregnant \w+|lungs?|breathing|school\w*|students?|workers?|babies|infants?|pets?|dogs?)\b/i;

// Words that open a sentence with a capital letter without being a place.
const OPENERS = /^(What|Which|How|Who|Where|When|Why|Is|Are|Was|Were|Will|Would|Can|Could|Should|Do|Does|Did|Has|Have|Had|Give|Check|Tell|Show|Please|Find|Get|Report|Provide|List|Name|State|Compare|Verify|Confirm|Explain|Describe|Calculate|Compute|Determine|Return|Fetch|Look|Need|Want|Current|Currently|Daily|Hourly|Today|Tonight|Yesterday|Latest|Now|The|A|An|For|In|On|At|With|By|From|To|If|As|And|But|Or|So|Then|According|Based|Using|Given|Regarding|About|During|After|Before|Over|Under|Official|Modelled|Measured|Average|Mean|Maximum|Minimum|Highest|Lowest|Peak|Overall|Also|Include|Including|Use|My|Our|We|It|This|That|These|Those|There|Here)$/;

// Polite and filler words around a place are never part of it: "Osaka, Japan, please", "kindly Lima", "Paris right now".
const FILLER_TAIL = /(?:[\s,;:!.?-]+(?:please|pls|plz|thanks|thank you|thank u|thx|kindly|asap|right now|now|today|tonight|currently|at the moment|at present|if possible|if you can|for me|for us))+[\s,;:!.?-]*$/i;
const FILLER_HEAD = /^(?:please|pls|kindly|just|so)\s+/i;
function cleanPlace(p) {
  for (let i = 0; i < 3; i++) p = p.replace(FILLER_TAIL, '').replace(FILLER_HEAD, '');
  p = p.replace(/^(the\s+)?(city|town|metro(politan)? area|county|state|region|area|village) of\s+/i, '')
    .replace(/^(the\s+)(?=[A-Z])/, '')
    .replace(/\s+(metro(politan)?( area)?|area)$/i, '')
    .replace(/[\s,.;:!?'"]+$/, '').replace(/^[\s,'"]+/, '').trim();
  return p;
}

// Finds the place words in the question.
export function readPlace(rest) {
  // "St. Louis", "Ft. Worth", "Mt. Vernon": the full stop is part of the name, not the end of a sentence.
  rest = rest.replace(/\bFt\.?\s+(?=[A-Z])/g, 'Fort ').replace(/\bMt\.?\s+(?=[A-Z])/g, 'Mount ').replace(/\bSt\.\s+(?=[A-Z])/g, 'St ');
  const cands = [];
  // "X County, State" first, it is the most exact.
  let m = /\b([A-Z][A-Za-z.'\- ]*?\s(?:County|Parish|Borough|Census Area|Municipio))\b(?:\s*,\s*|\s+in\s+)?([A-Z][A-Za-z.]*(?:\s[A-Z][a-z]+)?)?/.exec(rest);
  if (m) {
    const words = m[1].split(/\s+/);
    // Drop leading words that belong to the sentence (for example "Daily AQI for Harris County").
    let i = words.length - 2;
    while (i > 0 && /^[A-Z]/.test(words[i - 1]) && !/^(AQI|EPA|US|The|What|Which|How|Daily|Official|For|In|Was|Is)$/.test(words[i - 1])) i--;
    const county = words.slice(i).join(' ');
    const st = m[2] && stateAbbr(m[2].replace(/\s+(on|at|in)$/i, ''));
    return { place: county, county, state: st || null, country: st ? 'US' : null };
  }
  // Possessive: "Delhi's air quality".
  if ((m = /\b([A-Z][\w.\-]*(?:\s[A-Z][\w.\-]*){0,3})['’]s\s+(?:air|aqi|current|pm|ozone|psi|daily|official|pollution)/.exec(rest))) cands.push(m[1]);
  for (const prep of ['in', 'for', 'near', 'around', 'at', 'over', 'of']) {
    const re = new RegExp(`\\b${prep}\\s+(.{2,80})`, 'gi');
    let x;
    while ((x = re.exec(rest))) {
      let c = x[1];
      const stop = STOP.exec(c);
      c = cleanPlace(stop ? c.slice(0, stop.index) : c);
      if (!c || GENERIC.test(c) || NOT_PLACE.test(c) || /^(the )?(air quality|aqi|index|value|level|category)/i.test(c)) continue;
      if (/^\d/.test(c)) continue;
      if (!/^[A-Z]/.test(c) && (LEAD_BAD.test(c) || AUDIENCE.test(c))) continue;
      cands.push(c);
    }
  }
  // The whole text may be just the place ("Delhi", "Paris, France").
  // Only a short capitalised text counts, so loose words are not read as a place.
  if (!cands.length && rest.length <= 60 && /^[A-Z]/.test(rest) && rest.split(/\s+/).length <= 4 && !/\b(what|how|which|is|was|air|aqi|quality)\b/i.test(rest)) {
    return { ...splitPlace(rest), whole: true };
  }
  const pick = cands.find((c) => /^[A-Z]/.test(c)) || properNames(rest)[0] || cands[0];
  if (!pick) return { place: null };
  return splitPlace(pick);
}

// Capitalised names standing anywhere in the text, best first. Used only when no name follows a preposition.
export function properNames(rest) {
  const out = [];
  const re = /[A-Z][A-Za-z'’\-]*\.?(?:\s+(?:[A-Z][A-Za-z'’\-]*\.?|de|del|la|las|los|da|do|dos|di|du|van|von|der|den|el|al|upon|on|sur|am|bin|of the|of)(?=\s+[A-Z]))*(?:\s+[A-Z][A-Za-z'’\-]*\.?)*(?:,\s*[A-Z][A-Za-z.]+(?:\s[A-Z][a-z]+)?)?/g;
  let m;
  while ((m = re.exec(rest))) {
    let name = m[0].replace(/[.,\s]+$/, '');
    if (/^[\d.]/.test(rest.slice(m.index + m[0].length))) continue;
    const before = rest.slice(0, m.index);
    const atStart = /(^|[.?!]\s+)$/.test(before) || before.trim() === '';
    let words = name.split(/\s+/);
    // Drop leading sentence words and known words that are not names.
    while (words.length && (NOT_NAME.test(words[0].replace(/[,.]$/, '')) || OPENERS.test(words[0].replace(/[,.]$/, '')))) words.shift();
    while (words.length && NOT_NAME.test(words[words.length - 1].replace(/[,.]$/, ''))) words.pop();
    if (!words.length) continue;
    const dropped = words.join(' ') !== name;
    name = cleanPlace(words.join(' '));
    if (!name || name.length < 2 || GENERIC.test(name) || NOT_PLACE.test(name)) continue;
    // A single word that opens a sentence and runs on into small letters ("Bridge closure") is not a place.
    if (atStart && !dropped && words.length === 1) {
      const after = rest.slice(m.index + m[0].length);
      if (!/^\s*(?:[,:;]|$|['’]s\b|(?:air|aqi|pollution|smog|pm ?2\.?5|pm ?10|ozone|today|now|right now|on|at)\b)/i.test(after)) continue;
    }
    out.push(name);
  }
  // A name with a state or country after a comma is the most exact, then longer names.
  return out.sort((a, b) => (b.includes(',') - a.includes(',')) || (b.split(/\s+/).length - a.split(/\s+/).length));
}

export function splitPlace(p) {
  p = cleanPlace(String(p));
  const parts = p.split(/\s*,\s*/).filter(Boolean);
  let state = null, country = null, place = parts[0];
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    const st = stateAbbr(last);
    if (st && !/^(georgia)$/i.test(last)) { state = st; country = 'US'; } else country = last;
  } else {
    // "Houston Texas" without a comma.
    for (const n of STATE_NAMES_DESC) {
      const re = new RegExp(`^(.+?)\\s+${n.replace(/\./g, '\\.')}$`, 'i');
      const mm = re.exec(p);
      if (mm && n !== 'georgia') { place = mm[1]; state = stateAbbr(n); country = 'US'; break; }
    }
    const mm = /^(.+?)\s+([A-Z]{2})$/.exec(p);
    if (!state && mm && stateAbbr(mm[2])) { place = mm[1]; state = mm[2]; country = 'US'; }
  }
  return { place: place || null, state, country };
}

// What one thing the question asks for first.
export function readFocus(t) {
  t = t.toLowerCase();
  if (/(number of|how many) (monitoring )?(sites|monitors|stations)|sites reporting/.test(t)) return 'sites';
  if (/defining (monitoring )?site|which (monitoring )?(site|station|monitor)|what (monitoring )?(site|station|monitor)|monitoring site|monitor(ing)? station/.test(t)) return 'site';
  if (/defining (parameter|pollutant)|main pollutant|primary pollutant|dominant pollutant|responsible|which pollutant|what pollutant|driving|drove|defined by/.test(t)) return 'defining';
  if (/\bpm ?2\.?5\b|fine particl/.test(t) && !/\baqi\b|index/.test(t)) return 'pm2_5';
  if (/\bpm ?10\b/.test(t) && !/\baqi\b|index/.test(t)) return 'pm10';
  if (/\bozone\b|\bo3\b/.test(t) && !/\baqi\b|index/.test(t)) return 'ozone';
  if (/\bno2\b|nitrogen dioxide/.test(t) && !/\baqi\b|index/.test(t)) return 'no2';
  if (/categor|level of concern|how (good|bad|healthy|clean)|is it (safe|healthy|good|bad)|rated|classif/.test(t)) return 'category';
  return 'aqi';
}

// Every pollutant reading the question names, in the order it names them. The answer's first sentence carries
// these and no others. "Particulate matter", "particles", "haze", "smoke" or "aerosol" with no size named means both sizes.
export function readAsked(t) {
  const l = String(t || '').toLowerCase();
  const hits = [];
  const add = (k, re) => { const m = re.exec(l); if (m) hits.push([m.index, k]); };
  add('pm2_5', /\bpm ?2\.?5\b|fine particl/);
  add('pm10', /\bpm ?10\b|coarse particl/);
  add('ozone', /\bozone\b|\bo3\b/);
  add('no2', /\bno2\b|nitrogen dioxide/);
  if (!hits.some(([, k]) => k === 'pm2_5' || k === 'pm10')) {
    const m = /particulate|\bparticles?\b|\bhaze\b|\bsmoke\b|aerosol/.exec(l);
    if (m) hits.push([m.index, 'pm2_5'], [m.index + 0.5, 'pm10']);
  }
  return hits.sort((a, b) => a[0] - b[0]).map(([, k]) => k);
}
// Does the question ask for the index or its category itself?
export const asksAqi = (t) => /\baqi\b|\bindex\b|categor|\bband\b|how (good|bad|polluted|clean|healthy)|\b(un)?healthy\b/i.test(String(t || ''));

// For a whole day: does the question want the highest hour, the mean or the lowest hour?
export function readDayStat(t) {
  const l = t.toLowerCase();
  if (/\b(mean|average|avg)\b/.test(l)) return 'mean';
  if (/\b(minimum|lowest|min|best|cleanest)\b/.test(l)) return 'min';
  return 'max';
}

// Concentrations written into the question itself, for example "ozone (8-hour) 45 ppb, PM2.5 (24-hour) 5.7 µg/m³".
// Returns [{ key, name, value, unit, avg }] with unit one of ppb, ppm, ugm3, mgm3.
const POLLUTANT_RE = '(pm ?2\\.5|pm25|fine particles?|fine particulate matter|pm ?10|coarse particles?|ozone|o3|nitrogen dioxide|no2|sulph?ur dioxide|sulfur dioxide|so2|carbon monoxide|co)';
const UNIT_RE = '(ppb|ppm|(?:µ|μ|u|mc)g\\s*\\/\\s*m(?:³|3|\\^3)?|micrograms? per cubic met(?:re|er)|mg\\s*\\/\\s*m(?:³|3|\\^3)?)';
const keyOf = (p) => { p = p.toLowerCase(); return /2\.?5|fine/.test(p) ? 'pm25' : /10|coarse/.test(p) ? 'pm10' : /ozone|o3/.test(p) ? 'o3' : /nitrogen|no2/.test(p) ? 'no2' : /sul|so2/.test(p) ? 'so2' : 'co'; };
const unitOf = (u) => { u = u.toLowerCase(); return u === 'ppb' ? 'ppb' : u === 'ppm' ? 'ppm' : /^mg/.test(u) ? 'mgm3' : 'ugm3'; };
const avgOf = (s) => { const m = /\b(1|8|24)[\s-]*(?:h|hr|hrs|hour|hours)\b/i.exec(s); return m ? +m[1] : /\bhourly\b/i.test(s) ? 1 : /\bdaily\b/i.test(s) ? 24 : null; };
export function readConcentrations(text) {
  const out = [], seen = new Set();
  const s = String(text || '');
  // pollutant first: "PM2.5 (24-hour) 5.7 µg/m³", "ozone of 0.071 ppm", "NO2 at 120 ppb"
  let re = new RegExp(`\\b${POLLUTANT_RE}\\b([^.;?!]{0,45}?)(\\d+(?:\\.\\d+)?)\\s*${UNIT_RE}`, 'gi'), m;
  while ((m = re.exec(s))) {
    // Another pollutant named in between means the number belongs to that one.
    if (new RegExp(`\\b${POLLUTANT_RE}\\b`, 'i').test(m[2])) { re.lastIndex = m.index + m[1].length; continue; }
    // A number inside the gap that is not an averaging time ("PM2.5 of 12 and 30 ppb") makes the reading unclear.
    const key = keyOf(m[1]);
    if (seen.has(key + ':' + (avgOf(m[2]) ?? ''))) continue;
    seen.add(key + ':' + (avgOf(m[2]) ?? ''));
    out.push({ key, value: +m[3], unit: unitOf(m[4]), avg: avgOf(m[2]) });
  }
  // number first: "45 ppb of ozone", "5.7 µg/m³ PM2.5"
  re = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${UNIT_RE}\\s*(?:of|for|in)?\\s*(?:the\\s+)?((?:(?:1|8|24)[\\s-]*(?:h|hr|hour)\\w*\\s+)?(?:average\\s+|mean\\s+)?)${POLLUTANT_RE}\\b`, 'gi');
  while ((m = re.exec(s))) {
    const key = keyOf(m[4]);
    if (out.some((x) => x.key === key && x.value === +m[1])) continue;
    if (seen.has(key + ':' + (avgOf(m[3]) ?? ''))) continue;
    seen.add(key + ':' + (avgOf(m[3]) ?? ''));
    out.push({ key, value: +m[1], unit: unitOf(m[2]), avg: avgOf(m[3]) });
  }
  return out;
}

export function readIntent(t) {
  const l = t.toLowerCase();
  return {
    epa: /\bepa\b|airdata|\baqs\b|official daily|daily aqi|monitoring|defining|sites? reporting|\bcounty\b|\bparish\b/.test(l),
    metro: /\bmetro(politan)?\b|\bcbsa\b|\bmsa\b|core based/.test(l),
    european: /\beuropean\b|\beaqi\b|\bcaqi\b/.test(l),
    psi: /\bpsi\b/.test(l),
    airnow: /\bairnow\b/.test(l),
    model: /\bmodel(led|ed)?\b|\bforecast\b|\bcams\b|open.?meteo/.test(l),
  };
}
