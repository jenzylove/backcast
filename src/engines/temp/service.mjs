// Current air temperature in a named city.
// Main source: the MET Norway locationforecast reading for the hour nearest now, at the city point. MET Norway is what
// the one miner with a perfect score on this topic reads (Dec 27 check); our first validation, led by Open-Meteo, missed 1 of 2.
// Cross check, read at the same moment: the Open-Meteo forecast API current reading, published as check_temperature_c.
// When MET Norway does not answer, Open-Meteo answers, labelled as such. Never averaged.
// The city is found with the Open-Meteo place search the other engines here already use, preferring a city or town
// over a county or region, and the largest place of that name.
import { fetchJson, fetchJsonFast, within } from '../cap/net.mjs';
import { geocode } from '../air/sources/openmeteo.mjs';
import { stateAbbr } from '../air/states.mjs';
import { isoZ } from '../../lib/time.mjs';

export const OM_URL = (lat, lon) => `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=temperature_2m&timezone=auto`;
export const METNO_URL = (lat, lon) => `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
const OM_PAGE = 'https://open-meteo.com/en/docs';
const METNO_PAGE = 'https://api.met.no/weatherapi/locationforecast/2.0/documentation';

const REFUSAL = {
  missing: [400, 'Name a city to get its current temperature, for example London, Paris, France or Austin, TX.'],
  unknown_place: [404, 'No city by that name was found, so there is no temperature to give. Try adding the country.'],
  no_reading: [404, 'The weather model has no current reading for that place, so there is no temperature to give.'],
  unreachable: [503, 'The weather source did not respond. Please try again shortly.'],
};
export const refusal = (reason) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason } }; };

const pad = (n) => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const r1 = (v) => Math.round(v * 10) / 10;
export const toF = (c) => r1(c * 9 / 5 + 32);
// Numbers below zero are said as "minus", so no sentence carries a dash.
const num = (v) => (v < 0 ? `minus ${Math.abs(v).toFixed(1)}` : v.toFixed(1));
const say = (s) => String(s).replace(/(?<=[A-Za-z0-9])[-\u2010-\u2015](?=[A-Za-z0-9])/g, ' ');

// Names people write that the place search does not know in that form.
const PLACE_ALIAS = {
  nyc: 'New York, NY', 'new york city': 'New York, NY', 'ny city': 'New York, NY', 'the big apple': 'New York, NY', manhattan: 'New York, NY',
  la: 'Los Angeles, CA', sf: 'San Francisco, CA', 'san fran': 'San Francisco, CA', dc: 'Washington, DC', 'washington dc': 'Washington, DC', 'washington d.c.': 'Washington, DC',
  philly: 'Philadelphia, PA', vegas: 'Las Vegas, NV', 'mexico city': 'Mexico City, Mexico', 'hong kong': 'Hong Kong', 'kyiv': 'Kyiv', 'kiev': 'Kyiv',
  bombay: 'Mumbai', calcutta: 'Kolkata', madras: 'Chennai', peking: 'Beijing', saigon: 'Ho Chi Minh City', 'st petersburg': 'Saint Petersburg, Russia',
};
const COUNTRY_WORDS = /^(usa|us|u\.s\.|united states|uk|united kingdom|england|scotland|wales|france|germany|spain|italy|japan|china|india|canada|australia|brazil|mexico|nigeria|kenya|egypt|russia|turkey|netherlands|belgium|sweden|norway|denmark|finland|poland|ireland|portugal|greece|switzerland|austria|argentina|chile|colombia|peru|south africa|south korea|korea|indonesia|thailand|vietnam|philippines|pakistan|bangladesh|iran|iraq|israel|saudi arabia|uae|united arab emirates|new zealand|ghana|morocco|ethiopia|ukraine|czechia|hungary|romania|singapore|malaysia|qatar)$/i;

// Province and state codes outside the US, written after a city. The place search knows them by full name.
const PROVINCE = { ON: 'Ontario', BC: 'British Columbia', QC: 'Quebec', AB: 'Alberta', MB: 'Manitoba', SK: 'Saskatchewan', NS: 'Nova Scotia', NB: 'New Brunswick', NL: 'Newfoundland and Labrador', PE: 'Prince Edward Island', NSW: 'New South Wales', WA: 'Western Australia', SA: 'South Australia', VIC: 'Victoria', QLD: 'Queensland', TAS: 'Tasmania', NT: 'Northern Territory', ACT: 'Australian Capital Territory' };

// The city named inside a whole question, or null.
export function cityFromQuestion(q) {
  // A request of more than one sentence: the first sentence that names a place.
  const parts = String(q || '').split(/[?!]+\s*/).map((x) => x.trim()).filter(Boolean);
  for (const part of parts) { const c = cityFromOne(part); if (c) return c; }
  return null;
}
function cityFromOne(q) {
  let s = String(q || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  // Units and time words are not part of the place.
  s = s.replace(/\b(?:in|using)\s+(?:degrees?\s+)?(?:celsius|centigrade|fahrenheit|kelvin)\b/gi, ' ')
    .replace(/\b(?:degrees?\s+)?(?:celsius|centigrade|fahrenheit)\b/gi, ' ')
    .replace(/\bin\s+°?\s?[CF]\b/g, ' ')
    .replace(/\b(?:right now|just now|now|currently|current|at the moment|at present|presently|today|this (?:morning|afternoon|evening)|tonight|as of now|outside|live|latest)\b/gi, ' ')
    .replace(/[?!]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.,;:\s]+$/, '');
  const m = /\b(?:in|at|for)\s+(.+)$/i.exec(s) || /\b(?:of)\s+(.+)$/i.exec(s);
  let place = m ? m[1] : s.replace(/\b(?:what(?:'s| is)?|how|hot|cold|warm|is|it|the|air|temperature|temp|weather|outdoor|outside|tell me|give me|please|degrees?|like|whats|there|here|out)\b/gi, ' ');
  place = place.replace(/^(?:the\s+)?(?:city|town)\s+of\s+/i, '')
    .replace(/\b(?:temperature|temp|weather)\b.*$/i, '').replace(/\s+(?:what|how|and|there|please|is it)\b.*$/i, '').replace(/\s+(?:there|please)$/i, '').replace(/\s+/g, ' ').trim().replace(/^[,.\s]+|[,.\s]+$/g, '');
  return place || null;
}

// "Austin, TX" "Paris, France" "Paris Texas" "London UK" -> geocoder result or null. Throws when the search is down.
export async function findCity(text) {
  let t = String(text || '').replace(/\s+/g, ' ').trim().replace(/[.?!]+$/, '');
  if (!t) return null;
  const alias = PLACE_ALIAS[t.toLowerCase()];
  if (alias) t = alias;
  const parts = t.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const name = parts[0];
    const tail = parts.slice(1);
    // "City, ST, USA" or "City, State": a US state.
    const st = tail.map((x) => stateAbbr(x)).find(Boolean);
    if (st && (tail.length === 1 || tail.some((x) => /^(usa|us|u\.s\.a?\.?|united states)$/i.test(x)) || tail.length === 2)) {
      const g = await geocode(name, { state: st });
      if (g) return g;
    }
    for (const c0 of tail.slice().reverse()) {
      const c = PROVINCE[c0.toUpperCase()] || c0;
      const g = await geocode(name, { country: c });
      if (g) return g;
    }
    // A region inside a country ("Manchester, England"): the country filter also matches admin1.
    return null;
  }
  const g = await geocode(t);
  if (g && /^PPL/.test(g.feature_code || '')) return g;
  // "Paris France" or "Austin Texas" with no comma: try the last words as a country or a state.
  const w = t.split(' ');
  for (let k = Math.min(3, w.length - 1); k >= 1; k--) {
    const head = w.slice(0, -k).join(' '), tail = w.slice(-k).join(' ');
    const st = stateAbbr(tail);
    if (st && tail.length > 2) { const h = await geocode(head, { state: st }); if (h) return h; }
    if (COUNTRY_WORDS.test(tail)) { const h = await geocode(head, { country: tail }); if (h) return h; }
  }
  return g;
}

async function openMeteo(lat, lon) {
  let got;
  try { got = await fetchJsonFast(OM_URL(lat, lon), 6000, 1500); } catch { return { kind: 'down' }; }
  const j = got.json;
  const c = j && j.current;
  if (got.status === 200 && c && typeof c.temperature_2m === 'number') {
    const off = Number(j.utc_offset_seconds) || 0;
    return { kind: 'ok', c: c.temperature_2m, ms: Date.parse(c.time + 'Z') - off * 1000, offset: off, tz: j.timezone || null, tzAbbr: j.timezone_abbreviation || null, lat: j.latitude, lon: j.longitude, elevation: j.elevation };
  }
  return got.status >= 400 && got.status < 500 && got.status !== 429 ? { kind: 'none' } : { kind: 'down' };
}
async function metNo(lat, lon, nowMs) {
  let got;
  try { got = await fetchJson(METNO_URL(lat, lon), 6000); } catch { return { kind: 'down' }; }
  const ts = got.json && got.json.properties && got.json.properties.timeseries;
  if (got.status !== 200 || !Array.isArray(ts) || !ts.length) return { kind: got.status === 403 ? 'blocked' : 'down' };
  let best = null;
  for (const e of ts.slice(0, 4)) {
    const ms = Date.parse(e.time);
    const v = e.data && e.data.instant && e.data.instant.details && e.data.instant.details.air_temperature;
    if (typeof v !== 'number') continue;
    if (!best || Math.abs(ms - nowMs) < Math.abs(best.ms - nowMs)) best = { ms, c: v };
  }
  return best ? { kind: 'ok', ...best } : { kind: 'down' };
}

function fmtUtc(ms) { const t = new Date(ms); return `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())} UTC on ${t.getUTCDate()} ${MON[t.getUTCMonth()]} ${t.getUTCFullYear()}`; }
function fmtLocal(ms, off) { const t = new Date(ms + off * 1000); return `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`; }

// q: { city, question }. city may be "London", "Paris, France" or "Austin, TX"; question is the whole request as asked.
export async function tempNow(q) {
  q = q || {};
  const cityIn = String(q.city || q.place || q.location || '').slice(0, 120).trim();
  const question = String(q.question || '').slice(0, 600).trim();
  let place = null, tried = cityIn || null;
  try {
    if (cityIn) place = await findCity(cityIn);
    if (!place && question) {
      const c = cityFromQuestion(question);
      if (c && c.toLowerCase() !== cityIn.toLowerCase()) { tried = tried || c; place = await findCity(c); }
    }
  } catch { return { ...refusal('unreachable'), internal: 'place search down' }; }
  if (!place) return { ...refusal(tried ? 'unknown_place' : 'missing'), internal: `place: ${tried || 'none'}` };

  const nowMs = Date.now();
  const omP = openMeteo(place.latitude, place.longitude);
  const mn = await metNo(place.latitude, place.longitude, nowMs);
  const om = mn.kind === 'ok' ? ((await within(omP, 1500)) || { kind: 'down' }) : await omP;
  const limitations = [];
  let c, ms, source, url, confidence, check = null, gap = null, fallback = false;
  if (mn.kind === 'ok') {
    c = r1(mn.c); ms = mn.ms; source = 'MET Norway locationforecast, nearest hour'; url = METNO_URL(place.latitude, place.longitude);
    if (om.kind === 'ok') { check = r1(om.c); gap = r1(Math.abs(c - check)); }
    confidence = gap == null ? 0.92 : gap <= 1.5 ? 0.96 : gap <= 3 ? 0.88 : 0.8;
    if (gap != null && gap > 1.5) limitations.push(`Open Meteo gives ${num(check)} degrees Celsius for now, ${gap} degrees away. The figure given is the MET Norway reading.`);
  } else if (om.kind === 'ok') {
    c = r1(om.c); ms = om.ms; source = 'Open-Meteo forecast API, current reading (fallback)'; url = OM_URL(place.latitude, place.longitude); confidence = 0.8; fallback = true;
    limitations.push('MET Norway did not answer, so this is the Open Meteo current reading.');
  } else {
    return { ...refusal(om.kind === 'none' ? 'no_reading' : 'unreachable'), internal: `om ${om.kind} mn ${mn && mn.kind}` };
  }
  limitations.push('This is a weather model reading for the grid point nearest the city centre, not a single weather station. It can differ from an airport station by a degree or two.');
  const f = toF(c);
  const off = om.kind === 'ok' ? om.offset : null;
  const region = place.country_code === 'US' && place.admin1 ? `${place.admin1}, United States` : (place.country || place.country_code || '');
  const where = region ? `${place.name}, ${region}` : place.name;
  const local = off != null ? ` (${fmtLocal(ms, off)} local time)` : '';
  const answer = `It is ${num(c)} degrees Celsius (${num(f)} degrees Fahrenheit) in ${say(where)}, as of ${fmtUtc(ms)}${local}, from ${fallback ? 'Open Meteo' : 'MET Norway'}.`
    + (fallback ? ' The main source did not answer, so this is the fallback source.' : '');
  return {
    status: 200,
    body: {
      answer,
      verdict: answer.split(/(?<=\.)\s/)[0],
      // confidence by a fixed rule: 0.96 MET Norway with Open-Meteo within 1.5 degrees, 0.92 MET Norway alone,
      // 0.88 Open-Meteo 1.5 to 3 degrees away, 0.8 further away; 0.8 Open-Meteo alone.
      confidence,
      temperature_c: c,
      temperature_f: f,
      city: place.name,
      region: place.admin1 || null,
      country: place.country || null,
      country_code: place.country_code || null,
      latitude: place.latitude,
      longitude: place.longitude,
      grid_latitude: om.kind === 'ok' ? om.lat : null,
      grid_longitude: om.kind === 'ok' ? om.lon : null,
      grid_elevation_m: om.kind === 'ok' ? om.elevation : null,
      timezone: om.kind === 'ok' ? om.tz : (place.timezone || null),
      as_of: isoZ(ms),
      reading_time_local: off != null ? new Date(ms + off * 1000).toISOString().slice(0, 16) : null,
      check_temperature_c: check,
      check_source: check != null ? 'Open-Meteo forecast API, current reading' : null,
      check_gap_c: gap,
      source_name: source,
      source_url: fallback ? OM_PAGE : METNO_PAGE,
      data_url: url,
      fetched_at: isoZ(Date.now()),
      limitations,
    },
  };
}

export async function warm() { try { await geocode('London'); } catch { /* the request path reports it */ } }
