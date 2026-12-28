// Live test of the forecast and claim check against the Open-Meteo archive.
// Run: node test/weather-verdict.mjs
// Each question states a forecast or a claim in its own words, some with the place and date also sent as their own
// fields. The expected verdict is worked out here from the archive reply fetched directly for the same grid point,
// with the units converted here, never taken from the engine.
import { pastWeather } from '../src/engines/weather/service.mjs';

const UA = { 'user-agent': 'backcast/0.1 (public data client)' };
const DAILY = 'temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code,wind_speed_10m_max,wind_gusts_10m_max';
const r1 = (x) => Math.round(x * 10 + (x >= 0 ? 1e-9 : -1e-9)) / 10;
const r2 = (x) => Math.round(x * 100 + (x >= 0 ? 1e-9 : -1e-9)) / 100;
const TOL = { C: 2, F: 3.6, mm: null, in: null, 'km/h': 10, mph: r1(10 / 1.609344) };

// [question, extra fields, check]. check: [element, unit, op, value, hi]
// element: high, low, precip, wind, gust. op: point, range, above, below, at_least, at_most.
const C = [
  // Temperatures, "would reach" and the like.
  ['The forecast said it would reach 30 C in Zaragoza on 2024-07-30. Was it right?', {}, ['high', 'C', 'point', 30]],
  ['The forecast said it would reach 30 C. Was it right?', { location: 'Zaragoza', date: '2024-07-30' }, ['high', 'C', 'point', 30]],
  ['Zaragoza would reach 30C on 2024-07-30, was that right?', {}, ['high', 'C', 'point', 30]],
  ['would reach 30C', { location: 'Zaragoza, Spain', date: '2024-07-30' }, ['high', 'C', 'point', 30]],
  ['Phoenix was forecast to hit 85 F on 2024-03-10. Right?', {}, ['high', 'F', 'point', 85]],
  ['It was forecast to hit 85 F.', { location: 'Phoenix, Arizona', date: '2024-03-10' }, ['high', 'F', 'point', 85]],
  ['Verify the forecast that London would hit 20 degrees on 2024-06-01', {}, ['high', 'C', 'point', 20]],
  ['Check the claim that it would reach 30 C in Zaragoza on 2024-07-30', {}, ['high', 'C', 'point', 30]],
  ['Someone claimed it was 35 C in Zaragoza on 2024-07-30. True?', {}, ['high', 'C', 'point', 35]],
  ['Was it true that Zaragoza hit 40 C on 2024-07-30 as claimed?', {}, ['high', 'C', 'point', 40]],
  ['Forecast: highs near 25 in Rome on 2024-05-01.', {}, ['high', 'C', 'point', 25]],
  ['Forecast: highs near 25. Was that right?', { location: 'Rome', date: '2024-05-01' }, ['high', 'C', 'point', 25]],
  ['Highs near 25 in Rome on 2024-05-01, was that forecast right?', {}, ['high', 'C', 'point', 25]],
  ['The app said Chicago would top 90 F on 2024-07-15.', {}, ['high', 'F', 'point', 90]],
  ['The forecast said it would drop to minus 20 in Winnipeg on 2024-01-12.', {}, ['low', 'C', 'point', -20]],
  ['They said it would hit 95 in Dallas on 2024-08-20.', {}, ['high', 'F', 'point', 95]],
  ['the low was predicted to fall to 2 C', { location: 'Berlin', date: '2024-02-10' }, ['low', 'C', 'point', 2]],
  ['My weather app said the low would be 41 F.', { location: 'Seattle', date: '2024-03-03' }, ['low', 'F', 'point', 41]],
  ['The forecast said a high of 22 °C for Lisbon on 2024-04-20.', {}, ['high', 'C', 'point', 22]],
  ['They said it would be 75 degrees Fahrenheit in Austin on 2024-04-08.', {}, ['high', 'F', 'point', 75]],
  ['It was supposed to be 18 C', { location: 'Dublin', date: '2024-06-15' }, ['high', 'C', 'point', 18]],
  // Limits and ranges.
  ['The forecast said it would stay below freezing in Toronto on 2024-01-20.', {}, ['high', 'C', 'below', 0]],
  ['said it would stay below freezing', { location: 'Moscow', date: '2024-03-20' }, ['high', 'C', 'below', 0]],
  ['Forecasters predicted highs above 35°C in Seville on 2024-07-20.', {}, ['high', 'C', 'above', 35]],
  ['Highs of 28 to 31°C were forecast for Athens on 2024-07-12.', {}, ['high', 'C', 'range', 28, 31]],
  ['The forecast had a high between 18 and 21 degrees for Prague on 2024-05-05.', {}, ['high', 'C', 'range', 18, 21]],
  ['Highs of 80 to 85 F were forecast.', { location: 'Miami', date: '2024-01-20' }, ['high', 'F', 'range', 80, 85]],
  // Rain, in mm and inches.
  ['They predicted 10 mm of rain for Stockholm on 2024-08-16.', {}, ['precip', 'mm', 'point', 10]],
  ['predicted 10 mm of rain', { location: 'Stockholm', date: '2024-08-16' }, ['precip', 'mm', 'point', 10]],
  ['The forecast called for 2 inches of rain in Mumbai on 2005-07-26.', {}, ['precip', 'in', 'point', 2]],
  ['The weather service expected 1 inch of rain in Houston on 2024-05-16.', {}, ['precip', 'in', 'point', 1]],
  ['The forecast said 0.5 in of rain', { location: 'Atlanta', date: '2024-05-10' }, ['precip', 'in', 'point', 0.5]],
  ['The forecast called for more than 20 mm of rain in Lagos on 2024-06-15.', {}, ['precip', 'mm', 'above', 20]],
  ['Between 5 and 15 mm of rain was forecast for London on 2024-01-02.', {}, ['precip', 'mm', 'range', 5, 15]],
  // Wind, in km/h and mph.
  ['A forecast said winds would reach 50 km/h in Dublin on 2024-01-02.', {}, ['wind', 'km/h', 'point', 50]],
  ['Gusts of 40 mph were forecast for Boston on 2024-01-10. Right?', {}, ['gust', 'mph', 'point', 40]],
  ['The forecast said wind gusts above 80 km/h', { location: 'Amsterdam', date: '2024-01-02' }, ['gust', 'km/h', 'above', 80]],
  ['Winds of 20 to 30 mph were predicted for Chicago on 2024-01-12.', {}, ['wind', 'mph', 'range', 20, 30]],
  // The claim in a field of its own.
  ['Was it right?', { location: 'London', date: '2024-06-01', claim: 'it would hit 20 degrees' }, ['high', 'C', 'point', 20]],
  ['', { location: 'Zaragoza', date: '2024-07-30', forecast: 'high of 30 C' }, ['high', 'C', 'point', 30]],
];

async function archive(lat, lon, date) {
  const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${date}&end_date=${date}&daily=${DAILY}&timezone=auto`;
  const j = await fetch(url, { headers: UA }).then((r) => r.json());
  const d = j.daily || {};
  return { max: d.temperature_2m_max?.[0], min: d.temperature_2m_min?.[0], precip: d.precipitation_sum?.[0], wind: d.wind_speed_10m_max?.[0], gust: d.wind_gusts_10m_max?.[0] };
}

// Observed value in the unit of the forecast, and the tolerance in that unit.
function observed(el, unit, raw, f) {
  if (el === 'high' || el === 'low') { const c = el === 'high' ? raw.max : raw.min; return { obs: unit === 'F' ? r1(c * 1.8 + 32) : c, tol: TOL[unit] }; }
  if (el === 'precip') { const obs = unit === 'in' ? r2(raw.precip / 25.4) : raw.precip; const tolMm = Math.max(f * (unit === 'in' ? 25.4 : 1) * 0.25, 1); return { obs, tol: unit === 'in' ? r2(tolMm / 25.4) : tolMm }; }
  const k = el === 'wind' ? raw.wind : raw.gust;
  return { obs: unit === 'mph' ? r1(k / 1.609344) : k, tol: TOL[unit] };
}
function expected([el, unit, op, v, hi], raw) {
  const { obs, tol } = observed(el, unit, raw, v);
  const E = 1e-9;
  if (op === 'point') return { word: Math.abs(r2(v - obs)) <= tol + E ? 'right' : 'wrong', obs };
  let inside, miss;
  if (op === 'range') { inside = obs >= v - E && obs <= hi + E; miss = obs < v ? v - obs : obs - hi; }
  else if (op === 'above') { inside = obs > v + E; miss = v - obs; }
  else if (op === 'at_least') { inside = obs >= v - E; miss = v - obs; }
  else if (op === 'below') { inside = obs < v - E; miss = obs - v; }
  else { inside = obs <= v + E; miss = obs - v; }
  return { word: inside ? 'right' : r2(Math.abs(miss)) <= tol + E ? 'partly right' : 'wrong', obs };
}
const fmt = (v) => (v < 0 ? `minus ${Math.abs(v)}` : String(v));

let pass = 0;
const fails = [];
for (const [question, extra, check] of C) {
  const q = { ...extra };
  if (question) q.question = question;
  const r = await pastWeather(q);
  const b = r.body;
  const why = [];
  if (r.status !== 200) why.push(`refused: ${b.error}`);
  else if (!b.forecast_check) why.push('no forecast check');
  else {
    const raw = await archive(b.latitude, b.longitude, b.date);
    const e = expected(check, raw);
    const it = b.forecast_check.items[0];
    if (b.forecast_check.items.length !== 1) why.push(`${b.forecast_check.items.length} items read`);
    if (it.element !== check[0]) why.push(`element ${it.element}, wanted ${check[0]}`);
    if (it.unit !== check[1]) why.push(`unit ${it.unit}, wanted ${check[1]}`);
    if (it.op !== check[2]) why.push(`op ${it.op}, wanted ${check[2]}`);
    if (it.forecast !== check[3]) why.push(`forecast ${it.forecast}, wanted ${check[3]}`);
    if (it.observed !== e.obs) why.push(`observed ${it.observed}, archive gives ${e.obs}`);
    if (b.verdict !== e.word) why.push(`verdict ${b.verdict}, wanted ${e.word}`);
    const capV = b.verdict.charAt(0).toUpperCase() + b.verdict.slice(1);
    if (!b.answer.startsWith(`${capV}. `)) why.push('answer does not open with the verdict');
    if (!b.answer.includes(fmt(e.obs))) why.push('answer does not give the observed value');
    if (!/counts as right within|counts as right when/.test(b.answer)) why.push('tolerance not stated');
    if (!b.answer.endsWith(`Source: ${b.source_name}.`)) why.push('source not stated');
    if (/[\u2010-\u2015\u2212]|\s-\s|(?<![\w])-\d/.test(b.answer.replace(b.location, ''))) why.push('dash in the answer');
  }
  const ok = !why.length;
  if (ok) pass++; else fails.push(`${JSON.stringify(q)}: ${why.join('; ')}`);
  console.log(`${ok ? 'pass' : 'FAIL'} | ${String(b.verdict || b.reason).padEnd(13)} | ${JSON.stringify(q).slice(0, 110)}`);
}
for (const f of fails) console.log('FAIL ' + f);
console.log(`${pass} of ${C.length} passed`);
process.exitCode = pass === C.length ? 0 : 1;
