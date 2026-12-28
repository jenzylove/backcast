// Whole stock markets by country, from the World Bank indicator CM.MKT.LCAP.CD:
// "Market capitalization of listed domestic companies (current US$)". A year end figure.
// Country names come from the Bank's own country list. The only fixed words here are language:
// other names and demonyms people use for a country. No figure is ever written here.
import { getText } from '../../lib/http.mjs';
import { fetchJson, Cache, DAY, within } from './net.mjs';

export const INDICATOR = 'CM.MKT.LCAP.CD';
const EXTRA = ['CM.MKT.LCAP.GD.ZS', 'CM.MKT.LDOM.NO'];
const LIST_URL = 'https://api.worldbank.org/v2/country?format=json&per_page=400';
export const PAGE_URL = (iso) => `https://data.worldbank.org/indicator/${INDICATOR}?locations=${iso}`;
export const API_URL = (iso, year, ind = INDICATOR) => `https://api.worldbank.org/v2/country/${iso}/indicator/${ind}?format=json&${year ? `date=${year}` : 'mrnev=1'}`;

export const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[\u2019']s\b/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

// Other names in common use. Language only.
const ALIASES = {
  USA: ['united states of america', 'usa', 'america', 'american', 'u s', 'us of a'],
  GBR: ['uk', 'britain', 'great britain', 'british', 'england', 'english'],
  KOR: ['south korea', 'korea', 'korean', 'south korean', 'republic of korea'],
  PRK: ['north korea', 'north korean'],
  RUS: ['russia', 'russian'], VNM: ['vietnam', 'vietnamese'], TUR: ['turkey', 'turkish', 'turkiye'],
  IRN: ['iran', 'iranian'], EGY: ['egypt', 'egyptian'], CIV: ['ivory coast', 'ivorian'], CZE: ['czech republic', 'czech'],
  HKG: ['hong kong'], MAC: ['macau', 'macao'], ARE: ['uae', 'emirates', 'emirati'], COD: ['drc', 'democratic republic of the congo', 'dr congo'],
  COG: ['republic of the congo', 'congo brazzaville'], LAO: ['laos', 'lao'], SYR: ['syria', 'syrian'], BRN: ['brunei'],
  SVK: ['slovakia', 'slovak'], KGZ: ['kyrgyzstan', 'kyrgyz'], VEN: ['venezuela', 'venezuelan'], YEM: ['yemen', 'yemeni'],
  GMB: ['gambia', 'the gambia', 'gambian'], BHS: ['bahamas', 'the bahamas', 'bahamian'], FSM: ['micronesia'], SWZ: ['swaziland'],
  MKD: ['macedonia', 'macedonian'], NLD: ['holland', 'dutch'], CHE: ['swiss'], DEU: ['german'], FRA: ['french'], ESP: ['spanish'],
  SWE: ['swedish'], DNK: ['danish'], FIN: ['finnish'], POL: ['polish'], IRL: ['irish'], GRC: ['greek'], THA: ['thai'],
  PHL: ['filipino', 'philippine'], PRT: ['portuguese'], BEL: ['belgian'], NZL: ['new zealander', 'kiwi'], PER: ['peruvian'],
  ARG: ['argentine', 'argentinian'], LBN: ['lebanese'], ISL: ['icelandic'], LUX: ['luxembourgish'], KAZ: ['kazakh', 'kazakhstani'],
  BGD: ['bangladeshi'], PAK: ['pakistani'], ISR: ['israeli'], SAU: ['saudi', 'saudi arabian'], QAT: ['qatari'], KWT: ['kuwaiti'],
  OMN: ['omani'], BHR: ['bahraini'], IRQ: ['iraqi'], MAR: ['moroccan'], CHN: ['chinese', 'mainland china'], JPN: ['japanese'],
  TWN: [], MUS: ['mauritian'], BWA: ['botswanan', 'motswana'], ZAF: ['south african'], LKA: ['sri lankan'], NPL: ['nepalese', 'nepali'],
  UKR: ['ukrainian'], CRI: ['costa rican'], SLV: ['salvadoran'], TTO: ['trinidadian', 'trinidad'], MLT: ['maltese'], SEN: ['senegalese'],
  TGO: ['togolese'], GHA: ['ghanaian'], CPV: ['cape verde'], TLS: ['east timor'], PSE: ['palestine', 'palestinian'],
  MMR: ['burma'], SRB: ['serbian'], HRV: ['croatian'], CYP: ['cypriot'], JAM: ['jamaican'], CAN: ['canadian'], BRA: ['brazilian'],
  MEX: ['mexican'], CHL: ['chilean'], COL: ['colombian'], IDN: ['indonesian'], MYS: ['malaysian'], SGP: ['singaporean'],
  IND: ['indian'], AUS: ['australian', 'aussie'], NGA: ['nigerian'], KEN: ['kenyan'], TZA: ['tanzanian', 'united republic of tanzania'],
  UGA: ['ugandan'], RWA: ['rwandan'], ZMB: ['zambian'], ZWE: ['zimbabwean'], NAM: ['namibian'], TUN: ['tunisian'], DZA: ['algerian'],
  ITA: ['italian'], AUT: ['austrian'], HUN: ['hungarian'], ROU: ['romanian'], BGR: ['bulgarian'], NOR: ['norwegian'], EST: ['estonian'],
  LVA: ['latvian'], LTU: ['lithuanian'], SVN: ['slovenian'], JOR: ['jordanian'], ECU: ['ecuadorian'], URY: ['uruguayan'], PRY: ['paraguayan'],
  BOL: ['bolivian'], PAN: ['panamanian'], GTM: ['guatemalan'], HND: ['honduran'], NIC: ['nicaraguan'], ETH: ['ethiopian'], MWI: ['malawian'],
  MOZ: ['mozambican'], CMR: ['cameroonian'], BEN: ['beninese'], BFA: ['burkinabe'], MLI: ['malian'], NER: ['nigerien'], GEO: ['georgian'],
  ARM: ['armenian'], AZE: ['azerbaijani'], MNG: ['mongolian'], UZB: ['uzbek'], KHM: ['cambodian'], FJI: ['fijian'], PNG: ['papua new guinean'],
  WLD: ['world', 'global', 'worldwide', 'whole world', 'all countries'], EMU: ['eurozone', 'euro zone'], EUU: ['eu'],
  SSF: ['sub saharan africa', 'subsaharan africa'], LCN: ['latin america'], MEA: ['middle east and north africa', 'mena'],
  NAC: ['north america'], EAS: ['east asia and pacific', 'east asia'], SAS: ['south asia'], ECS: ['europe and central asia'], OED: ['oecd'],
};
// Display names for the Bank's comma forms.
const DISPLAY = { KOR: 'South Korea', PRK: 'North Korea', COD: 'the Democratic Republic of the Congo', COG: 'the Republic of the Congo', BHS: 'the Bahamas', GMB: 'the Gambia', USA: 'the United States', GBR: 'the United Kingdom', NLD: 'the Netherlands', PHL: 'the Philippines', ARE: 'the United Arab Emirates', WLD: 'the world' };
// Words that make "US", "UK" and similar short forms count only when typed in capitals.
const CAPS_ONLY = new Set(['us', 'u s', 'eu', 'uk', 'uae', 'drc', 'lao', 'mena', 'oecd']);

// Capital cities, from the same World Bank list. Used only when the text names no country: a capital stands for
// its country, and the answer says so. Names that are also common words or large cities elsewhere are left out.
const CAPITAL_ALIASES = { 'ulan bator': 'MNG', kyiv: 'UKR', 'nur sultan': 'KAZ', peking: 'CHN', washington: 'USA', 'washington dc': 'USA', delhi: 'IND', tirana: 'ALB', noumea: 'NCL', 'cape town': 'ZAF', sucre: 'BOL' };
const NOT_A_CAPITAL = new Set(['male', 'victoria', 'hamilton', 'douglas', 'san jose']);
let listP = null, index = null, byId = null, capitals = null;
async function loadList() {
  const { text } = await getText(LIST_URL, { ttlMs: 7 * DAY, timeoutMs: 15000 });
  const rows = JSON.parse(text)[1] || [];
  if (rows.length < 200) throw new Error('short list');
  const phrases = new Map(); // phrase -> Set(id)
  const add = (p, id, prio) => { p = norm(p); if (!p) return; const e = phrases.get(p); if (!e) phrases.set(p, { ids: new Set([id]), prio }); else if (prio < e.prio) phrases.set(p, { ids: new Set([id]), prio }); else if (prio === e.prio) e.ids.add(id); };
  byId = new Map();
  const caps = new Map();
  const addCap = (city, id) => { const k = norm(city); if (!k || NOT_A_CAPITAL.has(k)) return; caps.set(k, caps.has(k) && caps.get(k).id !== id ? null : { id, city: String(city).trim() }); };
  for (const r of rows) {
    const agg = (r.region && r.region.value || '').trim() === 'Aggregates';
    const name = r.name.trim();
    const short = name.split(',')[0].trim();
    byId.set(r.id, { id: r.id, iso2: r.iso2Code, name, agg, display: DISPLAY[r.id] || (agg ? name : short) });
    add(name, r.id, 0);
    if (!agg && r.capitalCity) addCap(r.capitalCity, r.id);
    if (!agg) add(name.replace(/\s*\(.*?\)\s*/g, ' '), r.id, 0);
    if (!agg) {
      add(short, r.id, 1);
      // Demonyms built by rule, weakest first so a real name always wins ("Nigerian" is Nigeria, not Niger).
      const b = norm(short);
      if (!b.includes(' ') || b.split(' ').length <= 2) {
        if (/a$/.test(b)) add(b + 'n', r.id, 2);
        if (/[^aeiouy]$/.test(b)) add(b + 'ian', r.id, 3);
        if (/[aeoy]$/.test(b)) { add(b.slice(0, -1) + 'ian', r.id, 4); add(b.slice(0, -1) + 'an', r.id, 4); add(b.slice(0, -1) + 'ese', r.id, 4); }
        if (/[^aeiouy]$/.test(b)) { add(b + 'ese', r.id, 4); add(b + 'i', r.id, 4); }
      }
    }
  }
  for (const [id, list] of Object.entries(ALIASES)) for (const p of list) add(p, id, -1);
  // A phrase that points at two places is dropped (for example "congo" or "virgin islands").
  index = new Map();
  for (const [p, e] of phrases) if (e.ids.size === 1) index.set(p, [...e.ids][0]);
  for (const [k, id] of Object.entries(CAPITAL_ALIASES)) if (byId.has(id)) caps.set(k, { id, city: k.replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/ Dc$/, ' DC') });
  // A capital that is also the name of a place in the list is not needed here: the place wins.
  capitals = new Map([...caps].filter(([k, v]) => v && !index.has(k)));
  return true;
}
export async function warmMarkets() { if (!listP) listP = loadList().catch((e) => { listP = null; throw e; }); return listP; }
export async function listReady() { try { await warmMarkets(); return true; } catch { return false; } }
export const place = (id) => byId && byId.get(id);

// A capital city named in the text. With sentence: false the whole text must be the city (a trailing word such as
// "city" is allowed). With sentence: true the city may sit inside a question, written with a capital letter.
// -> { id, city } | null
export function findCapital(raw, { sentence = false } = {}) {
  if (!capitals) return null;
  const text = String(raw || '');
  if (!sentence) {
    const k = norm(text.replace(/\([^()]*\)/g, ' '));
    return capitals.get(k) || capitals.get(k.replace(/^(the )?city of /, '')) || capitals.get(k.replace(/ city$/, '')) || null;
  }
  let best = null;
  for (const m of text.matchAll(/\b(?:\p{Lu}[\p{L}'\u2019.-]*)(?:[ -]\p{Lu}[\p{L}'\u2019.-]*){0,3}/gu)) {
    const words = m[0].split(/[ ]/);
    for (let a = 0; a < words.length; a++) for (let b = words.length; b > a; b--) {
      const hit = capitals.get(norm(words.slice(a, b).join(' ')));
      if (hit && (!best || norm(hit.city).length > norm(best.city).length)) best = hit;
    }
  }
  return best;
}

// Finds a country or Bank group in the text. Longest phrase wins.
// opts.codes: also accept ISO codes typed in capitals (only when the text clearly asks about a market).
// -> { id, phrase, start, end, whole } | null ; whole is true when the place is the entire text.
export function findPlace(raw, { codes = false } = {}) {
  if (!index) return null;
  const original = String(raw || '').replace(/\bU\.S\.A?\.?/g, 'US').replace(/\bU\.K\.?/g, 'UK');
  const words = norm(original).split(' ').filter(Boolean);
  const capsWords = new Set(original.split(/[^A-Za-z]+/).filter((w) => w.length >= 2 && w === w.toUpperCase()).map((w) => w.toLowerCase()));
  let best = null;
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(6, words.length - i); n >= 1; n--) {
      const p = words.slice(i, i + n).join(' ');
      let id = index.get(p);
      if (id && CAPS_ONLY.has(p) && !capsWords.has(p.replace(' ', ''))) id = null;
      if (!id && codes && n === 1 && capsWords.has(p)) {
        const up = p.toUpperCase();
        if (up.length === 3 && byId.has(up) && !byId.get(up).agg) id = up;
        else if (up.length === 2) for (const v of byId.values()) if (!v.agg && v.iso2 === up) { id = v.id; break; }
      }
      if (id && (!best || n > best.n)) best = { id, n, start: i, phrase: p };
      if (id) break;
    }
  }
  if (!best) return null;
  const rest = words.filter((_, k) => k < best.start || k >= best.start + best.n).filter((w) => !['the', 'of', 'in', 'for', 'what', 'is', 'whole', 'entire', 'country'].includes(w));
  return { id: best.id, phrase: best.phrase, whole: rest.length === 0, restWords: rest };
}

// ---- the whole series, kept in memory ----
// One read of every country and year for an indicator, kept a day and read again in the background after that.
// Answers then come from memory, so a slow moment at the Bank's API does not slow or fail an answer.
// A place that is not in the read at all falls back to the single request below.
const ALL_URL = (ind) => `https://api.worldbank.org/v2/country/all/indicator/${ind}?format=json&per_page=20000`;
const bulk = new Map(); // indicator -> { at, updated, byIso: Map(iso3 -> Map(year -> value)) }
const bulkLoading = new Map();
function loadBulk(ind) {
  if (bulkLoading.has(ind)) return bulkLoading.get(ind);
  const p = (async () => {
    const { text } = await getText(ALL_URL(ind), { ttlMs: 6 * 3600000, timeoutMs: 25000 });
    const json = JSON.parse(text);
    if (!Array.isArray(json) || !Array.isArray(json[1]) || (json[0].pages || 1) > 1) throw new Error('wb whole series unreadable');
    const byIso = new Map();
    for (const r of json[1]) {
      if (!r || !r.countryiso3code) continue;
      let m = byIso.get(r.countryiso3code);
      if (!m) byIso.set(r.countryiso3code, (m = new Map()));
      if (typeof r.value === 'number') m.set(+r.date, r.value);
    }
    if (byIso.size < 100) throw new Error('wb whole series short');
    const v = { at: Date.now(), updated: json[0].lastupdated || null, byIso };
    bulk.set(ind, v);
    return v;
  })().finally(() => bulkLoading.delete(ind));
  bulkLoading.set(ind, p);
  return p;
}
function fromBulk(iso, year, ind) {
  const b = bulk.get(ind);
  if (!b) return null;
  if (Date.now() - b.at > DAY) loadBulk(ind).catch(() => {});
  const m = b.byIso.get(iso);
  if (!m) return null;
  const url = API_URL(iso, year, ind);
  if (year) return m.has(+year) ? { value: m.get(+year), year: +year, updated: b.updated, url } : { none: true, url, updated: b.updated };
  if (!m.size) return { none: true, url, updated: b.updated };
  const latest = Math.max(...m.keys());
  return { value: m.get(latest), year: latest, updated: b.updated, url };
}
// Run at start up, after the country list.
export async function warmMarketData() {
  await Promise.allSettled([INDICATOR, ...EXTRA].map((ind) => loadBulk(ind)));
}

const memo = new Cache(400, 6 * 3600000);
async function wbRow(iso, year, ind = INDICATOR) {
  const held = fromBulk(iso, year, ind);
  if (held) return held;
  const url = API_URL(iso, year, ind);
  const hit = memo.get(url);
  if (hit) return hit;
  // One quick second try: the Bank's API now and then stalls on a single request.
  let got;
  try { got = await fetchJson(url, 4000); } catch { got = null; }
  if (!got || (got.status >= 500)) got = await fetchJson(url, 4000);
  const { status, json } = got;
  if (status !== 200 || !Array.isArray(json)) { const e = new Error('wb ' + status); e.unreachable = status !== 400; throw e; }
  const meta = json[0] || {};
  if (meta.message) return memo.set(url, { none: true, url });
  const row = (json[1] || []).find((r) => typeof r.value === 'number');
  return memo.set(url, row ? { value: row.value, year: +row.date, name: row.country.value, updated: meta.lastupdated || null, url } : { none: true, url, updated: meta.lastupdated || null });
}

// -> { ok: true, value, year, updated, url, extra: { pctGdp, listed } } | { ok: false, reason, latestYear? }
export async function marketValue(iso, year) {
  const extrasP = Promise.all(EXTRA.map((ind) => wbRow(iso, year, ind).catch(() => null)));
  let main;
  try { main = await wbRow(iso, year); } catch (e) { return { ok: false, reason: 'unreachable' }; }
  if (main.none) {
    if (!year) return { ok: false, reason: 'no_value' };
    let latest = null;
    try { latest = await wbRow(iso, null); } catch { /* fine */ }
    return { ok: false, reason: 'no_value_year', latestYear: latest && !latest.none ? latest.year : null };
  }
  const ex = (await within(extrasP, 1500)) || [];
  const pick = (r) => (r && !r.none && r.year === main.year ? r.value : null);
  return { ok: true, value: main.value, year: main.year, updated: main.updated, url: main.url, extra: { pctGdp: pick(ex[0]), listed: pick(ex[1]) } };
}
