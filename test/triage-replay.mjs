// Replays the vulnerability triage handler against the live public sources: the CISA known exploited list, the FIRST
// EPSS service and the NVD. Every value the answer gives is checked against a separate read of the same source.
// Run: node test/triage-replay.mjs
// The NVD allows 5 reads in 30 seconds without a key; this test never lets more than 4 start inside any 30 seconds.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cveTriage, cveScore, __test, decideUrgency, pickTriageNvd, pickTriageRecord, pctText, readTriageAsked } from '../src/engines/cve/service.mjs';

const realFetch = globalThis.fetch;
const nvdLog = [];
let kevBlocked = false;
globalThis.fetch = (url, opts) => {
  if (String(url).includes('services.nvd.nist.gov')) nvdLog.push(Date.now());
  if (kevBlocked && String(url).includes('cisa.gov')) return Promise.reject(new Error('blocked by the test'));
  return realFetch(url, opts);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function nvdSlot() {
  for (;;) {
    const now = Date.now();
    const recent = nvdLog.filter((t) => now - t < 30500);
    if (recent.length < 4) return;
    await sleep(Math.max(200, recent[0] + 30500 - now));
  }
}
const UA = { 'User-Agent': 'backcast/0.1 (public data client)', Accept: 'application/json' };
const T0 = Date.now();

// ---- separate readers of each source ----
let kevRaw = null;
async function kevRow(id) {
  if (!kevRaw) kevRaw = await (await realFetch('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', { headers: UA })).json();
  return kevRaw.vulnerabilities.find((v) => v.cveID === id) || null;
}
async function epssRow(id) {
  const j = await (await realFetch(`https://api.first.org/data/v1/epss?cve=${id}`, { headers: UA })).json();
  return j.data[0] || null;
}
async function nvdRaw(id) {
  await nvdSlot();
  nvdLog.push(Date.now());
  const r = await realFetch(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${id}`, { headers: UA });
  if (!r.ok) return null;
  const v = (await r.json()).vulnerabilities[0];
  return v ? v.cve : null;
}
// the urgency rule, written again here from its published words
const ruleAgain = (b) => {
  if (b.kev_listed) return 'act now';
  const s = b.cvss_base_score, p = b.epss_probability;
  if (p != null && p >= 0.5 && (s == null || s >= 7)) return 'act now';
  if ((s != null && s >= 7) || (p != null && p >= 0.1)) return 'patch soon';
  return 'routine';
};

// ---- copy checks on every answer ----
const noDash = (s) => !/[A-Za-z0-9][\u2010-\u2015\u2212-][A-Za-z0-9]/.test(String(s).replace(/CVE-\d{4}-\d+/gi, 'CVEID').replace(/\d{4}-\d\d-\d\d/g, 'DATE'));
const sentences = (s) => String(s).split(/(?<=[a-z0-9)])\.(?:\s|$)/i).filter((x) => x.trim()).length;
function shapeOk(r) {
  const b = r.body;
  if (r.status === 200) {
    if (Object.keys(b)[0] !== 'answer') return 'answer is not the first key';
    if (!['act now', 'patch soon', 'routine'].includes(b.verdict)) return `verdict ${b.verdict}`;
    const Word = b.verdict[0].toUpperCase() + b.verdict.slice(1);
    if (!b.answer.startsWith(`${Word}: ${b.cve_id} `)) return 'answer does not lead with the verdict';
    if (sentences(b.answer) > 2) return `answer has ${sentences(b.answer)} sentences`;
    if (!noDash(b.answer)) return 'dash between words in answer';
    if (b.urgency !== b.verdict || !b.verdict_rule || !b.verdict_reason) return 'urgency, rule or reason missing';
    if (typeof b.confidence !== 'number' || b.confidence < 0 || b.confidence > 1) return 'bad confidence';
    if (!Array.isArray(b.sources) || b.sources.length !== 3 || b.sources.some((s) => !s.source_name || !/^https:\/\//.test(s.source_url))) return 'sources incomplete';
    if (!b.source_name || !/^https:\/\//.test(b.source_url)) return 'lead source missing';
    if (b.kev_listed === true && !b.answer.includes('is on the CISA known exploited list')) return 'listing not said';
    if (b.kev_listed === false && !b.answer.includes('is not on the CISA known exploited list')) return 'not listed not said';
    if (b.cvss_base_score != null && !b.answer.includes(`CVSS v${b.cvss_version} base score of ${b.cvss_base_score.toFixed(1)}`)) return 'score and version not said';
    if (b.epss_probability != null && !b.answer.includes(`${pctText(b.epss_probability)} percent`)) return 'EPSS not said';
    if (ruleAgain(b) !== b.verdict) return `verdict ${b.verdict}, rule gives ${ruleAgain(b)}`;
    for (const l of b.limitations) if (!noDash(l)) return 'dash in a limitation';
    return null;
  }
  if (typeof b.error !== 'string' || sentences(b.error) !== 1) return 'refusal is not one sentence';
  if (!/^[a-z_]+$/.test(b.reason || '')) return 'reason is not snake_case';
  if (/\b[45]\d\d\b|stack|undefined|ECONN|fetch failed/i.test(b.error)) return 'error holds a code or library text';
  if (!noDash(b.error)) return 'dash in error';
  return null;
}

let n = 0, good = 0;
function record(label, ok, note) {
  n++; if (ok) good++;
  console.log(`${String(n).padStart(2)} | ${ok ? 'pass' : 'FAIL'} | ${label.slice(0, 64).padEnd(64)} | ${String(note).slice(0, 200)}`);
}
const samples = {};
async function run(label, q, expect = {}, extra) {
  if (expect.live) await nvdSlot();
  const t0 = Date.now();
  const r = await cveTriage(q);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  let why = shapeOk(r);
  if (!why && expect.status != null && r.status !== expect.status) why = `status ${r.status}, wanted ${expect.status}`;
  if (!why && expect.status == null && r.status !== 200) why = `refused: ${r.body.error}`;
  if (!why && expect.reason && r.body.reason !== expect.reason) why = `reason ${r.body.reason}, wanted ${expect.reason}`;
  if (!why && expect.verdict && r.body.verdict !== expect.verdict) why = `verdict ${r.body.verdict}, wanted ${expect.verdict}`;
  if (!why && expect.has) for (const s of [].concat(expect.has)) if (!(r.body.answer || r.body.error || '').includes(s)) why = `missing text: ${s}`;
  if (!why && extra) why = await extra(r);
  record(label, !why, why ? `${why} (${secs}s)` : `${r.status === 200 ? r.body.verdict : r.body.reason} ${secs}s`);
  return r;
}

// ================= offline: the rule, the picks, the refusals =================
console.log('--- rule and picks');
const R = (o) => decideUrgency(o).verdict;
record('rule: listed is act now, whatever the score', R({ kevListed: true, epss: 0.001, score: 2 }) === 'act now', '');
record('rule: EPSS 0.5 or more with score 7.0 or more is act now', R({ kevListed: false, epss: 0.6, score: 7.5 }) === 'act now', '');
record('rule: EPSS 0.5 or more with no score is act now', R({ kevListed: false, epss: 0.7, score: null }) === 'act now', '');
record('rule: EPSS 0.5 or more with a low score is patch soon', R({ kevListed: false, epss: 0.64, score: 5.9 }) === 'patch soon', '');
record('rule: score 7.0 is patch soon', R({ kevListed: false, epss: 0.01, score: 7 }) === 'patch soon', '');
record('rule: EPSS 0.1 with a low score is patch soon', R({ kevListed: false, epss: 0.1, score: 4 }) === 'patch soon', '');
record('rule: low score, low EPSS is routine', R({ kevListed: false, epss: 0.02, score: 6.9 }) === 'routine', '');
record('rule: list silent, low facts is routine', R({ kevListed: null, epss: null, score: 3 }) === 'routine', '');
const v = (ver, s, type = 'Secondary', source = 'cna@example.org') => ({ type, source, cvssData: { version: ver, baseScore: s, baseSeverity: 'HIGH', vectorString: 'V' } });
let p = pickTriageNvd('CVE-2025-1', { vulnStatus: 'Deferred', metrics: { cvssMetricV40: [v('4.0', 8.7)] } });
record('pick: version 4 only gives the v4 score, not a refusal', p.pick && p.pick.version === '4.0' && p.pick.score === 8.7, JSON.stringify(p.pick));
p = pickTriageNvd('CVE-2025-1', { metrics: { cvssMetricV31: [v('3.1', 7.5, 'Primary')], cvssMetricV40: [v('4.0', 9.3)] } });
record('pick: a v3.1 score is used before a v4 score', p.pick && p.pick.version === '3.1', JSON.stringify(p.pick));
p = pickTriageNvd('CVE-2012-1', { metrics: { cvssMetricV2: [{ type: 'Primary', baseSeverity: 'HIGH', cvssData: { version: '2.0', baseScore: 9.3 } }] } });
record('pick: version 2 only gives the v2 score', p.pick && p.pick.version === '2.0' && p.pick.severity === 'High', JSON.stringify(p.pick));
p = pickTriageNvd('CVE-2025-1', { vulnStatus: 'Awaiting Analysis', metrics: {} });
record('pick: no score yet gives no pick and the status', p.pick === null && p.status === 'Awaiting Analysis', JSON.stringify(p));
p = pickTriageNvd('CVE-2025-1', { vulnStatus: 'Rejected', metrics: {} });
record('pick: rejected is marked', p.rejected === true, JSON.stringify(p));
p = pickTriageRecord('CVE-2025-1', { cveMetadata: { state: 'PUBLISHED' }, containers: { cna: { metrics: [{ cvssV4_0: { baseScore: 6.9, version: '4.0', baseSeverity: 'MEDIUM' } }] } } });
record('record pick: a v4 score in the CVE record is used', p.pick && p.pick.version === '4.0' && p.pick.score === 6.9, JSON.stringify(p.pick));
record('percent text', pctText(0.94358) === '94' && pctText(0.0123) === '1.2' && pctText(0.0004) === 'under 0.1' && pctText(0.99999) === 'over 99.9', '');
const a1 = readTriageAsked('Is it exploited in the wild, should we patch, any ransomware?');
record('question words: exploited and ransomware are read', a1.exploited && a1.ransomware && !a1.percentile, JSON.stringify(a1));

console.log('--- refusals');
await run('empty request', {}, { status: 400, reason: 'missing_id' });
await run('nickname alone', { cve_id: 'Log4Shell' }, { status: 400, reason: 'missing_id' });
await run('malformed id', { cve_id: 'CVE-2021-12' }, { status: 400, reason: 'bad_id' });
await run('year out of range', { cve_id: 'CVE-2099-12345' }, { status: 400, reason: 'bad_id' });
await run('two ids', { question: 'Should we patch CVE-2021-44228 or CVE-2014-0160 first?' }, { status: 400, reason: 'two_ids' });

// ================= live =================
console.log('--- live');
const L = {};
// 1) on the known exploited list
L.kev = await run('live KEV listed: CVE-2021-44228', { cve_id: 'CVE-2021-44228' }, { live: true, verdict: 'act now', has: ['Act now: CVE-2021-44228 is on the CISA known exploited list, added 10 Dec 2021'] });
// 2) only a version 4 score in the NVD (no v3, no v2): a verdict, not a refusal
L.v4 = await run('live v4 only: CVE-2025-41000', { cve_id: 'CVE-2025-41000' }, { live: true, has: 'CVSS v4.0 base score of 2.1' }, (r) => (r.body.cvss_version === '4.0' && r.body.limitations.some((l) => /version 4\.0 score is used/.test(l)) ? null : 'version not said'));
L.v4high = await run('live v4 only, high: CVE-2025-57799', { cve_id: 'CVE-2025-57799' }, { live: true, has: 'CVSS v4.0 base score of 8.7' });
// 3) low risk
L.low = await run('live low risk: CVE-2023-5678', { cve_id: 'CVE-2023-5678' }, { live: true, verdict: 'routine', has: 'normal patch cycle' });
// 4) does not exist
await run('live nonexistent id: CVE-2023-9999999', { cve_id: 'CVE-2023-9999999' }, { live: true, status: 404, reason: 'unknown_cve' });
// others
L.xz = await run('live high EPSS, not listed: CVE-2024-3094', { cve_id: 'CVE-2024-3094' }, { live: true });
L.eb = await run('live KEV listed: CVE-2017-0144', { cve_id: 'CVE-2017-0144' }, { live: true, verdict: 'act now' });
// the whole question, read for its words
const q1 = await run('whole question only, exploited and patch words', { question: 'Is CVE-2021-44228 being exploited, should we patch it now?' }, { verdict: 'act now' });
const q2 = await run('asked about ransomware on a CVE with none known', { question: 'Is CVE-2023-5678 used in ransomware?' }, {}, (r) => (r.body.kev_listed === false ? null : 'listing wrong'));
const q3 = await run('asked how likely: percentile is said', { cve_id: 'CVE-2024-3094', question: 'How likely is CVE-2024-3094 to be exploited, what is its EPSS?' }, { has: 'percent of all scored CVEs' });

// the CISA list does not answer: a fresh NVD record, which copies the listing, stands in for it
kevBlocked = true; __test.kevForget();
await run('CISA list silent: listing read from the NVD record copy', { cve_id: 'CVE-2021-44228' }, { verdict: 'act now', has: 'added 10 Dec 2021 with a fix due date of 24 Dec 2021' }, (r) => (r.body.limitations.some((l) => /read from the NVD record, which copies it/.test(l)) ? null : 'stand in not said'));
await run('CISA list silent: not listed read from the NVD record copy', { cve_id: 'CVE-2023-5678' }, {}, (r) => (r.body.kev_listed === false ? null : 'listing wrong'));
kevBlocked = false; __test.kevForget();

console.log('--- each value against its source, read separately');
for (const [k, r] of Object.entries(L)) {
  const b = r.body; const id = b.cve_id;
  const row = await kevRow(id);
  const kevSame = row ? b.kev_listed === true && b.kev_date_added === row.dateAdded && b.kev_due_date === row.dueDate && b.kev_ransomware_use === row.knownRansomwareCampaignUse && b.vendor === row.vendorProject : b.kev_listed === false && b.kev_date_added === null;
  record(`KEV fields match the CISA file: ${id}`, kevSame, row ? `${row.dateAdded} due ${row.dueDate}` : 'not listed');
  const e = await epssRow(id);
  record(`EPSS matches FIRST: ${id}`, e ? Math.abs(Number(e.epss) - b.epss_probability) < 0.02 && Math.abs(Number(e.percentile) - b.epss_percentile) < 0.02 : b.epss_probability === null, `first ${e && e.epss}, answer ${b.epss_probability}`);
  const cve = await nvdRaw(id);
  const m = (cve && cve.metrics) || {};
  const all = [...(m.cvssMetricV31 || []), ...(m.cvssMetricV30 || []), ...(m.cvssMetricV40 || []), ...(m.cvssMetricV2 || [])].map((x) => `${x.cvssData.version}:${x.cvssData.baseScore}`);
  record(`score and version are in the NVD record: ${id}`, all.includes(`${b.cvss_version}:${b.cvss_base_score}`) && (b.cvss_version !== '4.0' || !(m.cvssMetricV31 || m.cvssMetricV30 || []).length), `${b.cvss_version}:${b.cvss_base_score} in [${all.join(' ')}]`);
}

console.log('--- the score miner is unchanged');
const s1 = await cveScore({ cve_id: 'CVE-2021-44228' });
record('score route answer still leads with the score', s1.status === 200 && /^CVE-2021-44228 has a CVSS v3\.1 base score of 10\.0/.test(s1.body.answer) && s1.body.cvss_base_score === 10, (s1.body.answer || '').slice(0, 80));
await nvdSlot();
const s2 = await cveScore({ cve_id: 'CVE-2025-41000' });
record('score route still refuses a v4 only CVE', s2.status === 404 && s2.body.reason === 'only_older_score', s2.body.error || '');

console.log('--- server routes');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = 18000 + Math.floor(Math.random() * 1000);
const child = spawn(process.execPath, ['src/server.mjs'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
try {
  let list = null;
  for (let i = 0; i < 40 && !list; i++) { await sleep(250); try { list = await (await realFetch(`http://127.0.0.1:${port}/`)).json(); } catch {} }
  const eng = (list && list.engines) || [];
  record('server serves triage, score and cvss routes', ['/v1/cve/triage', '/v1/cve/score', '/v1/cve/cvss'].every((x) => eng.includes(x)), eng.filter((x) => x.includes('cve')).join(' '));
  const t = await (await realFetch(`http://127.0.0.1:${port}/v1/cve/triage?cve_id=CVE-2021-12`)).json();
  record('triage route answers through the server', t.reason === 'bad_id', JSON.stringify(t));
} finally { child.kill(); }

console.log('\nsample answers');
for (const r of [L.kev, L.v4, L.xz, L.low]) console.log(' ', r.body.answer);
const secs = (Date.now() - T0) / 1000;
record('NVD calls never exceeded 4 in any 30 seconds', nvdLog.every((t) => nvdLog.filter((u) => u >= t && u < t + 30000).length <= 4), `${nvdLog.length} NVD calls`);
console.log(`\nWhole run ${secs.toFixed(0)}s. ${good} of ${n} behaved as expected`);
process.exit(good === n ? 0 : 1);
