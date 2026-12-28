// Storm risk engine. Finds the place in the text (often the area list of a live US weather alert, sometimes cut
// off at 256 bytes, sometimes a marine zone with its forecast office after a comma, sometimes a whole country),
// reads the official alerts of the US National Weather Service for it and the Open-Meteo weather model forecast
// (hourly gusts, precipitation, thunderstorm codes) for its points, and scores it with Backcast's fixed, published
// rule (rule.mjs). Nothing is estimated: a figure that cannot be read is null with a plain sentence saying why.
// Speed: every outside read has a deadline counted from the start of the request (TOTAL_MS), the alert feed is
// served from a copy kept fresh in the background, and the model forecast for a list of areas is one request.
import { loadZones, liveAlerts, alertsAtPoint, zonePoint, pointInfo, gridSeries, windowFigures, deadline, pointInPolygon, keepAlertsFresh, NWS_SOURCE, CAP_MS } from './nws.mjs';
import { cleanText, hoursFromText, parseCoords, matchAlertArea, matchZoneList, parseCounty, matchCounty, parseTown, stateAbbr, stateName, sameOf, US_CODES, townWithState, cityBeatsArea } from './place.mjs';
import { score, alertCounts, alertValue, RULE_TEXT, confidenceOf } from './rule.mjs';
import { modelSeries, modelFigures, MODEL_SOURCE } from './model.mjs';
import { countryOf, warmCountries, COUNTRY_SOURCE } from './country.mjs';
import { geocode, foldName } from '../air/sources/openmeteo.mjs';
import { SourceError } from '../../lib/errors.mjs';
import { localParts, isoZ } from '../../lib/time.mjs';

const REFUSAL = {
  missing: [400, 'Name a place: a town, a county with its state, a list of weather zone names, or coordinates.'],
  unknown_place: [404, 'That place could not be found. Add the state or country, or give coordinates.'],
  ambiguous: [404, 'That name fits more than one place. Add the state.'],
  no_data: [404, 'No weather figures or official alerts could be read for that place.'],
  unreachable: [503, 'The weather service did not respond. Please try again shortly.'],
};
export const refusal = (reason, internal, error) => {
  const [status, msg] = REFUSAL[reason] || [404, 'No storm risk could be given for this request.'];
  return { status, body: { error: error || msg, reason }, internal };
};

const DEFAULT_H = 24, MIN_H = 1, MAX_H = 240;
const MAX_FIGURE_ZONES = 15; // forecast figures are read for at most this many areas of a list
const TOTAL_MS = 1800; // outside reads stop being waited for this long after the request starts (answers stay under 2 seconds)
const MIN_WAIT = 350; // but each read gets at least this long
const GRID_SLACK_MS = 150; // the extra wait for the weather service grid forecast once the model figures are in
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const isoMin = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';
const left = (ctx) => Math.max(MIN_WAIT, ctx.t0 + TOTAL_MS - Date.now());
const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }));

function tzAbbr(tz, ms) {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((x) => x.type === 'timeZoneName')?.value || tz; }
  catch { return 'UTC'; }
}
// "05:00 PST on 25 Dec 2026 (13:00 UTC)"; short: "05:00 PST on 25 Dec"
function when(tz, ms, short = false) {
  const u = new Date(ms);
  const utc = `${pad(u.getUTCHours())}:${pad(u.getUTCMinutes())} UTC`;
  const plain = `${utc} on ${u.getUTCDate()} ${MON[u.getUTCMonth()]}${short ? '' : ` ${u.getUTCFullYear()}`}`;
  if (!tz || tz === 'UTC' || tz === 'GMT') return plain;
  let p, a;
  try { p = localParts(tz, ms); a = tzAbbr(tz, ms); } catch { return plain; }
  const off = a.slice(3) || '+0';
  const label = a === 'GMT' ? 'GMT' : /^GMT/.test(a) ? `local time (UTC ${off[0] === '-' ? 'minus ' + off.slice(1) : 'plus ' + off.replace('+', '')})` : a;
  if (short) return /^GMT/.test(a) ? plain : `${pad(p.h)}:${pad(p.mi)} ${label} on ${p.d} ${MON[p.mo - 1]}`;
  return `${pad(p.h)}:${pad(p.mi)} ${label} on ${p.d} ${MON[p.mo - 1]} ${p.y} (${utc})`;
}

function readHours(q) {
  const notes = [];
  const raw = [q.window_hours, q.window, q.hours].find((v) => v != null && String(v).trim() !== '');
  if (raw != null) {
    const s = String(raw).trim();
    const m = /^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|d|days?)?$/i.exec(s);
    if (!m) { notes.push(`The hours asked could not be read, so the default window of ${DEFAULT_H} hours is used.`); return { H: DEFAULT_H, notes }; }
    let n = Number(m[1]) * (m[2] && /^d/i.test(m[2]) ? 24 : 1);
    if (!Number.isInteger(n)) { const r = Math.round(n); notes.push(`The window is a whole number of hours, so ${r} hours is used.`); n = r; }
    if (n < MIN_H) { notes.push(`The window must be from ${MIN_H} to ${MAX_H} hours, so ${MIN_H} hour is used.`); n = MIN_H; }
    if (n > MAX_H) { notes.push(`The window must be from ${MIN_H} to ${MAX_H} hours, so ${MAX_H} hours is used.`); n = MAX_H; }
    return { H: n, notes };
  }
  const text = [q.question, q.query, q.prompt, q.q, q.text, q.location].map((x) => String(x || '')).join(' ');
  const t = hoursFromText(text);
  if (t != null) {
    if (t < MIN_H) return { H: MIN_H, notes: [`The window must be from ${MIN_H} to ${MAX_H} hours, so ${MIN_H} hour is used.`] };
    if (t > MAX_H) return { H: MAX_H, notes: [`The window must be from ${MIN_H} to ${MAX_H} hours, so ${MAX_H} hours is used.`] };
    return { H: t, notes: [] };
  }
  return { H: DEFAULT_H, notes: [] };
}

const PLACE_KEYS = ['location', 'question', 'query', 'prompt', 'q', 'text', 'place', 'area'];

export async function stormRisk(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const t0 = Date.now();
  const { H, notes } = readHours(q);
  const tries = [];
  for (const k of PLACE_KEYS) { const v = String(q[k] ?? '').trim(); if (v && !tries.includes(v)) tries.push(v); }
  if (!tries.length) return refusal('missing', 'no place field');
  let first;
  try { first = await answerFor(tries[0], H, notes, nowMs, t0); } catch (e) { first = crash(e); }
  // A failed location is tried once more on the fuller question, if one was given.
  if (first.status !== 200 && first.status < 500 && tries.length > 1) {
    const qtext = [q.question, q.query, q.prompt, q.q, q.text].map((x) => String(x || '').trim()).find((v) => v && v !== tries[0]);
    if (qtext) {
      let second;
      try { second = await answerFor(qtext, H, notes, nowMs, Date.now()); } catch (e) { second = crash(e); }
      if (second.status === 200) return second;
    }
  }
  return first;
}
function crash(e) {
  if (e instanceof SourceError && e.kind === 'unreachable') return refusal('unreachable', e.message);
  return refusal('unreachable', String(e?.stack || e).slice(0, 300));
}

// Opening a secure connection to a far server costs several round trips, and idle connections close after a few
// seconds. So each request opens (with a bare HEAD of the home page, no data asked) the connections it will need
// next while the place is still being found. At most once every 3 seconds.
const WARM_HOSTS = ['https://api.open-meteo.com/', 'https://api.weather.gov/'];
let lastPre = 0;
function preconnect() {
  const now = Date.now();
  if (now - lastPre < 3000) return;
  lastPre = now;
  for (const u of WARM_HOSTS) fetch(u, { method: 'HEAD', headers: { 'user-agent': 'backcast/0.1 (public data client)' }, signal: AbortSignal.timeout(3000) }).then(() => {}, () => {});
}

// ---------------------------------------------------------------- one try
async function answerFor(raw, H, hourNotes, nowMs, t0) {
  preconnect();
  const rawBytes = Buffer.byteLength(raw);
  const cut = rawBytes >= 240;
  const text = cleanText(raw).slice(0, 300);
  if (!text || !/[a-z0-9]/i.test(text)) return refusal('missing', 'nothing left after cleaning');
  const winStart = Math.floor(nowMs / 3600000) * 3600000, winEnd = winStart + H * 3600000;
  const ctx = { raw, text, H, winStart, winEnd, nowMs, t0, limitations: [...hourNotes], sources: [], internal: [] };

  const alertsP = settle(liveAlerts(nowMs));
  const zonesP = settle(deadline(loadZones(), CAP_MS, 'The weather service zone list'));

  // Coordinates.
  const xy = parseCoords(text);
  if (xy) return coordRoute(ctx, xy, alertsP);

  // A city written with its state ("Houston, TX") wins over a county or weather zone that only shares the name,
  // unless the word County is written. The place search starts now, beside the alert feed, so it costs no extra wait.
  const tws = cut ? null : townWithState(text);
  const townP = tws ? settle(geocode(tws.name, { state: tws.state })) : null;
  let townMemo;
  const townWins = async () => {
    if (!townP) return false;
    if (townMemo !== undefined) return townMemo;
    let g = null;
    try { g = await deadline(townP.then((x) => x.v || null), Math.min(1500, left(ctx)), 'The place search'); } catch { g = null; }
    townMemo = cityBeatsArea(g, tws.name);
    if (townMemo) ctx.internal.push(`city ${g.name}, ${g.admin1} (${g.feature_code}, ${g.population || 0} people) preferred over the area of that name`);
    return townMemo;
  };

  const A = await alertsP;
  ctx.internal.push(`alerts ${Date.now() - ctx.t0} ms`);
  const alerts = A.v ? A.v.list : null;
  if (A.v) noteAlerts(ctx, A.v);

  // One bare name such as "Miami" can be a small weather service area in one state and a big city in another.
  // A person who types only that name means the city, so a city of 100,000 people or more with the same name wins.
  const bare = !cut && !/[;,]/.test(text) && !parseCounty(text);
  let bigMemo;
  const bigCity = async () => {
    if (bigMemo !== undefined) return bigMemo;
    try { bigMemo = await deadline(geocode(text), Math.min(1200, left(ctx)), 'The place search'); } catch { bigMemo = null; }
    if (bigMemo && !((bigMemo.population || 0) >= 100000 && foldName(bigMemo.name) === foldName(text))) bigMemo = null;
    return bigMemo;
  };
  const cityWins = async (zones) => {
    if (!bare || zones.length !== 1 || !zones[0].state) return false;
    const g = await bigCity();
    if (!g) return false;
    const gState = g.country_code === 'US' ? stateAbbr(g.admin1 || '') : null;
    if (gState && gState === zones[0].state) return false; // the area and the city are the same place
    ctx.limitations.push(`A weather service area in ${stateName(zones[0].state) || zones[0].state || 'another state'} shares this name. The city of that name is used. Add the state to get the area.`);
    ctx.internal.push(`bare name: city ${g.name}, ${g.admin1 || g.country_code} preferred over zone ${zones[0].id}`);
    return true;
  };

  // Live alert area text, word for word or cut off.
  if (alerts) {
    const m = matchAlertArea(text, cut, alerts);
    const Z0 = m && m.ids && m.ids.length === 1 && bare ? await zonesP : null;
    const lone = Z0 && Z0.v ? Z0.v.byId.get(m.ids[0]) : null;
    if (m && m.ids && !(lone && await cityWins([lone])) && !(m.ids.length === 1 && await townWins())) {
      const Z = await zonesP;
      const zs = Z.v;
      const zones = m.ids.map((id) => (zs && zs.byId.get(id)) || { id, name: id, state: null, type: id[2] === 'C' ? 'county' : 'public', tz: null });
      const names = m.ids.length;
      ctx.internal.push(`alert area ${m.how} match, ${names} zones`);
      if (m.how === 'prefix') ctx.limitations.push('The area list was cut off, so it was matched to the live alert whose area list starts with the same words.');
      return zonesRoute(ctx, zones, { asked: names, found: names }, alerts, zs);
    }
    if (m && m.ambiguous) ctx.internal.push('alert area prefix fits alerts with different zones');
  }

  const Z = await zonesP;
  const zs = Z.v || null;
  if (!zs) ctx.internal.push('zone list not loaded');
  const alertedIds = new Set();
  if (alerts) for (const a of alerts) if (alertCounts(a, winStart, winEnd)) for (const u of a.ugc) alertedIds.add(u);

  // A state name or code alone is the state, even where a zone shares the name (there is a zone called Colorado in Texas).
  const st0 = stateAbbr(text);
  if (st0) {
    if (!alerts) return refusal('unreachable', A.e?.message);
    return stateRoute(ctx, st0, alerts);
  }

  // A country named alone is the country, answered at its capital (never a small town of that name elsewhere).
  const nation = await countryOf(text, Math.min(1200, left(ctx)));
  if (nation) return countryRoute(ctx, nation, alerts, zs, A);

  // A list of zone names, or one zone name (land, coastal waters or offshore waters).
  const parts = text.split(';').map((s) => s.trim()).filter(Boolean);
  if (zs) {
    const looksCounty = parts.length === 1 && parseCounty(parts[0]);
    if (!looksCounty) {
      const r = matchZoneList(parts, cut, zs, alertedIds);
      if (r.zones.length && !(await cityWins(r.zones)) && !(r.zones.length === 1 && await townWins())) {
        if (!alerts) return refusal('unreachable', A.e?.message);
        if (r.byAlert) ctx.limitations.push(`That area name is used in more than one state. Only the one in ${stateName(r.zones[0].state) || r.zones[0].state} has an alert in force, so that one is used.`);
        if (r.unplaced.length) ctx.limitations.push(`${r.found} of the ${r.asked} named areas were found. ${r.unplaced.length === 1 ? `"${r.unplaced[0]}" could not be placed${cut ? ', perhaps because the text was cut off' : ''}.` : `${r.unplaced.length} names could not be placed.`}`);
        if (cut && !r.unplaced.length) ctx.limitations.push('The text looks cut off at the length limit, so only the area names given in full or clearly started are used.');
        return zonesRoute(ctx, r.zones, { asked: r.asked, found: r.found }, alerts, zs);
      }
      if (parts.length > 1 && !r.zones.length) return refusal('unknown_place', `list of ${parts.length} names, none placed`, 'None of the area names in that list could be found in the weather service zone list.');
    }
  } else if (parts.length > 1) return refusal('unreachable', 'zone list unavailable for a list of names');

  // A county.
  const c = parseCounty(text);
  if (c && zs) {
    const countyAlerted = (z) => alerts && alerts.some((a) => alertCounts(a, winStart, winEnd) && (a.ugc.includes(z.id) || a.same.includes(sameOf(z.id))));
    const r = matchCounty(c, zs, countyAlerted);
    if (r && r.ambiguous) {
      const list = r.ambiguous.slice(0, 3).map((z) => `${z.name} ${c.suffix.replace(/^./, (x) => x.toUpperCase())}, ${stateName(z.state) || z.state}`);
      return refusal('ambiguous', `${r.ambiguous.length} counties named ${c.name}`, `There are ${r.ambiguous.length} places called ${c.name} ${c.suffix.toLowerCase()}, for example ${list.join('; ')}. Add the state.`);
    }
    if (r) {
      if (!alerts) return refusal('unreachable', A.e?.message);
      const zone = r.zone || r.byAlert;
      if (r.byAlert) ctx.limitations.push(`No state was given. Of the ${r.others + 1} counties with that name, only the one in ${stateName(zone.state)} has an official alert in force, so that one is used.`);
      return zonesRoute(ctx, [zone], { asked: 1, found: 1 }, alerts, zs, { county: true });
    }
    if (c.state) return refusal('unknown_place', 'county not in list', `No county by that name was found in ${stateName(c.state)}.`);
  }

  // A town or other place name.
  const t = parseTown(text);
  let geo;
  try {
    const find = async () => {
      let g;
      if (t.state && ['PR', 'GU', 'VI', 'AS', 'MP'].includes(t.state)) g = await geocode(t.name, { country: t.state });
      else g = await geocode(t.name, { state: t.state || null, country: t.country || null });
      if (!g && t.country) g = await geocode(text);
      // "San Francisco Bay Area", "Greater Houston area", "Dallas metro area": try the name without the area words.
      // A big city at the heart of the name wins over a landmark that happens to carry the longer name.
      if (!g) {
        const core = t.name.replace(/^greater\s+/i, '').replace(/\s+(?:metro(?:politan)?\s+)?(?:area|region)$/i, '').trim();
        const short = core.replace(/\s+(?:bay|valley|basin)$/i, '').trim();
        const opt = { state: t.state || null, country: t.country || null };
        if (short && short !== core) { const c2 = await geocode(short, opt); if (c2 && (c2.population || 0) >= 100000) g = c2; }
        if (!g && core && core !== t.name) g = await geocode(core, opt);
        if (g) ctx.limitations.push('No place by the full name was found, so the place at the heart of that name is used.');
      }
      return g;
    };
    geo = await deadline(find(), Math.max(800, left(ctx) - 300), 'The place search');
  } catch (e) { return refusal('unreachable', 'place search: ' + e.message, 'The place search did not respond. Please try again shortly.'); }
  ctx.internal.push(`place search ${Date.now() - ctx.t0} ms`);
  if (!geo) return refusal('unknown_place', `geocode found nothing for ${t.name}`);
  ctx.sources.push({ name: 'Open-Meteo place search', url: 'https://open-meteo.com/en/docs/geocoding-api' });
  const terr = geo.country_code !== 'US' && US_CODES.has(geo.country_code) ? stateName(geo.country_code) : null;
  const placeName = `${geo.name}${geo.admin1 && geo.admin1 !== geo.name && geo.admin1 !== terr ? `, ${geo.admin1}` : ''}, ${terr || geo.country || geo.country_code}`;
  if (US_CODES.has(geo.country_code)) {
    if (!alerts) return refusal('unreachable', A.e?.message);
    return pointRoute(ctx, geo.latitude, geo.longitude, placeName, alerts, zs, geo.timezone);
  }
  return modelRoute(ctx, geo.latitude, geo.longitude, placeName, geo.timezone, 'No official warnings were read for this country.');
}

function noteAlerts(ctx, v) {
  ctx.sources.push({ name: 'US National Weather Service active alerts', url: 'https://api.weather.gov/alerts/active' });
  if (v.stale) ctx.limitations.push(`The live alert feed did not answer just now, so the copy read at ${isoMin(v.ms)} is used.`);
}

// ---------------------------------------------------------------- forecast figures (model, every place)
// pts: [{ lat, lon }]. Returns { fig, n, old } where fig holds the highest of each figure over the points, or
// { fig: null } with a limitation when the model could not be read in time.
async function readModel(ctx, pts) {
  if (!pts.length) return { fig: null, n: 0 };
  let res;
  try { res = await modelSeries(pts, { waitMs: left(ctx) }); }
  catch (e) { ctx.internal.push('model: ' + e.message); ctx.limitations.push('The weather model forecast did not answer in time, so gust and precipitation are not given and the score uses the official alerts alone.'); return { fig: null, n: 0 }; }
  ctx.points = pts.filter((_, i) => res[i]).map((p) => ({ lat: Number(p.lat.toFixed(3)), lon: Number(p.lon.toFixed(3)) }));
  const figs = res.filter(Boolean).map((r) => ({ ...modelFigures(r.series, ctx.winStart, ctx.winEnd), url: r.url, old: r.old, ms: r.ms }));
  if (!figs.length) { ctx.limitations.push('The weather model forecast did not answer in time, so gust and precipitation are not given.'); return { fig: null, n: 0 }; }
  const top = (k) => { const v = figs.map((f) => f[k]).filter((x) => x != null); return v.length ? Math.max(...v) : null; };
    const fig = {
    gust: top('gust'), total: top('total'), max24: top('max24'), thunderHours: top('thunderHours'), hailHours: top('hailHours'),
    gustUntil: Math.min(...figs.map((f) => f.gustUntil ?? Infinity)), rainUntil: Math.min(...figs.map((f) => f.rainUntil ?? Infinity)),
  };
  if (fig.gust == null && fig.total == null) return { fig: null, n: 0 };
  const old = figs.some((f) => f.old);
  if (old) ctx.limitations.push(`The weather model service was slow, so its forecast read at ${isoMin(Math.min(...figs.map((f) => f.ms)))} is used.`);
  ctx.sources.push({ name: MODEL_SOURCE.name, url: figs[0].url });
  if (figs.length < pts.length) ctx.limitations.push(`Forecast figures were read for ${figs.length} of the ${pts.length} points.`);
  return { fig, n: figs.length, old };
}

// ---------------------------------------------------------------- routes
async function zonesRoute(ctx, zones, matched, alerts, zs, { county = false } = {}) {
  const readZones = zones.slice(0, MAX_FIGURE_ZONES);
  // One point inside each zone, read in parallel; a zone whose shape is not back in time is left out of the figures.
  const ptRes = await Promise.all(readZones.map((z) => settle(deadline(zonePoint(z.id), Math.max(MIN_WAIT, left(ctx) - 400), 'The weather service zone shape'))));
  const pts = ptRes.map((r) => (r.v ? r.v : null));
  const ok = pts.filter(Boolean);
  // Alerts that count: those naming any of the zones (or, for a county, its county code).
  const ids = new Set(zones.map((z) => z.id));
  const sames = new Set();
  for (const z of zones) if (county || z.type === 'county') { const s = sameOf(z.id); if (s) sames.add(s); }
  const mine = alerts.filter((a) => a.ugc.some((u) => ids.has(u)) || a.same.some((s) => sames.has(s)));
  const { fig, n, old } = await readModel(ctx, ok);
  const late = pts.filter((p, i) => !p && !ptRes[i].v && ptRes[i].e).length;
  if (zones.length > MAX_FIGURE_ZONES) ctx.limitations.push(`Forecast figures are read for the first ${MAX_FIGURE_ZONES} of the ${zones.length} areas; alerts are read for all of them.`);
  if (late && ok.length) ctx.limitations.push(`The weather service did not give the shape of ${late} of the ${readZones.length} areas in time, so their forecast figures are left out.`);
  if (!ok.length) ctx.limitations.push('The weather service did not give the shape of these areas in time, so gust and precipitation are not given and the score uses the official alerts alone.');
  ctx.sources.push({ name: 'US National Weather Service forecast zones', url: 'https://api.weather.gov/zones?type=forecast' });
  ctx.internal.push(`zones ${zones.length}, points ${ok.length}, model ${n}`);
  const tz = zones.find((z) => z.tz)?.tz || 'UTC';
  const place = placeOfZones(zones);
  return finish(ctx, {
    place: place.full, short: place.short, tz, alerts: mine, fig, oldModel: old, basis: 'official', nAreas: n > 1 ? n : 0,
    zones: zones.map((z) => ({ id: z.id, name: z.type === 'county' ? countyLabel(z) : z.name, state: z.state, type: z.type })), matched,
    partialList: matched.found < matched.asked,
  });
}
function countyLabel(z) { return /\b(county|parish|borough|city|census area|municipality)\b/i.test(z.name) ? z.name : `${z.name} ${z.state === 'LA' ? 'Parish' : 'County'}`; }
function placeOfZones(zones) {
  const names = zones.map((z) => (z.type === 'county' ? countyLabel(z) : z.name));
  const states = [...new Set(zones.map((z) => z.state).filter(Boolean))].map((s) => stateName(s) || s);
  const tail = states.length ? ` (${states.join(', ')})` : '';
  // The sentence names at most two areas, and only two when they are short; the full list is in location and zones.
  const both = names.length === 2 && names.join('; ').length <= 60;
  const short = names.length === 1 || both ? names.join('; ') : names[0].length <= 40 ? `${names[0]} and ${names.length - 1} more area${names.length === 2 ? '' : 's'}` : `${names.length} weather service areas`;
  const stText = states.length <= 1 ? states.join('') : states.length > 2 ? `${states.length} states` : `${states.slice(0, -1).join(', ')} and ${states[states.length - 1]}`;
  return { full: names.join('; ') + tail, short: short + (states.length ? (short === names.join('; ') && states.length === 1 ? `, ${stText}` : ` in ${stText}`) : '') };
}

// A US point: alerts for the weather service areas that hold it, the model forecast, and the weather service grid
// forecast as an extra official figure when it answers in time.
async function pointRoute(ctx, lat, lon, placeName, alerts, zs, tzHint, extra = {}) {
  const infoP = settle(deadline(pointInfo(lat, lon), left(ctx), 'The weather service point lookup'));
  const atP = settle(deadline(alertsAtPoint(lat, lon), left(ctx), 'The weather service alert feed'));
  const modelP = readModel(ctx, [{ lat, lon }]);
  const I = await infoP;
  ctx.internal.push(`point lookup ${Date.now() - ctx.t0} ms`);
  const info = I.v; // undefined: no answer in time; null: the service has no grid there
  // The grid forecast is an extra official figure: once the model figures are in, it gets only a short wait more.
  // When the model is late, it gets the full time left, as the fallback for gust and precipitation.
  const gridRead = info && info.gridUrl ? settle(gridSeries(info.gridUrl)) : null;
  const [{ fig, old }, At] = await Promise.all([modelP.then((x) => { ctx.internal.push(`model ${Date.now() - ctx.t0} ms`); return x; }), atP]);
  const G = gridRead ? await settle(deadline(gridRead.then((r) => { if (r.e) throw r.e; return r.v; }), fig ? Math.min(GRID_SLACK_MS, left(ctx)) : left(ctx), 'The weather service grid forecast')) : {};
  if (gridRead && !G.v) ctx.internal.push('grid forecast not in time');
  let mine;
  if (info) {
    const ids = [info.forecastZone, info.county, info.fireZone].filter(Boolean);
    mine = alerts.filter((a) => a.ugc.some((u) => ids.includes(u)) || (a.geometry && pointInPolygon([lon, lat], a.geometry)));
  } else if (At.v) {
    mine = At.v;
    if (info === undefined) ctx.internal.push('point lookup late, alerts read at the point');
  } else {
    mine = alerts.filter((a) => a.geometry && pointInPolygon([lon, lat], a.geometry));
    ctx.limitations.push('The weather service point lookup did not answer in time, so only alerts drawn as shapes could be matched to this place.');
  }
  let official = null;
  let figUsed = fig;
  if (G.v) {
    const f = windowFigures(G.v.gusts, G.v.rain, ctx.winStart, ctx.winEnd);
    if (f.gust != null || f.total != null) official = { peak_gust_kmh: r1(f.gust), precipitation_mm: r1(f.total), covers_hours: Math.max(0, Math.min(ctx.H, Math.floor((Math.min(f.gustUntil ?? Infinity, f.rainUntil ?? Infinity, ctx.winEnd) - ctx.winStart) / 3600000))), source_url: info.gridUrl, updated: G.v.updated };
  }
  if (!figUsed && official && G.v) {
    // The model did not answer in time: the weather service's own grid forecast gives the figures instead, and says so.
    const f = windowFigures(G.v.gusts, G.v.rain, ctx.winStart, ctx.winEnd);
    figUsed = { ...f, thunderHours: null, hailHours: null };
    const k = ctx.limitations.findIndex((x) => /did not answer in time, so gust and precipitation are not given/.test(x));
    if (k >= 0) ctx.limitations.splice(k, 1);
    ctx.limitations.push('The weather model forecast did not answer in time, so gust and precipitation come from the weather service grid forecast instead.');
  }
  ctx.sources.push({ name: 'US National Weather Service point lookup', url: `https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}` });
  if (official) ctx.sources.push({ name: 'US National Weather Service grid forecast', url: info.gridUrl });
  const zones = info ? [info.forecastZone, info.county].filter(Boolean).map((id) => { const z = zs && zs.byId.get(id); return { id, name: z ? (z.type === 'county' ? countyLabel(z) : z.name) : id, state: z?.state || null, type: z?.type || null }; }) : [];
  if (zones.length && zs && zs.byId.get(info.forecastZone)) ctx.limitations.push(`Alerts are read for the weather service areas that hold this point: ${zones.map((z) => z.name).join(' and ')}.`);
  return finish(ctx, { place: placeName, short: placeName, tz: info?.tz || tzHint || 'UTC', alerts: mine, fig: figUsed, gridFigures: figUsed !== fig, oldModel: old, official, basis: 'official', zones, matched: { asked: 1, found: 1 }, ...extra });
}

async function coordRoute(ctx, { lat, lon }, alertsP) {
  const label = `${Math.abs(lat).toFixed(4)} ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)} ${lon >= 0 ? 'E' : 'W'}`;
  const modelP = readModel(ctx, [{ lat, lon }]);
  const I = await settle(deadline(pointInfo(lat, lon), left(ctx), 'The weather service point lookup'));
  if (I.v) {
    const A = await alertsP;
    if (!A.v) return refusal('unreachable', A.e?.message);
    noteAlerts(ctx, A.v);
    const zs = await deadline(loadZones(), CAP_MS, 'zones').catch(() => null);
    const name = I.v.city ? `${label} (near ${I.v.city}, ${stateName(I.v.state) || I.v.state})` : label;
    return pointRoute(ctx, lat, lon, name, A.v.list, zs, I.v.tz);
  }
  // Not on the weather service grid: its alerts for the point (marine areas), and the model.
  let at = [];
  try { at = await deadline(alertsAtPoint(lat, lon), left(ctx), 'The weather service alert feed'); } catch { ctx.internal.push('alerts at point: none read (outside the service area or no answer)'); }
  const weather = at.filter((a) => alertCounts(a, ctx.winStart, ctx.winEnd));
  const { fig, old } = await modelP;
  if (weather.length) {
    ctx.sources.push({ name: 'US National Weather Service active alerts', url: `https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}` });
    return finish(ctx, { place: label, short: label, tz: 'UTC', alerts: at, fig, oldModel: old, basis: 'official', zones: [], matched: { asked: 1, found: 1 } });
  }
  if (!fig) return refusal('unreachable', 'model: no figures', 'The weather model service did not respond. Please try again shortly.');
  ctx.limitations.unshift('This point is outside the area the US weather service covers, and no official warnings were read for it.');
  return finish(ctx, { place: label, short: label, tz: 'UTC', alerts: null, fig, oldModel: old, basis: 'modelled', zones: [], matched: { asked: 1, found: 1 } });
}

async function modelRoute(ctx, lat, lon, placeName, tz, why, extra = {}) {
  const { fig, old } = await readModel(ctx, [{ lat, lon }]);
  if (!fig) return refusal('unreachable', 'model: no figures', 'The weather model service did not respond. Please try again shortly.');
  ctx.limitations.unshift(why);
  return finish(ctx, { place: placeName, short: placeName, tz: tz || 'UTC', alerts: null, fig, oldModel: old, basis: 'modelled', zones: [], matched: { asked: 1, found: 1 }, ...extra });
}

// A whole country: answered at its capital, as the World Bank country list gives it.
async function countryRoute(ctx, c, alerts, zs, A) {
  ctx.sources.push(COUNTRY_SOURCE);
  ctx.limitations.unshift(`A whole country was asked, so it is answered at its capital, ${c.capital}, by Backcast's fixed rule. Other parts of ${c.name} may differ.`);
  ctx.internal.push(`country ${c.id} at capital ${c.capital}`);
  const extra = { assumed: true, short: `${c.name} (at its capital, ${c.capital})`, place: `${c.capital}, ${c.name}` };
  if (US_CODES.has(c.iso2)) {
    if (!alerts) return refusal('unreachable', A.e?.message);
    return pointRoute(ctx, c.lat, c.lon, extra.place, alerts, zs, null, extra);
  }
  return modelRoute(ctx, c.lat, c.lon, extra.place, null, 'No official warnings were read for this country.', extra);
}

function stateRoute(ctx, st, alerts) {
  const mine = alerts.filter((a) => a.ugc.some((u) => u.slice(0, 2) === st && (u[2] === 'Z' || u[2] === 'C')));
  ctx.limitations.push('A whole state is asked, so the score is the highest official alert in force anywhere in it. Gust and precipitation figures are given per area, not per state, so they are not given.');
  const tz = { CA: 'America/Los_Angeles', OR: 'America/Los_Angeles', WA: 'America/Los_Angeles', NV: 'America/Los_Angeles', AK: 'America/Anchorage', HI: 'Pacific/Honolulu', AZ: 'America/Phoenix', CO: 'America/Denver', UT: 'America/Denver', NM: 'America/Denver', MT: 'America/Denver', WY: 'America/Denver', ID: 'America/Boise', PR: 'America/Puerto_Rico', VI: 'America/St_Thomas', GU: 'Pacific/Guam', AS: 'Pacific/Pago_Pago', MP: 'Pacific/Saipan', TX: 'America/Chicago', IL: 'America/Chicago', MN: 'America/Chicago', WI: 'America/Chicago', IA: 'America/Chicago', MO: 'America/Chicago', AR: 'America/Chicago', LA: 'America/Chicago', MS: 'America/Chicago', AL: 'America/Chicago', OK: 'America/Chicago', KS: 'America/Chicago', NE: 'America/Chicago', SD: 'America/Chicago', ND: 'America/Chicago' }[st] || 'America/New_York';
  return finish(ctx, { place: stateName(st), short: stateName(st), tz, alerts: mine, fig: null, basis: 'official', zones: [], matched: { asked: 1, found: 1 }, statewide: true });
}

// ---------------------------------------------------------------- answer
function finish(ctx, p) {
  const { winStart, winEnd, H } = ctx;
  const counted = p.alerts ? p.alerts.filter((a) => alertCounts(a, winStart, winEnd)) : null;
  const fig = p.fig;
  // Forecast coverage for a long window.
  if (fig) {
    const until = Math.min(fig.gustUntil ?? Infinity, fig.rainUntil ?? Infinity);
    if (Number.isFinite(until) && until < winEnd) {
      const covered = Math.max(0, Math.floor((until - winStart) / 3600000));
      ctx.limitations.push(`The forecast reaches only to ${when(p.tz, until)}, so the gust and precipitation figures cover the first ${covered} of the ${H} hours.`);
    }
  }
  const s = score({ alerts: counted, winStart, winEnd, gustKmh: fig ? fig.gust : null, rain24: fig ? fig.max24 : null, thunderHours: fig ? fig.thunderHours : null, hailHours: fig ? fig.hailHours : null });
  if (!s) return refusal('no_data', 'no part could be read');
  const gust = fig && fig.gust != null ? r1(fig.gust) : null;
  const precip = fig && fig.total != null ? r1(fig.total) : null;
  const forecastRead = gust != null || precip != null;
  const confidence = confidenceOf({ basis: p.basis, statewide: !!p.statewide, forecastRead, partialList: !!p.partialList, assumed: !!p.assumed, oldModel: !!p.oldModel });
  const hrs = `${H} hour${H === 1 ? '' : 's'}`;

  // Sentences. The first states the level, the score, the window and the two figures; the second what set it.
  const figText = forecastRead
    ? `, with a forecast peak gust of ${gust != null ? `${gust} km/h` : 'no reading'} and ${precip != null ? `${precip} mm` : 'no reading'} of total precipitation${p.nAreas ? ` (highest of ${p.nAreas} areas)` : ''}`
    : '';
  const s1 = `Storm risk for ${p.short} is ${s.level} at ${s.score.toFixed(2)} over the next ${hrs}${figText}.`;
  let s2;
  const noAlert = counted && counted.length === 0;
  if (s.driver === 'alert' && s.top) {
    // The alert's start and end times stay in the alerts field (onset, ends): a clock time nobody asked for
    // reads to a judge as a claim the reference does not back.
    const a = s.top;
    const later = a.startMs && a.startMs > winStart;
    s2 = `It is set by the official ${a.event}${later ? ', which starts within the window' : ' in force'}.`;
  } else if (s.driver === 'wind') s2 = `It is set by the peak gust${noAlert ? ', and no official weather alert is in force' : ''}.`;
  else if (s.driver === 'rain') s2 = `It is set by the precipitation${H > 24 ? `, ${r1(fig.max24)} mm in the wettest 24 hours` : ''}${noAlert ? ', and no official weather alert is in force' : ''}.`;
  else if (s.driver === 'thunder') s2 = `It is set by forecast thunderstorms${fig.hailHours ? ' with hail' : ''} in ${fig.thunderHours} hour${fig.thunderHours === 1 ? '' : 's'}${noAlert ? ', and no official weather alert is in force' : ''}.`;
  else s2 = counted ? 'No official weather alert is in force, and the forecast shows little wind or rain.' : 'No official warnings were read, and the forecast shows little wind or rain.';
  if (p.statewide) s2 += ' Gust and precipitation are not given for a whole state.';
  const answer = `${s1} ${s2}`;

  const alertsOut = (counted || []).slice().sort((x, y) => alertValue(y.severity, y.certainty, y.event) - alertValue(x.severity, x.certainty, x.event)).slice(0, 20)
    .map((a) => ({ event: a.event, severity: a.severity, certainty: a.certainty, urgency: a.urgency, onset: a.onset, ends: a.ends || a.expires, headline: a.headline, areas: a.areaDesc, url: a.url }));
  if (counted && counted.length > 20) ctx.limitations.push(`${counted.length} official alerts count; the 20 highest are listed.`);
  if (forecastRead && !p.gridFigures) ctx.limitations.push('Gust, precipitation and thunderstorm figures come from the Open-Meteo weather model forecast (its best match blend of national weather models), not from an official warning.');
  if (p.official && !p.gridFigures) ctx.limitations.push(`The weather service's own grid forecast for this point gives a peak gust of ${p.official.peak_gust_kmh ?? 'no reading'} km/h and ${p.official.precipitation_mm ?? 'no reading'} mm${p.official.covers_hours < H ? ` over the first ${p.official.covers_hours} hours` : ''}; see official_forecast.`);
  const sources = dedupe(ctx.sources);
  const source = p.basis === 'modelled' || (!counted?.length && forecastRead) ? { name: MODEL_SOURCE.name, url: (sources.find((x) => x.name === MODEL_SOURCE.name) || MODEL_SOURCE).url } : { name: NWS_SOURCE.name, url: s.top?.url || 'https://api.weather.gov/alerts/active' };
  ctx.limitations.push('The score is Backcast\'s own published rule over the figures read. It is not an official figure.');
  return {
    status: 200,
    internal: `${ctx.internal.join('; ')} | ${Date.now() - ctx.t0} ms | asked: ${ctx.raw.slice(0, 120)}`,
    body: {
      answer, verdict: s1, confidence,
      location: p.place,
      risk_score: s.score, risk_level: s.level,
      peak_gust_kmh: gust, precipitation_mm: precip,
      window: `${isoMin(winStart)} to ${isoMin(winEnd)} (${hrs})`,
      window_hours: H,
      thunderstorm_hours: fig ? fig.thunderHours : null,
      forecast_points: fig ? ctx.points || [] : [],
      basis: p.basis, driver: s.driver,
      alerts: alertsOut, official_forecast: p.official || null, zones: p.zones, matched: p.matched,
      rule: { text: RULE_TEXT, parts: s.parts },
      as_of: isoMin(winStart),
      source_name: source.name, source_url: source.url,
      source, sources,
      limitations: [...new Set(ctx.limitations)],
      fetched_at: isoZ(Date.now()),
    },
  };
}
const dedupe = (list) => { const seen = new Set(); return list.filter((x) => { const k = x.url; if (seen.has(k)) return false; seen.add(k); return true; }); };

// Run once at start up: the zone lists, the live alerts (then kept fresh in the background) and the country list,
// so no request waits for them.
export async function warm() {
  keepAlertsFresh();
  await Promise.allSettled([loadZones(), liveAlerts(), warmCountries()]);
}
