// Pure checks of the storm risk rule and the place helpers. No network.
// Run: node test/storm-rules.mjs
import { alertValue, isWeatherEvent, alertCounts, windPart, rainPart, thunderPart, levelOf, score, round2, confidenceOf } from '../src/engines/storm/rule.mjs';
import { modelFigures } from '../src/engines/storm/model.mjs';
import { windowFigures, interiorPoint, pointInPolygon } from '../src/engines/storm/nws.mjs';
import { cleanText, hoursFromText, parseCoords, parseCounty, parseTown, matchAlertArea, stripOffice, townWithState, cityBeatsArea } from '../src/engines/storm/place.mjs';

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = typeof want === 'number' && typeof got === 'number' ? Math.abs(got - want) < 1e-9 : JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else { fail++; console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
}

// Alert table, every row.
eq('Extreme Observed', alertValue('Extreme', 'Observed'), 0.95);
eq('Extreme Likely', alertValue('Extreme', 'Likely'), 0.95);
eq('Extreme Possible', alertValue('Extreme', 'Possible'), 0.85);
eq('Severe Likely', alertValue('Severe', 'Likely'), 0.75);
eq('Severe Possible', alertValue('Severe', 'Possible'), 0.65);
eq('Moderate Observed', alertValue('Moderate', 'Observed'), 0.45);
eq('Moderate Unlikely', alertValue('Moderate', 'Unlikely'), 0.40);
eq('Minor Likely', alertValue('Minor', 'Likely'), 0.35);
eq('Minor Unknown', alertValue('Minor', 'Unknown'), 0.30);
eq('Unknown severity', alertValue('Unknown', 'Observed'), 0.30);
// Any official weather alert is at least MODERATE; any Warning or Emergency at least HIGH.
eq('advisory is MODERATE', levelOf(alertValue('Minor', 'Likely', 'Coastal Flood Advisory')), 'MODERATE');
eq('statement is MODERATE', levelOf(alertValue('Minor', 'Observed', 'Special Weather Statement')), 'MODERATE');
eq('Moderate warning floor', alertValue('Moderate', 'Likely', 'Gale Warning'), 0.55);
eq('Minor warning floor', alertValue('Minor', 'Possible', 'Freeze Warning'), 0.55);
eq('Severe warning keeps 0.75', alertValue('Severe', 'Likely', 'Flood Warning'), 0.75);
eq('watch has no floor', alertValue('Moderate', 'Possible', 'Flood Watch'), 0.40);
eq('emergency floor', alertValue('Moderate', 'Observed', 'Flash Flood Emergency'), 0.55);

// Wind break points and values between.
eq('wind 0', windPart(0), 0.05);
eq('wind 31', windPart(31), 0.175);
eq('wind 62', windPart(62), 0.30);
eq('wind 75.5', windPart(75.5), 0.425);
eq('wind 89', windPart(89), 0.55);
eq('wind 103.5', windPart(103.5), 0.675);
eq('wind 118', windPart(118), 0.80);
eq('wind 134', windPart(134), 0.90);
eq('gust 60 is LOW', levelOf(round2(windPart(60))), 'LOW');
eq('gust 62 is MODERATE', levelOf(round2(windPart(62))), 'MODERATE');
eq('wind 150', windPart(150), 1.00);
eq('wind 400', windPart(400), 1.00);
eq('wind null', windPart(null), null);
// Rain break points.
eq('rain 0', rainPart(0), 0.05);
eq('rain 12.5', rainPart(12.5), 0.175);
eq('rain 25', rainPart(25), 0.30);
eq('rain 50', rainPart(50), 0.55);
eq('rain 75', rainPart(75), 0.675);
eq('rain 100', rainPart(100), 0.80);
eq('rain 150', rainPart(150), 0.90);
eq('rain 200', rainPart(200), 1.00);
eq('rain 900', rainPart(900), 1.00);

// Thunder part.
eq('thunder none', thunderPart(0, 0), 0.05);
eq('thunder some', thunderPart(3, 0), 0.35);
eq('thunder hail', thunderPart(3, 1), 0.55);
eq('thunder unread', thunderPart(null, null), null);

// Level edges.
eq('0.29', levelOf(0.29), 'LOW');
eq('0.30', levelOf(0.30), 'MODERATE');
eq('0.54', levelOf(0.54), 'MODERATE');
eq('0.55', levelOf(0.55), 'HIGH');
eq('0.79', levelOf(0.79), 'HIGH');
eq('0.80', levelOf(0.80), 'SEVERE');
eq('round 0.295', round2(0.295), 0.30);
eq('round 0.544999', round2(0.544999), 0.54);

// Which events count.
for (const e of ['Winter Storm Warning', 'High Wind Warning', 'Flood Watch', 'Coastal Flood Advisory', 'Tornado Warning', 'Severe Thunderstorm Warning', 'Hurricane Warning', 'Gale Warning', 'Red Flag Warning', 'Extreme Heat Warning', 'Extreme Cold Warning', 'Dense Fog Advisory', 'Dust Storm Warning', 'Avalanche Warning', 'Small Craft Advisory', 'Special Weather Statement']) eq(`counts: ${e}`, isWeatherEvent(e), true);
for (const e of ['Child Abduction Emergency', 'Law Enforcement Warning', '911 Telephone Outage', 'Air Quality Alert', 'Earthquake Warning', 'Tsunami Warning', 'Volcano Warning', 'Test Message', 'Civil Danger Warning', 'Blue Alert', 'Shelter In Place Warning', 'Dense Smoke Advisory']) eq(`ignored: ${e}`, isWeatherEvent(e), false);

// Overlap with the window.
const W0 = Date.UTC(2026, 11, 24, 12), W1 = W0 + 24 * 3600000;
const A = (o) => ({ event: 'Winter Storm Warning', severity: 'Severe', certainty: 'Likely', status: 'Actual', messageType: 'Alert', startMs: W0 - 3600000, endMs: W0 + 3600000, ...o });
eq('overlap inside', alertCounts(A({}), W0, W1), true);
eq('ended before', alertCounts(A({ endMs: W0 }), W0, W1), false);
eq('starts after', alertCounts(A({ startMs: W1, endMs: W1 + 3600000 }), W0, W1), false);
eq('starts just before end', alertCounts(A({ startMs: W1 - 60000, endMs: W1 + 3600000 }), W0, W1), true);
eq('no end given', alertCounts(A({ endMs: null }), W0, W1), true);
eq('test status', alertCounts(A({ status: 'Test' }), W0, W1), false);
eq('urgency past (replaced)', alertCounts(A({ urgency: 'Past' }), W0, W1), false);
eq('cancel message', alertCounts(A({ messageType: 'Cancel' }), W0, W1), false);

// The whole score.
let s = score({ alerts: [], winStart: W0, winEnd: W1, gustKmh: 96, rain24: 10 });
eq('wind sets it', [s.score, s.level, s.driver], [0.61, 'HIGH', 'wind']);
s = score({ alerts: [], winStart: W0, winEnd: W1, gustKmh: 30, rain24: 2, thunderHours: 2, hailHours: 0 });
eq('thunder sets it', [s.score, s.level, s.driver], [0.35, 'MODERATE', 'thunder']);
s = score({ alerts: [A({ event: 'Gale Warning', severity: 'Moderate' })], winStart: W0, winEnd: W1, gustKmh: 50, rain24: 2 });
eq('warning floor in score', [s.score, s.level, s.driver], [0.55, 'HIGH', 'alert']);
s = score({ alerts: [A({ event: 'Coastal Flood Advisory', severity: 'Minor' })], winStart: W0, winEnd: W1, gustKmh: 20, rain24: 0 });
eq('advisory in score', [s.score, s.level, s.driver], [0.35, 'MODERATE', 'alert']);
s = score({ alerts: [A({}), A({ event: 'Child Abduction Emergency', severity: 'Extreme' })], winStart: W0, winEnd: W1, gustKmh: 20, rain24: 5 });
eq('alert sets it, non weather ignored', [s.score, s.driver, s.top.event], [0.75, 'alert', 'Winter Storm Warning']);
s = score({ alerts: null, winStart: W0, winEnd: W1, gustKmh: null, rain24: 60 });
eq('missing parts left out', [s.score, s.driver, s.parts.alert, s.parts.wind], [0.6, 'rain', null, null]);
s = score({ alerts: [], winStart: W0, winEnd: W1, gustKmh: null, rain24: null });
eq('alerts only, none in force', [s.score, s.level, s.driver], [0.05, 'LOW', 'none']);
eq('nothing read', score({ alerts: null, winStart: W0, winEnd: W1 }), null);
s = score({ alerts: [A({ endMs: W0 - 1 })], winStart: W0, winEnd: W1, gustKmh: 0, rain24: 0 });
eq('ended alert not counted', [s.score, s.driver], [0.05, 'none']);

// Confidence.
eq('conf official', confidenceOf({ basis: 'official', forecastRead: true }), 0.85);
eq('conf alerts only', confidenceOf({ basis: 'official', forecastRead: false }), 0.75);
eq('conf modelled', confidenceOf({ basis: 'modelled', forecastRead: true }), 0.60);
eq('conf partial list', confidenceOf({ basis: 'official', forecastRead: true, partialList: true }), 0.75);
eq('conf country at capital', confidenceOf({ basis: 'modelled', forecastRead: true, assumed: true }), 0.50);
eq('conf older model copy', confidenceOf({ basis: 'official', forecastRead: true, oldModel: true }), 0.75);
eq('conf statewide', confidenceOf({ basis: 'official', statewide: true }), 0.75);

// Window figures: a 6 hour period half inside the window counts half its rain; gusts take the max of overlapping periods.
const H = 3600000;
let f = windowFigures([{ start: W0 - 3 * H, end: W0 + 3 * H, value: 40 }, { start: W0 + 3 * H, end: W0 + 6 * H, value: 70 }, { start: W1, end: W1 + H, value: 120 }],
  [{ start: W0 - 3 * H, end: W0 + 3 * H, value: 12 }, { start: W0 + 3 * H, end: W0 + 9 * H, value: 6 }], W0, W0 + 6 * H);
eq('gust max in window', f.gust, 70);
eq('rain pro rata', round2(f.total), 9);
f = windowFigures(null, Array.from({ length: 48 }, (_, i) => ({ start: W0 + i * H, end: W0 + (i + 1) * H, value: i >= 30 && i < 40 ? 5 : 0 })), W0, W0 + 48 * H);
eq('largest 24 hours', [f.total, f.max24], [50, 50]);

// Model figures: hourly values cover the hour before their time; thunder hours counted from weather codes.
const hrs = (vals) => vals.map((v, i) => ({ start: W0 + i * H, end: W0 + (i + 1) * H, value: v }));
f = modelFigures({ gusts: hrs([20, 35, 50, 40]), rain: hrs([0, 1.5, 2, 0.5]), codes: hrs([3, 95, 96, 61]) }, W0, W0 + 3 * H);
eq('model gust', f.gust, 50);
eq('model rain sum', round2(f.total), 3.5);
eq('model thunder hours', [f.thunderHours, f.hailHours], [2, 1]);
f = modelFigures({ gusts: [], rain: [], codes: [] }, W0, W0 + 3 * H);
eq('model nothing', [f.gust, f.total, f.thunderHours], [null, null, null]);

// Inside point of an odd shape (a C shape whose centroid falls in the gap).
const C = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 2], [2, 2], [2, 8], [10, 8], [10, 10], [0, 10], [0, 0]]] };
const ip = interiorPoint(C);
eq('C shape point inside', pointInPolygon(ip, C.coordinates), true);

// Place helpers.
eq('lead in', cleanText('NWS warning or advisory for Burney Basin; Lassen Volcanic National Park'), 'Burney Basin; Lassen Volcanic National Park');
eq('storm risk for', cleanText('What is the storm risk for Miami over the next 48 hours?'), 'Miami');
eq('active alerts for', cleanText('active alerts for Shasta County'), 'Shasta County');
eq('weather alerts in', cleanText('weather alerts in Denver, CO'), 'Denver, CO');
// The forecast office after a marine zone name is taken off; a list of zones is left alone.
eq('office after comma', cleanText('Coastal Waters From Montauk NY To Sandy Hook NJ, NWS Mount Holly NJ'), 'Coastal Waters From Montauk NY To Sandy Hook NJ');
eq('office in brackets', cleanText('Puget Sound and Hood Canal (NWS Seattle, WA)'), 'Puget Sound and Hood Canal');
eq('office spelled out', cleanText('Lake Erie Open Waters, National Weather Service Cleveland OH'), 'Lake Erie Open Waters');
eq('office named', stripOffice('Galveston Bay, NWS Houston TX').office, 'NWS Houston TX');
eq('no office left alone', cleanText('Burney Basin; Lassen Volcanic National Park'), 'Burney Basin; Lassen Volcanic National Park');
eq('NWS lead in still works', cleanText('NWS warning or advisory for Burney Basin'), 'Burney Basin');
eq('hours 48', hoursFromText('over the next 48 hours'), 48);
eq('days 3', hoursFromText('in the next 3 days'), 72);
eq('coords', parseCoords('40.73,-122.94'), { lat: 40.73, lon: -122.94 });
eq('coords bad', parseCoords('140,-500'), null);
eq('county with state', parseCounty('Harris County, TX'), { name: 'Harris', suffix: 'County', state: 'TX' });
eq('county no state', parseCounty('Washington County'), { name: 'Washington', suffix: 'County', state: null });
eq('parish is Louisiana', parseCounty('Orleans Parish').state, 'LA');
eq('GeometryCollection point', !!interiorPoint({ type: 'GeometryCollection', geometries: [C] }), true);
eq('town ST', parseTown('Redding CA'), { name: 'Redding', state: 'CA' });
eq('town territory', parseTown('San Juan Puerto Rico'), { name: 'San Juan', state: 'PR' });
const fakeAlerts = [{ status: 'Actual', ugc: ['CAZ108', 'CAZ116'], areaNorm: 'southern trinity;northwestern and central trinity', id: 'x' }];
eq('area exact', matchAlertArea('Southern Trinity; Northwestern and Central Trinity', false, fakeAlerts)?.ids, ['CAZ108', 'CAZ116']);
eq('area cut, not long', matchAlertArea('Southern Trinity; Northwestern and Cent', false, fakeAlerts), null);
eq('area cut, long', matchAlertArea('Southern Trinity; Northwestern and Cent', true, fakeAlerts)?.ids, ['CAZ108', 'CAZ116']);

// A city with its state is read as a town first; the word County keeps it a county.
eq('town with state, code', townWithState('Houston, TX'), { name: 'Houston', state: 'TX' });
eq('town with state, name', townWithState('Houston, Texas'), { name: 'Houston', state: 'TX' });
eq('town with state, no comma', townWithState('Buffalo NY'), { name: 'Buffalo', state: 'NY' });
eq('two word town', townWithState('Kansas City, MO'), { name: 'Kansas City', state: 'MO' });
eq('county word keeps the county', townWithState('Houston County, TX'), null);
eq('parish keeps the parish', townWithState('Jefferson Parish, LA'), null);
eq('bare name is not this rule', townWithState('Miami'), null);
eq('zone list is not this rule', townWithState('Burney Basin; Lassen Volcanic National Park'), null);
eq('zone words are not a town', townWithState('Coastal Collier, FL'), null);
const g = (name, feature_code, population, country_code = 'US') => ({ name, feature_code, population, country_code });
eq('big city wins', cityBeatsArea(g('Houston', 'PPLA2', 2314157), 'Houston'), true);
eq('state capital wins', cityBeatsArea(g('Springfield', 'PPLA', 114394), 'Springfield'), true);
eq('national capital wins', cityBeatsArea(g('Washington', 'PPLC', 689545), 'Washington'), true);
eq('town of 1,000 wins', cityBeatsArea(g('Crockett', 'PPL', 1000), 'Crockett'), true);
eq('hamlet does not win', cityBeatsArea(g('Harris', 'PPL', 40), 'Harris'), false);
eq('county seat with no count wins', cityBeatsArea(g('Center', 'PPLA2', 0), 'Center'), true);
eq('other name does not win', cityBeatsArea(g('Houston Heights', 'PPL', 50000), 'Houston'), false);
eq('not a populated place', cityBeatsArea(g('Houston', 'ADM2', 25000), 'Houston'), false);
eq('nothing found', cityBeatsArea(null, 'Houston'), false);
eq('Saint spelled out', cityBeatsArea(g('Saint Louis', 'PPLA2', 300000), 'St. Louis'), true);

console.log(`${pass} of ${pass + fail} rule checks passed`);
process.exit(fail ? 1 : 0);
