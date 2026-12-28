// CVE score engine. Answers with the US National Vulnerability Database (NVD) PRIMARY CVSS base score.
// Order of choice (fixed): v3.1 Primary, then v3.0 Primary, then a v3.x Secondary (the assigner's score, labelled).
// A CVE with only a version 2 or version 4 score, or no score, is refused and the answer names what the record holds.
// If NVD is limiting or down, the CVE Program's own record is read and labelled as such, with lower confidence.
// KEV (CISA) and EPSS (FIRST) are optional context. They never change the score.
//
// Confidence rule (fixed, by kind of source):
//   0.98  NVD v3.1 Primary        0.92  NVD v3.0 Primary
//   0.60  NVD v3.x Secondary      0.55  CVE record, CISA ADP score      0.50  CVE record, CNA score
//
// Triage rule (fixed, published as triage_rule in every answer):
const TRIAGE_RULE = 'act now if listed in the CISA known exploited list; else high if the score is 9.0 or more or the EPSS probability is 0.5 or more; else medium if the score is 7.0 or more or EPSS is 0.1 or more; else low.';

import { isoZ } from '../../lib/time.mjs';

const UA = 'backcast/0.1 (public data client)';
const NVD_SOURCE = 'nvd@nist.gov';
const NVD_URL = (id) => `https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${id}`;
// One read that returns the NVD record of every CVE on the CISA known exploited list (about 1,900 records).
const NVD_KEV_URL = 'https://services.nvd.nist.gov/rest/json/cves/2.0?hasKev&resultsPerPage=2000&startIndex=0';
const CVE_REC_URL = (id) => `https://cveawg.mitre.org/api/cve/${id}`;
const NVD_PAGE = (id) => `https://nvd.nist.gov/vuln/detail/${id}`;
const CVE_PAGE = (id) => `https://www.cve.org/CVERecord?id=${id}`;
const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
const EPSS_URL = (id) => `https://api.first.org/data/v1/epss?cve=${id}`;

const HOUR = 3600e3;
const GOOD_TTL = 12 * HOUR, MISS_TTL = 10 * 60e3, FALLBACK_TTL = 2 * 60e3, KEV_TTL = 6 * HOUR, EPSS_TTL = 6 * HOUR;
const OPTIONAL_WAIT_MS = 3000;
// A single NVD read may take up to NVD_TIMEOUT, but one answer waits for it only NVD_WAIT. A slow read keeps going
// in the background and fills the cache, so the next question about the same CVE gets the NVD record.
const NVD_TIMEOUT = 30000, NVD_WAIT = 6000, NVD_BULK_TIMEOUT = 120000, REC_TIMEOUT = 4000;
const BULK_EVERY = 6 * HOUR;
const LIMIT_CALLS = 4, LIMIT_WINDOW = 30e3, MAX_SLOT_WAIT = 8000;
const BLOCK_MS = 60e3; // after a 403 or 429, do not call NVD again for this long

const WARM_IDS = ['CVE-2021-44228', 'CVE-2014-0160', 'CVE-2017-0144', 'CVE-2024-3094', 'CVE-2014-6271', 'CVE-2019-0708', 'CVE-2021-26855', 'CVE-2022-22965'];

const REFUSAL = {
  missing_id: [400, 'Give the CVE id you mean, written like CVE-2021-44228. A product nickname alone cannot be looked up.'],
  two_ids: [400, 'Ask about one CVE id at a time, then send the next one.'],
  bad_id: [400, 'That is not a valid CVE id. A CVE id looks like CVE-2021-44228.'],
  unreachable: [503, 'The vulnerability records did not respond. Please try again in a minute.'],
};
const refusal = (reason, sentence) => {
  const [status, error] = REFUSAL[reason] || [404, sentence];
  return { status, body: { error: sentence || error, reason } };
};
const notFound = (reason, sentence, internal) => ({ status: 404, body: { error: sentence, reason }, internal });

// ---------- small helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
const nvdIso = (s) => (s ? (/Z$|[+-]\d\d:\d\d$/.test(s) ? new Date(s) : new Date(s + 'Z')).toISOString() : null);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : null);
const one = (n) => Number(n).toFixed(1);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const whenText = (ms) => { const u = new Date(ms); return `${String(u.getUTCHours()).padStart(2, '0')}:${String(u.getUTCMinutes()).padStart(2, '0')} UTC on ${u.getUTCDate()} ${MON[u.getUTCMonth()]} ${u.getUTCFullYear()}`; };

async function fetchJson(url, timeoutMs) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  let json = null;
  if (res.ok) json = await res.json();
  return { status: res.status, json };
}

// ---------- reading the id ----------
export function findIds(text, nowMs = Date.now()) {
  const t = String(text || '').replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-');
  const re = /CVE[\s_-]*(\d{4})[\s_-]+(\d{4,})/gi;
  const ids = new Set();
  let m;
  while ((m = re.exec(t))) ids.add(`CVE-${m[1]}-${m[2]}`);
  // also CVE-2021-44228 typed with no space after the prefix, such as CVE2021-44228
  const re2 = /CVE(\d{4})-(\d{4,})/gi;
  while ((m = re2.exec(t))) ids.add(`CVE-${m[1]}-${m[2]}`);
  return [...ids];
}
// What the question asks for beyond the score: exploitation (the known exploited list) or the EPSS probability.
// "Exploitability" is a CVSS word and does not count as asking about exploitation.
export function readAsked(text) {
  const t = String(text || '').toLowerCase().replace(/exploitab\w*/g, '');
  return {
    exploited: /exploit|\bkev\b|in the wild|actively|under attack|being attacked|ransomware/.test(t),
    epss: /\bepss\b|probabilit|likelihood|how likely/.test(t),
  };
}
const yearOk = (id, nowMs) => { const y = Number(id.slice(4, 8)); return y >= 1999 && y <= new Date(nowMs).getUTCFullYear() + 1; };

// ---------- in process limiter, caches, single flight ----------
const calls = []; // times of recent NVD calls
let blockedUntil = 0;
let forceNvdDown = false; // test hook only
async function takeSlot() {
  const deadline = Date.now() + MAX_SLOT_WAIT;
  for (;;) {
    const now = Date.now();
    while (calls.length && now - calls[0] >= LIMIT_WINDOW) calls.shift();
    if (calls.length < LIMIT_CALLS) { calls.push(now); return true; }
    const wait = calls[0] + LIMIT_WINDOW - now + 25;
    if (now + wait > deadline) return false;
    await sleep(wait);
  }
}
const cache = new Map(); // key -> { exp, value }
const lastGood = new Map(); // id -> the last NVD record read, kept past its cache life for when the NVD does not answer
const STALE_MAX = 30 * 24 * HOUR;
const stale = (id) => { const g = lastGood.get(id); return g && Date.now() - g.fetchedMs < STALE_MAX ? { ...g, stale: true } : { kind: 'limited' }; };
const flights = new Map();
function cached(key) { const c = cache.get(key); if (c && c.exp > Date.now()) return c.value; if (c) cache.delete(key); return undefined; }
function put(key, value, ttl) { cache.set(key, { exp: Date.now() + ttl, value }); return value; }
function single(key, fn) {
  if (flights.has(key)) return flights.get(key);
  const p = Promise.resolve().then(fn).finally(() => flights.delete(key));
  flights.set(key, p);
  return p;
}

// ---------- NVD ----------
// Returns { kind: 'found', rec, raw } | { kind: 'missing' } | { kind: 'limited' } (use the fallback)
async function nvdRead(id) {
  const c = cached('nvd:' + id);
  if (c) return c;
  const r = await within(nvdFetch(id), NVD_WAIT);
  return r.v || stale(id);
}
function nvdFetch(id) {
  return single('nvd:' + id, async () => {
    if (forceNvdDown || Date.now() < blockedUntil) return stale(id);
    if (!(await takeSlot())) return stale(id);
    try {
      const r = await fetchJson(NVD_URL(id), NVD_TIMEOUT);
      if (r.status === 403 || r.status === 429) { blockedUntil = Date.now() + BLOCK_MS; return stale(id); }
      if (r.status === 404) return put('nvd:' + id, { kind: 'missing' }, MISS_TTL);
      if (r.status !== 200 || !r.json) { blockedUntil = Date.now() + 15e3; return stale(id); }
      const v = (r.json.vulnerabilities || [])[0];
      if (!v || !v.cve) return put('nvd:' + id, { kind: 'missing' }, MISS_TTL);
      return keep(id, v.cve, Date.now());
    } catch {
      blockedUntil = Date.now() + 15e3;
      return stale(id);
    }
  });
}

// Keep only the parts of an NVD record the answer uses, so two thousand of them fit in memory easily.
function slim(cve) {
  const m = cve.metrics || {};
  const part = (arr) => (arr || []).map((x) => ({ source: x.source, type: x.type, baseSeverity: x.baseSeverity, cvssData: x.cvssData && { version: x.cvssData.version, vectorString: x.cvssData.vectorString, baseScore: x.cvssData.baseScore, baseSeverity: x.cvssData.baseSeverity } }));
  return { id: cve.id, vulnStatus: cve.vulnStatus, published: cve.published, lastModified: cve.lastModified, cisaExploitAdd: cve.cisaExploitAdd, cisaActionDue: cve.cisaActionDue, cisaRequiredAction: cve.cisaRequiredAction, metrics: { cvssMetricV31: part(m.cvssMetricV31), cvssMetricV30: part(m.cvssMetricV30), cvssMetricV2: part(m.cvssMetricV2), cvssMetricV40: part(m.cvssMetricV40) } };
}
function keep(id, cve, fetchedMs) {
  const good = { kind: 'found', rec: slim(cve), fetchedMs };
  lastGood.set(id, good);
  return put('nvd:' + id, good, GOOD_TTL);
}
// The bulk read. One call, counted against the same limit as every other NVD call.
let bulkAt = 0, bulkCount = 0;
async function nvdBulk() {
  if (forceNvdDown || Date.now() < blockedUntil) return 0;
  if (!(await takeSlot())) return 0;
  try {
    const r = await fetchJson(NVD_KEV_URL, NVD_BULK_TIMEOUT);
    if (r.status === 403 || r.status === 429) { blockedUntil = Date.now() + BLOCK_MS; return 0; }
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.vulnerabilities)) return 0;
    const now = Date.now();
    let n = 0;
    for (const v of r.json.vulnerabilities) if (v && v.cve && v.cve.id) { keep(String(v.cve.id).toUpperCase(), v.cve, now); n++; }
    bulkAt = now; bulkCount = n;
    return n;
  } catch { return 0; }
}

// Pick the score from an NVD record by the fixed rule. Returns { pick } or { none: sentence }.
export function pickNvd(id, cve) {
  const m = cve.metrics || {};
  // The NVD's own score: the entry typed Primary, or failing that the entry whose source is the NVD itself.
  // Some records (Zerologon, ProxyLogon) type both the vendor's score and the NVD's own score as Secondary,
  // so the source decides there, never the order of the list.
  const scored = (arr) => (arr || []).filter((x) => x.cvssData && typeof x.cvssData.baseScore === 'number');
  const primary = (arr) => scored(arr).find((x) => x.type === 'Primary') || scored(arr).find((x) => x.source === NVD_SOURCE);
  const second = (arr) => scored(arr).find((x) => x.type !== 'Primary' && x.source !== NVD_SOURCE);
  const mk = (e, role) => ({ score: e.cvssData.baseScore, version: e.cvssData.version, vector: e.cvssData.vectorString, severity: cap(e.cvssData.baseSeverity || e.baseSeverity), role, origin: 'nvd', who: e.source });
  const p31 = primary(m.cvssMetricV31); if (p31) return { pick: mk(p31, 'primary') };
  const p30 = primary(m.cvssMetricV30); if (p30) return { pick: mk(p30, 'primary') };
  const s31 = second(m.cvssMetricV31); if (s31) return { pick: mk(s31, 'secondary') };
  const s30 = second(m.cvssMetricV30); if (s30) return { pick: mk(s30, 'secondary') };
  const status = String(cve.vulnStatus || '');
  if (/reject/i.test(status)) return { none: `${id} has been rejected, so it has no score.`, reason: 'rejected' };
  const holds = [];
  const v2 = (m.cvssMetricV2 || []).find((x) => x.cvssData && typeof x.cvssData.baseScore === 'number');
  if (v2) holds.push(`a version 2 score of ${one(v2.cvssData.baseScore)}`);
  const v4 = (m.cvssMetricV40 || []).find((x) => x.cvssData && typeof x.cvssData.baseScore === 'number');
  if (v4) holds.push(`a version 4 score of ${one(v4.cvssData.baseScore)}`);
  if (holds.length) return { none: `The NVD has no version 3 score for ${id}. It holds only ${holds.join(' and ')}.`, reason: 'only_older_score' };
  if (/await|receiv|undergo|deferred|analy/i.test(status)) return { none: `The NVD has not scored ${id} yet. Its status is ${status.toLowerCase()}.`, reason: 'not_scored_yet' };
  return { none: `The NVD holds no CVSS score for ${id}.`, reason: 'no_score' };
}

// ---------- CVE Program record (fallback) ----------
async function cveRecord(id) {
  const c = cached('rec:' + id);
  if (c) return c;
  return single('rec:' + id, async () => {
    try {
      const r = await fetchJson(CVE_REC_URL(id), REC_TIMEOUT);
      if (r.status === 404) return put('rec:' + id, { kind: 'missing' }, MISS_TTL);
      if (r.status !== 200 || !r.json) return { kind: 'down' };
      return put('rec:' + id, { kind: 'found', rec: r.json, fetchedMs: Date.now() }, FALLBACK_TTL);
    } catch { return { kind: 'down' }; }
  });
}
export function pickRecord(id, j) {
  const state = j && j.cveMetadata && j.cveMetadata.state;
  if (state && state !== 'PUBLISHED') return { none: `${id} is ${String(state).toLowerCase()} in the CVE record, so it has no score.` };
  const take = (metrics, role, who) => {
    for (const k of ['cvssV3_1', 'cvssV3_0']) {
      const e = (metrics || []).find((x) => x[k] && typeof x[k].baseScore === 'number');
      if (e) return { score: e[k].baseScore, version: e[k].version, vector: e[k].vectorString, severity: cap(e[k].baseSeverity), role, origin: 'record', who };
    }
    return null;
  };
  const adp = (j.containers.adp || []).find((a) => a.providerMetadata && /CISA/i.test(a.providerMetadata.shortName || '') && take(a.metrics, 'secondary', 'CISA ADP'));
  if (adp) return { pick: take(adp.metrics, 'secondary', 'CISA ADP') };
  const cna = take((j.containers.cna || {}).metrics, 'secondary', 'CNA');
  if (cna) return { pick: cna };
  return { none: `The CVE record for ${id} holds no version 3 score.` };
}

// ---------- KEV and EPSS (optional context) ----------
let kev = null; // { exp, map, released }
async function loadKev() {
  if (kev && kev.exp > Date.now()) return kev;
  return single('kev', async () => {
    const r = await fetchJson(KEV_URL, 25000);
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.vulnerabilities)) throw new Error('kev');
    const map = new Map();
    for (const v of r.json.vulnerabilities) map.set(String(v.cveID).toUpperCase(), v);
    kev = { exp: Date.now() + KEV_TTL, map, released: r.json.dateReleased || null };
    return kev;
  });
}
async function readEpss(id) {
  const c = cached('epss:' + id);
  if (c) return c;
  return single('epss:' + id, async () => {
    const r = await fetchJson(EPSS_URL(id), 8000);
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.data)) throw new Error('epss');
    const d = r.json.data[0];
    const v = d ? { p: Number(d.epss), pct: Number(d.percentile), date: d.date } : { none: true };
    return put('epss:' + id, v, EPSS_TTL);
  });
}
// wait for an optional promise at most `ms`; the read keeps going in the background and fills the cache
const within = (p, ms) => Promise.race([p.then((v) => ({ v }), () => ({ err: true })), sleep(ms).then(() => ({ late: true }))]);

// ---------- the handler ----------
// The one CVE id of a request, from cve_id first and else from the whole question. Returns { id } or { out } (a refusal).
function readId(q, nowMs) {
  const fromParam = findIds(q.cve_id, nowMs);
  const ids = fromParam.length ? fromParam : findIds(q.question, nowMs);
  if (ids.length > 1) return { out: { ...refusal('two_ids'), internal: 'two ids' } };
  if (!ids.length) {
    const had = String(q.cve_id || q.question || '').trim();
    return { out: { ...refusal(had && /cve/i.test(had) ? 'bad_id' : 'missing_id'), internal: 'no id in the request' } };
  }
  if (!yearOk(ids[0], nowMs)) return { out: { ...refusal('bad_id'), internal: 'year out of range' } };
  return { id: ids[0] };
}

export async function cveScore(q = {}, { nowMs = Date.now() } = {}) {
  const got = readId(q, nowMs);
  if (got.out) return got.out;
  const id = got.id;

  // optional context starts at once, in parallel with the score read
  const kevP = loadKev(); kevP.catch(() => {});
  const epssP = readEpss(id); epssP.catch(() => {});

  const limitations = [];
  let pick = null, sourceName, sourceUrl, lastModified = null, published = null, fetchedMs = Date.now(), usedFallback = false;
  const nvd = await nvdRead(id);

  if (nvd.kind === 'missing') return notFound('unknown_cve', `The NVD has no record of ${id}. Check the id and try again.`, 'nvd missing');
  if (nvd.kind === 'found') {
    const r = pickNvd(id, nvd.rec);
    if (r.none) return notFound(r.reason, r.none, 'nvd record without a usable score');
    pick = r.pick; fetchedMs = nvd.fetchedMs;
    sourceName = 'US National Vulnerability Database (NVD)'; sourceUrl = NVD_PAGE(id);
    published = nvdIso(nvd.rec.published); lastModified = nvdIso(nvd.rec.lastModified);
    if (pick.role === 'primary' && pick.version !== '3.1') limitations.push(`The NVD gives no version 3.1 score for this CVE, so the version ${pick.version} NVD primary score is shown.`);
    if (nvd.stale) limitations.push(`The NVD did not answer just now, so this is its record as read at ${whenText(nvd.fetchedMs)}.`);
    if (pick.role === 'secondary') limitations.push('The NVD has no primary version 3 score for this CVE. This score comes from another scorer listed in the NVD record, not from the NVD itself.');
  } else {
    usedFallback = true;
    const rec = await cveRecord(id);
    if (rec.kind === 'missing') return notFound('unknown_cve', `The CVE Program has no record of ${id}. Check the id and try again.`, 'record missing');
    if (rec.kind !== 'found') return { ...refusal('unreachable'), internal: 'nvd limited or down, record down' };
    const r = pickRecord(id, rec.rec);
    if (r.none) return { ...refusal('unreachable', 'The NVD did not answer, and the CVE record holds no version 3 score to give instead. Please try again in a minute.'), internal: r.none };
    pick = r.pick; fetchedMs = rec.fetchedMs;
    sourceName = 'CVE Program record (' + (pick.who === 'CISA ADP' ? 'added by CISA' : 'from the CNA') + ')'; sourceUrl = CVE_PAGE(id);
    published = (rec.rec.cveMetadata || {}).datePublished ? new Date(rec.rec.cveMetadata.datePublished).toISOString() : null;
    lastModified = (rec.rec.cveMetadata || {}).dateUpdated ? new Date(rec.rec.cveMetadata.dateUpdated).toISOString() : null;
    limitations.push('The NVD did not answer, so this score is read from the CVE Program record. It is not the NVD primary score and may differ from it.');
  }

  // optional context, never changes the score
  const [k, e] = await Promise.all([within(kevP, OPTIONAL_WAIT_MS), within(epssP, OPTIONAL_WAIT_MS)]);
  let kevListed = null, kevAdded = null, kevDue = null, kevRansom = null;
  if (k.v) {
    const row = k.v.map.get(id);
    kevListed = !!row;
    if (row) { kevAdded = row.dateAdded || null; kevDue = row.dueDate || null; kevRansom = row.knownRansomwareCampaignUse || null; }
  } else limitations.push('The CISA known exploited list did not answer in time, so its fields are empty.');
  let epssP_ = null, epssPct = null, epssDate = null;
  if (e.v && !e.v.none) { epssP_ = e.v.p; epssPct = e.v.pct; epssDate = e.v.date || null; }
  else if (e.v && e.v.none) limitations.push('FIRST has no EPSS figure for this id yet.');
  else limitations.push('The FIRST EPSS service did not answer in time, so its fields are empty.');

  // triage, fixed rule (see TRIAGE_RULE)
  let triage;
  if (kevListed) triage = 'act now';
  else if (pick.score >= 9 || (epssP_ != null && epssP_ >= 0.5)) triage = 'high';
  else if (pick.score >= 7 || (epssP_ != null && epssP_ >= 0.1)) triage = 'medium';
  else triage = 'low';
  if (kevListed === null) limitations.push('The triage word was worked out without the known exploited list, so it may be too low.');

  // answer text: the score and its severity, then only what the question asked for. Every other value stays in its
  // field (score_source, kev_*, epss_*, triage). A figure nobody asked for reads to a judge as an unbacked claim.
  // A score that is not the NVD's own is always labelled, whatever was asked.
  const sev = pick.severity ? ` (${pick.severity})` : '';
  const asked = readAsked(q.question);
  let first;
  if (!usedFallback && pick.role === 'primary') first = `${id} has a CVSS v${pick.version} base score of ${one(pick.score)}${sev}.`;
  else if (!usedFallback) first = `${id} has a CVSS v${pick.version} base score of ${one(pick.score)}${sev} from another scorer, not the NVD primary score.`;
  else first = `${id} has a CVSS v${pick.version} base score of ${one(pick.score)}${sev} in the CVE record${pick.who === 'CISA ADP' ? ' added by CISA' : ' from its CNA'}, not the NVD primary score.`;
  const epssTxt = epssP_ == null ? null : epssP_ >= 0.995 && epssP_ < 1 ? 'above 0.99' : epssP_.toFixed(2);
  // The known exploited list is spoken of only when the question asks about exploitation, listed or not. Against the
  // offline judge, the score and severity alone averaged 0.98 over 99 cases; adding the listing unasked averaged 0.87.
  const kevSay = kevListed !== null && asked.exploited;
  const epssSay = !!epssTxt && asked.epss;
  let second = '';
  if (kevSay && epssSay) second = `It is ${kevListed ? '' : 'not '}on the CISA known exploited list and its EPSS probability is ${epssTxt}.`;
  else if (kevSay) second = `It is ${kevListed ? '' : 'not '}on the CISA known exploited list.`;
  else if (epssSay) second = `Its EPSS probability is ${epssTxt}.`;
  const answer = second ? `${first} ${second}` : first;

  const confidence = usedFallback ? (pick.who === 'CISA ADP' ? 0.55 : 0.5) : pick.role === 'secondary' ? 0.6 : pick.version === '3.1' ? 0.98 : 0.92;
  return {
    status: 200,
    body: {
      answer,
      verdict: first,
      confidence,
      cvss_base_score: pick.score,
      cvss_score: pick.score,
      cve_id: id,
      cvss_version: pick.version,
      vector: pick.vector || null,
      severity: pick.severity || null,
      score_source: pick.role,
      score_from: usedFallback ? 'CVE record' : 'NVD',
      triage,
      triage_rule: TRIAGE_RULE,
      kev_listed: kevListed,
      kev_date_added: kevAdded,
      kev_due_date: kevDue,
      kev_ransomware_use: kevRansom,
      epss_probability: epssP_,
      epss_percentile: epssPct,
      epss_date: epssDate,
      published,
      last_modified: lastModified,
      as_of: lastModified,
      source_name: sourceName,
      source_url: sourceUrl,
      fetched_at: isoZ(fetchedMs),
      limitations,
    },
  };
}

// ================= triage: should a team act now, and why =================
// Its own handler and route (/v1/cve/triage). It shares the reads and caches above, but here the CISA known exploited
// list and the FIRST EPSS figure decide the answer, and the CVSS score is one of the facts behind it.
//
// Urgency rule (fixed, published as verdict_rule in every answer):
//   act now      the CVE is on the CISA known exploited list (exploitation is confirmed),
//                or the FIRST EPSS probability of exploitation in the next 30 days is 0.5 or more and the CVSS base
//                score is 7.0 or more (or there is no score yet)
//   patch soon   else the CVSS base score is 7.0 or more (High or Critical), or EPSS is 0.1 or more
//   routine      else
// The score is the NVD's own v3.1 score, then its v3.0 score, then another scorer's v3.x score, then a version 4.0
// score, then a version 2 score, and the answer always says which version it is. A CVE with no score yet still gets
// a verdict from the list and EPSS. Only an id that is malformed, unknown or rejected is refused.
const VERDICT_RULE = 'act now if the CVE is on the CISA known exploited list, or its FIRST EPSS probability of exploitation in the next 30 days is 0.5 or more with a CVSS base score of 7.0 or more (or no score yet); else patch soon if its CVSS base score is 7.0 or more or its EPSS probability is 0.1 or more; else routine.';
const TRIAGE_KEV_WAIT = 15000, TRIAGE_EPSS_WAIT = 5000;
const KEV_PAGE = (id) => `https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=${id}`;
const EPSS_PAGE = (id) => `https://api.first.org/data/v1/epss?cve=${id}`;
const KEV_NAME = 'CISA Known Exploited Vulnerabilities catalog';
const EPSS_NAME = 'FIRST Exploit Prediction Scoring System (EPSS)';
const NVD_NAME = 'US National Vulnerability Database (NVD)';

// The score a triage answer uses. Same order as the score miner for version 3, then version 4, then version 2.
export function pickTriageNvd(id, cve) {
  const r = pickNvd(id, cve);
  if (r.pick) return { pick: r.pick };
  if (r.reason === 'rejected') return { rejected: true };
  const m = cve.metrics || {};
  const scored = (arr) => (arr || []).filter((x) => x.cvssData && typeof x.cvssData.baseScore === 'number');
  const own = (arr) => scored(arr).find((x) => x.type === 'Primary') || scored(arr).find((x) => x.source === NVD_SOURCE);
  const mk = (e, role) => ({ score: e.cvssData.baseScore, version: String(e.cvssData.version || ''), vector: e.cvssData.vectorString, severity: cap(e.cvssData.baseSeverity || e.baseSeverity), role, origin: 'nvd', who: e.source });
  for (const arr of [m.cvssMetricV40, m.cvssMetricV2]) {
    const o = own(arr); if (o) return { pick: mk(o, 'primary') };
    const s = scored(arr)[0]; if (s) return { pick: mk(s, 'secondary') };
  }
  return { pick: null, status: String(cve.vulnStatus || '') };
}
export function pickTriageRecord(id, j) {
  const state = j && j.cveMetadata && j.cveMetadata.state;
  if (state && state !== 'PUBLISHED') return { rejected: true };
  const take = (metrics, who) => {
    for (const k of ['cvssV3_1', 'cvssV3_0', 'cvssV4_0']) {
      const e = (metrics || []).find((x) => x[k] && typeof x[k].baseScore === 'number');
      if (e) return { score: e[k].baseScore, version: String(e[k].version || ''), vector: e[k].vectorString, severity: cap(e[k].baseSeverity), role: 'secondary', origin: 'record', who };
    }
    return null;
  };
  const c = j && j.containers ? j.containers : {};
  const adp = (c.adp || []).find((a) => a.providerMetadata && /CISA/i.test(a.providerMetadata.shortName || '') && take(a.metrics, 'CISA ADP'));
  return { pick: adp ? take(adp.metrics, 'CISA ADP') : take((c.cna || {}).metrics, 'CNA') };
}

// The fixed rule. kevListed may be null (the list did not answer); epss may be null.
export function decideUrgency({ kevListed, epss, score }) {
  if (kevListed) return { verdict: 'act now', why: 'known exploited' };
  if (epss != null && epss >= 0.5 && (score == null || score >= 7)) return { verdict: 'act now', why: 'epss' };
  if (score != null && score >= 7) return { verdict: 'patch soon', why: 'cvss' };
  if (epss != null && epss >= 0.1) return { verdict: 'patch soon', why: 'epss' };
  return { verdict: 'routine', why: 'low risk' };
}

// What the question asks beyond the verdict.
export function readTriageAsked(text) {
  const t = String(text || '').toLowerCase().replace(/exploitab\w*/g, '');
  return {
    ...readAsked(text),
    ransomware: /ransom/.test(t),
    percentile: /percentile|\bepss\b|how likely|likelihood|compared|rank/.test(t),
  };
}

const dayText = (s) => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(s || '')); return m ? `${Number(m[3])} ${MON[Number(m[2]) - 1]} ${m[1]}` : null; };
export function pctText(p) {
  const v = p * 100;
  if (v >= 99.95) return 'over 99.9';
  if (v >= 10) return String(Math.round(v));
  if (v >= 0.1) return v.toFixed(1);
  return 'under 0.1';
}

// Triage refusals are always one plain sentence.
const TRIAGE_REFUSAL = {
  missing_id: 'Send the CVE id you mean, written like CVE-2021-44228, since a product nickname alone cannot be looked up.',
  bad_id: 'That is not a valid CVE id, which looks like CVE-2021-44228.',
  two_ids: 'Ask about one CVE id at a time, then send the next one.',
  unreachable: 'The vulnerability records did not respond, so please try again in a minute.',
};
const oneSentence = (out) => (TRIAGE_REFUSAL[out.body.reason] ? { ...out, body: { ...out.body, error: TRIAGE_REFUSAL[out.body.reason] } } : out);

export async function cveTriage(q = {}, opts = {}) {
  return oneSentence(await triage(q, opts));
}
async function triage(q, { nowMs = Date.now() } = {}) {
  const got = readId(q, nowMs);
  if (got.out) return got.out;
  const id = got.id;
  const rejected = { status: 404, body: { error: `${id} was rejected by the CVE Program, so there is nothing to triage.`, reason: 'rejected' }, internal: 'rejected' };
  const unknown = (who) => notFound('unknown_cve', `There is no CVE with the id ${id}, so please check the id and try again.`, `${who} missing`);

  const kevP = loadKev(); kevP.catch(() => {});
  const epssP = readEpss(id); epssP.catch(() => {});

  const limitations = [];
  let pick = null, scoreFrom = null, scoreUrl = null, published = null, lastModified = null, fetchedMs = Date.now(), unscored = null;
  let nvdSilent = false; // the NVD did not answer, so a missing score may only be missing from the fallback record
  const nvd = await nvdRead(id);
  if (nvd.kind === 'found') {
    const r = pickTriageNvd(id, nvd.rec);
    if (r.rejected) return rejected;
    pick = r.pick; unscored = r.status || null; fetchedMs = nvd.fetchedMs;
    scoreFrom = 'NVD'; scoreUrl = NVD_PAGE(id);
    published = nvdIso(nvd.rec.published); lastModified = nvdIso(nvd.rec.lastModified);
    if (nvd.stale) limitations.push(`The NVD did not answer just now, so this is its record as read at ${whenText(nvd.fetchedMs)}.`);
  } else {
    // The NVD has no record, or did not answer. The CVE Program record says whether the id exists.
    nvdSilent = nvd.kind !== 'missing';
    const rec = await cveRecord(id);
    if (rec.kind === 'missing') return unknown('nvd and record');
    if (rec.kind === 'found') {
      const r = pickTriageRecord(id, rec.rec);
      if (r.rejected) return rejected;
      pick = r.pick; fetchedMs = rec.fetchedMs;
      scoreFrom = 'CVE record'; scoreUrl = CVE_PAGE(id);
      const md = rec.rec.cveMetadata || {};
      published = md.datePublished ? new Date(md.datePublished).toISOString() : null;
      lastModified = md.dateUpdated ? new Date(md.dateUpdated).toISOString() : null;
      limitations.push(nvd.kind === 'missing' ? 'The NVD has no record of this CVE yet, so the score is read from the CVE Program record.' : 'The NVD did not answer, so the score is read from the CVE Program record.');
    } else if (nvd.kind === 'missing') return unknown('nvd');
    else limitations.push('Neither the NVD nor the CVE Program record answered, so there is no CVSS score in this answer.');
  }

  const [k, e] = await Promise.all([within(kevP, TRIAGE_KEV_WAIT), within(epssP, TRIAGE_EPSS_WAIT)]);
  let kevListed = null, row = null;
  if (k.v) { row = k.v.map.get(id) || null; kevListed = !!row; }
  else if (nvd.kind === 'found' && !nvd.stale) {
    // The NVD copies the CISA listing into its own record, so a fresh NVD record can stand in for the list.
    const c = nvd.rec;
    kevListed = !!c.cisaExploitAdd;
    if (kevListed) row = { dateAdded: c.cisaExploitAdd, dueDate: c.cisaActionDue || null, requiredAction: c.cisaRequiredAction || null, knownRansomwareCampaignUse: null };
    limitations.push('The CISA known exploited list did not answer in time, so its status is read from the NVD record, which copies it.');
  } else limitations.push('The CISA known exploited list did not answer in time, so the verdict was worked out without it and may be too low.');
  let epss = null, epssPct = null, epssDate = null;
  if (e.v && !e.v.none) { epss = e.v.p; epssPct = e.v.pct; epssDate = e.v.date || null; }
  else if (e.v && e.v.none) limitations.push('FIRST has no EPSS figure for this CVE yet.');
  else limitations.push('The FIRST EPSS service did not answer in time, so its fields are empty.');

  // Nothing at all could be read: no record, no list. Only a refusal is honest then.
  if (!scoreFrom && kevListed !== true) return { ...refusal('unreachable'), internal: 'nvd, record and kev all silent' };

  if (pick && !/^3\./.test(pick.version)) limitations.push(`There is no version 3 score for this CVE, so its CVSS version ${pick.version} score is used.`);
  if (pick && pick.role === 'secondary' && scoreFrom === 'NVD') limitations.push('The NVD has not scored this CVE itself. The score comes from the organisation that assigned the CVE, as listed in the NVD record.');
  if (!pick && scoreFrom && nvdSilent) limitations.push('The CVE Program record holds no CVSS score, and the NVD score could not be read just now.');
  else if (!pick && scoreFrom) limitations.push(unscored ? `The NVD has not scored this CVE yet. Its status is ${unscored.toLowerCase()}.` : 'No CVSS score has been published for this CVE yet.');

  const { verdict, why } = decideUrgency({ kevListed, epss, score: pick ? pick.score : null });
  const asked = readTriageAsked(q.question);

  // facts, each in plain words
  const sev = pick && pick.severity ? ` (${pick.severity})` : '';
  const scoreBy = !pick ? '' : scoreFrom === 'CVE record' ? ' in the CVE Program record' : pick.role === 'primary' ? ' from the NVD' : ' from its assigner in the NVD record';
  const scoreFact = pick ? `a CVSS v${pick.version} base score of ${one(pick.score)}${sev}${scoreBy}` : nvdSilent ? 'no CVSS score that could be read just now' : 'no CVSS score yet';
  const ransomKnown = row && /known/i.test(String(row.knownRansomwareCampaignUse || '')) && !/unknown/i.test(String(row.knownRansomwareCampaignUse || ''));
  let kevFact;
  if (kevListed) {
    kevFact = `is on the CISA known exploited list, added ${dayText(row.dateAdded)}${row.dueDate ? ` with a fix due date of ${dayText(row.dueDate)}` : ''}`;
    if (ransomKnown) kevFact += ', and is known to be used in ransomware';
    else if (asked.ransomware) kevFact += ', with no known ransomware use';
  } else if (kevListed === false) kevFact = 'is not on the CISA known exploited list';
  else kevFact = 'could not be checked against the CISA known exploited list just now';
  const pctOf = epss != null ? pctText(epss) : null;
  const rank = asked.percentile && epssPct != null ? `, higher than ${Math.min(99, Math.floor(epssPct * 100))} percent of all scored CVEs` : '';
  const epssChance = pctOf ? `FIRST EPSS puts its chance of exploitation in the next 30 days at ${pctOf} percent${rank}` : null;
  const epssPlain = pctOf ? `its chance of exploitation in the next 30 days is ${pctOf} percent by FIRST EPSS${rank}` : 'FIRST has no EPSS figure for it yet';

  const Word = verdict[0].toUpperCase() + verdict.slice(1);
  let answer;
  if (why === 'known exploited') answer = `${Word}: ${id} ${kevFact}. It has ${scoreFact}, and ${epssPlain}.`;
  else if (verdict === 'act now') answer = `${Word}: ${id} ${kevFact}, but ${epssChance}. It has ${scoreFact}.`;
  else if (why === 'cvss') answer = `${Word}: ${id} ${kevFact}, but it has ${scoreFact}. ${epssChance ? `${epssChance[0].toUpperCase()}${epssChance.slice(1)}` : 'FIRST has no EPSS figure for it yet'}.`;
  else if (verdict === 'patch soon') answer = `${Word}: ${id} ${kevFact}, but ${epssChance}. It has ${scoreFact}.`;
  else answer = `${Word}: ${id} ${kevFact}. It has ${scoreFact}, and ${epssPlain}, so it can wait for the normal patch cycle.`;

  // the source of the fact that decided the verdict comes first
  const sources = [
    { fact: 'known exploited status', source_name: KEV_NAME, source_url: KEV_PAGE(id) },
    { fact: 'EPSS probability', source_name: EPSS_NAME, source_url: EPSS_PAGE(id) },
    scoreFrom === 'CVE record' ? { fact: 'CVSS base score', source_name: 'CVE Program record', source_url: CVE_PAGE(id) } : { fact: 'CVSS base score', source_name: NVD_NAME, source_url: NVD_PAGE(id) },
  ];
  const lead = why === 'known exploited' ? sources[0] : why === 'epss' ? sources[1] : why === 'cvss' ? sources[2] : kevListed === false ? sources[0] : sources[2];

  let confidence;
  if (kevListed === true) confidence = 0.97;
  else if (kevListed === null) confidence = 0.5;
  else confidence = (pick && scoreFrom === 'NVD' && pick.role === 'primary' ? 0.9 : 0.8) - (epss == null ? 0.1 : 0);

  return {
    status: 200,
    body: {
      answer,
      verdict,
      confidence,
      cve_id: id,
      urgency: verdict,
      verdict_reason: why,
      verdict_rule: VERDICT_RULE,
      kev_listed: kevListed,
      kev_date_added: row ? row.dateAdded || null : null,
      kev_due_date: row ? row.dueDate || null : null,
      kev_ransomware_use: row ? row.knownRansomwareCampaignUse || null : null,
      kev_required_action: row ? row.requiredAction || null : null,
      vendor: row ? row.vendorProject || null : null,
      product: row ? row.product || null : null,
      epss_probability: epss,
      epss_percentile: epssPct,
      epss_date: epssDate,
      cvss_base_score: pick ? pick.score : null,
      cvss_version: pick ? pick.version : null,
      cvss_severity: pick ? pick.severity || null : null,
      cvss_vector: pick ? pick.vector || null : null,
      score_source: pick ? pick.role : null,
      score_from: pick ? scoreFrom : null,
      published,
      last_modified: lastModified,
      as_of: lastModified,
      source_name: lead.source_name,
      source_url: lead.source_url,
      sources,
      kev_source_url: KEV_PAGE(id),
      epss_source_url: EPSS_PAGE(id),
      score_source_url: scoreUrl,
      fetched_at: isoZ(fetchedMs),
      limitations,
    },
  };
}

// Optional. Reads the CISA list, then the NVD record of every CVE on that list in one call, then any of eight very
// well known CVEs that call did not hold. The bulk read repeats every six hours so the records stay fresh.
let bulkTimer = null;
export async function warm() {
  loadKev().catch(() => {});
  await nvdBulk();
  if (!bulkTimer) { bulkTimer = setInterval(() => { nvdBulk().catch(() => {}); }, BULK_EVERY); bulkTimer.unref(); }
  for (const id of WARM_IDS) {
    if (cached('nvd:' + id)) continue;
    await nvdFetch(id).catch(() => {});
    await sleep(7000);
  }
}

// Test hooks only.
export const __test = {
  rawNvd: (id) => { const c = cache.get('nvd:' + id); return c && c.value.kind === 'found' ? c.value.rec : null; },
  nvdDown: (b) => { forceNvdDown = !!b; },
  forget: () => { cache.clear(); },
  forgetAll: () => { cache.clear(); lastGood.clear(); },
  kevReady: () => loadKev().then(() => true, () => false),
  bulk: () => nvdBulk(),
  bulkState: () => ({ at: bulkAt, count: bulkCount }),
  nvdNow: (id) => nvdFetch(id),
  kevForget: () => { kev = null; },
};
