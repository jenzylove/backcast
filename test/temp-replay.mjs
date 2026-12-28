// Replays the current temperature engine against the live public sources.
// Each answer is checked against the MET Norway reading for the nearest hour fetched again inside this test for the same place,
// not through the engine, and the place found is checked against the city and country the question meant.
// Run: node test/temp-replay.mjs   (exits 0 only when every case behaves as expected)
import { tempNow, cityFromQuestion } from '../src/engines/temp/service.mjs';

const UA = { 'user-agent': 'backcast/0.1 (public data client)', accept: 'application/json' };
async function rawMetNo(lat, lon) {
  const r = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, { headers: { 'user-agent': 'backcast-test/1.0 github.com/jenzylove/backcast' } });
  const ts = (await r.json()).properties.timeseries.slice(0, 4); const now = Date.now();
  let best = null; for (const e of ts) { const ms = Date.parse(e.time); const v = e.data.instant.details.air_temperature; if (!best || Math.abs(ms - now) < Math.abs(best.ms - now)) best = { ms, c: v }; }
  return best;
}
async function rawOpenMeteo(lat, lon) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m`;
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(10000) });
  const j = await r.json();
  return { c: j.current.temperature_2m, time: j.current.time };
}

let n = 0, good = 0;
const bad = [];
function report(group, label, ok, detail) {
  n++; if (ok) good++; else bad.push(`${group} | ${label}`);
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${group.padEnd(8)} | ${label.slice(0, 56).padEnd(56)} | ${detail}`);
}
function house(b) {
  const issues = [];
  const text = b.answer || b.error || '';
  if (/[A-Za-z0-9][-\u2010-\u2015][A-Za-z0-9]|\s[-\u2013\u2014]\s|\s-\d/.test(text)) issues.push('dash in sentence');
  if (/\b(?:HTTP|ERR|null|undefined|NaN)\b/.test(text)) issues.push('code in sentence');
  if (b.answer && Object.keys(b)[0] !== 'answer') issues.push('answer not first');
  if (b.answer && !(b.confidence > 0 && b.confidence <= 1)) issues.push('confidence');
  if (b.answer && (!Array.isArray(b.limitations) || !b.source_url || !b.as_of || !b.fetched_at)) issues.push('fields');
  if (b.answer && Math.abs(b.temperature_f - (b.temperature_c * 9 / 5 + 32)) > 0.06) issues.push('fahrenheit does not match');
  return issues;
}

// [params, expected city name, expected country code, expected region or null]
const CASES = [
  [{ city: 'Dublin' }, 'Dublin', 'IE'],
  [{ question: 'What is the temperature in Dublin right now?' }, 'Dublin', 'IE'],
  [{ city: 'dublin', question: 'What is the temperature in Dublin right now?' }, 'Dublin', 'IE'],
  [{ question: 'How hot is it in Osaka at the moment?' }, 'Osaka', 'JP'],
  [{ question: 'What is the current temperature in Paris, France?' }, 'Paris', 'FR'],
  [{ city: 'Paris, TX' }, 'Paris', 'US', 'Texas'],
  [{ city: 'Paris, Texas' }, 'Paris', 'US', 'Texas'],
  [{ city: 'Austin, TX' }, 'Austin', 'US', 'Texas'],
  [{ question: 'Current temperature in New York City?' }, 'New York', 'US', 'New York'],
  [{ city: 'NYC' }, 'New York', 'US', 'New York'],
  [{ question: "What's the temp in Sydney right now?" }, 'Sydney', 'AU'],
  [{ question: 'How cold is it in Moscow, Russia right now?' }, 'Moscow', 'RU'],
  [{ question: 'Temperature in Kansas City in Fahrenheit?' }, 'Kansas City', 'US', 'Missouri'],
  [{ question: 'What is the temperature in Mexico City now?' }, 'Mexico City', 'MX'],
  [{ question: 'Lagos temperature now' }, 'Lagos', 'NG'],
  [{ city: 'Berlin, Germany' }, 'Berlin', 'DE'],
  [{ question: 'How many degrees Celsius is it in Cairo today?' }, 'Cairo', 'EG'],
  [{ city: 'Toronto, ON' }, 'Toronto', 'CA'],
  [{ city: 'Perth, WA' }, 'Perth', 'AU'],
  [{ city: 'Seattle, WA' }, 'Seattle', 'US', 'Washington'],
  [{ question: 'How warm is it currently in São Paulo?' }, 'São Paulo', 'BR'],
  [{ question: 'What is the temperature like in Zurich right now?' }, 'Zürich', 'CH'],
  [{ city: 'Mumbai' }, 'Mumbai', 'IN'],
  [{ question: 'Tell me the current temperature for Chicago, IL' }, 'Chicago', 'US', 'Illinois'],
  [{ question: 'What is the temperature of Nairobi right now?' }, 'Nairobi', 'KE'],
  [{ city: 'Washington, DC' }, 'Washington', 'US'],
  [{ question: 'Is it cold in Oslo right now? What is the temperature there?' }, 'Oslo', 'NO'],
];
const REFUSE = [
  [{}, 'missing'],
  [{ question: 'What is the temperature right now?' }, 'missing'],
  [{ city: 'Qwxzzytown' }, 'unknown_place'],
];

// The place is read out of the question the same way each time.
const PARSE = [
  ['What is the temperature in Dublin right now?', 'Dublin'],
  ['How cold is it in Moscow, Russia right now?', 'Moscow, Russia'],
  ['Temperature in Kansas City in Fahrenheit?', 'Kansas City'],
  ['Lagos temperature now', 'Lagos'],
  ['Is it cold in Oslo right now? What is the temperature there?', 'Oslo'],
  ['What is the current temperature in Mexico City?', 'Mexico City'],
];
for (const [q, want] of PARSE) { const got = cityFromQuestion(q); report('parse', q, got === want, `${got}`); }

for (const [q, name, cc, region] of CASES) {
  const label = q.question || q.city;
  let r;
  try { r = await tempNow(q); } catch (e) { report('answer', label, false, `threw ${e.message}`); continue; }
  const b = r.body;
  if (r.status !== 200) { report('answer', label, false, `status ${r.status} ${b.error}`); continue; }
  const issues = house(b);
  const fold = (x) => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z ]/g, '').toLowerCase();
  if (!fold(b.city).startsWith(fold(name))) issues.push(`city ${b.city} not ${name}`);
  if (b.country_code !== cc) issues.push(`country ${b.country_code} not ${cc}`);
  if (region && b.region !== region) issues.push(`region ${b.region} not ${region}`);
  let raw = null;
  if (/MET Norway/.test(b.source_name) && !/fallback/.test(b.source_name)) {
    try { raw = await rawMetNo(b.latitude, b.longitude); } catch { issues.push('raw MET Norway read failed'); }
    if (raw && Math.abs(raw.c - b.temperature_c) > 0.5) issues.push(`gap to raw MET Norway ${(raw.c - b.temperature_c).toFixed(1)} C`);
  } else issues.push(`not from MET Norway: ${b.source_name}`);
  if (!/degrees Celsius \(.+degrees Fahrenheit\) in .+, as of \d\d:\d\d UTC/.test(b.answer)) issues.push('answer shape');
  report('answer', label, !issues.length, issues.length ? issues.join('; ') : `${b.temperature_c} vs raw ${raw && raw.c} | ${b.answer}`);
}
for (const [q, reason] of REFUSE) {
  const label = q.question || q.city || '(nothing)';
  const r = await tempNow(q);
  const issues = house(r.body);
  if (r.status === 200) issues.push(`answered: ${r.body.answer}`);
  else if (r.body.reason !== reason) issues.push(`reason ${r.body.reason} not ${reason}`);
  report('refuse', label, !issues.length, issues.length ? issues.join('; ') : `${r.status} ${r.body.error}`);
}

console.log(bad.length ? `\nFailed:\n  ${bad.join('\n  ')}` : '');
console.log(`${good} of ${n} behaved as expected`);
process.exit(good === n ? 0 : 1);
