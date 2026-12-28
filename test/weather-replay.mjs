// Replays the past weather engine against the live Open-Meteo services.
// Run: node test/weather-replay.mjs
// Value checks read the raw record a second way inside the test: a plain first result from the place search,
// then the archive (or forecast) reply fetched directly, compared field by field with what the engine gave.
import { writeFileSync } from 'node:fs';
import { pastWeather, warm } from '../src/engines/weather/service.mjs';
import { localDateStr } from '../src/lib/time.mjs';

const nowMs = Date.now();
const UA = { 'user-agent': 'backcast/0.1 (public data client)' };
const DAILY = 'temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code';

// expect: { has, date, basis, raw: name for the second route, rel: days back from the place's today }
//         or { refuse: reason }
const A = (has, extra = {}) => ({ has, ...extra });
const R = (reason) => ({ refuse: reason });
const CASES = [
  // Value checks across continents and decades (raw record fetched a second way).
  ['values', 'London, recent autumn day', { location: 'London', date: '2026-11-17' }, A('London', { date: '2026-11-17', basis: 'reanalysis', raw: 'London' })],
  ['values', 'Lagos 1975', { location: 'Lagos', date: '1975-06-15' }, A('Lagos', { date: '1975-06-15', raw: 'Lagos' })],
  ['values', 'Buenos Aires southern summer 2000', { location: 'Buenos Aires', date: '2000-01-15' }, A('Buenos Aires', { date: '2000-01-15', raw: 'Buenos Aires' })],
  ['values', 'Sydney southern summer 2025', { location: 'Sydney', date: '2025-01-15' }, A('Sydney', { date: '2025-01-15', raw: 'Sydney' })],
  ['values', 'Moscow leap day 1960', { location: 'Moscow', date: '1960-02-29' }, A('Moscow', { date: '1960-02-29', raw: 'Moscow' })],
  ['values', 'Suva on the date line 1985', { location: 'Suva', date: '1985-03-10' }, A('Suva', { date: '1985-03-10', raw: 'Suva' })],
  ['values', 'Apia on the date line 2010', { location: 'Apia', date: '2010-07-04' }, A('Apia', { date: '2010-07-04', raw: 'Apia' })],
  ['values', 'Anchorage winter 1990', { location: 'Anchorage', date: '1990-12-21' }, A('Anchorage', { date: '1990-12-21', raw: 'Anchorage' })],
  ['values', 'Mumbai monsoon 2005', { location: 'Mumbai', date: '2005-07-26' }, A('Mumbai', { date: '2005-07-26', raw: 'Mumbai' })],
  ['values', 'Toronto 1950', { location: 'Toronto', date: '1950-08-01' }, A('Toronto', { date: '1950-08-01', raw: 'Toronto' })],
  ['values', 'Cairo leap day 2024', { location: 'Cairo', date: '2024-02-29' }, A('Cairo', { date: '2024-02-29', raw: 'Cairo' })],
  // A name shared by large places is answered for the first match of the place search and the notes name the others.
  ['values', 'shared name: Valencia goes to the first match', { location: 'Valencia', date: '2026-11-17' }, A('Valencia', { date: '2026-11-17', raw: 'Valencia', shared: true })],
  ['values', 'shared name: Springfield goes to the first match', { location: 'Springfield', date: '2026-11-17' }, A('Springfield', { date: '2026-11-17', raw: 'Springfield', shared: true })],
  ['values', 'first day of the record', { location: 'Tokyo', date: '1940-01-01' }, A('Tokyo', { date: '1940-01-01', raw: 'Tokyo' })],
  ['values', 'Reykjavik 3 days ago', { location: 'Reykjavik', date: '3 days ago' }, A('Reykjavik', { rel: 3, basis: 'recent analysis', raw: 'Reykjavik' })],
  ['values', 'Nairobi yesterday', { location: 'Nairobi', date: 'yesterday' }, A('Nairobi', { rel: 1, basis: 'recent analysis', raw: 'Nairobi' })],
  // Place shapes.
  ['places', 'city, country', { location: 'London, United Kingdom', date: '2026-11-17' }, A('London', { sameAs: 0 })],
  ['places', 'city, region, country', { location: 'London, England, United Kingdom', date: '2026-11-17' }, A('London', { sameAs: 0 })],
  ['places', 'capital letters', { location: 'LONDON', date: '2026-11-17' }, A('London', { sameAs: 0 })],
  ['places', 'extra spaces, small letters', { location: '  sydney  ', date: '2025-01-15' }, A('Sydney', { sameAs: 3 })],
  ['places', 'no accent: Bogota', { location: 'Bogota', date: '2023-05-01' }, A('Bogot')],
  ['places', 'no accent: Sao Paulo', { location: 'Sao Paulo', date: '2023-05-01' }, A('Paulo')],
  ['places', 'no accent: Zurich', { location: 'Zurich', date: '2023-05-01' }, A('Zurich')],
  ['places', 'St for Saint', { location: 'St Petersburg, Russia', date: '2023-05-01' }, A('Petersburg')],
  ['places', 'city, state code', { location: 'Springfield, IL', date: '2026-11-17' }, A('Illinois')],
  ['places', 'airport of a big city is that city', { location: 'Denver International Airport', date: '2026-11-17' }, A('Denver, Colorado', { raw: 'Denver' })],
  ['places', 'airport known by its own name', { location: 'Heathrow Airport', date: '2026-11-17' }, A('London', { raw: 'London' })],
  ['places', 'airport with a state', { location: 'Orlando airport, Florida', date: '2026-11-17' }, A('Orlando')],
  ['places', 'airport of an African city', { location: 'Jomo Kenyatta International Airport', date: '2026-11-17' }, A('Nairobi', { raw: 'Nairobi' })],
  ['places', 'city, state name', { location: 'Portland, Maine', date: '2026-11-17' }, A('Maine')],
  ['places', 'city state without comma', { location: 'Houston Texas', date: '2026-11-17' }, A('Texas')],
  ['places', 'city, Canadian province', { location: 'Kingston, Ontario', date: '2026-11-17' }, A('Ontario')],
  ['places', 'Paris, Texas is not Paris, France', { location: 'Paris, Texas', date: '2026-11-17' }, A('Texas')],
  ['places', 'city country without comma', { location: 'Paris France', date: '2026-11-17' }, A('France')],
  ['places', 'coordinates', { location: '-33.87, 151.21', date: '2025-01-15' }, A('latitude')],
  ['places', 'coordinates with compass letters', { location: '33.87 S, 151.21 E', date: '2025-01-15' }, A('latitude')],
  ['places', 'latitude and longitude fields', { latitude: '6.45', longitude: '3.39', date: '1975-06-15' }, A('latitude')],
  // Date shapes.
  ['dates', 'day month year in words', { location: 'London', date: '17 November 2026' }, A('London', { date: '2026-11-17' })],
  ['dates', 'month day, year', { location: 'London', date: 'Nov 17, 2026' }, A('London', { date: '2026-11-17' })],
  ['dates', 'year/month/day', { location: 'London', date: '2026/11/17' }, A('London', { date: '2026-11-17' })],
  ['dates', 'day.month.year', { location: 'London', date: '17.11.2026' }, A('London', { date: '2026-11-17' })],
  ['dates', 'ISO with a time', { location: 'London', date: '2026-11-17T00:00:00Z' }, A('London', { date: '2026-11-17' })],
  ['dates', 'the 17th of November', { location: 'London', date: 'the 17th of November 2026' }, A('London', { date: '2026-11-17' })],
  ['dates', 'today is a forecast', { location: 'Tokyo', date: 'today' }, A('Tokyo', { rel: 0, basis: 'forecast' })],
  ['dates', 'tomorrow is a forecast', { location: 'Lagos', date: 'tomorrow' }, A('Lagos', { rel: -1, basis: 'forecast' })],
  // The whole question.
  ['question', 'question only', { question: 'What was the high temperature in Sydney, Australia on 15 January 2025?' }, A('Sydney', { date: '2025-01-15', sameAs: 3 })],
  ['question', 'question with D.C.', { question: 'Did it rain in Washington, D.C. on 2024-02-29?' }, A('Washington', { date: '2024-02-29' })],
  ['question', 'question, place at the end', { question: 'Recorded weather on Nov 17, 2026 for London' }, A('London', { date: '2026-11-17', sameAs: 0 })],
  ['question', 'question with coordinates', { question: 'High temperature at 51.5, -0.12 on 2026-11-17' }, A('latitude', { date: '2026-11-17' })],
  ['question', 'bad field, good question', { location: 'Blorpvillezz', date: '2026-11-17', question: 'What was the weather in Abuja, Nigeria on 2026-11-17?' }, A('Abuja', { date: '2026-11-17' })],
  // Refusals.
  ['must refuse', '(nothing)', {}, R('missing')],
  ['must refuse', 'place only', { location: 'London' }, R('missing_date')],
  ['must refuse', 'date only', { date: '2026-11-17' }, R('missing_place')],
  ['must refuse', 'impossible date', { location: 'London', date: '2026-02-30' }, R('bad_date')],
  ['must refuse', 'unreadable date', { location: 'London', date: 'sometime soon' }, R('bad_date')],
  ['must refuse', 'before 1940', { location: 'Paris', date: '1939-12-31' }, R('before_record')],
  ['must refuse', 'beyond the forecast range', { location: 'Tokyo', date: '2030-01-01' }, R('beyond_horizon')],
  ['must refuse', 'unknown place', { location: 'Zxqvbtown', date: '2026-11-17' }, R('unknown_place')],
  ['must refuse', 'coordinates out of range', { location: '95.5, 200.1', date: '2026-11-17' }, R('bad_coords')],
  ['must refuse', 'state that does not hold the city', { location: 'Houston, Vermont', date: '2026-11-17' }, R('unknown_place')],
];

async function raw(name, date, tzDate) {
  const g = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1`, { headers: UA }).then((r) => r.json());
  const p = g.results[0];
  const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${p.latitude}&longitude=${p.longitude}&start_date=${date}&end_date=${date}&daily=${DAILY}&timezone=auto`;
  const j = await fetch(url, { headers: UA }).then((r) => r.json());
  const d = j.daily || {};
  return { url, max: d.temperature_2m_max?.[0], min: d.temperature_2m_min?.[0], precip: d.precipitation_sum?.[0], code: d.weather_code?.[0] };
}

await warm();
const rows = [];
let pass = 0;
for (const [group, label, q, exp] of CASES) {
  const t0 = Date.now();
  const r = await pastWeather(q, { nowMs });
  const secs = (Date.now() - t0) / 1000;
  const b = r.body;
  const why = [];
  let rawRow = null;
  if (exp.refuse) {
    if (r.status === 200) why.push('answered but should refuse');
    else if (b.reason !== exp.refuse) why.push(`reason ${b.reason}, wanted ${exp.refuse}`);
    if (r.status !== 200 && (!b.error || /\b(error|exception|undefined|null|http)\b|\b[45]\d\d\b/i.test(b.error))) why.push('refusal sentence is not plain');
    if (r.status !== 200 && /\s[-\u2013\u2014]\s/.test(b.error)) why.push('dash in refusal');
  } else if (r.status !== 200) why.push(`refused: ${b.error}`);
  else {
    if (Object.keys(b)[0] !== 'answer') why.push('answer is not the first key');
    for (const k of ['answer', 'verdict', 'confidence', 'location', 'date', 'temp_max_c', 'temp_min_c', 'precipitation_mm', 'condition', 'weather_code', 'basis', 'latitude', 'longitude', 'timezone', 'elevation_m', 'as_of', 'source_name', 'source_url', 'fetched_at', 'limitations']) if (!(k in b)) why.push(`missing ${k}`);
    if (typeof b.temp_max_c !== 'number' || b.temp_max_c < -90 || b.temp_max_c > 60) why.push(`temp_max_c ${b.temp_max_c}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date)) why.push(`date ${b.date}`);
    if (exp.has && !b.location.toLowerCase().includes(exp.has.toLowerCase())) why.push(`location "${b.location}" does not name ${exp.has}`);
    if (exp.date && b.date !== exp.date) why.push(`date ${b.date}, wanted ${exp.date}`);
    if (exp.shared && !b.limitations.some((l) => /^Other large places share this name/.test(l))) why.push('shared name not said in the notes');
    if (exp.shared && !(b.confidence < 0.9)) why.push('shared name did not lower the confidence');
    if (exp.rel != null) {
      const today = localDateStr(b.timezone, nowMs);
      const want = new Date(Date.parse(today) - exp.rel * 86400000).toISOString().slice(0, 10);
      if (b.date !== want) why.push(`date ${b.date}, wanted ${want} on the place's calendar`);
    }
    if (exp.basis && b.basis !== exp.basis) why.push(`basis ${b.basis}, wanted ${exp.basis}`);
    if (b.basis === 'forecast' && !/^This is a forecast, not a record/.test(b.answer)) why.push('forecast not said first');
    if (b.basis !== 'forecast' && !/^The high (in|at) /.test(b.answer)) why.push('answer does not lead with the high');
    if (!b.answer.includes(`${b.temp_max_c < 0 ? 'minus ' + Math.abs(b.temp_max_c) : b.temp_max_c} degrees Celsius`)) why.push('answer does not carry the scored value');
    if (!b.answer.startsWith(b.verdict)) why.push('verdict is not the first sentence');
    if (b.answer.split(/\s+/).length > 60) why.push('answer longer than 60 words');
    if (/\s[-\u2013\u2014]\s|[A-Za-z][\u2013\u2014-][A-Za-z]/.test(b.answer.replace(b.location, ''))) why.push('dash in the answer');
    for (const l of b.limitations) if (/\s[-\u2013\u2014]\s/.test(l)) why.push('dash in a limitation');
    if (b.basis !== 'forecast' && !b.limitations.some((l) => /grid cell/.test(l))) why.push('grid cell limitation missing');
    if (!(b.confidence > 0 && b.confidence <= 1)) why.push('confidence out of range');
    if (exp.raw) {
      try {
        rawRow = await raw(exp.raw, b.date);
        if (b.source_url.includes('archive-api')) {
          if (rawRow.max !== b.temp_max_c) why.push(`high ${b.temp_max_c}, raw record ${rawRow.max}`);
          if (rawRow.min !== b.temp_min_c) why.push(`low ${b.temp_min_c}, raw record ${rawRow.min}`);
          if ((rawRow.precip ?? null) !== b.precipitation_mm) why.push(`precipitation ${b.precipitation_mm}, raw record ${rawRow.precip}`);
          if (rawRow.code !== b.weather_code) why.push(`weather code ${b.weather_code}, raw record ${rawRow.code}`);
        } else if (rawRow.max != null) why.push('archive holds the day but the engine read the forecast service');
      } catch (e) { why.push(`second route failed: ${e.message}`); }
    }
    if (exp.sameAs != null) {
      const ref = rows[exp.sameAs];
      if (ref && ref.value !== b.temp_max_c) why.push(`high ${b.temp_max_c}, same place and day gave ${ref.value}`);
    }
  }
  const ok = why.length === 0;
  if (ok) pass++;
  rows.push({ group, label, q, ok, status: r.status, value: b.temp_max_c ?? null, raw: rawRow, date: b.date || '', basis: b.basis || '', reason: b.reason || '', secs, why, internal: r.internal || '', body: b });
  const shown = r.status === 200 ? `${String(b.location).slice(0, 34).padEnd(34)} ${b.date} ${String(b.temp_max_c).padStart(6)}${rawRow ? ` raw ${String(rawRow.max).padStart(5)}` : '          '} ${b.basis}` : `${(b.reason || '').padEnd(34)}`;
  console.log(`${group.padEnd(11)} | ${label.slice(0, 34).padEnd(34)} | ${ok ? 'pass' : 'FAIL'} ${r.status} | ${shown} | ${secs.toFixed(2)}s`);
  if (!ok) console.log('      ' + why.join('; '));
}
// ---------------------------------------------------------------- forecast checks
// The same place and day asked twice: once plainly, once with a forecast to check. The record fields must match, the
// plain answer must be today's sentence rebuilt here from the record fields, and the forecast answer must be one check
// sentence followed by that same sentence. The verdict is worked out here from the record fields, not by the engine.
const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayOf = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONS[m - 1]} ${y}`; };
const dg = (v) => (v < 0 ? `minus ${Math.abs(v)}` : String(v));
const rd = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
const RAINC = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99], SNOWC = [71, 73, 75, 77, 85, 86];
function plainSentence(b) {
  const where = /^latitude /.test(b.location) ? `at ${b.location}` : `in ${b.location}`;
  const tail = [];
  if (b.temp_min_c != null) tail.push(`the low was ${dg(b.temp_min_c)}`);
  if (b.precipitation_mm != null) tail.push(`${b.precipitation_mm} mm of precipitation fell`);
  const join = tail.length === 2 ? `, ${tail[0]} and ${tail[1]}` : tail.length === 1 ? ` and ${tail[0]}` : '';
  return `The high ${where} on ${dayOf(b.date)} was ${dg(b.temp_max_c)} degrees Celsius${join}${b.condition ? ` (${b.condition})` : ''}.`;
}
const HW = (h) => (h ? 'was right' : 'was wrong');
// [label, place words, date words, forecast question, expectation(body) -> { starts, has[] }]
const FC = [
  ['high in Celsius', 'Zaragoza', '2024-07-30', 'The forecast for Zaragoza on 2024-07-30 called for a high of 30°C. Did it hold?',
    (b) => ({ starts: `The forecast high of 30 degrees Celsius ${HW(Math.abs(30 - b.temp_max_c) <= 2 + 1e-9)}:`, has: [`recorded high was ${dg(b.temp_max_c)} degrees Celsius`] })],
  ['high in Fahrenheit, margin asked', 'Phoenix', '2024-06-20', 'A forecast said the high in Phoenix on 2024-06-20 would be 105°F. Did it land within 3 °F?',
    (b) => { const f = rd(b.temp_max_c * 1.8 + 32, 1); return { starts: `The forecast high of 105 degrees Fahrenheit ${HW(Math.abs(105 - f) <= 3 + 1e-9)}:`, has: [`${f} degrees Fahrenheit (${dg(b.temp_max_c)} degrees Celsius)`, '3 degree margin'] }; }],
  ['rain amount', 'Stockholm', '2024-08-16', 'The forecast for Stockholm on 2024-08-16 predicted 12 mm of rain. Did it hold?',
    (b) => ({ starts: `The forecast of 12 mm of rain ${HW(Math.abs(12 - b.precipitation_mm) <= 3 + 1e-9)}:`, has: [`${b.precipitation_mm} mm fell`] })],
  ['dry day', 'Stockholm', '2024-08-16', 'Was the forecast of a dry day in Stockholm on 2024-08-16 right?',
    (b) => ({ starts: `The forecast of a dry day ${HW(b.precipitation_mm < 0.1 && !RAINC.includes(b.weather_code) && !SNOWC.includes(b.weather_code))}:` })],
  ['chance of rain', 'Leeds', '2024-06-10', 'The app showed a 70% chance of rain for Leeds on 2024-06-10. Did it rain?',
    (b) => ({ starts: `The forecast gave a 70 percent chance of rain, ${b.precipitation_mm >= 0.1 ? `and rain did fall: ${b.precipitation_mm} mm` : 'but no rain fell'}.` })],
  ['two forecasts', 'Leeds', '2024-06-10', 'One forecast said 20°C and another said 23°C for the high in Leeds on 2024-06-10. Which was closer?',
    (b) => { const d1 = Math.abs(20 - b.temp_max_c), d2 = Math.abs(23 - b.temp_max_c); return { starts: Math.abs(d1 - d2) < 0.05 ? 'The two forecasts were equally close' : `The ${d1 < d2 ? 'first' : 'second'} forecast was closer:` }; }],
  ['high and low', 'Moscow', '2024-01-05', 'Forecast for Moscow on 2024-01-05: high minus 3, low \u221212 °C. Did it hold within 2 degrees?',
    (b) => { const h = Math.abs(-3 - b.temp_max_c) <= 2 + 1e-9, l = Math.abs(-12 - b.temp_min_c) <= 2 + 1e-9; return { starts: `The forecast ${h && l ? 'was right' : !h && !l ? 'was wrong' : 'was partly right'}:`, has: [`the high of minus 3 degrees Celsius ${HW(h)}`, `the low of minus 12 degrees Celsius ${HW(l)}`] }; }],
  ['sunny', 'Rome', '2024-07-01', 'The forecast called for sunny skies in Rome on 2024-07-01. Was that right?',
    (b) => ({ starts: `The forecast of sunny weather ${HW([0, 1].includes(b.weather_code))}: the recorded weather was ${b.condition}.` })],
  ['snow', 'Denver', '2024-03-14', 'Snow was forecast for Denver on 2024-03-14; did it come?',
    (b) => ({ starts: `The forecast of snow ${HW(SNOWC.includes(b.weather_code))}:` })],
  ['range', 'Seville', '2024-07-20', 'Highs of 36-40°C were forecast for Seville on 2024-07-20. Did that happen?',
    (b) => ({ starts: `The forecast high of 36 to 40 degrees Celsius ${HW(b.temp_max_c >= 36 && b.temp_max_c <= 40)}:` })],
  ['rain in inches', 'Mumbai', '2005-07-26', 'The forecast called for 2 inches of rain in Mumbai on 2005-07-26. How close was it?',
    (b) => { const i = rd(b.precipitation_mm / 25.4, 2); return { starts: `The forecast of 2 inches of rain ${HW(Math.abs(2 - i) <= 0.5 + 1e-9)}:`, has: [`${i} inches (${b.precipitation_mm} mm) fell`] }; }],
  ['recent day, below freezing', 'Moscow', '3 days ago', 'The forecast for Moscow 3 days ago said it would stay below freezing all day. Right?',
    (b) => ({ starts: `The forecast of a high below 0 degrees Celsius ${HW(b.temp_max_c < 0)}:` })],
  ['negative low, Celsius', 'Winnipeg', '2024-01-12', 'The predicted low for Winnipeg on 2024-01-12 was minus 35 °C. How far off was it?',
    (b) => ({ starts: `The forecast low of minus 35 degrees Celsius ${HW(Math.abs(-35 - b.temp_min_c) <= 2 + 1e-9)}:`, has: [`recorded low was ${dg(b.temp_min_c)} degrees Celsius`] })],
];
const RECORD_KEYS = ['location', 'date', 'temp_max_c', 'temp_min_c', 'precipitation_mm', 'condition', 'weather_code', 'temp_mean_c', 'basis', 'source_url', 'confidence', 'latitude', 'longitude', 'timezone'];
for (const [label, place, date, fq, expect] of FC) {
  const t0 = Date.now();
  const plainQ = `What was the weather in ${place} ${/^\d/.test(date) ? 'on ' : ''}${date}?`;
  const p = await pastWeather({ question: plainQ }, { nowMs });
  const r = await pastWeather({ question: fq }, { nowMs });
  const secs = (Date.now() - t0) / 1000;
  const why = [];
  const pb = p.body, b = r.body;
  if (p.status !== 200) why.push(`plain refused: ${pb.error}`);
  if (r.status !== 200) why.push(`forecast question refused: ${b.error}`);
  if (!why.length) {
    for (const k of RECORD_KEYS) if (JSON.stringify(pb[k]) !== JSON.stringify(b[k])) why.push(`${k} differs: ${pb[k]} vs ${b[k]}`);
    const today = plainSentence(pb);
    if (pb.answer !== today) why.push(`plain answer is not today's sentence: ${pb.answer}`);
    if (pb.verdict !== pb.answer) why.push('plain verdict changed');
    if ('forecast_check' in pb || 'forecast_held' in pb) why.push('plain answer carries forecast keys');
    // The answer: the verdict word, the check sentence, the tolerance, the record sentence unchanged, the source.
    const VERDICTS = /^(right|wrong|partly right|unclear|equally close|.+ closer)$/;
    if (!VERDICTS.test(b.verdict)) why.push(`verdict "${b.verdict}" is not a plain word`);
    const capV = b.verdict.charAt(0).toUpperCase() + b.verdict.slice(1);
    if (!b.answer.startsWith(`${capV}. `)) why.push('answer does not open with the verdict');
    if (!b.answer.includes(` ${today} Source: ${b.source_name}.`)) why.push('record sentence and source do not follow the check');
    if (!b.answer.endsWith(`Source: ${b.source_name}.`)) why.push('source is not last');
    if (!b.forecast_check || !Array.isArray(b.forecast_check.items)) why.push('forecast_check missing');
    if (!('forecast_held' in b)) why.push('forecast_held missing');
    const e = expect(b);
    const lead = b.answer.slice(capV.length + 2, b.answer.indexOf(` ${today}`));
    if (!lead.startsWith(e.starts)) why.push(`check "${lead}" should start "${e.starts}"`);
    for (const h of e.has || []) if (!lead.includes(h)) why.push(`check lacks "${h}"`);
    if (/[\u2010-\u2015\u2212]|\s-\s|[A-Za-z]-[A-Za-z]|(?<![\w])-\d/.test(lead)) why.push('dash or hyphen in the check');
    for (const l of b.limitations) if (/\s[-\u2013\u2014]\s/.test(l)) why.push('dash in a limitation');
  }
  const okc = why.length === 0;
  if (okc) pass++;
  rows.push({ group: 'forecast', label, q: { question: fq }, ok: okc, status: r.status, value: b.temp_max_c ?? null, date: b.date || '', basis: b.basis || '', secs, why, body: b, plain: pb });
  console.log(`${'forecast'.padEnd(11)} | ${label.slice(0, 34).padEnd(34)} | ${okc ? 'pass' : 'FAIL'} ${r.status} | ${String(b.verdict || b.error).slice(0, 90)} | ${secs.toFixed(2)}s`);
  if (!okc) console.log('      ' + why.join('; '));
}
// A forecast in a question about today or a later day is not checked: that day has not finished.
{
  const t0 = Date.now();
  const r = await pastWeather({ question: 'The forecast for Tokyo today called for a high of 20°C. Will it hold?' }, { nowMs });
  const p = await pastWeather({ question: 'What is the weather in Tokyo today?' }, { nowMs });
  const why = [];
  if (r.status !== 200) why.push(`refused: ${r.body.error}`);
  else {
    if (!/^This is a forecast, not a record/.test(r.body.answer)) why.push('forecast day not answered as a forecast');
    if ('forecast_check' in r.body || 'forecast_held' in r.body) why.push('forecast day was checked');
    if (p.status === 200 && r.body.answer !== p.body.answer) why.push('forecast day answer differs from the plain one');
  }
  const okc = why.length === 0;
  if (okc) pass++;
  rows.push({ group: 'forecast', label: 'forecast day is not checked', ok: okc, status: r.status, secs: (Date.now() - t0) / 1000, why, body: r.body });
  console.log(`${'forecast'.padEnd(11)} | ${'forecast day is not checked'.padEnd(34)} | ${okc ? 'pass' : 'FAIL'} ${r.status} | ${String(r.body.answer || r.body.error).slice(0, 90)}`);
  if (!okc) console.log('      ' + why.join('; '));
}

const answered = rows.filter((r) => r.status === 200);
console.log(`\nSlowest ${Math.max(...rows.map((r) => r.secs)).toFixed(2)}s, average ${(rows.reduce((a, r) => a + r.secs, 0) / rows.length).toFixed(2)}s`);
console.log(`Answered ${answered.length}, refused ${rows.length - answered.length}, value checks against the raw record ${rows.filter((r) => r.raw).length}`);
console.log(`${pass} of ${rows.length} behaved as expected`);
writeFileSync(new URL('./weather-last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
process.exitCode = pass === rows.length ? 0 : 1;
