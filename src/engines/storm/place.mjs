// Finding the place. Pure functions over the zone lists and the live alerts, which the caller loads.
// Order: clean the text, coordinates, live alert area text, a list of zone names, a county, a state, a town.
import { norm } from './nws.mjs';
import { STATES, stateAbbr as airStateAbbr, STATE_NAMES_DESC } from '../air/states.mjs';

// Territories the weather service covers that the air engine's list leaves out.
const EXTRA = { AS: 'American Samoa', MP: 'Northern Mariana Islands' };
export const US_CODES = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM']);
export const stateName = (c) => STATES[c] || EXTRA[c] || null;
export function stateAbbr(s) {
  const a = airStateAbbr(s);
  if (a) return a;
  const t = String(s || '').trim().toLowerCase().replace(/\./g, '');
  if (/^[a-z]{2}$/.test(t) && EXTRA[t.toUpperCase()]) return t.toUpperCase();
  for (const [k, v] of Object.entries(EXTRA)) if (v.toLowerCase() === t) return k;
  if (t === 'us virgin islands' || t === 'virgin islands') return 'VI';
  return null;
}
// State FIPS codes, to read the county codes (SAME) an alert lists.
const FIPS = { AL: '01', AK: '02', AZ: '04', AR: '05', CA: '06', CO: '08', CT: '09', DE: '10', DC: '11', FL: '12', GA: '13', HI: '15', ID: '16', IL: '17', IN: '18', IA: '19', KS: '20', KY: '21', LA: '22', ME: '23', MD: '24', MA: '25', MI: '26', MN: '27', MS: '28', MO: '29', MT: '30', NE: '31', NV: '32', NH: '33', NJ: '34', NM: '35', NY: '36', NC: '37', ND: '38', OH: '39', OK: '40', OR: '41', PA: '42', RI: '44', SC: '45', SD: '46', TN: '47', TX: '48', UT: '49', VT: '50', VA: '51', WA: '53', WV: '54', WI: '55', WY: '56', AS: '60', GU: '66', MP: '69', PR: '72', VI: '78' };
// County zone id (CAC089) to its SAME code (006089).
export function sameOf(countyId) { const f = FIPS[countyId.slice(0, 2)]; return f ? `0${f}${countyId.slice(3)}` : null; }

// ---------------------------------------------------------------- cleaning
const LEAD = /^(?:(?:what|how)(?:'s|\s+is|\s+are|\s+was)?\s+(?:the\s+)?)?(?:(?:current|active|live|latest|any|official|overall|today'?s)\s+)*(?:(?:nws|national weather service)\s+)?(?:(?:storm|weather|wind|rain|flood|snow|disruption|severe weather|weather disruption|weather service)\s+)*(?:risk|risks|alerts?|warnings?|advisor(?:y|ies)|watch(?:es)?|statements?|forecast|conditions|outlook|danger|hazards?)(?:\s+(?:or|and|\/)\s+(?:advisor(?:y|ies)|warnings?|watch(?:es)?|alerts?|statements?))*(?:\s+(?:level|score))?\s+(?:for|in|at|near|over|around|across)\s+(?:the\s+)?/i;
const GENERIC_HEAD = /\b(risk|alerts?|warnings?|advisor(y|ies)|watch(es)?|forecast|nws|weather|storm)\b/i;
const TRAIL = /(?:[\s,]+(?:(?:over|in|for|during|within)\s+)?(?:the\s+)?(?:next|coming)\s+(?:\d{1,3}|one|two|three|four|five|six|seven|ten)\s*(?:hours?|hrs?|h|days?)|[\s,]+(?:right\s+)?now|[\s,]+today|[\s,]+tonight|[\s,]+tomorrow|[\s,]+this\s+(?:week|weekend|morning|afternoon|evening)|[\s,]+next\s+week)\s*[?.!]*\s*$/i;

// The forecast office written after a zone name: "..., NWS Seattle WA", "... (NWS Mount Holly, NJ)", "... issued by the
// National Weather Service in Miami FL". It names who issues the forecast, not the place, so it is taken off.
const OFFICE_TAIL = /(?:\s*[,(;]\s*|\s+[-\u2013\u2014]\s+|\s+(?:from|by|issued\s+by)\s+)(?:the\s+)?(?:NWS|National\s+Weather\s+Service|WFO)(?:\s+(?:forecast\s+)?office)?(?:\s+(?:in|at))?\s+[A-Za-z][A-Za-z.'/ ]{1,50}?(?:,?\s*[A-Z]{2})?\s*\)?\s*$/i;
export function stripOffice(t) {
  const s = String(t || '');
  const m = OFFICE_TAIL.exec(s);
  if (!m || m.index < 3) return { text: s, office: null };
  return { text: s.slice(0, m.index).trim(), office: m[0].replace(/^[\s,(;\-\u2013\u2014]+|\)\s*$/g, '').trim() };
}

export function cleanText(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^["'`]+|["'`]+$/g, '').trim();
  t = stripOffice(t).text;
  for (let i = 0; i < 3; i++) {
    const before = t;
    t = t.replace(/^(?:please\s+)?(?:(?:give|tell|show)\s+me\s+)?(?:is\s+there\s+(?:a|an|any)\s+)?/i, '');
    t = t.replace(LEAD, '');
    t = t.replace(TRAIL, '');
    t = t.replace(/\s*[?!]+\s*$/, '').replace(/[\s,.;:]+$/, '').trim();
    t = stripOffice(t).text;
    if (t === before) break;
  }
  // A generic lead in: a short head with a weather word, then for/in.
  const m = /^(.{3,80}?)\s+(?:for|in|at|near|across)\s+(?:the\s+)?(.+)$/i.exec(t);
  if (m && !m[1].includes(';') && GENERIC_HEAD.test(m[1])) t = m[2].trim();
  t = t.replace(/^(?:the\s+)/i, '').replace(/[\s,.;:]+$/, '').trim();
  return partOfState(t);
}

// "Hill Country area of Texas", "Finger Lakes region in New York", "Paris in Texas" -> "Hill Country, Texas".
// Only with a full state name at the end, and a bare "of" is left alone ("University of Washington" is a campus).
const AREA_WORD = '(?:area|region|zone|district|part|portion|section|vicinity)s?';
const PART_OF = new RegExp(`^(.+?)\\s+(?:${AREA_WORD}\\s+(?:of|in|within)|in)\\s+(?:the\\s+)?(?:state\\s+of\\s+)?([A-Za-z][A-Za-z .]{3,29})$`, 'i');
const AREA_COMMA = new RegExp(`^(.+?)\\s+${AREA_WORD}\\s*,\\s*([A-Za-z][A-Za-z .]{1,29})$`, 'i');
function partOfState(t) {
  if (/[;]/.test(t)) return t;
  let m = PART_OF.exec(t);
  if (m && !m[1].includes(',') && stateAbbr(m[2].trim())) return `${m[1].trim()}, ${m[2].trim()}`;
  m = AREA_COMMA.exec(t);
  if (m && !m[1].includes(',') && stateAbbr(m[2].trim())) return `${m[1].trim()}, ${m[2].trim()}`;
  return t;
}

const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10 };
// Hours named in a question ("over the next 48 hours", "in the next 3 days", "next week"). Returns a number or null.
export function hoursFromText(s) {
  const t = String(s || '');
  const m = /\b(?:next|coming|over|within|for|in)\s+(?:the\s+)?(?:next\s+|coming\s+)?(\d{1,4}|one|two|three|four|five|six|seven|ten)\s*(hours?|hrs?|h|days?)\b/i.exec(t);
  if (m) { const n = WORDNUM[m[1].toLowerCase()] ?? Number(m[1]); return /^d/i.test(m[2]) ? n * 24 : n; }
  if (/\bnext\s+week\b|\bthis\s+week\b/i.test(t)) return 168;
  return null;
}

export function parseCoords(t) {
  const m = /^\s*\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])?\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?\s*\)?\s*$/i.exec(t);
  if (!m) return null;
  let lat = Number(m[1]), lon = Number(m[3]);
  if (m[2] && /s/i.test(m[2])) lat = -Math.abs(lat);
  if (m[4] && /w/i.test(m[4])) lon = -Math.abs(lon);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  return { lat, lon };
}

// ---------------------------------------------------------------- live alert area text
// Exact match always; prefix match only when the text looks cut off by the length limit.
export function matchAlertArea(text, cut, alerts) {
  const n = norm(text);
  if (n.length < 3) return null;
  const real = alerts.filter((a) => a.status === 'Actual' && a.ugc.length);
  let hits = real.filter((a) => a.areaNorm === n);
  let how = 'exact';
  if (!hits.length && cut && n.length >= 20) { hits = real.filter((a) => a.areaNorm.startsWith(n)); how = 'prefix'; }
  if (!hits.length) return null;
  const sets = new Map();
  for (const a of hits) { const k = a.ugc.join(','); if (!sets.has(k)) sets.set(k, a); }
  if (sets.size > 1) return { ambiguous: true, how };
  const a = [...sets.values()][0];
  return { ids: a.ugc.slice(), how, alertId: a.id };
}

// ---------------------------------------------------------------- zone names
const key = (s) => norm(s).replace(/\bsaint\b/g, 'st').replace(/\bmount\b/g, 'mt').replace(/\bfort\b/g, 'ft');
let keyIndex = null, keyIndexFor = null;
function index(zs) {
  if (keyIndexFor === zs) return keyIndex;
  const m = new Map();
  for (const [, z] of zs.byId) { const k = key(z.name); if (!m.has(k)) m.set(k, []); m.get(k).push(z); }
  keyIndex = { map: m, keys: [...m.keys()] }; keyIndexFor = zs;
  return keyIndex;
}

// parts: names. Returns { zones, found, asked, unplaced: [names], ambiguousSingle } .
export function matchZoneList(parts, cut, zs, alertedIds) {
  const ix = index(zs);
  const cands = parts.map((p, i) => {
    const q = /^(.*?),\s*([A-Za-z .]{2,30})$/.exec(p);
    const st = q ? stateAbbr(q[2]) : null;
    if (q && st) {
      const list = (ix.map.get(key(q[1])) || []).filter((z) => z.state === st);
      const county = list.filter((z) => z.type === 'county');
      return { exact: true, list: county.length ? county : list, fixed: true };
    }
    let list = (ix.map.get(key(p)) || []);
    const fc = list.filter((z) => z.type !== 'county');
    list = fc.length ? fc : list;
    if (list.length) return { exact: true, list };
    const isLast = i === parts.length - 1;
    const k = key(p);
    if (isLast && (cut || parts.length > 1) && k.length >= 3) {
      const pre = [];
      for (const kk of ix.keys) if (kk.startsWith(k)) for (const z of ix.map.get(kk)) if (z.type !== 'county') pre.push(z);
      return { exact: false, list: pre };
    }
    return { exact: true, list: [] };
  });
  // The state most of the names share wins, then the one with alerts in force.
  const tally = new Map();
  cands.forEach((c) => { if (c.fixed) return; for (const st of new Set(c.list.map((z) => z.state || '-'))) tally.set(st, (tally.get(st) || 0) + 1); });
  const alertCount = (st) => cands.reduce((n, c) => n + (c.list.some((z) => (z.state || '-') === st && alertedIds.has(z.id)) ? 1 : 0), 0);
  const states = [...tally.keys()].sort((a, b) => (tally.get(b) - tally.get(a)) || (alertCount(b) - alertCount(a)) || (a === '-' ? 1 : b === '-' ? -1 : 0));
  const best = states[0];
  const single = parts.length === 1;
  if (single && !cands[0].fixed) {
    const sts = new Set(cands[0].list.map((z) => z.state || '-'));
    if (sts.size > 1) {
      const al = cands[0].list.filter((z) => alertedIds.has(z.id));
      if (al.length && new Set(al.map((z) => z.state)).size === 1 && al.length === 1) return { zones: al, found: 1, asked: 1, unplaced: [], byAlert: true };
      return { zones: [], found: 0, asked: 1, unplaced: parts, ambiguousSingle: true };
    }
  }
  // The office most single picks in that state share, to settle names that repeat inside a state.
  const offices = new Map();
  cands.forEach((c) => { const in_ = c.list.filter((z) => (z.state || '-') === best); if (in_.length === 1) offices.set(in_[0].cwa, (offices.get(in_[0].cwa) || 0) + 1); });
  const office = [...offices.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const zones = [], unplaced = [];
  cands.forEach((c, i) => {
    let pick = null;
    let pool = c.fixed ? c.list : c.list.filter((z) => (z.state || '-') === best);
    if (!pool.length && c.list.length === 1) pool = c.list;
    if (pool.length > 1 && office) { const o = pool.filter((z) => z.cwa === office); if (o.length) pool = o; }
    if (pool.length > 1) { const a = pool.filter((z) => alertedIds.has(z.id)); if (a.length) pool = a; }
    if (pool.length === 1) pick = pool[0];
    else if (pool.length > 1 && c.exact && new Set(pool.map((z) => z.name)).size === 1) pick = pool[0];
    if (pick) { if (!zones.some((z) => z.id === pick.id)) zones.push(pick); } else unplaced.push(parts[i]);
  });
  return { zones, found: parts.length - unplaced.length, asked: parts.length, unplaced };
}

// ---------------------------------------------------------------- counties
const COUNTY = /^(.+?)\s+(county|parish|borough|census area|municipality|city and borough)\b\s*(?:,?\s*(.+))?$/i;
export function parseCounty(t) {
  const m = COUNTY.exec(t);
  if (!m) return null;
  let st = null;
  // A parish is always in Louisiana; a census area or city and borough is always in Alaska.
  if (/^parish$/i.test(m[2])) st = 'LA';
  if (/^(census area|city and borough)$/i.test(m[2])) st = 'AK';
  if (m[3]) { st = stateAbbr(m[3].replace(/,?\s*(usa|us|united states)$/i, '').trim()); if (!st) return null; }
  return { name: m[1].trim(), suffix: m[2], state: st };
}
// Returns { zone } | { ambiguous: [zones] } | { byAlert: zone, others } | null
export function matchCounty(c, zs, countyAlerted) {
  const ix = index(zs);
  const k1 = key(c.name), k2 = key(`${c.name} ${c.suffix}`);
  let list = [...(ix.map.get(k1) || []), ...(ix.map.get(k2) || [])].filter((z) => z.type === 'county');
  if (c.state) list = list.filter((z) => z.state === c.state);
  if (!c.state && /^borough$/i.test(c.suffix) && list.some((z) => z.state === 'AK')) list = list.filter((z) => z.state === 'AK');
  if (!list.length) return null;
  if (list.length === 1) return { zone: list[0] };
  const states = new Set(list.map((z) => z.state));
  if (states.size === 1) return { zone: list[0] };
  const al = list.filter((z) => countyAlerted(z));
  if (al.length === 1) return { byAlert: al[0], others: list.length - 1 };
  return { ambiguous: list };
}

// ---------------------------------------------------------------- towns
// "Redding CA", "Redding, California", "San Juan Puerto Rico", "London, United Kingdom".
export function parseTown(t) {
  let m = /^(.+?),\s*([^,]+)$/.exec(t);
  if (m) {
    const st = stateAbbr(m[2]);
    if (st) return { name: m[1].trim(), state: st };
    return { name: m[1].trim(), country: m[2].trim() };
  }
  m = /^(.+?)\s+([A-Z]{2})$/.exec(t);
  if (m && stateAbbr(m[2])) return { name: m[1].trim(), state: stateAbbr(m[2]) };
  const low = t.toLowerCase();
  for (const n of [...STATE_NAMES_DESC, 'american samoa', 'northern mariana islands']) {
    if (low.endsWith(' ' + n) && low.length > n.length + 2) return { name: t.slice(0, t.length - n.length).trim(), state: stateAbbr(n) };
  }
  return { name: t };
}

// ---------------------------------------------------------------- a city with its state, or an area of that name
// "Houston, TX" is the city of Houston, not Houston County 180 km to the north, and not a weather zone that only
// shares the name. A name with its state and without the word County is read as a town first.
// Returns { name, state } when the text has that shape, else null.
export function townWithState(t) {
  const s = String(t || '').trim();
  if (!s || /[;]/.test(s) || parseCounty(s)) return null;
  const x = parseTown(s);
  return x.state && x.name && !/\b(county|parish|borough|zone|waters|coastal|inland|upper|lower)\b/i.test(x.name) ? { name: x.name, state: x.state } : null;
}
// The place search found g for that name in that state. It wins over the area when it is a populated place of the
// same name with at least 1,000 people, or the seat of a county or state (some seats carry no population figure).
export function cityBeatsArea(g, name) {
  if (!g || g.country_code !== 'US') return false;
  const fold = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^saint\s+/, 'st ').replace(/^st\.\s*/, 'st ').trim();
  if (fold(g.name) !== fold(name)) return false;
  const fc = String(g.feature_code || '');
  if (!/^PPL/.test(fc)) return false;
  return (g.population || 0) >= 1000 || /^PPL(A|A2|C)$/.test(fc);
}
