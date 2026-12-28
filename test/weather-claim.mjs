// Offline test of the forecast reader and checker. No network.
// Run: node test/weather-claim.mjs
// Every question here was written for this test. Expected errors and verdicts below were worked out by hand.
import { readClaim, checkClaim, checkSentence } from '../src/engines/weather/claim.mjs';

let pass = 0, total = 0;
const fails = [];
const ok = (cond, label, detail) => { total++; if (cond) pass++; else fails.push(`${label}${detail ? `: ${detail}` : ''}`); };

// Short text for one read item: high:30C, low:-12C, high:28..31C, high<0C, precip:12mm, chance:70, cond:dry, cond:snow(5cm).
const OPS = { above: '>', at_least: '>=', below: '<', at_most: '<=' };
function short(it) {
  let s;
  if (it.element === 'high' || it.element === 'low') {
    s = it.op === 'range' ? `${it.element}:${it.value}..${it.hi}${it.unit}` : it.op === 'point' ? `${it.element}:${it.value}${it.unit}` : `${it.element}${OPS[it.op]}${it.value}${it.unit}`;
  } else if (it.element === 'precip') {
    s = it.op === 'range' ? `precip:${it.value}..${it.hi}${it.unit}` : it.op === 'point' ? `precip:${it.value}${it.unit}` : `precip${OPS[it.op]}${it.value}${it.unit}`;
  } else if (it.element === 'rain_chance') s = `chance:${it.value}`;
  else s = `cond:${it.key}${it.amount ? `(${it.amount.value}${it.amount.unit})` : ''}`;
  return it.label ? `${s}@${it.label}` : s;
}
function shortMargin(m) {
  if (!m) return null;
  const parts = [];
  if (m.deg != null) parts.push(`${m.deg}${m.unit || ''}`);
  if (m.pct != null) parts.push(`${m.pct}%`);
  if (m.floor_mm != null) parts.push(`${m.floor_mm}mm`);
  return parts.join('|');
}

// ---------------------------------------------------------------- readClaim: questions that carry a forecast
// [question, expected items, expected margin (or undefined to skip), compare]
const READ = [
  ['The forecast for Zaragoza on 2024-07-30 called for a high of 30°C. Did it hold?', ['high:30C'], null],
  ['Forecasters predicted a maximum of 17 C in Dublin on 3 June 2024; how close were they?', ['high:17C'], null],
  ['Was the predicted low of 4 degrees for Denver on 2024-03-02 right?', ['low:4C'], null],
  ['My weather app said the overnight low in Calgary on 2024-01-13 would be minus 30. Was that accurate?', ['low:-30C'], null],
  ['The outlook gave Phoenix a high of 110°F on 2024-07-05. Did that hold?', ['high:110F'], null],
  ['Forecast high for Chicago on 2024-02-10: 55 degrees Fahrenheit. Was it within 3 °F?', ['high:55F'], '3F'],
  ['Last week the forecast for Boston on 2024-12-01 was 40 degrees for the high. Right?', ['high:40C'], null],
  ['For Helsinki on 2024-01-05 the forecast low was \u221225 °C. How far off was it?', ['low:-25C'], null],
  ['The forecast called for 12 mm of rain in Stockholm on 2024-08-16. Did it hold?', ['precip:12mm'], null],
  ['Was the predicted rainfall of 0.5 inches for Atlanta on 2024-05-10 accurate?', ['precip:0.5in'], null],
  ['Forecast: 2 cm of rain for Bergen on 2024-10-01.', ['precip:2cm'], null],
  ['Showers totalling 5 millimetres were expected in Cardiff on 2024-04-02. Were they?', ['precip:5mm'], null],
  ['The forecast said no rain for Lisbon on 2024-07-15; did it stay dry?', ['cond:dry'], null],
  ['Was the forecast of a dry day in Leeds on 2024-06-10 right?', ['cond:dry'], null],
  ['The app promised a rain free afternoon in Paris on 2024-05-20.', ['cond:dry'], null],
  ['The forecast gave a 70% chance of rain in Stockholm on 2024-08-16. Did it rain?', ['chance:70'], null],
  ['Chance of rain was 20 percent according to the forecast for Cairo on 2024-03-03.', ['chance:20'], null],
  ['There was a 40 per cent chance of showers forecast for Glasgow on 2024-09-09.', ['chance:40'], null],
  ['Precipitation probability 90% was forecast for Mumbai on 2024-07-08.', ['chance:90'], null],
  ['The forecast called for sunny skies in Rome on 2024-07-01. Right?', ['cond:sunny'], null],
  ['Forecasters expected overcast weather in London on 2024-11-12.', ['cond:overcast'], null],
  ['Snow was forecast for Denver on 2024-03-14; did it come?', ['cond:snow'], null],
  ['The forecast predicted thunderstorms for Miami on 2024-06-12.', ['cond:thunder'], null],
  ['Fog was predicted for San Francisco on 2024-08-01.', ['cond:fog'], null],
  ['A forecast called for drizzle in Belfast on 2024-10-10.', ['cond:drizzle'], null],
  ['The forecast said it would be cloudy in Hamburg on 2024-02-02.', ['cond:cloudy'], null],
  ['The forecast said clear skies in Cape Town on 2024-01-15.', ['cond:clear'], null],
  ['Rain was expected in Lagos on 2024-06-15. Did it rain?', ['cond:rain'], null],
  ['Forecast high 30°C, plus or minus 1.5 degrees, for Lisbon on 2024-08-01.', ['high:30C'], '1.5'],
  ['The forecast said 25 °C for Vienna on 2024-07-07; did it land within 3 °F?', ['high:25C'], '3F'],
  ['Was the forecast of 10 mm of rain for Seattle on 2024-11-19 right within 25% or 1 mm, whichever is larger?', ['precip:10mm'], '25%|1mm'],
  ['Forecast 8 mm of rain for Dublin on 2024-01-20, within 10 percent?', ['precip:8mm'], '10%'],
  ['One forecast said 20°C and another said 23°C for the high in Leeds on 2024-06-10. Which was closer?', ['high:20C@first', 'high:23C@second'], null, true],
  ['AccuWeather said 20°C and the Met Office said 23°C for the high in Leeds on 2024-06-10; which was closer?', ['high:20C@AccuWeather', 'high:23C@Met Office'], null, true],
  ['The morning forecast said 14 mm of rain and the evening forecast said 6 mm for Stockholm on 2024-08-16. Which was closer?', ['precip:14mm@morning forecast', 'precip:6mm@evening forecast'], null, true],
  ['Forecast for Moscow on 2024-01-05: high minus 3, low \u221212 °C. Within 2 degrees?', ['high:-3C', 'low:-12C'], '2'],
  ['Highs of 28-31°C were forecast for Athens on 2024-07-12.', ['high:28..31C'], null],
  ['The forecast had a high between 18 and 21 degrees for Prague on 2024-05-05.', ['high:18..21C'], null],
  ['The forecast said it would stay below freezing in Toronto on 2024-01-20.', ['high<0C'], null],
  ['Forecasters predicted highs above 35°C in Seville on 2024-07-20.', ['high>35C'], null],
  ['The forecast said 30/18°C for Seville on 2024-07-20.', ['high:30C', 'low:18C'], null],
  ['The forecast predicted thunderstorms and 15 mm of rain for Miami on 2024-06-12.', ['cond:thunder', 'precip:15mm'], null],
  ['Forecast for Lagos on 2024-06-15: high 31°C, 60% chance of rain.', ['high:31C', 'chance:60'], null],
  ['The app showed 5 cm of snow for Denver on 2024-03-14. Did it come?', ['cond:snow(5cm)'], null],
  ['The forecast high in Nairobi yesterday was 24 C. Was it right?', ['high:24C'], null],
  ['Was the 86 °F high forecast for Miami on 2024-06-12 right?', ['high:86F'], null],
  ['How did the 12 mm rain forecast for Stockholm on 2024-08-16 do?', ['precip:12mm'], null],
  ['The forecast was 22°C for the high in Lima on 2024-02-02.', ['high:22C'], null],
  ['They forecast 0 mm of precipitation for Dubai on 2024-04-16.', ['precip:0mm'], null],
  ['The forecast called for between 10 and 20 mm of rain in Lagos on 2024-06-15.', ['precip:10..20mm'], null],
  ['The prediction was a low of 2 degrees Fahrenheit for Fargo on 2024-01-14.', ['low:2F'], null],
  ['Forecast low: minus 8 degrees Celsius in Oslo on 2024-01-03. Right within 1.5 degrees?', ['low:-8C'], '1.5'],
  ['The weather service expected 1 inch of rain in Houston on 2024-05-16.', ['precip:1in'], null],
  ['Forecast: an inch of rain for New Orleans on 2024-05-16.', ['precip:1in'], null],
  ['The forecast said a high of 72 for Austin on 2024-04-08.', ['high:72F'], null],
  ['Forecasts put the high near 15 degrees C in Wellington on 2024-03-03.', ['high:15C'], null],
  ['The forecast was for 3 mm of drizzle in Edinburgh on 2024-11-02.', ['precip:3mm'], null],
  ['Predicted: 45% chance of rain, high of 19°C, for Brussels on 2024-09-15.', ['chance:45', 'high:19C'], null],
  ['The forecast for Reykjavik 3 days ago said snow and a low of -6°C.', ['cond:snow', 'low:-6C'], null],
  ['Two forecasts for Tokyo on 2024-08-10: the first said 33°C and the second said 35°C. Which was closer?', ['high:33C@first', 'high:35C@second'], null, true],
  ['The forecast said the high in Dubai on 2024-04-16 would be 30 C, and the low 22 C.', ['high:30C', 'low:22C'], null],
  ['How much rain fell in Seattle compared with the 12 mm that was forecast on 2024-11-19?', ['precip:12mm'], null],
  ['The forecast was supposed to bring a high of 95 °F to Dallas on 2024-08-20, to within 2 degrees.', ['high:95F'], '2'],
  ['Forecast low for Cusco on 2024-07-01 was 1.5 C, and they said the high would be 19.5 C.', ['low:1.5C', 'high:19.5C'], null],
];

// ---------------------------------------------------------------- readClaim: plain questions, no forecast
const PLAIN = [
  'What was the high in Zaragoza on 2024-07-30?',
  'How much rain fell in Stockholm on 16 Aug 2024?',
  'Was it above 30 degrees in Multan on 2024-05-19?',
  'What was the temperature in Paris on 2024-07-14 at 3 pm?',
  'Did Denver get more than 10 mm of rain on 2023-05-12?',
  'What was the low in Fargo on 2024-01-14 in Fahrenheit?',
  'High temperature at 51.5, -0.12 on 2024-07-29',
  'What was the weather in Lagos over the 24 hours of 2024-06-15?',
  'Was the forecast for Zaragoza on 2024-07-30 accurate?',
  'How did the forecast for Stockholm on 2024-08-16 compare with what happened?',
  'How much rain was expected in Stockholm on 2024-08-16?',
  'What was the forecast high for London on 2024-11-12?',
  'Did it reach 40°C in Delhi on 2024-05-29?',
  'Was it colder than minus 20 in Winnipeg on 2024-01-12?',
  'How many mm of rain fell in Mumbai on 26 July 2005?',
  'Recorded weather on Nov 12, 2026 for London',
  'How warm did Tromso get on 2025-02-09?',
  'Was the 2024-07-30 forecast for Zaragoza right? The high was 39.1°C.',
  'Did more than 2 inches of rain fall in Houston on 2024-05-16?',
  'What was the high in Phoenix on 2024-06-20, in degrees Fahrenheit, rounded to 1 decimal?',
  'Temperature in Sydney, 33.87 S, 151.21 E on 2025-01-15?',
  'What was the high 3 days ago in Reykjavik?',
  'Was 2023-07-16 the hottest day in Phoenix, above 115 °F?',
  'Was there a 20 year record high in Rome on 2024-07-01?',
  'Did the weather in Tokyo on 2024-08-10 turn out hotter than 35°C?',
  'Was it really 35°C in Delhi on 2024-05-29, as the forecast said?',
  'Was the rain in Stockholm on 2024-08-16 heavier than 10 mm?',
  'What were the high and low in Cairo on 2024-02-29?',
  'Did the forecast for Lima on 2024-02-02 hold up?',
  'How accurate was the weather forecast for Paris on 2024-05-20?',
  'At 12:00 on 2024-07-01, what was the weather in Rome?',
  'What was the high in Lagos, Nigeria on 15 June 1975?',
  'Over the 48 hours to 2024-03-14, how much snow fell in Denver?',
  'Was the low in Oslo on 2024-01-03 below minus 8 degrees Celsius?',
  'What was the weather like in Nairobi yesterday?',
];

for (const [q, want, margin, compare] of READ) {
  const c = readClaim(q);
  const got = c ? c.items.map(short) : null;
  ok(c && JSON.stringify(got) === JSON.stringify(want), `read: ${q}`, `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
  if (c && margin !== undefined) ok(shortMargin(c.margin) === margin, `margin: ${q}`, `got ${shortMargin(c.margin)}, wanted ${margin}`);
  if (c) ok(c.compare === !!compare, `compare flag: ${q}`, `got ${c.compare}`);
}
for (const q of PLAIN) {
  const c = readClaim(q);
  ok(c === null, `plain: ${q}`, `got ${JSON.stringify(c && c.items.map(short))}`);
}
const readCount = READ.length + PLAIN.length;

// ---------------------------------------------------------------- checkClaim: hand worked cases
// [label, question, record, checks]. checks: items (per item: error, held), held (overall), closer, says (sentence parts).
const REC = (max, min, precip, code, condition) => ({ max, min, precip, code, condition });
const CHECK = [
  ['high missed by 4.3', 'The forecast called for a high of 30°C.', REC(34.3, 19.2, 0, 0, 'clear sky'), { items: [[-4.3, false]], held: false, says: ['did not hold', '4.3 degrees above the forecast.'], lacks: ['margin'] }],
  ['high held, 0.2 below', 'The forecast called for a high of 17°C.', REC(16.8, 9, 0, 1, 'mainly clear'), { items: [[0.2, true]], held: true, says: ['held:', '0.2 degrees below the forecast'] }],
  ['edge: exactly 2 above holds', 'The forecast called for a high of 30°C.', REC(32.0, 20, 0, 0, 'clear sky'), { items: [[-2, true]], held: true }],
  ['edge: 2.1 above misses', 'The forecast called for a high of 30°C.', REC(32.1, 20, 0, 0, 'clear sky'), { items: [[-2.1, false]], held: false }],
  ['edge: exactly 2 below holds', 'The forecast called for a high of 30°C.', REC(28.0, 20, 0, 0, 'clear sky'), { items: [[2, true]], held: true }],
  ['exact hit', 'The forecast called for a high of 21.5°C.', REC(21.5, 12, 0, 0, 'clear sky'), { items: [[0, true]], says: ['exactly as forecast'] }],
  // 40.6 C = 105.08 F, shown as 105.1; 105 minus 105.1 = minus 0.1.
  ['Fahrenheit held', 'The forecast said the high would be 105°F.', REC(40.6, 28, 0, 0, 'clear sky'), { items: [[-0.1, true]], says: ['105.1 degrees Fahrenheit (40.6 degrees Celsius)'] }],
  // 34.3 C = 93.74 F, shown as 93.7; 90 minus 93.7 = minus 3.7, outside 3.6.
  ['Fahrenheit missed', 'The forecast said the high would be 90°F.', REC(34.3, 22, 0, 0, 'clear sky'), { items: [[-3.7, false]], says: ['93.7 degrees Fahrenheit (34.3 degrees Celsius)', '3.7 degrees above the forecast'] }],
  // 34.2 C = 93.56 F, shown as 93.6; 90 minus 93.6 = minus 3.6, exactly on the margin.
  ['Fahrenheit edge holds', 'The forecast said the high would be 90°F.', REC(34.2, 22, 0, 0, 'clear sky'), { items: [[-3.6, true]] }],
  ['negative low held', 'The forecast low was minus 12 °C.', REC(-4, -10.5, 0, 3, 'overcast'), { items: [[-1.5, true]], says: ['minus 12 degrees Celsius', 'minus 10.5 degrees Celsius', '1.5 degrees above the forecast'] }],
  ['negative low missed', 'The forecast low was −3 °C.', REC(2, -6.1, 0, 3, 'overcast'), { items: [[3.1, false]], says: ['3.1 degrees below the forecast'] }],
  ['question margin 1.5, edge', 'The forecast high was 20°C, plus or minus 1.5 degrees.', REC(21.5, 10, 0, 1, 'mainly clear'), { items: [[-1.5, true]], says: ['inside the 1.5 degree margin'] }],
  // 3 F is 1.67 C of margin; 25 minus 26.6 = minus 1.6, inside.
  ['Fahrenheit margin on a Celsius forecast', 'The forecast said 25 °C; did it land within 3 °F?', REC(26.6, 15, 0, 1, 'mainly clear'), { items: [[-1.6, true]], says: ['1.67 degree margin'] }],
  ['rain amount missed', 'The forecast called for 12 mm of rain.', REC(18, 12, 8.2, 63, 'moderate rain'), { items: [[3.8, false]], says: ['8.2 mm fell', '3.8 mm less than forecast.'], lacks: ['margin'] }],
  ['rain amount edge holds', 'The forecast called for 12 mm of rain.', REC(18, 12, 9.0, 63, 'moderate rain'), { items: [[3, true]] }],
  // 25 percent of 2 mm is 0.5, so the 1 mm floor applies.
  ['zero rain against 2 mm', 'The forecast called for 2 mm of rain.', REC(18, 12, 0, 1, 'mainly clear'), { items: [[2, false]], says: ['0 mm fell', '2 mm less than forecast'] }],
  ['1 mm floor edge holds', 'The forecast called for 2 mm of rain.', REC(18, 12, 1.0, 61, 'light rain'), { items: [[1, true]] }],
  // 11.2 mm = 0.441 in, shown 0.44; margin 3.175 mm = 0.125 in, shown 0.13.
  ['inches held', 'The forecast called for 0.5 inches of rain.', REC(25, 18, 11.2, 63, 'moderate rain'), { items: [[0.06, true]], says: ['0.44 inches (11.2 mm) fell', '0.06 inches less than forecast'] }],
  ['10 percent margin edge', 'The forecast called for 10 mm of rain, within 10 percent.', REC(18, 12, 11.0, 63, 'moderate rain'), { items: [[-1, true]], says: ['1 mm more than forecast and inside the margin of 1 mm'] }],
  ['zero rain forecast and none fell', 'They forecast 0 mm of precipitation.', REC(30, 20, 0, 0, 'clear sky'), { items: [[0, true]], says: ['exactly as forecast'] }],
  ['dry day held', 'The forecast said no rain.', REC(30, 20, 0, 0, 'clear sky'), { items: [[null, true]], says: ['a dry day held', 'no precipitation fell'] }],
  ['dry day missed', 'The forecast said no rain.', REC(18, 12, 8.2, 63, 'moderate rain'), { items: [[null, false]], says: ['a dry day did not hold: 8.2 mm of precipitation fell'] }],
  ['dry day missed on a drizzle code', 'The forecast said no rain.', REC(18, 12, 0, 51, 'light drizzle'), { items: [[null, false]] }],
  ['rain edge 0.1 mm holds', 'Rain was expected.', REC(18, 12, 0.1, 51, 'light drizzle'), { items: [[null, true]], says: ['0.1 mm fell'] }],
  ['rain missed', 'Rain was expected.', REC(18, 12, 0, 3, 'overcast'), { items: [[null, false]], says: ['no precipitation fell (overcast)'] }],
  ['70 percent and rain fell', 'The forecast gave a 70% chance of rain.', REC(18, 12, 8.2, 63, 'moderate rain'), { items: [[null, true]], held: null, says: ['The forecast gave a 70 percent chance of rain, and rain did fall: 8.2 mm.'] }],
  ['20 percent and no rain', 'The forecast gave a 20% chance of rain.', REC(18, 12, 0, 1, 'mainly clear'), { items: [[null, true]], held: null, says: ['20 percent chance of rain, and no rain fell'] }],
  ['50 percent counts as rain', 'The forecast gave a 50% chance of rain.', REC(18, 12, 0, 1, 'mainly clear'), { items: [[null, false]], held: null, says: ['but no rain fell'] }],
  ['30 percent but rain fell', 'The forecast gave a 30% chance of rain.', REC(18, 12, 4.0, 61, 'light rain'), { items: [[null, false]], says: ['but rain did fall: 4 mm'] }],
  ['sunny held on code 1', 'The forecast called for sunny skies.', REC(25, 15, 0, 1, 'mainly clear'), { items: [[null, true]] }],
  ['sunny missed on code 3', 'The forecast called for sunny skies.', REC(25, 15, 0, 3, 'overcast'), { items: [[null, false]], says: ['the recorded weather was overcast'] }],
  ['fog held', 'Fog was predicted.', REC(12, 8, 0, 45, 'fog'), { items: [[null, true]] }],
  ['thunderstorms held', 'The forecast predicted thunderstorms.', REC(31, 24, 20, 95, 'thunderstorm'), { items: [[null, true]] }],
  ['snow held', 'Snow was forecast.', REC(-1, -5, 3.1, 71, 'light snow'), { items: [[null, true]] }],
  ['snow amount not checked', 'The app showed 5 cm of snow.', REC(-1, -5, 3.1, 71, 'light snow'), { items: [[null, null]], held: null, says: ['could not be checked', 'holds no snow depth', 'snow did fall'] }],
  ['two forecasts, second closer', 'One forecast said 20°C and another said 23°C for the high.', REC(22.6, 14, 0, 1, 'mainly clear'),
    { items: [[-2.6, false], [0.4, true]], held: null, closer: 'second', says: ['The second forecast was closer: 23 degrees Celsius was 0.4 degrees from the recorded high of 22.6 degrees Celsius, and 20 degrees Celsius was 2.6 degrees away.'] }],
  ['two forecasts, a tie', 'One forecast said 20°C and another said 24°C for the high.', REC(22, 14, 0, 1, 'mainly clear'), { items: [[-2, true], [2, true]], closer: 'tie', says: ['equally close', 'were each 2 degrees from'] }],
  ['range missed', 'Highs of 28-31°C were forecast.', REC(34.3, 20, 0, 0, 'clear sky'), { items: [[-3.3, false]], says: ['3.3 degrees above the top of that range'] }],
  ['range held', 'Highs of 28-31°C were forecast.', REC(29.5, 20, 0, 0, 'clear sky'), { items: [[0, true]], says: ['inside that range'] }],
  ['below freezing held', 'The forecast said it would stay below freezing.', REC(-1, -8, 0, 3, 'overcast'), { items: [[0, true]] }],
  ['below freezing edge: 0 is not below', 'The forecast said it would stay below freezing.', REC(0, -8, 0, 3, 'overcast'), { items: [[0, false]] }],
  ['high and low, held in part', 'The forecast said 30/18°C.', REC(34.3, 19.2, 0, 0, 'clear sky'), { items: [[-4.3, false], [-1.2, true]], held: false, says: ['The forecast held in part:'] }],
  ['high and low, both held', 'The forecast said 30/18°C.', REC(31, 17, 0, 0, 'clear sky'), { items: [[-1, true], [1, true]], held: true, says: ['The forecast held:'] }],
  ['no low in the record', 'The forecast low was 5 °C.', REC(12, null, 0, 0, 'clear sky'), { items: [[null, null]], held: null, says: ['holds no daily low'] }],
];
let checkCount = 0;
for (const [label, q, rec, exp] of CHECK) {
  const c = readClaim(q);
  if (!c) { ok(false, `check ${label}`, 'question not read'); continue; }
  checkCount++;
  const k = checkClaim(c, rec);
  const s = checkSentence(k);
  if (exp.items) {
    ok(k.items.length === exp.items.length, `check ${label}: item count`, `${k.items.length}`);
    exp.items.forEach(([err, held], i) => {
      const r = k.items[i] || {};
      ok(r.error === err || (err === null && r.error == null), `check ${label}: error ${i}`, `got ${r.error}, wanted ${err}`);
      ok(r.held === held, `check ${label}: held ${i}`, `got ${r.held}, wanted ${held}`);
    });
  }
  if ('held' in exp) ok(k.held === exp.held, `check ${label}: overall`, `got ${k.held}, wanted ${exp.held}`);
  if (exp.closer === 'tie') ok(k.closer && k.closer.tie === true, `check ${label}: tie`, JSON.stringify(k.closer));
  else if (exp.closer) ok(k.closer && k.closer.label === exp.closer && !k.closer.tie, `check ${label}: closer`, JSON.stringify(k.closer));
  for (const part of exp.says || []) ok(s.includes(part), `check ${label}: says "${part}"`, s);
  for (const part of exp.lacks || []) ok(!s.includes(part), `check ${label}: does not say "${part}"`, s);
  ok(!/[\u2010-\u2015\u2212-]/.test(s), `check ${label}: no dash or hyphen`, s);
  ok(/^[A-Z]/.test(s) && /\.$/.test(s), `check ${label}: one sentence`, s);
}

// The default margins in Celsius and Fahrenheit say the same thing.
{
  const k = checkClaim(readClaim('The forecast said the high would be 86 °F.'), REC(30, 20, 0, 0, 'clear sky'));
  ok(k.items[0].margin === 3.6 && k.items[0].error === 0, 'default Fahrenheit margin is 3.6', JSON.stringify(k.items[0]));
}

console.log(`readClaim phrasings: ${readCount} (${PLAIN.length} plain), checkClaim cases: ${checkCount}`);
for (const f of fails) console.log('FAIL ' + f);
console.log(`${pass} of ${total} passed`);
process.exitCode = pass === total ? 0 : 1;
