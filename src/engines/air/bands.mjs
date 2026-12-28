// Official band tables. Every number below was copied from the official page named beside it and
// checked by fetching that page on 2026-12-24. Tables that could not be confirmed on an official page
// (European AQI, India NAQI) are left out on purpose.

// US EPA AQI categories. Source: https://www.airnow.gov/aqi/aqi-basics/
export const US_AQI = {
  name: 'US EPA Air Quality Index',
  source_name: 'US EPA AirNow, AQI Basics',
  source_url: 'https://www.airnow.gov/aqi/aqi-basics/',
  bands: [
    { lo: 0, hi: 50, name: 'Good', color: 'green', note: 'air pollution poses little or no risk' },
    { lo: 51, hi: 100, name: 'Moderate', color: 'yellow', note: 'acceptable, though some unusually sensitive people may be at risk' },
    { lo: 101, hi: 150, name: 'Unhealthy for Sensitive Groups', color: 'orange', note: 'sensitive groups may feel health effects' },
    { lo: 151, hi: 200, name: 'Unhealthy', color: 'red', note: 'some of the general public may feel health effects' },
    { lo: 201, hi: 300, name: 'Very Unhealthy', color: 'purple', note: 'health alert, the risk is higher for everyone' },
    { lo: 301, hi: 500, name: 'Hazardous', color: 'maroon', note: 'health warning of emergency conditions' },
  ],
};
// What to do outdoors, by US AQI category. Source: US EPA, Air Quality Guide for Particle Pollution,
// EPA 452/F 23 002, February 2023, read from the official file on 2026-12-25:
// https://www.airnow.gov/sites/default/files/2023-03/air-quality-guide-for-particle-pollution_0.pdf
// Each line is the guide's own "What Should I Do?" column, shortened. Nothing is added to it.
export const US_GUIDE = {
  source_name: 'US EPA, Air Quality Guide for Particle Pollution (February 2023)',
  source_url: 'https://www.airnow.gov/sites/default/files/2023-03/air-quality-guide-for-particle-pollution_0.pdf',
  advice: {
    'Good': 'It is a great day to be active outside.',
    'Moderate': 'Unusually sensitive people should consider making outdoor activities shorter and less intense, and watch for symptoms such as coughing or shortness of breath. For everyone else it is a good day to be active outside.',
    'Unhealthy for Sensitive Groups': 'Sensitive groups (people with heart or lung disease, older adults, children and teenagers, minority populations and outdoor workers) should make outdoor activities shorter and less intense and take more breaks. It is still OK for them to be active outdoors. People with asthma should follow their asthma action plan and keep quick relief medicine handy.',
    'Unhealthy': 'Sensitive groups should avoid long or intense outdoor activities and consider rescheduling or moving them indoors. Everyone else should reduce long or intense activities and take more breaks outdoors.',
    'Very Unhealthy': 'Sensitive groups should avoid all physical activity outdoors and reschedule or move activities indoors. Everyone else should avoid long or intense activities and consider rescheduling or moving them indoors.',
    'Hazardous': 'Everyone should avoid all physical activity outdoors. Sensitive groups should remain indoors and keep activity levels low.',
  },
};
export function usAdvice(category) { return US_GUIDE.advice[category] || null; }
export function usBand(aqi) {
  if (aqi == null || !Number.isFinite(aqi) || aqi < 0) return null;
  return US_AQI.bands.find((x) => aqi <= x.hi) || US_AQI.bands[US_AQI.bands.length - 1];
}
export function usCategory(aqi) {
  if (aqi == null || !Number.isFinite(aqi) || aqi < 0) return null;
  const b = US_AQI.bands.find((x) => aqi <= x.hi);
  return b ? b.name : 'Hazardous';
}

// US AQI breakpoints. Source: EPA Technical Assistance Document for the Reporting of Daily Air Quality,
// EPA 403/B 26 003 dated May 2026, Table 6,
// https://document.airnow.gov/technical-assistance-document-for-the-reporting-of-daily-air-quailty.pdf
// Rows follow the categories above, Good first. null means the pollutant does not define that category.
export const US_BREAKPOINTS = {
  source_name: 'US EPA Technical Assistance Document for the Reporting of Daily Air Quality (May 2026), Table 6',
  source_url: 'https://document.airnow.gov/technical-assistance-document-for-the-reporting-of-daily-air-quailty.pdf',
  pm25: { label: 'PM2.5, 24 hour average, micrograms per cubic metre', rows: ['0.0 to 9.0', '9.1 to 35.4', '35.5 to 55.4', '55.5 to 125.4', '125.5 to 225.4', '225.5 and above'] },
  pm10: { label: 'PM10, 24 hour average, micrograms per cubic metre', rows: ['0 to 54', '55 to 154', '155 to 254', '255 to 354', '355 to 424', '425 and above'] },
  o3_8h: { label: 'ozone, 8 hour average, parts per million', rows: ['0.000 to 0.054', '0.055 to 0.070', '0.071 to 0.085', '0.086 to 0.105', '0.106 to 0.200', null] },
  o3_1h: { label: 'ozone, 1 hour average, parts per million', rows: [null, null, '0.125 to 0.164', '0.165 to 0.204', '0.205 to 0.404', '0.405 and above'] },
  co: { label: 'carbon monoxide, 8 hour average, parts per million', rows: ['0.0 to 4.4', '4.5 to 9.4', '9.5 to 12.4', '12.5 to 15.4', '15.5 to 30.4', '30.5 and above'] },
  so2: { label: 'sulphur dioxide, 1 hour average, parts per billion', rows: ['0 to 35', '36 to 75', '76 to 185', '186 to 304', '305 to 604', '605 and above'] },
  no2: { label: 'nitrogen dioxide, 1 hour average, parts per billion', rows: ['0 to 53', '54 to 100', '101 to 360', '361 to 649', '650 to 1249', '1250 and above'] },
};

// The US AQI for one pollutant from a concentration, by the EPA formula in the same document:
// index = (Ihi - Ilo) / (BPhi - BPlo) * (C - BPlo) + Ilo, rounded to the nearest whole number, where the
// concentration is first cut (not rounded) to the decimals EPA names: ozone 3 (ppm), PM2.5 1, PM10 0,
// carbon monoxide 1 (ppm), sulphur dioxide 0 (ppb), nitrogen dioxide 0 (ppb).
// The numbers are read from the row texts above, so there is one copy of the table.
// The top category has no upper limit in the table, so no exact index is given there, only the category.
const CUT_DECIMALS = { pm25: 1, pm10: 0, o3_8h: 3, o3_1h: 3, co: 1, so2: 0, no2: 0 };
export const US_UNITS = { pm25: 'micrograms per cubic metre', pm10: 'micrograms per cubic metre', o3_8h: 'ppm', o3_1h: 'ppm', co: 'ppm', so2: 'ppb', no2: 'ppb' };
const cutTo = (v, dp) => Math.floor(v * 10 ** dp + 1e-9) / 10 ** dp;
// key: pm25 | pm10 | o3_8h | o3_1h | co | so2 | no2; value in the unit of US_UNITS.
// Returns { index, category, used } or { index: null, category, used } in the top category,
// or { none: true, used } when the table does not define an index for that value (low 1 hour ozone, very high 8 hour ozone).
export function usSubIndex(key, value) {
  const p = US_BREAKPOINTS[key];
  if (!p || !Number.isFinite(value) || value < 0) return null;
  const used = cutTo(value, CUT_DECIMALS[key]);
  let lastHi = null;
  for (let i = 0; i < p.rows.length; i++) {
    const row = p.rows[i];
    if (!row) continue;
    const band = US_AQI.bands[i];
    const open = /^([\d.]+) and above$/.exec(row);
    if (open) return used >= +open[1] ? { index: null, category: band.name, used } : (lastHi != null && used > lastHi ? { index: null, category: band.name, used } : { none: true, used });
    const m = /^([\d.]+) to ([\d.]+)$/.exec(row);
    const lo = +m[1], hi = +m[2];
    if (used < lo && lastHi == null) return { none: true, used };
    // A value that falls between two rows after cutting belongs to the higher row's start.
    if (used <= hi) {
      const c = Math.max(used, lo);
      return { index: Math.round(((band.hi - band.lo) / (hi - lo)) * (c - lo) + band.lo), category: band.name, used };
    }
    lastHi = hi;
  }
  return { none: true, used };
}

// UK Daily Air Quality Index. Source: https://uk-air.defra.gov.uk/air-pollution/daqi?view=more-info
// (one tab per pollutant, &pollutant=no2, so2, pm25, pm10; ozone is the default tab).
export const UK_DAQI = {
  name: 'UK Daily Air Quality Index (DAQI)',
  source_name: 'Defra UK AIR, Daily Air Quality Index',
  source_url: 'https://uk-air.defra.gov.uk/air-pollution/daqi?view=more-info',
  bands: [
    { lo: 1, hi: 3, name: 'Low' }, { lo: 4, hi: 6, name: 'Moderate' }, { lo: 7, hi: 9, name: 'High' }, { lo: 10, hi: 10, name: 'Very High' },
  ],
  pollutants: {
    o3: { label: 'ozone, running 8 hour mean', rows: ['0-33', '34-66', '67-100', '101-120', '121-140', '141-160', '161-187', '188-213', '214-240', '241 or more'] },
    no2: { label: 'nitrogen dioxide, hourly mean', rows: ['0-67', '68-134', '135-200', '201-267', '268-334', '335-400', '401-467', '468-534', '535-600', '601 or more'] },
    so2: { label: 'sulphur dioxide, 15 minute mean', rows: ['0-88', '89-177', '178-266', '267-354', '355-443', '444-532', '533-710', '711-887', '888-1064', '1065 or more'] },
    pm25: { label: 'PM2.5, daily mean', rows: ['0-11', '12-23', '24-35', '36-41', '42-47', '48-53', '54-58', '59-64', '65-70', '71 or more'] },
    pm10: { label: 'PM10, daily mean', rows: ['0-16', '17-33', '34-50', '51-58', '59-66', '67-75', '76-83', '84-91', '92-100', '101 or more'] },
  },
};

// Singapore PSI and 1 hour PM2.5 bands as NEA publishes them. Source: https://www.haze.gov.sg/resources/health-advisory
// (the band list is in the page data: psi_range_good 0-100 "Good-Moderate", 101-200 "Unhealthy",
// 201-300 "Very Unhealthy", above 300 "Hazardous"; pm25 Band I 0-55, II 56-150, III 151-250, IV 251 and above).
export const SG_PSI = {
  name: 'Singapore Pollutant Standards Index (PSI)',
  source_name: 'Singapore National Environment Agency, haze health advisory',
  source_url: 'https://www.haze.gov.sg/resources/health-advisory',
  bands: [
    { lo: 0, hi: 100, name: 'Good to Moderate' }, { lo: 101, hi: 200, name: 'Unhealthy' },
    { lo: 201, hi: 300, name: 'Very Unhealthy' }, { lo: 301, hi: 9999, name: 'Hazardous' },
  ],
  pm25_bands: [
    { lo: 0, hi: 55, name: 'Band I (Normal)' }, { lo: 56, hi: 150, name: 'Band II (Elevated)' },
    { lo: 151, hi: 250, name: 'Band III (High)' }, { lo: 251, hi: 9999, name: 'Band IV (Very High)' },
  ],
};
export function sgPsiBand(v) { const b = SG_PSI.bands.find((x) => v <= x.hi); return b ? b.name : null; }

const range = (b) => (b.hi >= 500 && b.lo >= 300 ? `${b.lo} and above` : b.lo === b.hi ? `${b.lo}` : `${b.lo} to ${b.hi}`);

// Reads a knowledge question. Returns null when the text is not a knowledge question.
export function knowledge(text) {
  const t = text.toLowerCase();
  const asksScale = /(categor|band|breakpoint|scale|range|level|classif|thresholds?|what (does|do) .* mean|how (is|are) .* (defined|divided|split|grouped|rated)|color|colour|0 (to|-|and) 500)/.test(t);
  // "What category is an AQI of 155?"
  const val = /\b(?:aqi|index|value|reading|psi)\s*(?:value\s*)?(?:of|is|=|at)?\s*(\d{1,3})\b/.exec(t) || /\b(\d{1,3})\s*(?:aqi|on the aqi)\b/.exec(t);
  const isUK = /\b(daqi|uk|united kingdom|britain|british|defra|england)\b/.test(t);
  const isSG = /\b(psi|singapore|nea)\b/.test(t);
  const isEU = /\b(european|eaqi|eea|europe)\b/.test(t);
  const isIN = /\b(india|naqi|cpcb|indian)\b/.test(t);
  if (!asksScale && !(val && /categor|band|mean|level|class|rating|what kind/.test(t))) return null;
  if (isEU && !isUK) return { ok: false, reason: 'not_covered', message: 'European index bands could not be confirmed from the official page, so they are not given.' };
  if (isIN) return { ok: false, reason: 'not_covered', message: 'India index bands could not be confirmed from the official page, so they are not given.' };
  if (isUK) {
    const pol = /pm ?2\.?5/.test(t) ? 'pm25' : /pm ?10/.test(t) ? 'pm10' : /no2|nitrogen/.test(t) ? 'no2' : /so2|sulph|sulf/.test(t) ? 'so2' : /ozone|\bo3\b/.test(t) ? 'o3' : null;
    let answer = `The UK Daily Air Quality Index runs from 1 to 10 in four bands: Low is 1 to 3, Moderate is 4 to 6, High is 7 to 9 and Very High is 10. The overall index is set by the highest of five pollutants.`;
    if (pol) {
      const p = UK_DAQI.pollutants[pol];
      answer = `For ${p.label}, the UK Daily Air Quality Index bands in micrograms per cubic metre are: ${p.rows.map((r, i) => `${i + 1}: ${r.replace('-', ' to ')}`).join(', ')}. Index 1 to 3 is Low, 4 to 6 Moderate, 7 to 9 High and 10 Very High.`;
    }
    return { ok: true, answer: answer + ` Source: ${UK_DAQI.source_name}.`, index: 'UK DAQI', source_name: UK_DAQI.source_name, source_url: UK_DAQI.source_url, table: pol ? UK_DAQI.pollutants[pol] : UK_DAQI.bands };
  }
  if (isSG) {
    if (/pm ?2\.?5/.test(t)) {
      return { ok: true, answer: `Singapore reports 1 hour PM2.5 in four bands, in micrograms per cubic metre: Band I (Normal) 0 to 55, Band II (Elevated) 56 to 150, Band III (High) 151 to 250 and Band IV (Very High) 251 and above. Source: ${SG_PSI.source_name}.`, index: 'Singapore 1 hour PM2.5 bands', source_name: SG_PSI.source_name, source_url: SG_PSI.source_url, table: SG_PSI.pm25_bands };
    }
    const v = val ? +val[1] : null;
    const lead = v != null ? `A PSI of ${v} is in the ${sgPsiBand(v)} range. ` : '';
    return { ok: true, answer: `${lead}Singapore's 24 hour PSI bands as NEA publishes them are: 0 to 100 Good to Moderate, 101 to 200 Unhealthy, 201 to 300 Very Unhealthy, and above 300 Hazardous. Source: ${SG_PSI.source_name}.`, index: 'Singapore PSI', category: v != null ? sgPsiBand(v) : null, source_name: SG_PSI.source_name, source_url: SG_PSI.source_url, table: SG_PSI.bands };
  }
  // US AQI by default.
  const pol = /pm ?2\.?5|fine particle/.test(t) ? 'pm25' : /pm ?10\b/.test(t) ? 'pm10' : /\bno2\b|nitrogen/.test(t) ? 'no2' : /\bso2\b|sulph|sulf/.test(t) ? 'so2' : /\bco\b|carbon monoxide/.test(t) ? 'co' : /ozone|\bo3\b/.test(t) ? 'o3_8h' : null;
  if (pol && /breakpoint|concentration|µg|ug|microgram|ppm|ppb|threshold|range|band|categor/.test(t)) {
    const p = US_BREAKPOINTS[pol];
    const parts = p.rows.map((r, i) => (r ? `${US_AQI.bands[i].name} ${r}` : null)).filter(Boolean);
    let extra = '';
    if (pol === 'o3_8h') extra = ` For 1 hour ozone: ${US_BREAKPOINTS.o3_1h.rows.map((r, i) => (r ? `${US_AQI.bands[i].name} ${r}` : null)).filter(Boolean).join(', ')}.`;
    return { ok: true, answer: `The US AQI breakpoints for ${p.label} are: ${parts.join(', ')}.${extra} Source: ${US_BREAKPOINTS.source_name}.`, index: 'US AQI breakpoints', source_name: US_BREAKPOINTS.source_name, source_url: US_BREAKPOINTS.source_url, table: p };
  }
  const v = val ? +val[1] : null;
  const lead = v != null && v <= 999 ? `A US AQI of ${v} is ${usCategory(v)} (${US_AQI.bands.find((b) => b.name === usCategory(v)).color}). ` : '';
  const list = US_AQI.bands.map((b) => `${range(b)} ${b.name} (${b.color})`).join(', ');
  return { ok: true, answer: `${lead}The US EPA AQI runs from 0 to 500 in six categories: ${list}. Higher numbers mean more pollution and greater health concern. Source: ${US_AQI.source_name}.`, index: 'US AQI', category: v != null ? usCategory(v) : null, source_name: US_AQI.source_name, source_url: US_AQI.source_url, table: US_AQI.bands };
}
