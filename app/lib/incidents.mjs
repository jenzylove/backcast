// Reads the providers' own public status feeds and turns them into one list of incidents. No account, no key.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UA } from './http.mjs';
import { asx, onProvider, ROLES } from './asx.mjs';
import { provider } from './classify.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const AU = /\b(australia|australian|sydney|melbourne|perth|brisbane|adelaide|canberra|oceania|ap-southeast-2|ap-southeast-4|australiaeast|australiasoutheast|australiacentral|syd|mel|per|bne|adl|cbr)\b/i;
const ELSEWHERE = /\b(frankfurt|germany|london|united kingdom|paris|france|amsterdam|netherlands|tokyo|osaka|japan|singapore|mumbai|delhi|india|europe|asia|africa|north america|south america|latin america|united states|us-east|us-west|eu-west|eu-central|ap-south|ap-northeast|ap-southeast-1|ap-southeast-3|ca-central|sa-east|middle east|uae|bahrain|virginia|oregon|ohio|california|dallas|chicago|toronto|canada|brazil|sao paulo|hong kong|seoul|korea|ireland|dublin|stockholm|milan|zurich|johannesburg|dubai|new zealand|auckland)\b/i;
const AU_STRICT = /\b(australia|australian|sydney|melbourne|perth|brisbane|adelaide|canberra|ap-southeast-2|ap-southeast-4|australiaeast|australiasoutheast|australiacentral)\b|\b\(?(syd|mel|per|bne|adl)\)/i;

// true when the title or a component names Australia, false when it names only other places, null when it names no place
export function touchesAustralia(text) {
  if (AU_STRICT.test(text)) return true;
  if (ELSEWHERE.test(text)) return false;
  return null;
}
// Which of the three things a business leans on does an incident touch: the front door of its website, its name lookups, its email.
// A title about a side system (support desk, dashboard, billing, set up work) touches nothing. Otherwise the title or a component label decides.
// A role counts only if the provider plays that role for a company in the dataset. Anything unclear touches nothing.
const ROLE_WORDS = {
  front: /\bcdn\b|\bcach(e|ing)\b|\bnetwork\b|\bedge\b|\bhttps?\b|\bwaf\b|\bfirewall\b|load balanc|\bprox(y|ies|ied)\b|content delivery|\bssl\b|\btls\b|\bddos\b|\brouting\b|\btraffic\b|\bhosting\b|hosted (sites?|pages?)|\bstorefronts?\b|\bcheckout\b|\bwebsites?\b|published sites?|\b5xx\b|\blatency\b|response times/i,
  dns: /\bdns\b|name ?servers?|\bauthoritative\b|\bresolvers?\b|\bregistrar\b|domain (resolution|lookups?)/i,
  mail: /\be?mail\b|\bsmtp\b|\bgmail\b|message delivery|mail flow/i,
};
const SIDE_SYSTEM = /\bsupport\b|\bbilling\b|\bdashboard\b|\bconsole\b|\bportal\b|\banalytics\b|\breport(s|ing)?\b|\btelemetry\b|\blogs?\b|\blogging\b|\bdocumentation\b|\badvisory\b|\bbuilds?\b|\bdeploy(s|ments?|ing)?\b|\bsign ?in\b|\blog ?in\b|\badmin\b|\beditor\b|\bdesigner\b|\bphone\b|\btickets?\b|\bnotifications?\b|control (panel|plane)|\bapi\b|\bconfiguration\b|\bactivations?\b|\bprovisioning\b|\bregistrations?\b|\bvulnerabilit(y|ies)\b|\bcve\b|\bmodels?\b|\binterconnect\b|\bcps\b|\br2\b|\bstorage\b|\bbuckets?\b|\bpurge\b.*\bapi\b/i;
export function touchesRoles(providerId, title, components) {
  const cs = asx().companies;
  const plays = (role) => cs.some((c) => c.on[role].includes(providerId));
  const t = String(title || '');
  const comp = (components || []).join(' | ');
  const side = SIDE_SYSTEM.test(t);
  if (side) return [];
  return ROLES.filter((role) => plays(role) && (ROLE_WORDS[role].test(t) || ROLE_WORDS[role].test(comp)));
}
// The companies that stand on this provider in any of the roles an incident touches. null when it touches none.
export function touchedBy(providerId, roles) {
  if (!roles || !roles.length) return null;
  const cs = asx().companies.filter((c) => roles.some((r) => c.on[r].includes(providerId)));
  return { companies: cs.length, market_cap_aud: cs.reduce((a, c) => a + c.market_cap_aud, 0) };
}

const mins = (a, b) => { const x = Date.parse(a), y = Date.parse(b); return isNaN(x) || isNaN(y) || y < x ? null : Math.round((y - x) / 60000); };
const iso = (v) => { if (v === null || v === undefined || v === '') return null; if (typeof v === 'string' && /^\d+$/.test(v)) v = Number(v); const d = typeof v === 'number' ? new Date(v * (v < 1e12 ? 1000 : 1)) : new Date(v); return isNaN(d) ? null : d.toISOString(); };

// Each reader returns normalised incidents: { id, title, status, started_at, updated_at, resolved_at, minutes, impact, url, components, touches_australia }
// impact is the feed's own level (none, minor, major, critical), or null when the feed gives none.
function readStatuspage(j, feed) {
  return (j.incidents || []).map((i) => {
    const components = [...new Set((i.components || []).map((c) => c.name).concat((i.incident_updates || []).flatMap((u) => (u.affected_components || []).map((c) => c.name))))].filter(Boolean);
    const resolved = ['resolved', 'postmortem', 'completed'].includes(i.status);
    const resolved_at = resolved ? iso(i.resolved_at || i.updated_at) : null;
    const started_at = iso(i.started_at || i.created_at);
    return { id: feed.provider + ':' + i.id, title: String(i.name || '').trim(), status: i.status, started_at, updated_at: iso(i.updated_at) || started_at, resolved_at, minutes: resolved_at ? mins(started_at, resolved_at) : null, impact: ['none', 'minor', 'major', 'critical'].includes(i.impact) ? i.impact : null, url: i.shortlink || (feed.url.split('/api/')[0] + '/incidents/' + i.id), components, touches_australia: touchesAustralia([i.name, ...components].join(' | ')) };
  });
}
function readGoogle(j, feed) {
  return (Array.isArray(j) ? j : []).map((i) => {
    const t = String(i.external_desc || '').match(/\*\*Title\*\*\s*\n+([^\n]+)/);
    const title = (t ? t[1] : (i.most_recent_update && i.most_recent_update.text) ? String(i.most_recent_update.text).split('\n')[0] : i.service_name || '').replace(/^#+\s*/, '').trim();
    const components = (i.affected_products || []).map((p) => p.title).filter(Boolean);
    const resolved_at = iso(i.end);
    const started_at = iso(i.begin || i.created);
    return { id: 'googleworkspace:' + i.id, title: title || 'Incident in ' + (i.service_name || 'Google Workspace'), status: resolved_at ? 'resolved' : 'open', started_at, updated_at: iso(i.modified) || started_at, resolved_at, minutes: resolved_at ? mins(started_at, resolved_at) : null, impact: { high: 'major', medium: 'minor', low: 'minor' }[String(i.severity || '').toLowerCase()] || null, url: 'https://www.google.com/appsstatus/dashboard/' + String(i.uri || ''), components, touches_australia: touchesAustralia([title, ...components].join(' | ')) };
  });
}
function readAws(j) {
  return (Array.isArray(j) ? j : []).map((e) => {
    const last = (e.event_log || []).slice(-1)[0];
    const started_at = iso(e.date);
    const comp = [e.service_name, e.region_name].filter(Boolean);
    return { id: 'aws:' + e.arn, title: `${e.summary || 'Event'} in ${e.region_name || 'a region'} (${e.service_name || 'AWS'})`, status: 'current', started_at, updated_at: iso(last && last.timestamp) || started_at, resolved_at: null, minutes: null, impact: null, url: 'https://health.aws.amazon.com/health/status', components: comp, touches_australia: touchesAustralia(comp.join(' | ')) };
  });
}

// Reads one feed. Returns { ok, count, incidents } or { ok: false, reason } with a plain reason.
export async function readFeed(feed, { probe = false, ms = 5000 } = {}) {
  try {
    const r = await fetch(feed.url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
    if (r.status === 401 || r.status === 403) return { ok: false, reason: `the site blocks automated readers (status ${r.status}); recorded and left alone` };
    if (!r.ok) return { ok: false, reason: `no feed at that address (status ${r.status})` };
    const buf = Buffer.from(await r.arrayBuffer());
    let text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf[0] === 0xfe && buf[1] === 0xff ? new TextDecoder('utf-16be').decode(buf) : buf.toString('utf8');
    text = text.replace(/^\uFEFF/, '');
    let j;
    try { j = JSON.parse(text); } catch (e) { return { ok: false, reason: 'it answers with a page or feed that is not JSON' }; }
    let incidents;
    if (feed.kind === 'google') incidents = Array.isArray(j) ? readGoogle(j, feed) : null;
    else if (feed.kind === 'aws') incidents = Array.isArray(j) ? readAws(j) : null;
    else incidents = j && Array.isArray(j.incidents) ? readStatuspage(j, feed) : null;
    if (!incidents) return { ok: false, reason: 'the JSON is not a list of incidents' };
    return { ok: true, count: incidents.length, incidents };
  } catch (e) {
    return { ok: false, reason: e && e.name === 'TimeoutError' ? 'it did not answer within 5 seconds' : 'the address could not be reached' };
  }
}

let feedsFile = null;
function feeds() {
  if (!feedsFile) feedsFile = JSON.parse(fs.readFileSync(path.join(here, '..', 'data', 'feeds.json'), 'utf8'));
  return feedsFile;
}

let cache = null; // { at, value }
const TTL = 5 * 60 * 1000;
// All incidents from every feed that answers, cached 5 minutes in memory.
export async function getIncidents() {
  if (cache && Date.now() - cache.at < TTL) return cache.value;
  const list = feeds().feeds;
  const results = await Promise.all(list.map((f) => readFeed(f)));
  const all = [];
  results.forEach((r, i) => { if (r.ok) for (const x of r.incidents) all.push({ ...x, provider: provider(list[i].provider), touches: touchesRoles(list[i].provider, x.title, x.components) }); });
  const value = { feeds_read: results.filter((r) => r.ok).length, feeds_total: list.length, all, read_at: new Date().toISOString() };
  if (value.feeds_read > 0 || !cache) cache = { at: Date.now(), value };
  return value;
}

export function exposureOf(id) {
  const cs = asx().companies.filter((c) => onProvider(c, id));
  return { companies: cs.length, market_cap_aud: cs.reduce((a, c) => a + c.market_cap_aud, 0) };
}

// Past incidents that touched what this business leans on, newest first, for the footprint replays.
// pairs: [{ id: provider id, role: 'front' | 'dns' | 'mail' }]. An incident counts only if it touched that role at that provider.
export async function incidentsFor(pairs, limit = 5) {
  const want = new Map();
  for (const p of pairs || []) { if (!want.has(p.id)) want.set(p.id, new Set()); want.get(p.id).add(p.role); }
  const { all } = await getIncidents();
  return all.filter((i) => i.started_at && want.has(i.provider.id) && i.touches.some((r) => want.get(i.provider.id).has(r)))
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at)).slice(0, limit)
    .map((i) => ({ provider: i.provider, role: i.touches.find((r) => want.get(i.provider.id).has(r)), title: i.title, started_at: i.started_at, minutes: i.minutes, touches_australia: i.touches_australia, url: i.url }));
}
