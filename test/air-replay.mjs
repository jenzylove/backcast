// Air quality replay: realistic questions across the five families, run against the real sources.
// Run: node test/air-replay.mjs        (or node test/air-replay.mjs C to run one family)
// "expect" says whether the question should be answered (yes) or refused (no).
import { writeFileSync } from 'node:fs';
import { airQuality } from '../src/engines/air/service.mjs';

const Q = [
  // A. current, named place
  ['A1', 'yes', { question: 'What is the air quality in Delhi right now?' }],
  ['A2', 'yes', { question: 'Right now, what AQI is San Diego showing?' }],
  ['A3', 'yes', { question: 'Current air quality index for Beijing, China' }],
  ['A4', 'yes', { question: 'What is the European AQI in Brussels right now?' }],
  ['A5', 'yes', { question: 'What is the PM2.5 level in Lagos, Nigeria now?' }],
  ['A6', 'yes', { question: 'Is the air quality in Chicago good today?' }],
  ['A7', 'yes', { question: "What's the current ozone concentration in Mexico City?" }],
  ['A8', 'yes', { location: 'Houston, TX' }],
  ['A9', 'yes', { question: 'Air quality in Edinburgh, United Kingdom right now' }],
  // B. past date or hour
  ['B1', 'yes', { question: 'What was the air quality in Delhi on 2025-11-15?' }],
  ['B2', 'yes', { question: 'What was the US AQI in Tokyo at 2026-03-10T06:00:00Z?' }],
  ['B3', 'yes', { question: 'What was the air quality in Denver on December 20, 2026?' }],
  ['B4', 'yes', { question: 'What was the PM2.5 concentration in Berlin on 3 February 2026 at 14:00 UTC?' }],
  ['B5', 'yes', { location: 'Phoenix, AZ', date: '2026-10-01' }],
  ['B6', 'yes', { question: 'What was the air quality in Seattle yesterday?' }],
  // C. US EPA official daily AQI
  ['C1', 'yes', { question: 'What was the EPA daily AQI for Harris County, Texas on 2025-07-04?' }],
  ['C2', 'yes', { question: 'How many monitoring sites reported for Los Angeles County, California on 2024-08-15?' }],
  ['C3', 'yes', { question: 'What was the defining parameter of the daily AQI for Maricopa County, AZ on June 12, 2025?' }],
  ['C4', 'yes', { question: 'Which monitoring site defined the AQI for Cook County, Illinois on 2026-02-10?' }],
  ['C5', 'yes', { question: 'What was the official EPA AQI category for the Houston metro area on 2025-01-22?' }],
  ['C6', 'yes', { county: 'Fresno', state: 'CA', date: '2023-09-01' }],
  ['C7', 'yes', { question: 'What was the daily AQI for New York County, NY on 2020-07-04?' }],
  // D. knowledge
  ['D1', 'yes', { question: 'Which US EPA AQI category goes with each stretch of index values?' }],
  ['D2', 'yes', { question: 'What are the PM2.5 breakpoints of the US AQI?' }],
  ['D3', 'yes', { question: 'What are the bands of the UK Daily Air Quality Index?' }],
  ['D4', 'yes', { question: 'What are the Singapore PSI bands?' }],
  ['D5', 'yes', { question: 'What AQI category is a US AQI value of 155?' }],
  ['D6', 'no', { question: 'What are the European AQI bands?' }],
  // E. Singapore PSI
  ['E1', 'yes', { question: 'What is the PSI in Singapore now?' }],
  ['E2', 'yes', { question: 'What was the 24 hour PSI in the north region of Singapore on 2025-01-05 at 14:00?' }],
  ['E3', 'yes', { question: 'What was the PSI in Singapore on 2019-09-20?' }],
  ['E4', 'no', { question: 'What was the PSI in Singapore on 2019-09-21?' }],  // a real gap: data.gov.sg answers "Data not found" for this day
  // F. request shapes: other names for the question, separate fields, and spellings
  ['F1', 'yes', { query: 'How many monitoring sites reported for Los Angeles County, California on 2024-08-15?' }],
  ['F2', 'yes', { prompt: 'Which US EPA AQI category goes with each stretch of index values?' }],
  ['F3', 'yes', { question: 'How many monitoring sites reported for Los Angeles County, California on 2024-08-15?', location: 'Los Angeles County, California', date: '2024-08-15' }],
  ['F4', 'yes', { location: 'Harris County, TX', date: '2025-07-04' }],
  ['F5', 'yes', { question: 'What was the EPA daily AQI for Harris County, Texas on 2025-07-04?', location: 'Qwzxtrplk', date: 'garbage' }],  // bad fields, good question
  ['F6', 'yes', { question: 'What is the air quality in St. Louis right now?' }],
  ['F7', 'yes', { question: 'What was the daily AQI for St. Louis County, Missouri on 2025-07-04?' }],
  ['F8', 'yes', { question: 'What is the AQI in St. Paul, Minnesota today?' }],
  ['F9', 'yes', { question: 'What was the main pollutant in Phoenix on 1 October 2026?' }],
  // G. worked out from concentrations given in the request (EPA table and formula)
  ['G1', 'yes', { question: 'Ozone averaged 45 ppb over 8 hours and PM2.5 averaged 5.7 µg/m³ over 24 hours at a school in Duluth on 11 March 2026. What overall US AQI does that give, and which pollutant drives it?' }, { us_aqi: 42, category: 'Good', basis: 'calculated', defining_parameter: 'ozone' }],
  ['G2', 'yes', { question: 'What US AQI does a PM2.5 of 35.4 µg/m3 give?' }, { us_aqi: 100, category: 'Moderate', basis: 'calculated' }],
  ['G3', 'yes', { question: 'If PM10 is 160 ug/m3 and NO2 at 120 ppb, what is the AQI category?' }, { us_aqi: 105, category: 'Unhealthy for Sensitive Groups', basis: 'calculated', defining_parameter: 'nitrogen dioxide' }],
  ['G4', 'yes', { question: 'With PM2.5 at 300 µg/m³, how does the city rate on the US AQI?' }, { us_aqi: null, category: 'Hazardous', basis: 'calculated' }],
  ['G5', 'yes', { question: 'How does 45 ppb of ozone rate on the AQI?' }, { us_aqi: 42, basis: 'calculated' }],
  ['G6', 'yes', { question: 'My only measurement is a 24 hour PM2.5 average of 9.0 µg/m³. Which AQI band does it fall in?' }, { us_aqi: 50, category: 'Good', basis: 'calculated' }],
  ['G7', 'yes', { question: 'Carbon monoxide 8-hour 9.4 ppm and SO2 1-hour 76 ppb: overall US AQI?' }, { us_aqi: 101, basis: 'calculated', defining_parameter: 'sulphur dioxide' }],
  ['G8', 'no', { question: 'With ozone 1-hour 0.090 ppm, what is the AQI?' }],
  // H. a whole past day from the model: the peak with its hour, the mean, the low
  ['H1', 'yes', { question: 'Highest hourly US AQI in Manchester on 14 August 2025, and the UTC hour it happened?' }, { placeHas: 'Manchester', basis: 'modelled', day_basis: 'UTC day' }],
  ['H2', 'yes', { question: 'Which AQI band was Casablanca in on 2026-10-27?' }, { placeHas: 'Casablanca', basis: 'modelled' }],
  ['H3', 'yes', { question: 'New Delhi, India at present, from the Open-Meteo model: US AQI with PM10 and PM2.5.' }, { placeHas: 'New Delhi', basis: 'modelled' }],
  ['H4', 'yes', { question: 'What was the mean PM2.5 in Marseille on 2026-09-21?' }, { placeHas: 'Marseille', basis: 'modelled' }],
  ['H5', 'yes', { question: 'What was the lowest US AQI in Tokyo on 10 March 2026?' }, { placeHas: 'Tokyo', basis: 'modelled' }],
  ['H6', 'yes', { question: 'Manchester, 14 August 2025: top US AQI of the day' }, { placeHas: 'Manchester', basis: 'modelled' }],
  ['H7', 'yes', { question: 'Chicago US AQI from the Open-Meteo model, now.' }, { placeHas: 'Chicago', basis: 'modelled' }],
  // A name typed without its accent is the big city of that name, not a small town spelled the same way.
  ['H8', 'yes', { question: 'Medellin, 2026-10-19 at 07:00 UTC: what were PM10 and the AQI band?' }, { placeHas: 'Colombia', basis: 'modelled' }],
  ['H9', 'yes', { question: 'Air quality in Sao Paulo right now' }, { placeHas: 'Brazil', basis: 'modelled' }],
  ['H10', 'yes', { question: 'What was the US AQI in Malaga on 6 October 2026?' }, { placeHas: 'Spain', basis: 'modelled' }],
  ['H11', 'yes', { question: 'What was the US AQI in Malaga, New Jersey on 6 October 2026?' }, { placeHas: 'New Jersey' }],
  // I. an index the request states itself: its own category and the official activity guidance, never a refigured one
  ['I1', 'yes', { question: 'Our school sensor in Fresno says US AQI 88, PM2.5 29.1 µg/m3. Which health category is that, and can the children play outside?' }, { us_aqi: 88, category: 'Moderate', basis: 'reference', stated_us_aqi: 88, answerHas: 'Unusually sensitive people' }],
  ['I2', 'yes', { question: 'The station reports AQI 155. Is it safe to run outside?' }, { us_aqi: 155, category: 'Unhealthy', basis: 'reference', answerHas: 'avoid long or intense outdoor activities' }],
  ['I3', 'yes', { question: 'US AQI: 42, PM2.5 8.0 ug/m3. Which category?' }, { us_aqi: 42, category: 'Good', basis: 'reference', answerHas: 'an index of 44' }],
  ['I4', 'yes', { question: 'With an air quality index of 210 in Lahore, should children play outdoors?' }, { us_aqi: 210, category: 'Very Unhealthy', basis: 'reference' }],
  ['I5', 'yes', { question: 'The AQI was 301 this morning. What should people do?' }, { us_aqi: 301, category: 'Hazardous', basis: 'reference', answerHas: 'Everyone should avoid all physical activity outdoors' }],
  ['I6', 'yes', { question: 'Is an AQI of 100 safe?' }, { us_aqi: 100, category: 'Moderate', basis: 'reference' }],
  ['I7', 'yes', { question: 'A sensor reads 68 on the US AQI while PM2.5 is 40 µg/m3 over 24 hours. What category is the reading?' }, { us_aqi: 68, category: 'Moderate', basis: 'reference', answerHas: 'a different category from the stated index' }],
  // guidance added to a worked out or a live answer when the question asks what to do
  ['I8', 'yes', { question: 'PM2.5 is 40 µg/m3 over 24 hours. What is the AQI and should I exercise outside?' }, { us_aqi: 112, basis: 'calculated', answerHas: 'Outdoor activity at Unhealthy for Sensitive Groups' }],
  ['I9', 'yes', { question: 'Is it safe to exercise outdoors in Delhi right now?' }, { placeHas: 'Delhi', answerHas: 'Outdoor activity at' }],
  // not a stated index: an hour, a range, a threshold
  ['I10', 'yes', { question: 'What was the AQI at 3 pm in Denver yesterday?' }, { placeHas: 'Denver' }],
  ['I11', 'yes', { question: 'What does AQI 101 to 150 mean for health?' }, { basis: 'reference', category: 'Unhealthy for Sensitive Groups', answerHas: 'Sensitive groups' }],
  ['I13', 'yes', { question: 'An AQI between 120 and 180, is that unhealthy?' }, { basis: 'reference', category: null, answerHas: 'covers 2 categories' }],
  // who the answer is for is never the place
  ['I14', 'yes', { question: 'Is the air in Nairobi safe for children today?' }, { placeHas: 'Nairobi', answerHas: 'Outdoor activity at' }],
  ['I15', 'no', { question: 'Is the air quality good for outdoor exercise?' }],
  ['I12', 'yes', { question: 'Is the AQI above 100 in Houston today? Is that unhealthy?' }, { placeHas: 'Houston' }],
  // the first sentence carries every reading the question names, and the text carries no figure it did not ask for
  ['J1', 'yes', { question: 'Osaka right now: PM2.5, PM10 and the overall US index?' }, { placeHas: 'Osaka', basis: 'modelled', verdictHas: 'PM10 at', answerLacks: 'European AQI' }],
  ['J2', 'yes', { question: 'Montevideo at 2026-09-14 05:00 UTC: what were PM10 and the AQI band?' }, { placeHas: 'Uruguay', basis: 'modelled', verdictHas: 'PM10 at', answerLacks: 'local time' }],
  ['J3', 'yes', { question: 'Karachi at 2026-03-12 22:00 UTC: US AQI and PM2.5?' }, { placeHas: 'Karachi', verdictHas: 'PM2.5 at', answerLacks: 'nitrogen dioxide' }],
  ['J4', 'yes', { question: 'When did ozone top out in Porto on 2025-10-23, and at what hourly level?' }, { placeHas: 'Porto', verdictHas: 'micrograms per cubic metre at', answerLacks: 'mean of the day' }],
  ['J5', 'yes', { question: 'How much particulate matter and ozone hung over Helsinki on 2026-10-09?' }, { placeHas: 'Helsinki', answerHas: 'PM2.5 peaked' }],
  ['J6', 'yes', { question: 'European AQI and US AQI in Busan now?' }, { placeHas: 'Busan', verdictHas: 'European AQI', answerLacks: 'PM2.5' }],
  // polite and filler words around the place are not part of it
  ['K1', 'yes', { question: 'Current air quality index for Osaka, Japan, please' }, { placeHas: 'Osaka' }],
  ['K2', 'yes', { question: 'Air quality in Nairobi right now, thanks' }, { placeHas: 'Nairobi' }],
  ['K3', 'yes', { question: 'Kindly give the PM2.5 level for Accra, Ghana.' }, { placeHas: 'Accra' }],
  ['K4', 'yes', { question: 'What is the AQI in the city of Lyon, France today?' }, { placeHas: 'Lyon' }],
  ['K5', 'yes', { question: 'Show me the AQI and PM10 for Cairo, Egypt asap' }, { placeHas: 'Cairo', verdictHas: 'PM10 at' }],
  ['K6', 'yes', { location: 'Lima, Peru, please' }, { placeHas: 'Peru' }],
  ['K7', 'yes', { question: 'PM2.5 in Quito, Ecuador at the moment, thank you!' }, { placeHas: 'Quito' }],
  // L. a past US day that asks for the index and also names a pollutant: the measured index leads, then the pollutant's
  // own measured index and its modelled level, each labelled. With no pollutant named, no extra figure is given.
  ['L1', 'yes', { question: 'Salt Lake City on 2026-12-09: what were the AQI and the PM10?' }, { basis: 'measured', placeHas: 'Salt Lake City', answerHas: 'The PM10 index was' }],
  ['L2', 'yes', { question: 'Salt Lake City on 2026-12-09: what were the AQI and the PM10?' }, { answerHas: 'its modelled daily mean was' }],
  ['L3', 'yes', { question: 'PM2.5 and the AQI band for Salt Lake City on 2026-12-09' }, { basis: 'measured', answerHas: 'The modelled PM2.5 daily mean was' }],
  ['L4', 'yes', { question: 'What was the AQI in Denver on 2026-12-03?' }, { basis: 'measured', answerLacks: 'modelled' }],
  ['L5', 'yes', { question: 'What was the AQI in Denver on 2026-12-03?' }, { answerLacks: 'PM10' }],
  // a US question that asks for levels: modelled levels lead, the AirNow monitor index follows
  ['L1', 'yes', { question: 'What is the current ozone level in Atlanta, Georgia?' }, { placeHas: 'Atlanta', basis: 'modelled', verdictHas: 'ozone at' }],
  ['L2', 'yes', { question: 'Current NO2 levels in Denver, Colorado?' }, { placeHas: 'Denver', verdictHas: 'nitrogen dioxide at' }],
  ['L3', 'yes', { question: 'Denver, Colorado: what does the AQI read at the moment?' }, { basis: 'measured' }],
  ['L4', 'yes', { question: 'What are the AQI categories?' }, { basis: 'reference' }],
  // refusals that must refuse
  ['N1', 'no', { question: 'What is the air quality in Qwzxtrplk right now?' }],
  ['N2', 'no', { question: 'What was the air quality in Delhi on 1999-05-01?' }],
  ['N3', 'no', { question: 'banana purple seventeen' }],
  ['N4', 'no', { question: 'What will the air quality be in Paris on 2027-03-01?' }],
  ['N5', 'no', { question: 'What was the PSI in Singapore on 2014-06-01?' }],
  // loose words must never be read as a place
  ['N6', 'no', { question: 'What is the air quality and because of which pollutant?' }],
  ['N7', 'no', { question: 'Give the daily maximum US AQI in UTC.' }],
];

// A question that names a place and asks for a reading must get a reading: never the scale table, never a refusal.
const READINGS = [
  'Austin, Texas: give me PM2.5, PM10 and the US AQI levels as they stand now.',
  'What are the current pollution levels in Denver, Colorado?',
  'What are the PM2.5 levels in Chicago right now?',
  'What is the AQI level in Phoenix, AZ today?',
  'What are the ozone levels in Atlanta this afternoon?',
  'What are the air quality levels in Mumbai?',
  'What is the US AQI scale reading for Seattle now?',
  "What are today's particulate levels and the AQI for Boston, MA?",
  'What were the PM2.5 and ozone levels in Barcelona on 2026-06-17?',
  'What was the AQI category in Rome on 3 March 2026?',
  'What are the AQI levels and categories in Jakarta at the moment?',
  'What were the air quality levels in Santiago, Chile at 2026-08-01 15:00 UTC?',
  'How bad is the air in Lahore right now, and what category is it?',
  'Is the air quality index in Mexico City in the unhealthy range now?',
  'PM10 and NO2 levels for Warsaw now?',
  'Give me the composite AQI with PM2.5 and PM10 levels in Bangkok, Thailand.',
  'Report the US AQI band for Sydney, Australia right now.',
  'What are the latest pollutant levels in Calgary, Canada?',
  'Which category does the air in Dhaka fall in today?',
  'What is the European AQI scale value in Vienna now?',
  'What are the AQI readings for Salt Lake City, Utah, please?',
  'Live US AQI and fine particle levels in Miami, FL',
  'What are the NO2 levels in Birmingham, UK at 2026-11-23 08:00 UTC?',
  'Tell me the PM2.5 concentration levels in Johannesburg today, thank you.',
  'What were the AQI levels in Fresno, California yesterday?',
  'What are the smog levels in Beijing?',
];
READINGS.forEach((question, i) => Q.push([`R${i + 1}`, 'yes', { question }, { basisNot: 'reference' }]));

const only = process.argv[2];
const rows = [];
for (const [id, expect, q, want] of Q) {
  if (only && !id.startsWith(only)) continue;
  const t0 = Date.now();
  let r;
  try { r = await airQuality(q); } catch (e) { r = { status: 500, body: { error: 'crash', reason: String(e.stack || e).slice(0, 200) } }; }
  const secs = (Date.now() - t0) / 1000;
  const ok = r.status === 200;
  const b = r.body;
  const value = ok ? (b.us_aqi != null ? `AQI ${b.us_aqi}` : b.psi_24h ? `PSI ${JSON.stringify(b.psi_24h)}` : b.index || '') + (b.category ? ` ${b.category}` : '') : `${r.status} ${b.reason}`;
  let pass = (expect === 'yes') === ok;
  // Exact checks where the right value is known.
  if (pass && ok && want) {
    for (const [k, v] of Object.entries(want)) {
      if (k === 'placeHas') { if (!String(b.place || '').includes(v)) pass = false; }
      else if (k === 'answerHas') { if (!String(b.answer || '').includes(v)) pass = false; }
      else if (k === 'answerLacks') { if (String(b.answer || '').includes(v)) pass = false; }
      else if (k === 'basisNot') { if (b.basis === v) pass = false; }
      else if (k === 'verdictHas') { if (!String(b.verdict || '').includes(v)) pass = false; }
      else if (b[k] !== v) pass = false;
    }
  }
  rows.push({ id, expect, q, status: r.status, body: b, internal: r.internal, secs, pass });
  console.log(`${id.padEnd(3)} | ${(q.question || JSON.stringify(q)).slice(0, 70).padEnd(70)} | ${ok ? 'YES' : 'NO '} | ${pass ? 'as expected' : 'UNEXPECTED '} | ${value.slice(0, 40).padEnd(40)} | ${(ok ? `${b.basis}: ${b.source_name}` : '').slice(0, 48).padEnd(48)} | ${secs.toFixed(1).padStart(5)}s`);
  console.log(`      ${ok ? b.answer : b.error + (r.internal ? '  [log: ' + String(r.internal).slice(0, 120) + ']' : '')}`);
}
writeFileSync(new URL('./air-last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
const n = rows.length;
console.log(`\nAnswered: ${rows.filter((r) => r.status === 200).length} of ${n}`);
console.log(`Behaved as expected (answered when it should, refused when it should): ${rows.filter((r) => r.pass).length} of ${n}`);
console.log(`Measured: ${rows.filter((r) => r.body.basis === 'measured' && r.status === 200).length}, modelled: ${rows.filter((r) => r.body.basis === 'modelled').length}, official tables: ${rows.filter((r) => r.body.basis === 'reference').length}`);
console.log(`Slowest: ${Math.max(...rows.map((r) => r.secs)).toFixed(1)} s`);
