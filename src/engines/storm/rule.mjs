// Backcast's storm risk rule. Pure functions, no network. The rule is fixed and published:
// risk_score = the highest of an alert part, a wind part, a rain part and a thunder part, rounded to two decimals.
// No public body publishes a 0 to 1 storm risk number, so this is our rule, not an official figure.
// Version 2 (25 Dec 2026): any official weather alert in force is at least MODERATE, any Warning at least HIGH;
// wind levels start at a gale; a thunder part from forecast weather codes.

// Wind break points are the lower edges of gale (force 8, 62 km/h), storm (force 10, 89 km/h) and hurricane force
// (force 12, 118 km/h) on the Beaufort scale as published by Environment and Climate Change Canada.
export const WIND_POINTS = [[0, 0.05], [62, 0.30], [89, 0.55], [118, 0.80], [150, 1.00]];
// Rain break points (largest 24 hour total, mm) are Backcast's own.
export const RAIN_POINTS = [[0, 0.05], [25, 0.30], [50, 0.55], [100, 0.80], [200, 1.00]];
export const NO_ALERT = 0.05;

// Severity and certainty to a part score.
// Every official weather alert in force, even a Minor advisory or statement, is at least MODERATE.
export const ALERT_TABLE = {
  Extreme: [0.95, 0.85],
  Severe: [0.75, 0.65],
  Moderate: [0.45, 0.40],
  Minor: [0.35, 0.30],
};
// The weather service's own product classes: a Warning (or an Emergency) means a hazard that is happening or about
// to happen and threatens life or property, so it is at least HIGH whatever its severity field says.
export const WARNING_FLOOR = 0.55;
export const isWarning = (event) => /\b(warning|emergency)\b/i.test(String(event || ''));
export function alertValue(severity, certainty, event = null) {
  const row = ALERT_TABLE[severity];
  const v = !row ? 0.30 : /^(observed|likely)$/i.test(String(certainty || '')) ? row[0] : row[1]; // no row: Unknown or missing severity
  return isWarning(event) ? Math.max(v, WARNING_FLOOR) : v;
}

// Events that are not about weather hazards. Checked first, so "Air Quality Alert" never counts.
const NOT_WEATHER = /child abduction|amber|blue alert|law enforcement|911|telephone|outage|air quality|air stagnation|smoke|earthquake|tsunami|volcan|ashfall|nuclear|radiolog|hazardous materials|civil|evacuation|shelter in place|local area emergency|administrative|test|demo|boil water|fire warning|dam |levee|power/i;
// Events that are about weather hazards.
const WEATHER = /winter|snow|blizzard|ice|icing|freez|frost|sleet|wind|gale|storm|hurricane|typhoon|tropical|tornado|thunderstorm|flood|surf|coastal|tide|marine|small craft|seas|spray|rip current|beach|fire weather|red flag|fire danger|heat|cold|chill|fog|dust|avalanche|lake effect|hydrologic|special weather|squall|waterspout|low water|rain/i;
export function isWeatherEvent(event) {
  const e = String(event || '');
  if (NOT_WEATHER.test(e)) return false;
  return WEATHER.test(e);
}

// An alert counts when it is a real weather alert whose time span overlaps the window.
// alert: { event, severity, certainty, status, messageType, startMs, endMs } (endMs null = no end given).
export function alertCounts(a, winStart, winEnd) {
  if (a.status && a.status !== 'Actual') return false;
  if (a.messageType === 'Cancel') return false;
  if (a.urgency === 'Past') return false; // replaced or ended: the weather service says no action is needed any more
  if (!isWeatherEvent(a.event)) return false;
  const s = a.startMs ?? -Infinity, e = a.endMs ?? Infinity;
  return s < winEnd && e > winStart;
}

// Straight lines between points, flat at the last value above the top.
export function piecewise(x, pts) {
  if (x == null || !Number.isFinite(x)) return null;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x0, y0] = pts[i - 1];
    if (x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  }
  return pts[pts.length - 1][1];
}
export const windPart = (gustKmh) => piecewise(gustKmh, WIND_POINTS);
export const rainPart = (mm24) => piecewise(mm24, RAIN_POINTS);
// Thunder part, from forecast weather codes: any hour with thunderstorm with hail 0.55, any hour with thunderstorm
// 0.35, none 0.05. null when no codes were read.
export function thunderPart(thunderHours, hailHours) {
  if (thunderHours == null) return null;
  if (hailHours > 0) return 0.55;
  if (thunderHours > 0) return 0.35;
  return 0.05;
}

export const round2 = (v) => (v == null ? null : Math.round(v * 100 + 1e-9) / 100);

export function levelOf(score) {
  if (score >= 0.80) return 'SEVERE';
  if (score >= 0.55) return 'HIGH';
  if (score >= 0.30) return 'MODERATE';
  return 'LOW';
}

// alerts: array, or null when alerts were not read (then the alert part is left out).
// gustKmh, rain24: numbers, or null when not read (that part is left out).
// Returns { score, level, driver, parts: { alert, wind, rain }, top } or null when no part could be read.
export function score({ alerts = null, winStart, winEnd, gustKmh = null, rain24 = null, thunderHours = null, hailHours = null }) {
  let alert = null, top = null;
  if (Array.isArray(alerts)) {
    alert = NO_ALERT;
    for (const a of alerts) {
      if (!alertCounts(a, winStart, winEnd)) continue;
      const v = alertValue(a.severity, a.certainty, a.event);
      if (v > alert || (top && v === alert && (a.endMs ?? Infinity) > (top.endMs ?? Infinity))) { alert = v; top = a; }
    }
  }
  const wind = windPart(gustKmh), rain = rainPart(rain24), thunder = thunderPart(thunderHours, hailHours);
  const present = [['alert', alert], ['wind', wind], ['rain', rain], ['thunder', thunder]].filter(([, v]) => v != null);
  if (!present.length) return null;
  const max = Math.max(...present.map(([, v]) => v));
  const s = round2(max);
  let driver = present.find(([, v]) => v === max)[0];
  if (s <= NO_ALERT) driver = 'none';
  return { score: s, level: levelOf(s), driver, parts: { alert: round2(alert), wind: round2(wind), rain: round2(rain), thunder: round2(thunder) }, top };
}

export const RULE_TEXT = 'The score is the highest of four parts. Alert part: from the severity and certainty of official weather alerts in force during the window (Extreme 0.95, or 0.85 when not observed or likely; Severe 0.75 or 0.65; Moderate 0.45 or 0.40; Minor 0.35 or 0.30; Unknown 0.30; none 0.05), so any official weather alert makes the level at least MODERATE, and any official Warning or Emergency is at least 0.55, HIGH. Wind part: from the forecast peak gust in the window, on straight lines through 0 km/h 0.05, 62 km/h 0.30 (gale), 89 km/h 0.55 (storm), 118 km/h 0.80 (hurricane force) and 150 km/h 1.00. Rain part: from the largest 24 hour precipitation total in the window, on straight lines through 0 mm 0.05, 25 mm 0.30, 50 mm 0.55, 100 mm 0.80 and 200 mm 1.00. Thunder part: any forecast hour of thunderstorm with hail 0.55, of thunderstorm 0.35, none 0.05. Levels: LOW below 0.30, MODERATE from 0.30, HIGH from 0.55, SEVERE from 0.80. Gust, precipitation and thunder come from the Open-Meteo weather model forecast. This is Backcast\'s published rule, not an official figure.';

// Fixed confidence by what was read. Official alerts and the model forecast both read: 0.85. Alerts only: 0.75.
// Statewide: 0.75. No official alerts read (outside the US): 0.60. Take 0.10 off for each of: part of a list of
// areas not found, a default place taken (a country answered at its capital), an older model copy used.
export function confidenceOf({ basis, statewide, forecastRead, partialList, assumed = false, oldModel = false }) {
  let c;
  if (statewide) c = 0.75;
  else if (basis === 'modelled') c = 0.60;
  else c = forecastRead ? 0.85 : 0.75;
  if (partialList) c -= 0.10;
  if (assumed) c -= 0.10;
  if (oldModel) c -= 0.10;
  return round2(c);
}
