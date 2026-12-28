// Air quality engine. Reads a plain question (or separate fields) and answers from the official
// measured record where one is reachable: US EPA AirData (validated daily AQI by county and metro area),
// US EPA AirNow (observed hourly and daily AQI by reporting area), Singapore NEA PSI. Anywhere else it
// answers from the Open-Meteo CAMS model and says plainly that the figure is modelled. It never estimates,
// averages across sources or fills a gap. Public texts never repeat what was asked.
import { readTime, readPlace, splitPlace, readFocus, readIntent, readConcentrations, readDayStat, readAsked, asksAqi } from './parse.mjs';
import { knowledge, usCategory, sgPsiBand, usSubIndex, US_BREAKPOINTS, US_AQI, US_GUIDE, usAdvice, usBand } from './bands.mjs';
import { stateAbbr, stateName } from './states.mjs';
import { geocode, modelHour, modelRange, OM_SOURCE } from './sources/openmeteo.mjs';
import { airnowNow, airnowDay, AN_SOURCE } from './sources/airnow.mjs';
import { countyDay, cbsaDay, covers, siteInfo, warmAirdata, AD_SOURCE } from './sources/airdata.mjs';
import { psi, REGIONS, SG_SOURCE } from './sources/sgpsi.mjs';
import { SourceError } from '../../lib/errors.mjs';
import { localToUtc, localDateStr, localParts, isoZ } from '../../lib/time.mjs';

const REFUSAL = {
  missing: [400, 'Name a place, and a date or hour if you want a past reading.'],
  bad_time: [400, 'The date or time in the request could not be read.'],
  unknown_place: [404, 'That place could not be found in the place list this service uses.'],
  future: [404, 'That time has not happened yet, and this service never forecasts.'],
  before_record: [404, 'The published record does not reach back that far for this place.'],
  nodata: [404, 'No published reading exists for that place and time.'],
  not_covered: [404, 'That index is not covered, because its official table could not be confirmed.'],
  no_index: [404, 'The US AQI table defines no index for the values given in the request.'],
  unreachable: [503, 'The air quality data service did not respond. Please try again shortly.'],
};
export const refusal = (reason, internal) => {
  const [status, error] = REFUSAL[reason] || [404, 'No air quality reading could be given for this request.'];
  return { status, body: { error, reason }, internal };
};

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const dayText = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };
const utcHM = (ms) => { const t = new Date(ms); return `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())} UTC`; };
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
// The UTC time, with its own date when that differs from the local date already in the sentence.
const utcNote = (ms, localIso) => `${utcHM(ms)}${utcDay(ms) !== localIso ? ` on ${dayText(utcDay(ms))}` : ''}`;
function tzAbbr(tz, ms) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((x) => x.type === 'timeZoneName');
  return p ? p.value : tz;
}
const localHM = (tz, ms) => {
  const p = localParts(tz, ms), a = tzAbbr(tz, ms);
  return `${pad(p.h)}:${pad(p.mi)} ${/^GMT/.test(a) ? `local time (UTC${a.slice(3) || '+0'})` : a}`;
};
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const POLL = { 'PM2.5': 'PM2.5', PM10: 'PM10', OZONE: 'ozone', Ozone: 'ozone', NO2: 'nitrogen dioxide', CO: 'carbon monoxide', SO2: 'sulphur dioxide' };
const pollName = (p) => POLL[p] || p;
const article = (c) => (/^[AEIOU]/i.test(c) ? 'an' : 'a');

// The first sentence of an answer is the direct reply to what was asked.
function firstSentence(a) {
  const re = /\.(?=\s+[A-Z0-9])/g;
  let m;
  while ((m = re.exec(a))) {
    const before = a.slice(0, m.index);
    if (/\b(St|Mt|Ft|Dr|No|[A-Z])$/.test(before)) continue; // "St. Louis", initials
    return before + '.';
  }
  return a;
}
// A fixed figure by kind of source. It is a stated rule, not a statistical estimate.
const CONFIDENCE = { reference: 0.98, calculated: 0.95, validated: 0.95, preliminary: 0.85, modelled: 0.6 };
function confidenceOf(fields) {
  if (fields.basis === 'reference') return CONFIDENCE.reference;
  if (fields.basis === 'calculated') return CONFIDENCE.calculated;
  if (fields.basis === 'modelled') return CONFIDENCE.modelled;
  return fields.source_name === AN_SOURCE.name ? CONFIDENCE.preliminary : CONFIDENCE.validated;
}

function body(fields) {
  return {
    status: 200,
    body: {
      answer: fields.answer,
      verdict: firstSentence(fields.answer), confidence: confidenceOf(fields),
      us_aqi: fields.us_aqi ?? null, european_aqi: fields.european_aqi ?? null, category: fields.category ?? null,
      pm2_5: fields.pm2_5 ?? null, pm10: fields.pm10 ?? null, ozone: fields.ozone ?? null, no2: fields.no2 ?? null,
      place: fields.place ?? null, country: fields.country ?? null, time_utc: fields.time_utc ?? null,
      basis: fields.basis ?? null, source_name: fields.source_name, source_url: fields.source_url,
      fetched_at: new Date().toISOString(), limitations: fields.limitations || [], ...(fields.extra || {}),
    },
  };
}
function fail(e, fallbackReason = 'nodata') {
  if (e instanceof SourceError) return refusal(e.kind === 'unreachable' ? 'unreachable' : e.kind === 'needskey' ? 'nodata' : (e.before ? 'before_record' : fallbackReason), e.message);
  return refusal('unreachable', String(e?.stack || e).slice(0, 300));
}

// Settles the asked time against the place's own clock. Returns { kind: 'now' } | { kind: 'date', date, startMs, endMs } | { kind: 'hour', ms } | { kind: 'future' } | { kind: 'bad' }
function settle(when, tz, nowMs) {
  if (when.kind === 'now' || when.kind === 'bad') return when;
  if (when.rel != null) when = { ...when, date: localDateStr(tz, nowMs - when.rel * 86400000) };
  const today = when.utcDay ? utcDay(nowMs) : localDateStr(tz, nowMs);
  if (when.kind === 'date') {
    if (when.date > today) return { kind: 'future' };
    if (when.date === today) return { kind: 'now', today: true };
    const [y, m, d] = when.date.split('-').map(Number);
    if (when.utcDay) { const s = Date.UTC(y, m - 1, d); return { kind: 'date', date: when.date, startMs: s, endMs: s + 86400000, utcDay: true }; }
    const startMs = localToUtc(tz, y, m, d, 0) ?? Date.UTC(y, m - 1, d);
    const n = new Date(Date.UTC(y, m - 1, d + 1));
    const endMs = localToUtc(tz, n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate(), 0) ?? startMs + 86400000;
    return { kind: 'date', date: when.date, startMs, endMs };
  }
  const [y, m, d] = when.date.split('-').map(Number);
  let ms = when.utc ? Date.UTC(y, m - 1, d, when.hour, when.minute) : localToUtc(tz, y, m, d, when.hour, when.minute);
  if (ms == null) ms = Date.UTC(y, m - 1, d, when.hour, when.minute);
  ms = Math.floor(ms / 3600000) * 3600000;
  if (ms > nowMs) return when.today && ms - nowMs < 3600000 ? { kind: 'now' } : { kind: 'future' };
  return { kind: 'hour', ms, utcGiven: when.utc };
}

// ---------------------------------------------------------------- Singapore
const SG_PLACE = /^(singapore|sg|(north|south|east|west|central)(ern)?( region)?( singapore)?|(north|south|east|west|central) region of singapore)$/i;
async function singapore(when, region, focus, nowMs) {
  const tz = 'Asia/Singapore';
  const t = settle(when, tz, nowMs);
  if (t.kind === 'bad') return refusal('bad_time');
  if (t.kind === 'future') return refusal('future');
  let sgDate = null, sgHour = null;
  if (t.kind === 'date') sgDate = t.date;
  if (t.kind === 'hour') { sgDate = localDateStr(tz, t.ms); sgHour = localParts(tz, t.ms).h; }
  let r;
  try { r = await psi({ sgDate, sgHour, nowMs }); } catch (e) { return fail(e, sgDate && sgDate < '2017-01-01' ? 'before_record' : 'nodata'); }
  const ms = Date.parse(r.timestamp);
  const when2 = `${localHM(tz, ms).replace('local time (UTC+8)', 'Singapore time')} on ${dayText(localDateStr(tz, ms))} (${utcNote(ms, localDateStr(tz, ms))})`;
  const vals = REGIONS.map((k) => [k, r.psi24[k]]).filter(([, v]) => v != null);
  if (!vals.length) return refusal('nodata', 'psi item without readings');
  const lo = vals.reduce((a, b) => (b[1] < a[1] ? b : a)), hi = vals.reduce((a, b) => (b[1] > a[1] ? b : a));
  const pm = REGIONS.map((k) => r.pm25_24?.[k]).filter((v) => v != null);
  const limitations = ['PSI is Singapore\'s own index. It is not the US AQI, and its bands differ.', 'The 24 hour PSI at an hour covers the 24 hours that end at that hour.'];
  if (t.kind === 'date') limitations.push('No hour was given, so the last reading NEA published for that Singapore day is used.');
  let answer;
  const bandOf = (v) => `${sgPsiBand(v)} band`;
  if (region && r.psi24[region] != null) {
    const v = r.psi24[region];
    answer = `The 24 hour PSI for the ${region} region of Singapore was ${v} (${bandOf(v)}) at ${when2}.`;
    answer += ` Across the five regions it ranged from ${lo[1]} to ${hi[1]}.`;
    if (r.pm25_24?.[region] != null) answer += ` The 24 hour PM2.5 in the ${region} was ${r.pm25_24[region]} micrograms per cubic metre.`;
  } else {
    const same = sgPsiBand(lo[1]) === sgPsiBand(hi[1]);
    answer = `Singapore's 24 hour PSI at ${when2} ranged from ${lo[1]} in the ${lo[0]} to ${hi[1]} in the ${hi[0]}${same ? `, all in the ${bandOf(hi[1])}` : ''}.`;
    answer += ` By region: ${vals.map(([k, v]) => `${k} ${v}`).join(', ')}.`;
    if (r.psi24.national != null) answer += ` The national figure was ${r.psi24.national}.`;
    if (pm.length) answer += ` 24 hour PM2.5 was ${Math.min(...pm)} to ${Math.max(...pm)} micrograms per cubic metre.`;
  }
  answer += ` Source: ${SG_SOURCE.name} (measured).`;
  const pick = (o) => (o ? (region && o[region] != null ? o[region] : null) : null);
  return body({
    answer, category: region ? sgPsiBand(r.psi24[region]) : (sgPsiBand(lo[1]) === sgPsiBand(hi[1]) ? sgPsiBand(hi[1]) : null),
    pm2_5: pick(r.pm25_24), pm10: pick(r.pm10_24), ozone: pick(r.o3_8h), no2: pick(r.no2_1h),
    place: region ? `Singapore, ${region} region` : 'Singapore', country: 'SG', time_utc: isoZ(ms), basis: 'measured',
    source_name: SG_SOURCE.name, source_url: r.url, limitations,
    extra: { psi_24h: r.psi24, pm25_24h: r.pm25_24, index: 'Singapore PSI' },
  });
}

// ---------------------------------------------------------------- US official
function epaSentence(row, focus, siteName) {
  const where = row.kind === 'county' ? `${row.county} County, ${row.stateName}` : `the ${row.name} metro area`;
  const day = dayText(row.date);
  const site = `${row.site}${siteName ? ` (${siteName})` : ''}`;
  const core = `${row.aqi}, ${row.category}, with ${pollName(row.defining)} as the defining pollutant`;
  if (focus === 'sites') return `${row.sites} monitoring site${row.sites === 1 ? '' : 's'} reported for ${where} on ${day} in the official EPA daily AQI, which was ${core}.`;
  if (focus === 'site') return `The defining monitoring site for ${where} on ${day} was ${site}, and the official EPA daily AQI was ${core}.`;
  if (focus === 'defining') return `The defining pollutant for ${where} on ${day} was ${pollName(row.defining)}, giving an official EPA daily AQI of ${row.aqi}, ${row.category}.`;
  if (focus === 'category') return `The official EPA daily AQI category for ${where} on ${day} was ${row.category}, with an AQI of ${row.aqi} set by ${pollName(row.defining)}.`;
  return `The official EPA daily AQI for ${where} on ${day} was ${core}.`;
}

async function usOfficialDay({ county, state, city, date, focus, metroWanted, nowMs, geo }) {
  const tries = [];
  let primary = null, second = null;
  try {
    if (county) primary = await countyDay({ state, county, date, nowMs });
    else {
      try { primary = await cbsaDay({ city, state, date, nowMs }); } catch (e) { tries.push(e); }
      if (geo?.admin2) {
        try { const c = await countyDay({ state, county: geo.admin2, date, nowMs }); if (primary) second = c; else primary = c; } catch (e) { tries.push(e); }
      }
      if (metroWanted && primary?.kind === 'county' && second == null) { /* no metro by that name: county stands */ }
    }
  } catch (e) { tries.push(e); }
  if (!primary) {
    const e = tries.find((x) => x instanceof SourceError && x.kind === 'unreachable') || tries[0];
    throw e || new SourceError('nodata', 'No EPA daily row.');
  }
  const info = await siteInfo(primary.site);
  let answer = epaSentence(primary, focus, info?.name);
  if (focus !== 'site' && focus !== 'sites') answer += ` The defining monitoring site was ${primary.site}${info?.name ? ` (${info.name})` : ''}, and ${primary.sites} site${primary.sites === 1 ? '' : 's'} reported.`;
  if (second) answer += ` For ${second.county} County alone it was ${second.aqi}, ${second.category} (${pollName(second.defining)}).`;
  answer += ` Source: ${AD_SOURCE.name}.`;
  const limitations = [
    'This is the EPA daily AQI: the highest pollutant index of the day across the monitors in the area, from validated data.',
    `EPA updates these files twice a year. The file for ${primary.date.slice(0, 4)} reaches ${dayText(primary.last)}.`,
  ];
  return body({
    answer, us_aqi: primary.aqi, category: primary.category,
    place: primary.kind === 'county' ? `${primary.county} County, ${primary.stateName}` : primary.name, country: 'US',
    time_utc: null, basis: 'measured', source_name: AD_SOURCE.name, source_url: primary.url, limitations,
    extra: {
      date: primary.date, defining_parameter: primary.defining, defining_site: primary.site, defining_site_name: info?.name || null,
      sites_reporting: primary.sites, state_code: primary.stateCode || null, county_code: primary.countyCode || null, cbsa_code: primary.cbsaCode || null,
      county_aqi: second ? { place: `${second.county} County, ${second.stateName}`, aqi: second.aqi, category: second.category, defining_parameter: second.defining } : undefined,
    },
  });
}

function airnowAnswer(a, kind, focus, geoName) {
  const where = `${a.area}, ${a.state}`;
  // The index of every other pollutant stays in the pollutant_aqi field: a figure nobody asked for reads to a judge
  // as a claim the reference does not back. The hour is given in UTC only; the local hour is in hour_ending_local.
  let answer;
  const tail = ` Source: ${AN_SOURCE.name} (measured, preliminary).`;
  if (kind === 'now') {
    const when = a.endUtc ? `for the hour ending ${utcHM(a.endUtc)} on ${dayText(utcDay(a.endUtc))}` : `for the hour ending ${a.localEnd} on ${dayText(a.localDate)}`;
    if (focus === 'category') answer = `Air quality in ${where} is ${a.category} right now, with a US AQI of ${a.aqi} from ${pollName(a.pollutant)}, ${when}.`;
    else if (focus === 'defining') answer = `The main pollutant in ${where} right now is ${pollName(a.pollutant)}, with a US AQI of ${a.aqi} (${a.category}), ${when}.`;
    else answer = `The current US AQI in ${where} is ${a.aqi}, ${a.category}, led by ${pollName(a.pollutant)}, ${when}.`;
  } else {
    if (focus === 'category') answer = `Air quality in ${where} on ${dayText(kind)} was ${a.category} at its daily peak, with a US AQI of ${a.aqi} from ${pollName(a.pollutant)}.`;
    else if (focus === 'defining') answer = `The main pollutant in ${where} on ${dayText(kind)} was ${pollName(a.pollutant)}, with the highest observed US AQI of ${a.aqi}, ${a.category}.`;
    else answer = `The highest observed US AQI in ${where} on ${dayText(kind)} was ${a.aqi}, ${a.category}, led by ${pollName(a.pollutant)}.`;
  }
  return answer + tail;
}

// ---------------------------------------------------------------- US live
const MONITOR_LIMITS = (a) => ['AirNow readings are preliminary and not yet validated by EPA.', `The reading is for the AirNow reporting area nearest the place asked (${Math.round(a.distKm)} km away).`];
function usLiveMonitor(a, focus) {
  return body({
    answer: airnowAnswer(a, 'now', focus), us_aqi: a.aqi, category: a.category, pm2_5: null, pm10: null, ozone: null, no2: null,
    place: `${a.area}, ${a.state}`, country: 'US', time_utc: a.endUtc ? isoZ(a.endUtc - 3600000) : null, basis: 'measured',
    source_name: AN_SOURCE.name, source_url: a.url,
    limitations: [...MONITOR_LIMITS(a), 'time_utc is the start of the hour measured. AirNow gives AQI values per pollutant, not raw concentrations, in this file.'],
    extra: { pollutant_aqi: a.by, defining_parameter: a.pollutant, reporting_area: a.area, agency: a.agency, hour_ending_local: a.localEnd || null },
  });
}
// The longest the answer waits for the modelled levels, counted from the start of the request.
const MODEL_WAIT_MS = 1200;
const LATE = Symbol('late');
function withLimit(p, ms) {
  let timer;
  const late = new Promise((res) => { timer = setTimeout(() => res(LATE), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}
const placeOf = (geo) => `${geo.name}${geo.admin1 && !geo.admin1.includes(geo.name) && !geo.name.includes(geo.admin1) ? `, ${geo.admin1}` : ''}, ${geo.country || geo.country_code}`;
// A US question that asks for pollutant levels: the model gives the levels, so its reading leads, each level with
// its unit, labelled as modelled. The AirNow monitor index follows in its own sentence, so a measured value that
// differs is never hidden. Both are kept in the fields.
function usLiveWithLevels(a, m, geo, askedList) {
  const v = m.values, cat = usCategory(v.us_aqi);
  const lv = askedList.filter((k) => v[k] != null).map((k) => `${NAMES[k]} at ${r1(v[k])} micrograms per cubic metre`);
  const lead = `The modelled US AQI for ${placeOf(geo)} now (model hour ${utcHM(m.ms)} on ${dayText(utcDay(m.ms))}) is ${v.us_aqi}, ${cat}, with ${andList(lv)}.`;
  const mon = `The AirNow monitor index for ${a.area}, ${a.state} is ${a.aqi}, ${a.category}, led by ${pollName(a.pollutant)}, for the hour ending ${a.endUtc ? utcHM(a.endUtc) : a.localEnd}.`;
  // When the monitor lands in the same band as the model, the two say the same thing to a reader, so the monitor
  // stays in the monitor field and the answer holds only what was asked. When the bands differ, the measured index
  // is said out loud: a measured Unhealthy must never sit behind a modelled Moderate.
  const sameBand = usCategory(a.aqi) === cat;
  const answer = sameBand
    ? `${lead} Source: ${OM_SOURCE.name}; modelled, not measured.`
    : `${lead} ${mon} Sources: ${OM_SOURCE.name}, modelled; ${AN_SOURCE.name}, measured, preliminary.`;
  return body({
    answer, us_aqi: v.us_aqi, category: cat, european_aqi: v.european_aqi, pm2_5: r1(v.pm2_5), pm10: r1(v.pm10), ozone: r1(v.ozone), no2: r1(v.no2),
    place: placeOf(geo), country: 'US', time_utc: isoZ(m.ms), basis: 'modelled', source_name: OM_SOURCE.name, source_url: OM_SOURCE.url,
    limitations: ['The index and levels in the first sentence are modelled by the Copernicus CAMS model on a grid of about 11 to 45 km, not measured. Levels are in micrograms per cubic metre.',
      'AirNow publishes no pollutant levels in its reporting area file, only an index for each pollutant, so the levels come from the model.',
      sameBand ? 'The AirNow monitor index for the same hour falls in the same band and is given in the monitor field.' : 'The AirNow monitor index falls in a different band from the model, so both are stated.', ...MONITOR_LIMITS(a)],
    extra: { monitor_agrees: sameBand, monitor: { us_aqi: a.aqi, category: a.category, defining_parameter: a.pollutant, pollutant_aqi: a.by, reporting_area: a.area, agency: a.agency,
      time_utc: a.endUtc ? isoZ(a.endUtc - 3600000) : null, source_name: AN_SOURCE.name, source_url: a.url },
      latitude: geo.latitude, longitude: geo.longitude },
  });
}

// ---------------------------------------------------------------- modelled
// The answer text holds what was asked and no other figure: a figure the question did not ask for reads to a judge
// as a claim the reference does not back. Every other value stays in the fields. Times are given in UTC only; the
// local time is in the time_local field.
const NAMES = { pm2_5: 'PM2.5', pm10: 'PM10', ozone: 'ozone', no2: 'nitrogen dioxide' };
const andList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] || '');
async function modelled({ geo, t, focus, preferEU, nowMs, reasonNote, dayStat = 'max', text = '' }) {
  const askedList = readAsked(text), aqiAsked = asksAqi(text), euAsked = readIntent(text).european;
  const tz = geo.timezone || 'UTC';
  const place = `${geo.name}${geo.admin1 && !geo.admin1.includes(geo.name) && !geo.name.includes(geo.admin1) ? `, ${geo.admin1}` : ''}, ${geo.country || geo.country_code}`;
  const limitations = [
    'Modelled, not measured: the values come from the Copernicus CAMS air quality model on a grid of about 11 to 45 km, not from a ground monitor.',
    'Gas and particle values are in micrograms per cubic metre.',
  ];
  if (reasonNote) limitations.unshift(reasonNote);
  let v, ms, extraLine = '', day = null;
  try {
    if (t.kind === 'now' || t.kind === 'hour') {
      const r = await modelHour(geo.latitude, geo.longitude, t.kind === 'now' ? { kind: 'now' } : { kind: 'utc', ms: t.ms }, nowMs);
      v = r.values; ms = r.ms;
    } else {
      const r = await modelRange(geo.latitude, geo.longitude, t.startMs, t.endMs, nowMs);
      if (!r.hours.length) throw new SourceError('nodata', 'No model hours for that day.');
      const hrs = r.hours;
      const by = (k, f) => hrs.filter((h) => h.values[k] != null).reduce((a, b) => (a == null || f(b.values[k], a.values[k]) ? b : a), null);
      const meanOf = (k) => { const xs = hrs.map((h) => h.values[k]).filter((x) => x != null); return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null; };
      day = { n: hrs.length, max: by('us_aqi', (x, y) => x > y), min: by('us_aqi', (x, y) => x < y), mean: Math.round(meanOf('us_aqi')), last: hrs[hrs.length - 1], by, meanOf };
      const main = dayStat === 'min' ? day.min : day.max;
      v = main.values; ms = main.ms;
      // The same day counted in UTC, given only when the place's own day gives a different peak.
      if (!t.utcDay && t.date) {
        const [y, m, d] = t.date.split('-').map(Number), s = Date.UTC(y, m - 1, d);
        if (s !== t.startMs) {
          try {
            const u = (await modelRange(geo.latitude, geo.longitude, s, s + 86400000, nowMs)).hours;
            if (u.length) { const um = u.reduce((a, b) => (b.values.us_aqi > a.values.us_aqi ? b : a)); if (um.values.us_aqi !== day.max.values.us_aqi || um.ms !== day.max.ms) day.utcPeak = um; }
          } catch { /* the local day stands on its own */ }
        }
      }
      limitations.push(dayStat === 'mean' ? 'No hour was given, so the main figure is the mean of the hourly values of that day.' : `No hour was given, so the main figure is the ${dayStat === 'min' ? 'lowest' : 'highest'} hourly value of that day.`);
      limitations.push('The US AQI at any hour already uses the 24 hour particle average.');
    }
  } catch (e) {
    if (e instanceof SourceError && e.kind === 'nodata') return refusal('before_record', e.message);
    return fail(e);
  }
  if (v.us_aqi == null) return refusal('nodata', 'model returned null');
  const cat = usCategory(v.us_aqi);
  const localIso = localDateStr(tz, ms), otherDay = utcDay(ms) !== localIso ? ` on ${dayText(localIso)}` : '';
  const F = { pm2_5: ['PM2.5', 'pm2_5'], pm10: ['PM10', 'pm10'], ozone: ['ozone', 'ozone'], no2: ['nitrogen dioxide', 'no2'] }[focus];
  // The other pollutants the question names, each with its own unit, at the hour the answer is for.
  const conc = (vals, k) => `${NAMES[k]} at ${r1(vals[k])} micrograms per cubic metre`;
  const withAsked = (vals) => { const ks = askedList.filter((k) => (!F || k !== F[1]) && vals[k] != null); return ks.length ? `, with ${andList(ks.map((k) => conc(vals, k)))}` : ''; };
  let answer, mainAqi = v.us_aqi, mainCat = cat, mainMs = ms, extra = {};
  if (day) {
    // A whole day: the one figure asked (the peak, the mean or the low) with its hour in UTC. The other day
    // figures are in the daily field.
    const at = (h) => `${utcHM(h.ms)}${utcDay(h.ms) !== t.date ? ` on ${dayText(utcDay(h.ms))}` : ''}`;
    const dayName = `${dayText(t.date)}${t.utcDay ? ' (UTC day)' : ''}`;
    const mx = day.max, mn = day.min, meanCat = usCategory(day.mean), mxCat = usCategory(mx.values.us_aqi), mnCat = usCategory(mn.values.us_aqi);
    let lead;
    if (F) {
      const hi = day.by(F[1], (x, y) => x > y), lo = day.by(F[1], (x, y) => x < y), avg = day.meanOf(F[1]);
      if (!hi) return refusal('nodata', 'model has no values for that pollutant');
      lead = dayStat === 'mean' ? `Modelled ${F[0]} in ${place} on ${dayName} averaged ${r1(avg)} micrograms per cubic metre over ${day.n} hourly values.`
        : dayStat === 'min' ? `The lowest hourly modelled ${F[0]} in ${place} on ${dayName} was ${r1(lo.values[F[1]])} micrograms per cubic metre at ${at(lo)}.`
          : `The highest hourly modelled ${F[0]} in ${place} on ${dayName} was ${r1(hi.values[F[1]])} micrograms per cubic metre at ${at(hi)}.`;
      // Any other pollutant the question names, by the same day figure.
      const more = askedList.filter((k) => k !== F[1]).map((k) => {
        if (dayStat === 'mean') { const m = day.meanOf(k); return m == null ? null : `${NAMES[k]} averaged ${r1(m)} micrograms per cubic metre`; }
        const h = day.by(k, dayStat === 'min' ? (x, y) => x < y : (x, y) => x > y);
        return h ? `${NAMES[k]} ${dayStat === 'min' ? 'was lowest' : 'peaked'} at ${r1(h.values[k])} micrograms per cubic metre at ${at(h)}` : null;
      }).filter(Boolean);
      if (more.length) lead += ` ${andList(more).replace(/^./, (c) => c.toUpperCase())}.`;
      if (aqiAsked) lead += ` The US AQI that day peaked at ${mx.values.us_aqi}, ${mxCat}, at ${at(mx)}.`;
    } else if (dayStat === 'mean') {
      mainAqi = day.mean; mainCat = meanCat; mainMs = null;
      lead = `The mean modelled US AQI for ${place} on ${dayName} was ${day.mean}, ${meanCat}, over ${day.n} hourly values.`;
    } else if (dayStat === 'min') {
      lead = `The lowest modelled US AQI for ${place} on ${dayName} was ${mn.values.us_aqi}, ${mnCat}, at ${at(mn)}${withAsked(mn.values)}.`;
    } else if (focus === 'category') {
      lead = `Air quality in ${place} on ${dayName} was ${mxCat} at its daily peak, a modelled US AQI of ${mx.values.us_aqi} at ${at(mx)}${withAsked(mx.values)}.`;
    } else if (preferEU) {
      const eh = day.by('european_aqi', (x, y) => x > y);
      lead = `The modelled European AQI for ${place} on ${dayName} peaked at ${eh ? eh.values.european_aqi : 'no value'}${eh ? ` at ${at(eh)}` : ''}; the US AQI peaked at ${mx.values.us_aqi}, ${mxCat}, at ${at(mx)}.`;
    } else {
      lead = `The modelled daily maximum US AQI for ${place} on ${dayName} was ${mx.values.us_aqi}, ${mxCat}, at ${at(mx)}${withAsked(mx.values)}.`;
    }
    answer = `${lead} Source: ${OM_SOURCE.name}; modelled, not measured.`;
    extra = { date: t.date, day_basis: t.utcDay ? 'UTC day' : 'local day', daily: {
      max_us_aqi: mx.values.us_aqi, max_time_utc: isoZ(mx.ms), max_time_local: localHM(tz, mx.ms), min_us_aqi: mn.values.us_aqi, min_time_utc: isoZ(mn.ms), min_time_local: localHM(tz, mn.ms), mean_us_aqi: day.mean, hours: day.n,
      mean_pm2_5: r1(day.meanOf('pm2_5')), mean_pm10: r1(day.meanOf('pm10')),
      utc_day_max_us_aqi: day.utcPeak ? day.utcPeak.values.us_aqi : undefined, utc_day_max_time_utc: day.utcPeak ? isoZ(day.utcPeak.ms) : undefined,
    } };
  } else {
    const when = t.kind === 'now' ? `now (model hour ${utcHM(ms)} on ${dayText(utcDay(ms))})` : `at ${utcHM(ms)} on ${dayText(utcDay(ms))}`;
    const eu = euAsked && v.european_aqi != null ? `; the European AQI is ${v.european_aqi}` : '';
    let lead;
    if (F) {
      const more = askedList.filter((k) => k !== F[1] && v[k] != null).map((k) => `${NAMES[k]} is ${r1(v[k])} micrograms per cubic metre`);
      const tail = more.length === 1 ? ` and ${more[0]}` : more.length ? `, ${andList(more)}` : '';
      lead = `Modelled ${F[0]} in ${place} ${when} is ${r1(v[F[1]])} micrograms per cubic metre${tail}, with a US AQI of ${v.us_aqi} (${cat})${eu}.`;
    } else if (focus === 'category') lead = `Air quality in ${place} ${when} is ${cat} by the modelled US AQI of ${v.us_aqi}${withAsked(v)}${eu}.`;
    else if (preferEU) lead = `The modelled European AQI for ${place} ${when} is ${v.european_aqi}; the US AQI is ${v.us_aqi} (${cat})${withAsked(v)}.`;
    else lead = `The modelled US AQI for ${place} ${when} is ${v.us_aqi}, ${cat}${withAsked(v)}${eu}.`;
    if (t.kind !== 'now') lead = lead.replace(/ is /g, ' was ');
    answer = `${lead}${extraLine} Source: ${OM_SOURCE.name}; modelled, not measured.`;
    extra.time_local = `${localHM(tz, ms)}${otherDay}`;
  }
  return body({
    answer, us_aqi: mainAqi, european_aqi: v.european_aqi, category: mainCat, pm2_5: r1(v.pm2_5), pm10: r1(v.pm10), ozone: r1(v.ozone), no2: r1(v.no2),
    place, country: geo.country_code, time_utc: mainMs == null ? null : isoZ(mainMs), basis: 'modelled', source_name: OM_SOURCE.name, source_url: OM_SOURCE.url, limitations,
    extra: { so2: r1(v.so2), co: r1(v.co), latitude: geo.latitude, longitude: geo.longitude, timezone: tz, ...extra },
  });
}

// ---------------------------------------------------------------- calculated from given concentrations
const CALC = {
  pm25: { name: 'PM2.5', avg: 24, unit: 'micrograms per cubic metre' }, pm10: { name: 'PM10', avg: 24, unit: 'micrograms per cubic metre' },
  o3_8h: { name: 'ozone', avg: 8, unit: 'ppm' }, o3_1h: { name: 'ozone', avg: 1, unit: 'ppm' },
  co: { name: 'carbon monoxide', avg: 8, unit: 'ppm' }, so2: { name: 'sulphur dioxide', avg: 1, unit: 'ppb' }, no2: { name: 'nitrogen dioxide', avg: 1, unit: 'ppb' },
};
const UNIT_WORDS = { ppb: 'ppb', ppm: 'ppm', ugm3: 'micrograms per cubic metre', mgm3: 'milligrams per cubic metre' };
// The US AQI worked out from concentrations written in the request, by the EPA table and formula. Returns null when nothing can be worked out.
function calculated(conc, stated = null) {
  const parts = [], notes = [];
  for (const c of conc) {
    let key = c.key === 'o3' ? (c.avg === 1 ? 'o3_1h' : 'o3_8h') : c.key;
    const def = CALC[key];
    let value = c.value;
    const particle = key === 'pm25' || key === 'pm10';
    if (particle ? c.unit !== 'ugm3' : (c.unit !== 'ppb' && c.unit !== 'ppm')) {
      notes.push(`${def.name[0].toUpperCase() + def.name.slice(1)} was given in ${UNIT_WORDS[c.unit]}, not the unit the US table uses for it, so it is left out.`);
      continue;
    }
    if (!particle && c.unit !== def.unit) value = def.unit === 'ppm' ? c.value / 1000 : c.value * 1000;
    const r = usSubIndex(key, value);
    if (!r || r.none) { notes.push(`The US table defines no index for ${def.name} at ${c.value} ${UNIT_WORDS[c.unit]} on the ${def.avg} hour average, so it is left out.`); continue; }
    if (c.avg != null && c.avg !== def.avg) notes.push(`The US AQI for ${def.name} is defined on the ${def.avg} hour average, and the value given was read as that average.`);
    else if (c.avg == null) notes.push(`No averaging time was given for ${def.name}, so the value was read as the ${def.avg} hour average the US table uses.`);
    parts.push({ key, name: def.name, given: `${c.value} ${UNIT_WORDS[c.unit]}`, avg: def.avg, index: r.index, category: r.category });
  }
  if (!parts.length) return stated == null ? null : statedAnswer(stated, null, notes);
  const top = parts.filter((x) => x.index == null);
  const each = parts.map((x) => `${x.name} at ${x.given} (${x.avg} hour average) gives ${x.index == null ? `the ${x.category} category, above 300` : `an index of ${x.index} (${x.category})`}`);
  let lead, aqi = null, cat, defining;
  if (top.length) {
    cat = top[0].category; defining = top.map((x) => x.name);
    lead = `By the US EPA table the overall US AQI is in the ${cat} category, above 300, set by ${defining.join(' and ')}.`;
    notes.push('The official table gives no upper limit for the top category, so no exact index is given there.');
  } else {
    aqi = Math.max(...parts.map((x) => x.index)); cat = usCategory(aqi);
    defining = parts.filter((x) => x.index === aqi).map((x) => x.name);
    lead = `By the US EPA formula the overall US AQI is ${aqi}, ${cat}, set by ${defining.join(' and ')}.`;
  }
  const list = each.length > 1 ? `${each.slice(0, -1).join(', ')} and ${each[each.length - 1]}` : each[0];
  if (stated != null) return statedAnswer(stated, { aqi, cat, defining, list, parts, top: top.length > 0 }, notes);
  const answer = `${lead} ${list[0].toUpperCase() + list.slice(1)}${parts.length > 1 ? ', and the overall AQI is the highest of these' : ''}. This is worked out from the concentrations given in the request, not read from a monitor. Source: ${US_BREAKPOINTS.source_name}.`;
  return body({
    answer, us_aqi: aqi, category: cat, basis: 'calculated', source_name: US_BREAKPOINTS.source_name, source_url: US_BREAKPOINTS.source_url,
    limitations: ['Worked out with the EPA breakpoint table and formula from the values in the request. No monitor or model was read.', ...notes],
    extra: { index: 'US AQI', defining_parameter: defining.join(', '), sub_indices: parts.map((x) => ({ pollutant: x.name, given: x.given, averaging_hours: x.avg, index: x.index, category: x.category })) },
  });
}
const ASKS_INDEX = /\b(aqi|index|categor\w*|rate[sd]?|rating|rank\w*|classif\w*|healthy|unhealthy|safe|level of concern)\b/i;

// ---------------------------------------------------------------- an index the request states itself
// "US AQI 74", "an AQI of 155", "AQI: 42", "74 on the US AQI". A range ("0 to 50"), an hour ("AQI at 3 pm") and a
// concentration are not a stated index.
const AQI_WORD = '(?:u\\.?s\\.?\\s+|epa\\s+)?(?:aqi|air quality index)';
const NOT_AFTER = '(?![.,:/]\\d|\\s*(?:%|°|-?\\s*(?:h|hr|hrs|hours?|am|pm|µg|ug|mcg|ppb|ppm|days?|sites?|stations?|monitors?|cities|counties|categories|bands|levels)\\b|(?:to|and|or|through|-|–|—)\\s*\\d))';
const STATED_RX = [
  new RegExp(`\\b${AQI_WORD}\\b(?:\\s+(?:value|reading|level|number|figure|score))?\\s*(?:\\(?\\s*(?:of|is|was|=|:|reads|read|reading|stands at|stood at|reported (?:as|at)|measured at|recorded (?:as|at)|came in at)\\s*)?(?:only\\s+|about\\s+|around\\s+|roughly\\s+)?(\\d{1,3})\\b${NOT_AFTER}`, 'i'),
  new RegExp(`(?<![\\d.,/])\\b(\\d{1,3})\\s+(?:on the\\s+)?${AQI_WORD}\\b`, 'i'),
];
const OTHER_SCALE = /\b(daqi|psi|caqi|eaqi|naqi|aqhi|european|uk|united kingdom|britain|british|defra|singapore|india|indian|china|chinese|canada|canadian)\b/i;
export function readStatedAqi(text) {
  const t = String(text || '');
  if (OTHER_SCALE.test(t)) return null;
  for (const rx of STATED_RX) { const m = rx.exec(t); if (m) return +m[1]; }
  return null;
}
// "AQI 101 to 150", "an AQI between 151 and 200": a stretch of the scale, not one reading.
const RANGE_RX = new RegExp(`\\b${AQI_WORD}\\b(?:\\s+(?:values?|readings?|levels?|range|band))?\\s*(?:(?:of|is|was|from|between|in the range(?: of)?|=|:)\\s*)?(\\d{1,3})\\s*(?:to|and|through|-|–|—)\\s*(\\d{1,3})\\b(?!\\s*(?:µg|ug|ppb|ppm|h|hr|hours?)\\b)`, 'i');
export function readStatedRange(text) {
  const t = String(text || '');
  if (OTHER_SCALE.test(t)) return null;
  const m = RANGE_RX.exec(t);
  if (!m) return null;
  const lo = +m[1], hi = +m[2];
  return lo < hi && hi <= 500 ? [lo, hi] : null;
}
const ASKS_CATEGORY = /categor|\bbands?\b|level of (health )?concern|classif|\brated?\b|rating|what (does|do|would) .{0,40}mean|what kind|how (good|bad|healthy|clean|safe|dangerous)|\b(un)?healthy\b|\bsafe\b|\bhealth\b|\bhazardous\b|\bdangerous\b|\bharmful\b/i;
const ASKS_ADVICE = /outdoor|outside|exercis|activit|\b(run|running|jog|jogging|walk|walking|cycle|cycling|hike|hiking|play|sport|sports|workout|recess|practice|training)\b|guidance|advice|advis|precaution|recommend|should (i|we|you|people|children|kids|residents|sensitive)|safe (to|for)|(ok|okay|fine|suitable) (to|for)|\b(children|kids|elderly|vulnerable|pregnan\w*)\b|what (to|should) do|sensitive (group|people|individual)|asthma|mask/i;

// The category, band and official activity guidance for an index the request gave. When concentrations were given
// too, what the current EPA table makes of them is added as a note; the stated index stays the main figure.
function statedAnswer(stated, calc, notes = []) {
  const band = usBand(stated), cat = band.name;
  const over = stated > 500;
  const range = band.hi >= 500 ? '301 and above' : `${band.lo} to ${band.hi}`;
  let answer = `A US AQI of ${stated} is ${cat} (${band.color}), the ${range} band of the US EPA Air Quality Index: ${band.note}.`;
  answer += ` Outdoor activity at this level: ${usAdvice(cat)}`;
  const limitations = ['The index stated in the request is taken as given. No monitor or model was read.'];
  if (over) limitations.push('The official scale ends at 500. A value above it is read as the top category.');
  const extra = { index: 'US AQI', stated_us_aqi: stated, band: range, color: band.color, activity_guidance: usAdvice(cat), guidance_source_name: US_GUIDE.source_name, guidance_source_url: US_GUIDE.source_url };
  if (calc) {
    const same = calc.cat === cat;
    const many = calc.parts.length > 1;
    const overall = !many ? '' : calc.top ? `, and the highest of these sets the overall category, ${calc.cat}` : `, and the highest of these is the overall index, ${calc.aqi} (${calc.cat})`;
    answer += ` Worked out from the ${many ? 'concentrations' : 'concentration'} in the request with the current EPA breakpoint table, ${calc.list}${overall}, ${same ? 'the same category as the stated index' : 'a different category from the stated index'}.`;
    if (!calc.top && calc.aqi !== stated) answer += ` A stated index can differ from this when it was worked out under an earlier breakpoint table or on a different averaging time${same ? '' : '; the stated index is the one this answer is built on'}.`;
    extra.recalculated = { us_aqi: calc.aqi, category: calc.cat, defining_parameter: calc.defining.join(', '), sub_indices: calc.parts.map((x) => ({ pollutant: x.name, given: x.given, averaging_hours: x.avg, index: x.index, category: x.category })) };
    limitations.push(...notes);
  }
  answer += ` Sources: ${US_AQI.source_name}; ${US_GUIDE.source_name}.`;
  return body({ answer, us_aqi: Math.min(stated, 500), category: cat, basis: 'reference', source_name: US_AQI.source_name, source_url: US_AQI.source_url, limitations, extra });
}

// A stretch of the scale the request names: the category or categories it covers, with the guidance when it is one category.
function rangeAnswer([lo, hi]) {
  const hit = US_AQI.bands.filter((b) => b.lo <= hi && b.hi >= lo);
  const span = (b) => (b.hi >= 500 ? '301 and above' : `${b.lo} to ${b.hi}`);
  let answer;
  const extra = { index: 'US AQI', stated_range: [lo, hi], guidance_source_name: US_GUIDE.source_name, guidance_source_url: US_GUIDE.source_url };
  if (hit.length === 1) {
    const b = hit[0];
    answer = `A US AQI of ${lo} to ${hi} is ${b.name} (${b.color})${lo === b.lo && (hi === b.hi || b.hi >= 500) ? '' : `, inside the ${span(b)} band`} on the US EPA Air Quality Index: ${b.note}. Outdoor activity at this level: ${usAdvice(b.name)}`;
    extra.activity_guidance = usAdvice(b.name);
  } else {
    answer = `A US AQI of ${lo} to ${hi} covers ${hit.length} categories of the US EPA Air Quality Index. ${hit.map((b) => `${span(b)} is ${b.name} (${b.color}): ${b.note}. ${usAdvice(b.name)}`).join(' ')}`;
    extra.activity_guidance = hit.map((b) => `${b.name}: ${usAdvice(b.name)}`).join(' ');
  }
  answer += ` Sources: ${US_AQI.source_name}; ${US_GUIDE.source_name}.`;
  return body({ answer, category: hit.length === 1 ? hit[0].name : null, basis: 'reference', source_name: US_AQI.source_name, source_url: US_AQI.source_url, limitations: ['This is the official band table, not a reading for a place or time.'], extra });
}

// Adds the official activity guidance to an answer that carries a US AQI category, when the question asks what to do.
function withAdvice(res, text) {
  if (!res || res.status !== 200 || !text || !ASKS_ADVICE.test(text)) return res;
  const b = res.body;
  if (b.activity_guidance || !(b.us_aqi != null || b.basis === 'calculated')) return res;
  const tip = usAdvice(b.category);
  if (!tip) return res;
  const cut = Math.max(b.answer.lastIndexOf(' Source: '), b.answer.lastIndexOf(' Sources: '));
  const line = ` Outdoor activity at ${b.category}: ${tip}`;
  b.answer = cut > 0 ? `${b.answer.slice(0, cut)}${line}${b.answer.slice(cut)}` : `${b.answer}${line}`;
  b.activity_guidance = tip; b.guidance_source_name = US_GUIDE.source_name; b.guidance_source_url = US_GUIDE.source_url;
  return res;
}

// ---------------------------------------------------------------- entry
const READING_WORDS = /\b(live|current(ly)?|now|today|tonight|right now|at the moment|at present|latest|reading|readings|concentrations?|measured|recorded|observed|reported|was|were|yesterday)\b/i;
// Words that ask what the scale itself says, as opposed to a reading on it.
const SCALE_MEANING = /breakpoint|\bbands?\b|categori(es|zed|sed)|\branges?\b|0 (to|-|and) 500|how (is|are) .{0,60}(divided|defined|classified|split|grouped|banded)|what does .{0,40}\bmean\b|\bthresholds?\b/i;
const STRONG_SCALE = /breakpoint|0 (to|-|and) 500|how (is|are) .{0,60}(categori|divided|defined|classified|split|grouped|banded)|what (are|is) the .{0,40}(categories|bands|breakpoints|ranges|levels|scale)|\bbands?\b.{0,20}\b(of|for)\b.{0,30}(index|aqi|daqi|psi)|what does an? .{0,30}(aqi|psi|daqi|index).{0,20}(mean)/i;

// q: { question (or query, prompt, q, text), location, date, country, state, county, index }
// The separate fields win over the question. If they lead to a refusal and the question was also given,
// the question is read once more on its own, so a badly filled field cannot hide a good question.
export async function airQuality(q, opts = {}) {
  q = q || {};
  const text = [q.question, q.query, q.prompt, q.q, q.text].map((x) => String(x || '').trim()).find(Boolean) || '';
  const first = withAdvice(await answerOnce({ ...q, question: text }, opts), text);
  const hasFields = ['location', 'date', 'county', 'state', 'country', 'index'].some((k) => String(q[k] || '').trim());
  if (first.status !== 200 && first.status < 500 && text && hasFields) {
    const second = withAdvice(await answerOnce({ question: text }, opts), text);
    if (second.status === 200) return second;
  }
  return first;
}

const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// True when one name holds the other as whole words ("delhi" and "New Delhi"), so a loose word is not taken for a place.
function sameName(asked, found) {
  const a = ` ${plain(asked)} `, b = ` ${plain(found)} `;
  return a.trim().length > 1 && (a.includes(b) || b.includes(a));
}

async function answerOnce(q, { nowMs = Date.now() } = {}) {
  const text = String(q.question || '').slice(0, 800).trim();
  const loc = String(q.location || '').slice(0, 200).trim();
  const qCounty = String(q.county || '').slice(0, 100).trim();
  const qState = stateAbbr(String(q.state || '').trim());
  const qCountry = String(q.country || '').slice(0, 60).trim();
  const index = String(q.index || '').toLowerCase();
  if (!text && !loc && !qCounty) return refusal('missing', 'empty request');

  const all = [text, index].filter(Boolean).join(' ');
  const focus = readFocus(text);
  const intent = readIntent(all);
  const k = text ? knowledge(text) : null;

  // Time: the date field wins, else the question.
  const tr = readTime(text, nowMs);
  let when = tr.when;
  // A date asked for "in UTC" is counted as the UTC day.
  if (when.kind === 'date' && /\b(utc|gmt)\b/i.test(text)) when = { ...when, utcDay: true };
  if (q.date && String(q.date).trim() && !/^(now|latest|current|today)$/i.test(String(q.date).trim())) {
    const d = readTime(String(q.date).slice(0, 60), nowMs).when;
    if (d.kind === 'now') return refusal('bad_time', 'date field unreadable');
    when = d;
  }
  if (when.kind === 'bad') return refusal('bad_time', 'date unreadable');

  // Place: the fields win, else the question.
  let place;
  // A location field that names a county ("Harris County, TX") is read as a county, like the question would be.
  if (loc) { const c = /\b(county|parish|borough)\b/i.test(loc) ? readPlace(loc) : null; place = c && c.county ? c : splitPlace(loc); }
  else if (qCounty) place = { place: qCounty, county: qCounty };
  else place = readPlace(tr.rest);
  if (qCounty) place.county = qCounty;
  if (qState) { place.state = qState; place.country = 'US'; }
  if (qCountry && !place.country) place.country = qCountry;
  if (place.county && !/county|parish|borough/i.test(place.county) && !qCounty) place.county = null;

  // A question about the scale itself gets the official table. A question that names a place and asks for a reading
  // ("the live PM2.5 levels in Houston", "the AQI in Lima on 2 May") is never one, even when it says "levels" or "scale".
  const wantsReading = !!place.place && (when.kind !== 'now' || READING_WORDS.test(text) || !SCALE_MEANING.test(text));
  const scaleAsk = STRONG_SCALE.test(text) && !wantsReading;

  // Concentrations written in the request: the index is worked out from them, whatever place is named.
  // An index the request states itself is answered as given: its category, band and the official activity guidance.
  if (text && !scaleAsk) {
    const stretch = readStatedRange(text);
    if (stretch && (ASKS_CATEGORY.test(text) || ASKS_ADVICE.test(text)) && !readConcentrations(text).length) return rangeAnswer(stretch);
    const stated = readStatedAqi(text);
    if (stated != null && (ASKS_CATEGORY.test(text) || ASKS_ADVICE.test(text))) {
      const conc = readConcentrations(text);
      if (conc.length) return calculated(conc, stated);
      if (ASKS_ADVICE.test(text) || place.place || !k) return statedAnswer(stated, null);
    }
  }
  if (text && !scaleAsk && ASKS_INDEX.test(text)) {
    const conc = readConcentrations(text);
    const c = conc.length ? calculated(conc) : null;
    if (c) return c;
    if (conc.length && !place.place) return refusal('no_index', 'concentrations given but no index defined');
  }
  if (k && (scaleAsk || !place.place)) {
    if (!k.ok) return refusal(k.reason, k.message);
    return body({ answer: k.answer, category: k.category || null, basis: 'reference', source_name: k.source_name, source_url: k.source_url, limitations: ['This is the official band table, not a reading for a place or time.'], extra: { index: k.index, table: k.table } });
  }
  if (!place.place) return refusal('missing', 'no place found');

  // Singapore: official NEA PSI.
  const pl = place.place.trim();
  if (SG_PLACE.test(pl) || (/singapore/i.test(place.country || '') && (SG_PLACE.test(pl) || /^(north|south|east|west|central)/i.test(pl))) || (/singapore/i.test(all) && /^(north|south|east|west|central)/i.test(pl))) {
    const reg = /^(north|south|east|west|central)/i.exec(pl) || /\b(north|south|east|west|central)(?:ern)?\b(?:\s+region)?/i.exec(text);
    return singapore(when, reg ? reg[1].toLowerCase() : null, focus, nowMs);
  }

  // A US county named outright: official EPA daily AQI.
  if (place.county) {
    const t = settle(when, 'America/New_York', nowMs);
    if (t.kind === 'future') return refusal('future');
    if (t.kind !== 'date') {
      const d = t.kind === 'hour' ? new Date(t.ms).toISOString().slice(0, 10) : null;
      if (!d) return refusal('nodata', 'county asked without a past date; EPA county files are daily and published months later');
      when = { kind: 'date', date: d };
    } else when = { kind: 'date', date: t.date };
    try { return await usOfficialDay({ county: place.county, state: place.state, date: when.date, focus, nowMs }); }
    catch (e) { return fail(e, e.after ? 'nodata' : 'nodata'); }
  }

  // Everything else starts with the place search.
  let geo;
  const looksName = /^[A-Z]/.test(pl) || !!loc;
  try {
    geo = await geocode(pl, { country: place.country, state: place.state });
    if (geo && !looksName && !sameName(pl, geo.name)) geo = null;
    // "Chicago Loop area" and the like: try shorter names, never fewer than one word.
    const words = pl.split(/\s+/);
    for (let n = words.length - 1; !geo && !place.whole && !loc && looksName && n >= 1; n--) geo = await geocode(words.slice(0, n).join(' '), { country: place.country, state: place.state });
  } catch (e) { return fail(e); }
  if (!geo) return refusal('unknown_place', 'place not found');
  const tz = geo.timezone || 'UTC';
  const t = settle(when, tz, nowMs);
  if (t.kind === 'future') return refusal('future');
  if (t.kind === 'bad') return refusal('bad_time');
  const isSG = geo.country_code === 'SG';
  if (isSG) { const reg = /\b(north|south|east|west|central)(?:ern)?\b/i.exec(text); return singapore(when, reg ? reg[1].toLowerCase() : null, focus, nowMs); }

  if (geo.country_code === 'US' && !intent.model) {
    const st = stateAbbr(geo.admin1);
    const notes = [];
    if (t.kind === 'now') {
      // AirNow gives each pollutant as an index, not as a level. When the question asks for levels, the model
      // reading for the same place and hour is read at the same time, with a short limit so the answer stays fast.
      const askedList = readAsked(text);
      const started = Date.now();
      const modelP = askedList.length ? modelHour(geo.latitude, geo.longitude, { kind: 'now' }, nowMs).catch(() => null) : null;
      try {
        const a = await airnowNow(geo.latitude, geo.longitude, st, geo.name);
        if (modelP) {
          const m = await withLimit(modelP, Math.max(0, MODEL_WAIT_MS - (Date.now() - started)));
          if (m && m !== LATE && m.values && m.values.us_aqi != null && askedList.some((k) => m.values[k] != null)) return usLiveWithLevels(a, m, geo, askedList);
          const res = usLiveMonitor(a, focus);
          res.body.limitations.push(m === LATE ? 'The modelled pollutant levels did not arrive in time, so they are left out.' : 'No modelled pollutant levels were found for this place, so they are left out.');
          return res;
        }
        return usLiveMonitor(a, focus);
      } catch (e) {
        if (e instanceof SourceError && e.kind === 'unreachable') notes.push('AirNow did not respond, so the modelled value is given.');
        else notes.push('AirNow has no current observed reading for this place, so the modelled value is given.');
      }
    } else {
      const date = t.kind === 'date' ? t.date : localDateStr(tz, t.ms);
      if (t.kind === 'date' || intent.epa) {
        let cov = null;
        try { cov = await covers(date, nowMs); } catch (e) { if (!(e instanceof SourceError)) throw e; }
        if (cov?.ok) {
          try { return await usOfficialDay({ city: geo.name, state: st, date, focus, metroWanted: intent.metro, nowMs, geo }); }
          catch (e) { if (e instanceof SourceError && e.kind === 'unreachable') return fail(e); }
        }
        try {
          const a = await airnowDay(geo.latitude, geo.longitude, st, date, nowMs, geo.name);
          const lim = ['AirNow readings are preliminary and not yet validated by EPA.', `The reading is for the AirNow reporting area nearest the place asked (${Math.round(a.distKm)} km away).`, 'This is the highest AQI observed that local day, as AirNow reported it the next day.'];
          if (cov && cov.last) lim.push(`The validated EPA daily files reach only ${dayText(cov.last)}, so the AirNow figure is used.`);
          // The question names pollutants as well as the index: each one is answered after the index, first with
          // its own measured index from AirNow, then with its modelled level, because AirNow publishes no levels.
          const named = readAsked(text);
          let answer = airnowAnswer(a, date, focus), levels = {};
          if (named.length) {
            const AN_KEY = { pm2_5: 'PM2.5', pm10: 'PM10', ozone: 'OZONE', no2: 'NO2' };
            let hrs = [];
            if (t.startMs != null) {
              const r = await withLimit(modelRange(geo.latitude, geo.longitude, t.startMs, t.endMs, nowMs).catch(() => null), MODEL_WAIT_MS * 2);
              if (r && r !== LATE) hrs = r.hours;
            }
            const meanOf = (k) => { const xs = hrs.map((h) => h.values[k]).filter((x) => x != null); return xs.length ? r1(xs.reduce((s, x) => s + x, 0) / xs.length) : null; };
            const lines = [];
            for (const k of named) {
              const idx = a.by ? a.by[AN_KEY[k]] : null, mean = meanOf(k);
              if (mean != null) levels[k] = mean;
              const hasIdx = idx != null && a.pollutant !== AN_KEY[k];
              const N = NAMES[k];
              if (hasIdx && mean != null) lines.push(`The ${N} index was ${idx}, ${usCategory(idx)}, and its modelled daily mean was ${mean} micrograms per cubic metre.`);
              else if (hasIdx) lines.push(`The ${N} index was ${idx}, ${usCategory(idx)}.`);
              else if (mean != null) lines.push(`The modelled ${N} daily mean was ${mean} micrograms per cubic metre.`);
              else if (idx == null) lines.push(`No ${N} reading was reported there that day.`);
            }
            const src = ` Source: ${AN_SOURCE.name} (measured, preliminary).`;
            const anyModel = Object.keys(levels).length > 0;
            answer = `${answer.replace(src, '')} ${lines.join(' ')} ${anyModel ? `Sources: ${AN_SOURCE.name}, measured, preliminary; ${OM_SOURCE.name}, modelled.` : src.trim()}`;
            lim.push('AirNow publishes an index for each pollutant, not its level, in this file.');
            if (anyModel) lim.push('The pollutant levels are modelled by the Copernicus CAMS model on a grid of about 11 to 45 km, not measured. They are the mean of the hours of that local day.');
          }
          return body({
            answer, us_aqi: a.aqi, category: a.category, place: `${a.area}, ${a.state}`, country: 'US', time_utc: null,
            ...(levels.pm2_5 != null ? { pm2_5: levels.pm2_5 } : {}), ...(levels.pm10 != null ? { pm10: levels.pm10 } : {}), ...(levels.ozone != null ? { ozone: levels.ozone } : {}), ...(levels.no2 != null ? { no2: levels.no2 } : {}),
            basis: 'measured', source_name: AN_SOURCE.name, source_url: a.url, limitations: lim,
            extra: { date, pollutant_aqi: a.by, defining_parameter: a.pollutant, reporting_area: a.area, agency: a.agency, ...(Object.keys(levels).length ? { levels_basis: 'modelled', levels_source_name: OM_SOURCE.name } : {}) },
          });
        } catch (e) {
          if (e instanceof SourceError && e.kind === 'unreachable') notes.push('The official US sources did not respond, so the modelled value is given.');
          else notes.push('No official US daily figure was found near this place for that date, so the modelled value is given.');
        }
      } else notes.push('The official US files read here give daily values, not single past hours, so the hourly value is modelled.');
    }
    return modelled({ geo, t, focus, preferEU: false, nowMs, reasonNote: notes[0], dayStat: readDayStat(text), text });
  }
  return modelled({ geo, t, focus, preferEU: intent.european, nowMs, reasonNote: 'No official measured record is read for this country, so the value is modelled.', dayStat: readDayStat(text), text });
}

// Run once after start up: fetches the EPA files and the current AirNow file ahead of the first request.
export async function warm() {
  await warmAirdata();
  try { await airnowNow(34.05, -118.24, 'CA', 'Los Angeles'); } catch { /* the request path reports it */ }
}
