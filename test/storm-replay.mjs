// Storm risk replay: calls the handler directly against the live sources.
// Run: node test/storm-replay.mjs
// Live alert cases are taken from the weather service feed at run time, so they change from run to run.
import { writeFileSync } from 'node:fs';
import { stormRisk, warm } from '../src/engines/storm/service.mjs';
import { liveAlerts, norm } from '../src/engines/storm/nws.mjs';
import { alertCounts, alertValue } from '../src/engines/storm/rule.mjs';

const KEYS = ['answer', 'verdict', 'confidence', 'location', 'risk_score', 'risk_level', 'peak_gust_kmh', 'precipitation_mm', 'window', 'window_hours', 'thunderstorm_hours', 'forecast_points', 'basis', 'driver', 'alerts', 'official_forecast', 'zones', 'matched', 'rule', 'as_of', 'source_name', 'source_url', 'source', 'sources', 'limitations', 'fetched_at'];
const LEVELS = ['LOW', 'MODERATE', 'HIGH', 'SEVERE'];
const cutBytes = (s, n) => { const b = Buffer.from(s); if (b.length <= n) return s; let t = b.subarray(0, n).toString('utf8'); return t.replace(/\uFFFD+$/, ''); };

function shape(b) {
  const miss = KEYS.filter((k) => !(k in b));
  if (miss.length) return `missing ${miss.join(', ')}`;
  if (!(b.risk_score >= 0 && b.risk_score <= 1)) return 'score out of range';
  if (!LEVELS.includes(b.risk_level)) return 'bad level';
  if (b.peak_gust_kmh != null && !(b.peak_gust_kmh >= 0 && b.peak_gust_kmh <= 500)) return 'gust out of range';
  if (b.precipitation_mm != null && !(b.precipitation_mm >= 0 && b.precipitation_mm <= 5000)) return 'precipitation out of range';
  if (!(b.confidence > 0 && b.confidence <= 1)) return 'bad confidence';
  if (!b.answer.startsWith(b.verdict)) return 'verdict is not the first sentence';
  if (Object.keys(b)[0] !== 'answer') return 'answer is not the first key';
  if (!/^Storm risk for .+ is (LOW|MODERATE|HIGH|SEVERE) at \d\.\d\d over the next \d+ hours?/.test(b.answer)) return 'answer does not lead with the level';
  if (b.answer.split(/\s+/).length > 60) return 'answer over 60 words';
  if (/\d\s*-\s*\d|\s[-\u2013\u2014]\s/.test(b.answer.replace(/"[^"]*"/g, ''))) return 'dash in the answer';
  return null;
}
const ok200 = (r) => (r.status !== 200 ? `status ${r.status} ${r.body.reason}` : shape(r.body));
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

const cases = [];
const add = (id, q, check) => cases.push({ id, q, check });

// ---------------------------------------------------------------- live alert texts
await warm();
const nowMs = Date.now();
const winEnd = Math.floor(nowMs / 3600000) * 3600000 + 24 * 3600000;
const { list } = await liveAlerts(nowMs);
const land = (a) => a.ugc.length && a.ugc.every((u) => /^[A-Z]{2}[ZC]\d{3}$/.test(u) && !/^(AM|AN|GM|LC|LE|LH|LM|LO|LS|PH|PK|PM|PS|PZ)/.test(u));
const byArea = new Map();
for (const a of list) { if (a.status !== 'Actual') continue; const k = a.areaNorm; if (!byArea.has(k)) byArea.set(k, new Set()); byArea.get(k).add(a.ugc.join(',')); }
const pool = list.filter((a) => land(a) && alertCounts(a, nowMs, winEnd) && byArea.get(a.areaNorm).size === 1)
  .sort((x, y) => Buffer.byteLength(y.areaDesc) - Buffer.byteLength(x.areaDesc));
const picked = [], states = new Set();
for (const a of pool) { const st = a.ugc[0].slice(0, 2); if (states.has(st)) continue; states.add(st); picked.push(a); if (picked.length >= 12) break; }
for (const a of pool) { if (picked.length >= 12) break; if (!picked.includes(a)) picked.push(a); }

function alertCheck(a, text) {
  // When the cut text starts more than one alert area list with different zones, the engine may only use the names it can see.
  const n = norm(text);
  const sets = new Set(list.filter((x) => x.status === 'Actual' && x.ugc.length && x.areaNorm.startsWith(n)).map((x) => x.ugc.join(',')));
  const loose = Buffer.byteLength(text) >= 240 && sets.size > 1;
  return (r) => {
    const e = ok200(r); if (e) return e;
    const ids = r.body.zones.map((z) => z.id);
    if (loose ? !ids.every((i) => a.ugc.includes(i)) : !sameSet(ids, a.ugc)) return `zones ${ids.join(',')} not ${a.ugc.join(',')}`;
    const want = alertValue(a.severity, a.certainty, a.event);
    if (r.body.risk_score + 1e-9 < want) return `score ${r.body.risk_score} below ${want}`;
    return null;
  };
}
picked.forEach((a, i) => {
  const tag = `L${i + 1}`;
  const label = `${a.event} ${a.ugc[0].slice(0, 2)}`;
  add(`${tag}a`, { location: a.areaDesc, _label: label }, alertCheck(a, a.areaDesc));
  if (Buffer.byteLength(a.areaDesc) > 256) { const c = cutBytes(a.areaDesc, 256); add(`${tag}b`, { location: c, _label: label + ' cut' }, alertCheck(a, c)); }
  const l = cutBytes('NWS warning or advisory for ' + a.areaDesc, 256);
  add(`${tag}c`, { location: l, _label: label + ' lead in' }, alertCheck(a, l.replace(/^NWS warning or advisory for /, '')));
});

// ---------------------------------------------------------------- fixed cases
const zonesIn = (want, st) => (r) => { const e = ok200(r); if (e) return e; const ids = r.body.zones.map((z) => z.id); if (!want.every((w) => ids.includes(w))) return `zones ${ids.join(',')} lack ${want.join(',')}`; if (st && !r.body.zones.every((z) => z.state === st)) return 'zone outside ' + st; return null; };
const official = (re) => (r) => { const e = ok200(r); if (e) return e; if (r.body.basis !== 'official') return 'not official'; if (re && !re.test(r.body.location)) return `location ${r.body.location}`; return null; };
const modelled = (r) => { const e = ok200(r); if (e) return e; if (r.body.basis !== 'modelled' || r.body.confidence !== 0.6) return 'not modelled'; if (r.body.peak_gust_kmh == null) return 'no gust'; return null; };
const refuse = (status) => (r) => (r.status === status && r.body.error && r.body.reason ? null : `status ${r.status}`);
const hours = (h, note) => (r) => { const e = ok200(r); if (e) return e; if (r.body.window_hours !== h) return `hours ${r.body.window_hours}`; if (!r.body.window.endsWith(`(${h} hour${h === 1 ? '' : 's'})`)) return 'window text'; if (note && !r.body.limitations.some((x) => note.test(x))) return 'no limitation about hours'; return null; };

const EX1 = 'Eastern Shasta County Mountains and Southern Cascades Above 3000 ft; Burney Basin; Lassen Volcanic National Park; Sierra Nevada of Tehama-Bu';
add('R1', { location: EX1 }, zonesIn(['CAZ126', 'CAZ127', 'CAZ128'], 'CA'));
add('R2', { location: 'NWS warning or advisory for ' + EX1 }, zonesIn(['CAZ126', 'CAZ127', 'CAZ128'], 'CA'));
add('R3', { location: 'Shasta County' }, zonesIn(['CAC089'], 'CA'));
add('R4', { location: 'Southern Trinity; Northwestern and Central Trinity; Northeastern Trinity' }, zonesIn(['CAZ108', 'CAZ116', 'CAZ117'], 'CA'));
add('Z1', { location: 'Burney Basin' }, zonesIn(['CAZ127'], 'CA'));
add('Z2', { location: 'Lassen Volcanic National Park' }, zonesIn(['CAZ128'], 'CA'));
add('Z3', { location: 'South-Central Shasta County Including Redding Metro' }, zonesIn(['CAZ124'], 'CA'));
add('C1', { location: 'Harris County, TX' }, zonesIn(['TXC201'], 'TX'));
add('C2', { location: 'Harris County, Texas' }, zonesIn(['TXC201'], 'TX'));
add('C3', { location: 'Washington County' }, (r) => (r.status === 404 && r.body.reason === 'ambiguous') ? null : (r.status === 200 && r.body.limitations.some((x) => /only the one in/.test(x)) ? null : `status ${r.status}`));
add('C4', { location: 'Orleans Parish' }, zonesIn(['LAC071'], 'LA'));
add('T1', { location: 'Miami' }, official(/Florida/));
add('T2', { location: 'Denver' }, official(/Colorado/));
add('T3', { location: 'Anchorage' }, official(/Alaska/));
add('T4', { location: 'Honolulu' }, official(/Hawaii/));
add('T5', { location: 'San Juan Puerto Rico' }, official(/Puerto Rico/));
add('T6', { location: 'Redding CA' }, official(/Redding, California/));
add('T7', { question: 'What is the storm risk for Miami over the next 48 hours?' }, hours(48));
add('T8', { location: 'Qwzxtrplk', question: 'weather alerts in Denver, CO' }, official(/Colorado/));
// A part of a state named in plain words, and a metro area.
add('A1', { location: 'Grande Ronde Valley area of Oregon' }, zonesIn(['ORZ049'], 'OR'));
add('A2', { location: 'Arches/Grand Flat region in Utah' }, zonesIn(['UTZ027'], 'UT'));
add('A3', { location: 'Paris in Texas' }, official(/Paris, Texas/));
add('A4', { location: 'Greater Houston area' }, official(/Houston, Texas/));
add('A5', { location: 'San Francisco Bay Area' }, official(/San Francisco, California/));
add('A6', { location: 'University of Washington' }, official(/Washington/));
add('X1', { location: '40.73,-122.94' }, official(/Weaverville/));
add('X2', { location: '25.77, -80.19' }, official(/Miami/));
add('S1', { location: 'California' }, (r) => { const e = ok200(r); if (e) return e; return r.body.peak_gust_kmh === null && r.body.confidence === 0.75 ? null : 'not statewide'; });
add('S2', { location: 'TX' }, (r) => { const e = ok200(r); if (e) return e; return r.body.precipitation_mm === null && r.body.confidence === 0.75 ? null : 'not statewide'; });
add('O1', { location: 'London' }, modelled);
add('O2', { location: 'Lagos' }, modelled);
add('O3', { location: 'Tokyo' }, modelled);
add('O4', { location: 'Manila' }, modelled);
for (const h of [1, 6, 24, 72, 168, 240]) add(`W${h}`, { location: 'Denver', window_hours: h }, hours(h));
add('WB0', { location: 'Denver', window_hours: 0 }, hours(1, /from 1 to 240 hours/));
add('WB999', { location: 'Denver', window_hours: 999 }, hours(240, /from 1 to 240 hours/));
add('WBabc', { location: 'Denver', window_hours: 'abc' }, hours(24, /could not be read/));
add('WM', { location: 'Tokyo', window_hours: 240 }, (r) => { const e = modelled(r); if (e) return e; return r.body.window_hours === 240 ? null : 'hours'; });
add('N1', {}, refuse(400));
add('N2', { location: '' }, refuse(400));
add('N3', { location: ' ?? ' }, refuse(400));
add('N4', { location: 'Qwzxtrplk vbnmz' }, refuse(404));
add('N5', { location: 'Xyzzy Plover County, TX' }, refuse(404));
add('N6', { location: 'Notaplace Mountains; Zzzz Basin' }, refuse(404));
// Open ocean: the weather service has nothing there. A weather model figure is real data, so a modelled answer is allowed.
add('N7', { location: '0,-150' }, (r) => (r.status === 404 || (r.status === 200 && r.body.basis === 'modelled')) ? null : `status ${r.status}`);

// ---------------------------------------------------------------- shapes learned from the first network tests
// A country named alone is the country, answered at its capital as the World Bank country list gives it.
const capital = (cap) => (r) => { const e = ok200(r); if (e) return e; if (!new RegExp(cap).test(r.body.location)) return `location ${r.body.location}`; if (!/at its capital/.test(r.body.answer)) return 'capital not said in the answer'; if (!r.body.limitations.some((x) => /answered at its capital/.test(x))) return 'no limitation'; return null; };
add('K1', { location: 'Peru' }, capital('Lima'));
add('K2', { location: 'Kenya' }, capital('Nairobi'));
add('K3', { location: 'japan' }, capital('Tokyo'));
add('K4', { location: 'Brazil', window_hours: 72 }, capital('Bras'));
add('K5', { location: 'Lebanon' }, capital('Beirut'));
add('K6', { location: 'the United States' }, (r) => { const e = capital('Washington')(r); if (e) return e; return r.body.basis === 'official' ? null : 'not official'; });
add('K7', { question: 'What is the storm risk for India over the next 48 hours?' }, (r) => capital('New Delhi')(r) || (r.body.window_hours === 48 ? null : 'hours'));
add('K8', { location: 'Lima, Peru' }, (r) => { const e = modelled(r); if (e) return e; return /at its capital/.test(r.body.answer) ? 'a town was taken as the country' : null; });
// Marine zones, with and without the forecast office after a comma, alone and in a list.
const marine = (id) => (r) => { const e = ok200(r); if (e) return e; const ids = r.body.zones.map((z) => z.id); if (!ids.includes(id)) return `zones ${ids.join(',')} lack ${id}`; if (r.body.peak_gust_kmh == null) return 'no gust'; return null; };
add('M1', { location: 'Puget Sound and Hood Canal, NWS Seattle WA' }, marine('PZZ135'));
add('M2', { location: 'Galveston Bay (NWS Houston/Galveston TX)' }, marine('GMZ335'));
add('M3', { location: 'Galveston Bay' }, marine('GMZ335'));
add('M4', { location: 'Chesapeake Bay from Pooles Island to Sandy Point MD; Chesapeake Bay from Sandy Point to North Beach MD, NWS Baltimore MD/Washington DC' }, (r) => marine('ANZ531')(r) || marine('ANZ532')(r));
add('M5', { location: 'San Francisco Bay South of the Bay Bridge, National Weather Service San Francisco CA', window_hours: 48 }, marine('PZZ531'));
// A town with its state and country, a long window (the network asks for up to 240 hours).
add('U1', { location: 'Lansing, Michigan, USA', window_hours: 120 }, (r) => official(/Lansing, Michigan/)(r) || hours(120)(r));
add('U2', { location: 'Boulder, Colorado, United States' }, official(/Boulder, Colorado/));
add('U3', { location: 'Klamath Falls area of Oregon' }, (r) => { const e = ok200(r); if (e) return e; return /Oregon/.test(r.body.location) ? null : `location ${r.body.location}`; });
add('U4', { location: 'Seattle, WA', window_hours: 240 }, hours(240));

// A city with its state is the city, not a county or weather zone of the same name. Each check reads where the answer
// was placed: the forecast point must sit within 30 km of the city centre, and the county must be the one the city is in.
const km = (a, b) => { const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r; return 6371 * Math.hypot(x, y); };
const cityAt = (lat, lon, county, re) => (r) => {
  const e = ok200(r); if (e) return e;
  if (re && !re.test(r.body.location)) return `location ${r.body.location}`;
  const p = r.body.forecast_points[0];
  const d = km(p, { lat, lon });
  if (d > 30) return `point ${p.lat},${p.lon} is ${Math.round(d)} km from the city`;
  if (county && !r.body.zones.some((z) => z.id === county)) return `zones ${r.body.zones.map((z) => z.id).join(',')} lack ${county}`;
  return null;
};
add('P1', { location: 'Houston, TX' }, cityAt(29.763, -95.363, 'TXC201', /^Houston, Texas/));
add('P2', { location: 'Houston, Texas' }, cityAt(29.763, -95.363, 'TXC201', /^Houston, Texas/));
add('P3', { question: 'What is the storm risk for Houston, TX over the next 48 hours?' }, (r) => cityAt(29.763, -95.363, 'TXC201')(r) || hours(48)(r));
add('P4', { location: 'Houston County, TX' }, zonesIn(['TXC225'], 'TX'));
add('P5', { location: 'Springfield, IL' }, cityAt(39.802, -89.644, 'ILC167', /^Springfield, Illinois/));
add('P6', { location: 'Washington, DC' }, cityAt(38.895, -77.036, 'DCC001'));
add('P7', { location: 'Kansas City, MO' }, cityAt(39.100, -94.578, null, /^Kansas City, Missouri/));
add('P8', { location: 'Portland, OR' }, cityAt(45.523, -122.676, 'ORC051', /^Portland, Oregon/));
add('P9', { location: 'Buffalo, NY' }, cityAt(42.886, -78.878, 'NYC029', /^Buffalo, New York/));
add('P10', { location: 'Miami' }, cityAt(25.774, -80.194, 'FLC086'));
add('P11', { location: 'Dallas, TX' }, cityAt(32.783, -96.807, 'TXC113', /^Dallas, Texas/));
add('P12', { location: 'Orange, CA' }, cityAt(33.788, -117.853, 'CAC059', /^Orange, California/));

// Value checks against the model forecast read by a second route (plain fetch, own arithmetic).
async function rawModel(points, winStart, winEnd) {
  let gust = null, total = null;
  for (const p of points) {
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&hourly=wind_gusts_10m,precipitation&wind_speed_unit=kmh&precipitation_unit=mm&timezone=GMT&forecast_days=11`;
    let j = null;
    for (let k = 0; k < 3 && !(j && j.hourly); k++) { if (k) await new Promise((res) => setTimeout(res, 1500)); try { j = await (await fetch(u, { headers: { 'user-agent': 'backcast/0.1 (public data client)' } })).json(); } catch { j = null; } }
    if (!j || !j.hourly) return { gust: undefined, total: undefined };
    let g = null, t = 0;
    j.hourly.time.forEach((x, i) => { const end = Date.parse(x + 'Z'); if (end > winStart && end <= winEnd) { const v = j.hourly.wind_gusts_10m[i]; if (v != null && (g == null || v > g)) g = v; t += j.hourly.precipitation[i] || 0; } });
    if (g != null && (gust == null || g > gust)) gust = g;
    if (total == null || t > total) total = t;
  }
  return { gust, total };
}
const VALUE_IDS = new Set(['T1', 'T2', 'T6', 'K1', 'K2', 'M1', 'M3', 'U1', 'U2', 'O1', 'O3', 'R4']);

// ---------------------------------------------------------------- run
const rows = [];
for (const c of cases) {
  const { _label, ...q } = c.q;
  const t0 = Date.now();
  let r;
  try { r = await stormRisk(q); } catch (e) { r = { status: 500, body: { error: 'crash', reason: String(e.stack || e).slice(0, 300) } }; }
  const secs = (Date.now() - t0) / 1000;
  let why = c.check(r);
  if (!why && VALUE_IDS.has(c.id) && r.status === 200) {
    const [a, b] = r.body.window.split(' to ');
    const raw = await rawModel(r.body.forecast_points, Date.parse(a.replace('Z', ':00Z')), Date.parse(b.slice(0, 17).replace('Z', ':00Z')));
    const off = (x, y) => x == null || y == null ? x !== y : Math.abs(x - y) > 0.11;
    if (raw.gust === undefined) why = 'the raw model forecast could not be read for the value check';
    else if (off(r.body.peak_gust_kmh, raw.gust == null ? null : Math.round(raw.gust * 10) / 10) || off(r.body.precipitation_mm, raw.total == null ? null : Math.round(raw.total * 10) / 10)) why = `raw model gust ${raw.gust} precip ${raw.total?.toFixed(2)}`;
    else c.valueChecked = `gust ${raw.gust} precip ${raw.total.toFixed(2)}`;
  }
  const pass = !why;
  rows.push({ id: c.id, q, status: r.status, body: r.body, internal: r.internal, secs, pass, why });
  const b = r.body;
  const asked = (_label ? `[${_label}] ` : '') + (q.location ?? q.question ?? JSON.stringify(q));
  const val = r.status === 200 ? `${b.risk_level} ${b.risk_score.toFixed(2)} ${b.driver} g${b.peak_gust_kmh ?? '-'} p${b.precipitation_mm ?? '-'} c${b.confidence}` : `${r.status} ${b.reason}`;
  console.log(`${c.id.padEnd(6)} | ${asked.slice(0, 64).padEnd(64)} | ${pass ? 'as expected' : 'UNEXPECTED '} | ${val.padEnd(44)} | ${secs.toFixed(1).padStart(5)}s${why ? '  <- ' + why : ''}`);
}
writeFileSync(new URL('./storm-last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
const n = rows.length, good = rows.filter((r) => r.pass).length;
const slow = rows.reduce((a, b) => (b.secs > a.secs ? b : a));
console.log(`\nLive alert cases: ${rows.filter((r) => r.id.startsWith('L')).length} from ${picked.length} alerts in ${new Set(picked.map((a) => a.ugc[0].slice(0, 2))).size} states`);
console.log(`Value checks against the raw model forecast: ${cases.filter((c) => c.valueChecked).length}`);
console.log(`Slowest: ${slow.secs.toFixed(1)} s (${slow.id})`);
console.log(`${good} of ${n} behaved as expected`);
process.exit(good === n ? 0 : 1);
