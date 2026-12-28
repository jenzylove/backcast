// Past weather for a place and a day: the daily high, low, precipitation and weather code from the
// Open-Meteo historical weather API (ERA5 reanalysis family, its default model choice), for the place's own
// local day. Days the archive does not hold yet are read from the Open-Meteo forecast API's past days and
// labelled as a recent analysis. Today and later days inside the forecast range are answered as a forecast
// and said to be one. Nothing is estimated, averaged or filled in. Public texts never repeat what was asked.
// Docs: https://open-meteo.com/en/docs/historical-weather-api and https://open-meteo.com/en/docs
import { getJson, DAY } from '../../lib/http.mjs';
import { localDateStr } from '../../lib/time.mjs';
import { geocode, foldName } from '../air/sources/openmeteo.mjs';
import { readDate, readCoords, readPlace, splitHint } from './parse.mjs';
import { readClaim, checkClaim, checkSentence, RULES } from './claim.mjs';

const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const DAILY = 'temperature_2m_max,temperature_2m_min,temperature_2m_mean,precipitation_sum,weather_code,wind_speed_10m_max,wind_gusts_10m_max';
const FIRST_DAY = '1940-01-01';
const HORIZON_DAYS = 15; // the forecast API gives 16 days: today and the 15 after it
const FETCH_MS = 8000;
// Archive days within this many days of today come from the latest weather analysis, not yet ERA5.
const RECENT_DAYS = 6;

export const SOURCES = {
  archive: { name: 'Open-Meteo historical weather API (ERA5 reanalysis, default model choice)', page: 'https://open-meteo.com/en/docs/historical-weather-api' },
  era5: { name: 'Open-Meteo historical weather API (ERA5 reanalysis alone)', page: 'https://open-meteo.com/en/docs/historical-weather-api' },
  forecast: { name: 'Open-Meteo forecast API (default model choice)', page: 'https://open-meteo.com/en/docs' },
};

// Confidence is a fixed rule on the kind of figure, never set by feel:
// reanalysis 0.9, recent analysis (may still be revised) 0.8, forecast for today 0.6,
// forecast 1 to 3 days ahead 0.5, forecast 4 to 15 days ahead 0.35.
function confidenceOf(basis, lead) {
  if (basis === 'reanalysis') return 0.9;
  if (basis === 'recent analysis') return 0.8;
  return lead <= 0 ? 0.6 : lead <= 3 ? 0.5 : 0.35;
}

const REFUSAL = {
  missing: [400, 'Name a place and a past date, for example London on 2026-11-12.'],
  missing_place: [400, 'Name the place, for example a city, a city with its state or country, or a latitude and longitude.'],
  missing_date: [400, 'Give the date to check, for example 2026-11-12 or 12 November 2026.'],
  bad_date: [400, 'The date could not be read, so please give it as year, month and day, for example 2026-11-12.'],
  bad_coords: [400, 'Those coordinates are out of range, so please give a latitude from 90 south to 90 north and a longitude from 180 west to 180 east.'],
  unknown_place: [404, 'That place could not be found, so please check the spelling or add the state or country.'],
  ambiguous_place: [404, 'More than one large place has that name, so please add the state or country.'],
  before_record: [404, 'The weather record read here starts on 1 Jan 1940, so earlier days cannot be given.'],
  beyond_horizon: [404, 'That day is more than 15 days ahead, so there is no record and no forecast for it yet.'],
  no_value: [404, 'The record holds no daily high for that place and day.'],
  unreachable: [503, 'The weather data service did not respond, so please try again shortly.'],
};
const refuse = (reason, internal, sentence) => {
  const [status, error] = REFUSAL[reason] || REFUSAL.no_value;
  return { status, body: { error: sentence || error, reason }, internal };
};

// WMO weather interpretation codes, as Open-Meteo publishes them, in plain words.
const WMO = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'moderate drizzle', 55: 'heavy drizzle', 56: 'light freezing drizzle', 57: 'heavy freezing drizzle',
  61: 'light rain', 63: 'moderate rain', 65: 'heavy rain', 66: 'light freezing rain', 67: 'heavy freezing rain',
  71: 'light snow', 73: 'moderate snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'light rain showers', 81: 'moderate rain showers', 82: 'violent rain showers', 85: 'light snow showers', 86: 'heavy snow showers',
  95: 'thunderstorm', 96: 'thunderstorm with light hail', 99: 'thunderstorm with heavy hail',
};
export const conditionOf = (code) => (code == null ? null : WMO[code] || null);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };
const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
// Numbers as the source gives them. A minus sign is written as a word so the sentence carries no dash.
const deg = (v) => (v < 0 ? `minus ${Math.abs(v)}` : String(v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Repeated reads of the same address share one request.
const inflight = new Map();
async function readJson(url, ttlMs) {
  if (inflight.has(url)) return inflight.get(url);
  const p = getJson(url, { ttlMs, timeoutMs: FETCH_MS }).then((r) => r.json).finally(() => inflight.delete(url));
  inflight.set(url, p);
  return p;
}
class Down extends Error {}
async function fetchOrStatus(url, ttlMs) {
  try { return { json: await readJson(url, ttlMs) }; } catch (e) {
    if (e && e.status === 400) return { rangeError: true };
    throw new Down(e && e.message);
  }
}

// ---------------------------------------------------------------- place
const label = (g) => {
  const parts = [g.name];
  if (g.admin1 && foldName(g.admin1) !== foldName(g.name) && !foldName(g.admin1).startsWith(foldName(g.name) + ' ')) parts.push(g.admin1);
  if (g.country && foldName(g.country) !== foldName(g.name)) parts.push(g.country);
  return parts.join(', ');
};
const geoPlace = (g, how) => ({ name: label(g), latitude: g.latitude, longitude: g.longitude, timezone: g.timezone || null, how, country_code: g.country_code || null });

// With no state or country given, the place search's own first result is used, because that is the point
// any caller of the same search gets. A name shared by another populated place of at least half its size,
// in another state or country, is still answered for the first match: the answer names the place in full,
// the notes name the others, and the confidence drops by 0.1.
async function plainSearch(name) {
  const url = `${GEO}?name=${encodeURIComponent(name)}&count=20&language=en&format=json`;
  let json;
  try { ({ json } = await getJson(url, { ttlMs: 30 * DAY, timeoutMs: 12000 })); } catch (e) { throw new Down(e && e.message); }
  const list = json.results || [];
  if (!list.length) {
    // The shared search also tries "St" and "Saint" spellings.
    const g = await geocode(name).catch((e) => { throw new Down(e && e.message); });
    return g ? { place: g } : { none: true };
  }
  const first = list[0], fp = first.population || 0;
  const rivals = list.slice(1).filter((r) => /^PPL/.test(r.feature_code || '') && foldName(r.name) === foldName(name)
    && (r.country_code !== first.country_code || (r.admin1 || '') !== (first.admin1 || ''))
    && (r.population || 0) > 0 && (r.population || 0) >= 0.5 * fp);
  if (rivals.length) return { ambiguous: [first, ...rivals].slice(0, 3) };
  return { place: first };
}

// "Phoenix airport", "Denver International Airport": the airport of a big city is read as that city (100,000 people
// or more, named exactly so), never a small airfield of the same name elsewhere. The answer says so.
const AIRPORT_RX = /^(.+?)\s+(?:(?:international|intl\.?|regional|municipal)\s+)?airport$/i;
const airportNote = (g) => `The airport was read as the airport of ${label(g)}, so the figures are for that city's area.`;
// Airports known by a name that is not their city's. Language only: the name people use, and the city it serves.
const AIRPORT_CITY = {
  heathrow: 'London', gatwick: 'London', stansted: 'London', 'london heathrow': 'London', 'london gatwick': 'London',
  jfk: 'New York', 'john f kennedy': 'New York', kennedy: 'New York', laguardia: 'New York', 'la guardia': 'New York',
  'o hare': 'Chicago', ohare: 'Chicago', 'chicago o hare': 'Chicago', midway: 'Chicago', lax: 'Los Angeles', sfo: 'San Francisco',
  'sky harbor': 'Phoenix', 'phoenix sky harbor': 'Phoenix', hartsfield: 'Atlanta', 'hartsfield jackson': 'Atlanta', logan: 'Boston',
  dulles: 'Washington', 'reagan national': 'Washington', 'sea tac': 'Seattle', seatac: 'Seattle', dfw: 'Dallas', 'love field': 'Dallas',
  'george bush': 'Houston', hobby: 'Houston', mccarran: 'Las Vegas', 'harry reid': 'Las Vegas', pearson: 'Toronto', 'toronto pearson': 'Toronto',
  schiphol: 'Amsterdam', 'charles de gaulle': 'Paris', cdg: 'Paris', orly: 'Paris', changi: 'Singapore', narita: 'Tokyo', haneda: 'Tokyo',
  incheon: 'Seoul', barajas: 'Madrid', fiumicino: 'Rome', 'kingsford smith': 'Sydney', tullamarine: 'Melbourne', 'o r tambo': 'Johannesburg',
  'or tambo': 'Johannesburg', 'murtala muhammed': 'Lagos', 'jomo kenyatta': 'Nairobi', kotoka: 'Accra', bole: 'Addis Ababa',
  'indira gandhi': 'Delhi', 'chhatrapati shivaji': 'Mumbai', suvarnabhumi: 'Bangkok', 'ben gurion': 'Tel Aviv', 'el dorado': 'Bogota',
  'benito juarez': 'Mexico City', guarulhos: 'Sao Paulo', ezeiza: 'Buenos Aires', hamad: 'Doha', 'king shaka': 'Durban', 'cape town': 'Cape Town',
};

async function resolvePlace(text) {
  const c = readCoords(text);
  if (c && c.bad) return { refuse: 'bad_coords' };
  if (c && c.text.replace(/[\s,]/g, '').length >= text.replace(/[\s,]/g, '').length - 2) {
    return { place: { name: `latitude ${c.lat}, longitude ${c.lon}`, latitude: c.lat, longitude: c.lon, timezone: null, how: 'coordinates' } };
  }
  const { name, hints, loose } = splitHint(text);
  if (!name) return { refuse: 'missing_place' };
  if (hints.length) {
    for (const h of hints) {
      let g;
      const air = AIRPORT_RX.exec(name);
      try { g = await geocode(name, h); if (!g && air) g = await geocode(air[1], h); } catch (e) { throw new Down(e && e.message); }
      if (g) return { place: geoPlace(g, h.state ? 'search with state' : 'search with country') };
    }
    // "Sierra Nevada" read as a city in Nevada: try the whole text as one name.
    if (loose) { const r = await plainSearch(text); if (r.place) return { place: geoPlace(r.place, 'search') }; }
    return { refuse: 'unknown_place', internal: 'no match with the hint' };
  }
  const air = AIRPORT_RX.exec(name);
  if (air) {
    const key = foldName(air[1]).replace(/[^a-z0-9]+/g, ' ').trim();
    const city = AIRPORT_CITY[key];
    const c = await plainSearch(city || air[1]);
    const g = c.place || (c.ambiguous && c.ambiguous[0]) || null;
    if (g && (g.population || 0) >= 100000 && foldName(g.name) === foldName(city || air[1])) return { place: { ...geoPlace(g, 'search'), shared: airportNote(g) } };
  }
  let r = await plainSearch(name);
  if (r.none) {
    // "Paris France" with no comma: try the last word or two as the country.
    const w = name.split(/\s+/);
    for (let k = 1; k <= 2 && w.length > k; k++) {
      let g;
      try { g = await geocode(w.slice(0, -k).join(' '), { country: w.slice(-k).join(' ') }); } catch (e) { throw new Down(e && e.message); }
      if (g) return { place: geoPlace(g, 'search with country') };
    }
    return { refuse: 'unknown_place', internal: 'search had no result' };
  }
  if (r.ambiguous) {
    // The first match of the place search is answered, named in full, and the other places are named beside it.
    const opts = r.ambiguous.slice(1).map((g) => `${g.name}, ${g.country_code === 'US' && g.admin1 ? g.admin1 : g.country || g.admin1 || g.country_code}`);
    const list = opts.length === 1 ? opts[0] : `${opts.slice(0, -1).join(', ')} and ${opts[opts.length - 1]}`;
    return { place: { ...geoPlace(r.ambiguous[0], 'search'), shared: `Other large places share this name, such as ${list}, so add the state or country if another one was meant.` } };
  }
  return { place: geoPlace(r.place, 'search') };
}

// ---------------------------------------------------------------- reading
const archiveUrl = (p, d, model) => `${ARCHIVE}?latitude=${p.latitude}&longitude=${p.longitude}&start_date=${d}&end_date=${d}&daily=${DAILY}&timezone=auto${model ? `&models=${model}` : ''}`;
// A question that names ERA5 itself, and not the archive or its provider, asks for that one model. The archive's
// own default mixes ERA5 with finer models, and the two can differ by several degrees in mountains and at the coast.
const namesEra5 = (q) => /\bERA[\s-]?5\b/i.test(q) && !/\bERA[\s-]?5[\s-]?Land\b/i.test(q) && !/\barchive\b|\bOpen[\s-]?Meteo\b/i.test(q);
const forecastUrl = (p, pastDays) => `${FORECAST}?latitude=${p.latitude}&longitude=${p.longitude}&past_days=${pastDays}&forecast_days=16&daily=${DAILY}&timezone=auto`;

function rowOf(json, date) {
  const d = json && json.daily;
  const i = d && Array.isArray(d.time) ? d.time.indexOf(date) : -1;
  if (i < 0) return null;
  return {
    max: num(d.temperature_2m_max?.[i]), min: num(d.temperature_2m_min?.[i]), mean: num(d.temperature_2m_mean?.[i]),
    precip: num(d.precipitation_sum?.[i]), code: num(d.weather_code?.[i]),
    wind: num(d.wind_speed_10m_max?.[i]), gust: num(d.wind_gusts_10m_max?.[i]),
  };
}

// ---------------------------------------------------------------- entry
function fieldsOf(q) {
  const s = (k) => (typeof q[k] === 'string' ? q[k] : q[k] == null ? '' : String(q[k])).trim();
  const question = [s('question'), s('query'), s('prompt'), s('q'), s('text')].find(Boolean) || '';
  let location = s('location') || s('place') || s('city');
  if (!location && s('latitude') && s('longitude')) location = `${s('latitude')}, ${s('longitude')}`;
  // The forecast or claim to check may come in a field of its own. It is read with the question as one text.
  const said = [s('claim'), s('forecast'), s('prediction'), s('statement')].filter(Boolean)
    .map((x) => (/\b(forecast|predict|claim|expected|said|would|will)/i.test(x) ? x : `The forecast said ${x}`));
  const claimText = [question, ...said.map((x) => (/[.?!]$/.test(x) ? x : `${x}.`))].filter(Boolean).join(' ').slice(0, 800);
  return { question: question.slice(0, 800), location: location.slice(0, 200), date: s('date').slice(0, 80), claimText };
}

// q: { location, date, question (or query, prompt, q, text), place, city, latitude, longitude }
// The separate fields win over the question. If they lead to a refusal and the question was also given,
// the question is read once more on its own.
export async function pastWeather(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const f = fieldsOf(q);
  let r;
  try { r = await answerOnce(f, nowMs); } catch (e) { r = refuse('unreachable', `threw: ${e && e.message}`); }
  if (r.status !== 200 && r.status < 500 && f.question && (f.location || f.date)) {
    let r2;
    try { r2 = await answerOnce({ question: f.question, location: '', date: '', claimText: f.claimText }, nowMs); } catch { r2 = null; }
    if (r2 && r2.status === 200) return { ...r2, internal: `${r2.internal}; fields refused (${r.body.reason}), answered from question` };
  }
  return r;
}

async function answerOnce(f, nowMs) {
  if (!f.question && !f.location && !f.date) return refuse('missing', 'empty request');
  // Date: the date field wins, else the question, else the location field.
  let date = null, rest = f.question;
  if (f.question) ({ date, rest } = readDate(f.question));
  if (f.date) {
    const d = readDate(f.date).date;
    if (!d) return refuse('bad_date', 'date field unreadable');
    date = d;
  }
  let locText = f.location;
  if (locText) { const x = readDate(locText); if (x.date) { if (!date) date = x.date; locText = x.rest; } }
  if (date && date.kind === 'bad') return refuse('bad_date', 'impossible date');
  // Place: the location field wins, else the question.
  let placeText = locText ? locText.replace(/^(?:in|at|for|near)\s+/i, '').replace(/\s+(?:on|during)$/i, '').trim() : null;
  if (!placeText && rest) {
    // A question that carries a forecast also ends the place at words like "said" or "called".
    placeText = readClaim(f.claimText || f.question) ? readPlace(rest, { forecast: true }) : readPlace(rest);
    if (!placeText) { const c = readCoords(rest); if (c) placeText = c.bad ? '99.9, 999.9' : c.text; }
  }
  if (!placeText) return refuse(date ? 'missing_place' : 'missing', 'no place found');
  if (!date) return refuse('missing_date', 'no date found');

  let res;
  try { res = await resolvePlace(placeText); } catch (e) { return refuse('unreachable', `place search: ${e.message}`); }
  if (res.refuse) return refuse(res.refuse, res.internal || res.refuse, res.sentence);
  const place = res.place;

  // The place's own calendar decides what today is. Coordinates get their time zone from the forecast reply.
  let tz = place.timezone, fc = null;
  if (!tz) {
    try { fc = await fetchOrStatus(forecastUrl(place, 7), 3600000); } catch (e) { return refuse('unreachable', `forecast for time zone: ${e.message}`); }
    tz = fc.json?.timezone || 'UTC';
  }
  const today = localDateStr(tz, nowMs);
  const iso = date.kind === 'abs' ? date.iso : addDays(today, -date.days);
  const notes = date.note ? [date.note] : [];
  if (iso < FIRST_DAY) return refuse('before_record', `asked ${iso}`);
  const lead = daysBetween(today, iso);
  if (lead > HORIZON_DAYS) return refuse('beyond_horizon', `asked ${iso}, ${lead} days ahead`);

  let basis, row, json, url, oneModel = false;
  try {
    if (lead >= 0) {
      basis = 'forecast';
      url = forecastUrl(place, 7);
      ({ json } = fc && fc.json ? fc : await fetchOrStatus(url, 3600000));
      row = rowOf(json, iso);
    } else {
      const era5 = f.question && namesEra5(f.question);
      url = archiveUrl(place, iso, era5 ? 'era5' : '');
      let a = await fetchOrStatus(url, -lead > 10 ? 7 * DAY : 3600000);
      if (era5 && a.json && rowOf(a.json, iso)?.max != null) { oneModel = true; notes.push('The question named ERA5, so the figures are from the ERA5 reanalysis alone, not the archive\'s default mix of models.'); }
      else if (era5) { url = archiveUrl(place, iso, ''); a = await fetchOrStatus(url, -lead > 10 ? 7 * DAY : 3600000); }
      json = a.json;
      row = a.json ? rowOf(a.json, iso) : null;
      basis = -lead <= RECENT_DAYS ? 'recent analysis' : 'reanalysis';
      if ((!row || row.max == null) && -lead <= 92) {
        // The archive does not hold this day yet: read the forecast API's past days for it.
        const pd = Math.max(7, -lead + 1);
        url = forecastUrl(place, pd);
        const b = await fetchOrStatus(url, 3600000);
        if (b.json) { json = b.json; row = rowOf(b.json, iso); basis = 'recent analysis'; notes.push('The archive does not hold this day yet, so the figure is from the forecast service\'s record of recent days.'); }
      }
    }
  } catch (e) {
    return refuse('unreachable', `weather read: ${e.message}`);
  }
  if (!row || row.max == null) return refuse('no_value', `no daily max for ${iso}`);

  const condition = conditionOf(row.code);
  const where = place.how === 'coordinates' ? `at ${place.name}` : `in ${place.name}`;
  const tail = [];
  if (row.min != null) tail.push(`the low ${basis === 'forecast' ? 'is' : 'was'} ${deg(row.min)}`);
  if (row.precip != null) tail.push(basis === 'forecast' ? `${row.precip} mm of precipitation is expected` : `${row.precip} mm of precipitation fell`);
  const join = tail.length === 2 ? `, ${tail[0]} and ${tail[1]}` : tail.length === 1 ? ` and ${tail[0]}` : '';
  const cond = condition ? ` (${condition})` : '';
  let answer;
  if (basis === 'forecast') {
    const when = lead === 0 ? `today, ${dayText(iso)}` : `on ${dayText(iso)}`;
    answer = `This is a forecast, not a record: the forecast high ${where} ${when} is ${deg(row.max)} degrees Celsius${join}${cond}.`;
  } else {
    answer = `The high ${where} on ${dayText(iso)} was ${deg(row.max)} degrees Celsius${join}${cond}.`;
  }

  const limitations = [];
  if (basis === 'forecast') {
    limitations.push(lead === 0 ? 'The day is not over yet, so this is the forecast for the whole day and not a recorded value.' : 'That day has not happened yet, so this is a forecast and not a recorded value.');
    limitations.push('Forecasts change with each new model run.');
  } else {
    limitations.push(/forecast/.test(url)
      ? 'The figure is a weather model value for the grid cell that holds the place, not a reading from a single weather station.'
      : 'The figure is a reanalysis value for the grid cell that holds the place, not a reading from a single weather station.');
    if (basis === 'recent analysis') limitations.push('The day is recent, so the figure is the model\'s analysis for that day and may still be revised.');
  }
  limitations.push(...notes);
  if (row.min == null) limitations.push('The record holds no daily low for that day.');
  if (row.precip == null) limitations.push('The record holds no precipitation total for that day.');
  if (place.how === 'search') limitations.push('No state or country was given, so the first match of the Open-Meteo place search was used.');
  if (place.shared) limitations.push(place.shared);
  limitations.push('The day is the local calendar day of the place.');

  const src = basis === 'forecast' || /forecast/.test(url) ? SOURCES.forecast : oneModel ? SOURCES.era5 : SOURCES.archive;
  let verdict = answer;
  // A past day asked with a forecast or claim to check: the verdict leads (right, wrong or partly right), then the
  // check with how far off it was, the tolerance used, the record sentence unchanged and the source. Read from the
  // same record, so no further request is made. A forecast day is answered as before.
  let check = null, tolerance = null;
  const claimText = f.claimText || f.question;
  const claim = basis !== 'forecast' && claimText ? readClaim(claimText) : null;
  if (claim) {
    check = checkClaim(claim, { max: row.max, min: row.min, precip: row.precip, code: row.code, condition, wind: row.wind, gust: row.gust });
    let first = checkSentence(check, { words: 'right' });
    // A claim with no forecast words ("someone claimed it was 35 C") is named as a claim.
    if (/\bclaim/i.test(claimText) && !/\b(forecast|predict|expected|outlook|projected|app)/i.test(claimText)) {
      first = first.replace(/\bThe forecast (high|low|top)\b/g, 'The claimed $1').replace(/\bThe forecast of\b/g, 'The claim of')
        .replace(/\bThe forecast\b/g, 'The claim').replace(/\bthe forecast\b/g, 'the claim').replace(/\b(as|than) forecast\b/g, '$1 claimed');
    }
    if (first) {
      const v = verdictOf(check);
      tolerance = toleranceText(check);
      const close = v.partial.length ? ` ${v.partial.join(' ')}` : '';
      answer = `${cap(v.word)}. ${first}${close} ${tolerance} ${answer} Source: ${src.name}.`.replace(/\s+/g, ' ');
      verdict = v.word;
      limitations.push(...claimNotes(check));
    } else check = null;
  }
  const body = {
    // A name shared with another large place takes 0.1 off, because the caller may have meant the other one.
    answer, verdict, confidence: Math.round((confidenceOf(basis, lead) - (place.shared ? 0.1 : 0)) * 100) / 100,
    location: place.name, date: iso,
    temp_max_c: row.max, temp_min_c: row.min, precipitation_mm: row.precip, condition,
    weather_code: row.code, temp_mean_c: row.mean, wind_max_kmh: row.wind, gust_max_kmh: row.gust, basis,
    latitude: place.latitude, longitude: place.longitude,
    grid_latitude: num(json.latitude), grid_longitude: num(json.longitude), elevation_m: num(json.elevation),
    timezone: json.timezone || tz,
    as_of: iso, source_name: src.name, source_url: url, source_page: src.page,
    fetched_at: new Date().toISOString(), limitations,
  };
  if (check) {
    body.forecast_check = check.closer ? { items: check.items, closer: check.closer } : { items: check.items };
    body.forecast_held = check.held;
    body.tolerance = tolerance;
  }
  return {
    status: 200,
    body,
    internal: `${place.how} ${place.latitude},${place.longitude} ${iso} ${basis}${check ? ' forecast check' : ''}`,
  };
}

const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
const TEMP_EL = (r) => r.element === 'high' || r.element === 'low';
const WIND_EL = (r) => r.element === 'wind' || r.element === 'gust';
const KMH = { 'km/h': 1, mph: 1.609344, 'm/s': 3.6, kn: 1.852 };
// The tolerance of one item in its own unit, used to call a near miss of a range or a limit partly right.
function nearMiss(r) {
  if (TEMP_EL(r)) return r.unit === 'F' ? RULES.temp_margin_f : RULES.temp_margin_c;
  if (r.element === 'precip') return Math.max((r.forecast_mm * RULES.precip_margin_pct) / 100, RULES.precip_margin_floor_mm) / ({ mm: 1, cm: 10, in: 25.4 }[r.unit]);
  if (WIND_EL(r)) return RULES.wind_margin_kmh / KMH[r.unit];
  return null;
}
const UNIT_WORDS = { C: 'degrees Celsius', F: 'degrees Fahrenheit', mm: 'mm', cm: 'cm', in: 'inches', 'km/h': 'km/h', mph: 'mph', 'm/s': 'metres per second', kn: 'knots' };
// One plain word for the whole check: right, wrong, partly right, or unclear. A comparison names the closer forecast.
// A range or a limit missed by no more than the default tolerance counts as partly right.
function verdictOf(check) {
  if (check.closer) {
    const l = check.closer.label;
    return { word: check.closer.tie ? 'equally close' : `${/forecast/i.test(l) ? l : `${l} forecast`} closer`, partial: [] };
  }
  const st = [], partial = [];
  for (const r of check.items) {
    if (r.held === true) st.push('right');
    else if (r.held === false) {
      const m = r.op && r.op !== 'point' ? nearMiss(r) : null;
      if (m != null && r.error != null && Math.abs(r.error) <= m + 1e-9) {
        st.push('partly');
        partial.push(`That miss is within the ${Math.round(m * 100) / 100} ${UNIT_WORDS[r.unit]} tolerance, so it counts as partly right.`);
      } else st.push('wrong');
    }
  }
  if (!st.length) return { word: 'unclear', partial };
  if (st.every((x) => x === 'right')) return { word: 'right', partial };
  if (st.every((x) => x === 'wrong')) return { word: 'wrong', partial };
  return { word: 'partly right', partial };
}
// The tolerance used, said in the answer.
function toleranceText(check) {
  const it = check.items, out = [];
  if (it.some((r) => r.margin_source === 'question')) out.push('The margin given in the question was used.');
  const def = it.filter((r) => r.margin_source !== 'question');
  if (def.some((r) => TEMP_EL(r) && r.op === 'point')) out.push(`A temperature counts as right within ${RULES.temp_margin_c} degrees Celsius (${RULES.temp_margin_f} degrees Fahrenheit).`);
  if (def.some((r) => r.element === 'precip' && r.op === 'point')) out.push(`A rain amount counts as right within ${RULES.precip_margin_pct} percent or ${RULES.precip_margin_floor_mm} mm, whichever is larger.`);
  if (def.some((r) => WIND_EL(r) && r.op === 'point')) out.push(`A wind speed counts as right within ${RULES.wind_margin_kmh} km/h (about 6 mph).`);
  const lim = def.filter((r) => r.op && r.op !== 'point' && r.element !== 'condition');
  if (lim.length) {
    const by = [...new Set(lim.map((r) => `${Math.round(nearMiss(r) * 100) / 100} ${UNIT_WORDS[r.unit]}`))].join(' or ');
    out.push(`A range or a limit counts as right when the record falls inside it, and partly right when it misses by ${by} or less.`);
  }
  if (it.some((r) => r.element === 'rain_chance')) out.push(`A rain chance of ${RULES.chance_rain_pct} percent or more counts as right when rain fell, and a lower one when none fell.`);
  if (it.some((r) => r.element === 'condition')) out.push('Weather words are checked against the day\'s weather code and rain total.');
  return out.join(' ');
}

// Notes that go with a forecast check: the default margins used, and what the record cannot check.
function claimNotes(check) {
  const notes = [];
  const it = check.items;
  if (it.some((r) => (r.element === 'high' || r.element === 'low') && r.op === 'point' && r.margin_source === 'default')) {
    notes.push(`No margin was given, so a temperature forecast counts as held within ${RULES.temp_margin_c} degrees Celsius (${RULES.temp_margin_f} degrees Fahrenheit) of the record.`);
  }
  if (it.some((r) => r.element === 'precip' && r.op === 'point' && r.margin_source === 'default')) {
    notes.push(`No margin was given, so a rain amount counts as held within ${RULES.precip_margin_pct} percent of the forecast or ${RULES.precip_margin_floor_mm} mm, whichever is larger.`);
  }
  if (it.some((r) => r.element === 'rain_chance')) notes.push(`A chance of rain of ${RULES.chance_rain_pct} percent or more is read as a forecast of rain, and any chance under that as a forecast of no rain.`);
  if (it.some((r) => r.forecast_amount != null)) notes.push('The record read here holds no snow depth, so only whether snow fell was checked.');
  if (it.some((r) => r.element === 'condition' && r.forecast !== 'dry' && !CONDITION_WET(r))) notes.push('The weather words are checked against the day\'s weather code, which marks the most severe weather of the day.');
  if (it.some((r) => r.element_assumed)) notes.push('The forecast figure did not say high or low, so it was read as the daily high.');
  if (it.some((r) => r.unit_assumed && r.unit === 'C')) notes.push('The forecast figure had no unit, so it was read as degrees Celsius.');
  if (it.some((r) => r.unit_assumed && r.unit === 'F')) notes.push(`The forecast figure had no unit and was above ${RULES.bare_f_above}, so it was read as degrees Fahrenheit.`);
  if (it.some(WIND_EL)) notes.push('Wind is checked against the day\'s top wind speed and top gust at 10 metres in the record, in km/h.');
  notes.push('The forecast figures were read from the question.');
  return notes;
}
const CONDITION_WET = (r) => ['rain', 'showers', 'drizzle'].includes(r.forecast);

// Warms the place search for one common city so the first request does not wait on a cold connection.
export async function warm() {
  try { await geocode('London'); } catch { /* the request path reports it */ }
}
