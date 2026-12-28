// Real run test of every route. Starts dev.mjs on a free port as a child process, calls the routes with real
// inputs (the footprint route reaches the live miners), checks the contract shapes, stops the child by PID.
// Usage: node test/api.mjs
import { spawn, execSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, total = 0;
function check(name, cond, extra = '') { total++; if (cond) passed++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); return !!cond; }
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const isStr = (x) => typeof x === 'string' && x.length > 0;
const isIso = (x) => isStr(x) && !isNaN(Date.parse(x)) && /^\d{4}-\d\d-\d\dT/.test(x);
const nul = (x, f) => x === null || f(x);
const isPlainSentence = (s, allowDigits = false) => isStr(s) && /[.!?]$/.test(s) && !/[.!?]\s+\S/.test(s) && !/\b(error|exception|stack|undefined|null|ECONN|ENOTFOUND|TypeError|status \d|code \d|HTTP \d)\b/i.test(s) && !/\s[-–—]\s|[–—]/.test(s) && (allowDigits || !/\d{3}/.test(s));

const free = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const port = await free();
const child = spawn(process.execPath, ['dev.mjs'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', () => {}); child.stderr.on('data', () => {});
const stop = () => { try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }); } catch (e) { try { process.kill(child.pid); } catch (e2) { /* gone */ } } };
process.on('exit', stop);
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/replay'); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
console.log(`dev server pid ${child.pid} on port ${port}`);

async function get(p) {
  const t = Date.now();
  const r = await fetch(base + p);
  let body = null; try { body = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body, ms: Date.now() - t, cache: r.headers.get('cache-control') };
}
const errorOk = (name, r, status) => { check(`${name}: status ${status}`, r.status === status, 'got ' + r.status); check(`${name}: one plain sentence`, r.body && Object.keys(r.body).length === 1 && isPlainSentence(r.body.error), r.body && r.body.error); };
const hqOk = (h) => h === null || (typeof h === 'object' && isStr(h.state) && nul(h.city, isStr) && nul(h.lat, isNum) && nul(h.lon, isNum) && ((h.lat === null) === (h.lon === null)));
const proofOk = (p) => p && isStr(p.record) && isStr(p.name) && isStr(p.value);

try {
  // ---- map
  const map = await get('/api/map');
  const m = map.body || {};
  check('map: 200', map.status === 200);
  check('map: cache header', map.cache === 'public, s-maxage=3600, stale-while-revalidate=86400', map.cache);
  check('map: read_at and totals', isIso(m.read_at) && isNum(m.totals && m.totals.companies) && isNum(m.totals && m.totals.market_cap_aud) && m.totals.companies === (m.companies || []).length);
  check('map: every company has the contract fields', (m.companies || []).length > 150 && m.companies.every((c) => isStr(c.symbol) && isStr(c.name) && isStr(c.industry) && isNum(c.market_cap_aud) && nul(c.domain, isStr) && hqOk(c.hq) && c.on && ['front', 'dns', 'mail'].every((r) => Array.isArray(c.on[r]))));
  check('map: head offices are real and mostly mapped', m.companies.filter((c) => c.hq && c.hq.lat !== null).length > 150, m.companies.filter((c) => c.hq && c.hq.lat !== null).length + ' mapped');
  check('map: providers have roles, counts, sorted largest first', (m.providers || []).length >= 20 && m.providers.every((p, i, a) => isStr(p.id) && isStr(p.name) && isNum(p.companies) && isNum(p.market_cap_aud) && ['front', 'dns', 'mail'].every((r) => p.roles[r] === null || (isNum(p.roles[r].companies) && isNum(p.roles[r].market_cap_aud))) && (i === 0 || a[i - 1].market_cap_aud >= p.market_cap_aud)));
  check('map: every provider id used by a company is in the providers list', m.companies.every((c) => ['front', 'dns', 'mail'].every((r) => c.on[r].every((id) => m.providers.some((p) => p.id === id)))));

  // ---- provider
  for (const [role, pid] of [['any', 'cloudflare'], ['front', 'cloudflare'], ['dns', 'cloudflare'], ['mail', 'proofpoint']]) {
    const r = await get(`/api/provider?id=${pid}${role === 'any' ? '' : '&role=' + role}`);
    const b = r.body || {};
    check(`provider ${pid} ${role}: shape`, r.status === 200 && b.provider && b.provider.id === pid && isStr(b.provider.name) && b.role === role && isIso(b.read_at) && isNum(b.totals.companies) && b.totals.companies === b.companies.length && isNum(b.totals.market_cap_aud) && b.totals.share_of_market > 0 && b.totals.share_of_market <= 1 && Array.isArray(b.by_state) && b.by_state.every((s) => isStr(s.state) && isNum(s.companies) && isNum(s.market_cap_aud)));
    check(`provider ${pid} ${role}: companies shape, proof, largest first`, b.companies.length > 0 && b.companies.every((c, i, a) => isStr(c.symbol) && isStr(c.name) && isStr(c.industry) && isNum(c.market_cap_aud) && Array.isArray(c.roles) && c.roles.length > 0 && proofOk(c.proof) && hqOk(c.hq) && (i === 0 || a[i - 1].market_cap_aud >= c.market_cap_aud)));
    check(`provider ${pid} ${role}: cache header`, r.cache === 'public, s-maxage=3600, stale-while-revalidate=86400');
  }
  errorOk('provider unknown id', await get('/api/provider?id=nosuchprovider'), 404);
  errorOk('provider no id', await get('/api/provider'), 400);
  errorOk('provider bad role', await get('/api/provider?id=cloudflare&role=sideways'), 400);

  // ---- replay
  const rp = await get('/api/replay?case=hwl'); const b = rp.body || {};
  check('replay: 200 and cache', rp.status === 200 && rp.cache === 'public, s-maxage=3600, stale-while-revalidate=86400');
  check('replay: case', b.case && b.case.id === 'hwl' && isStr(b.case.title) && b.case.hacked_on === '2023-04-28' && b.case.official_count_on === '2023-09-18' && b.case.official_names_on === '2023-12-21' && isStr(b.case.summary));
  check('replay: records', b.records && ['contracts', 'suppliers', 'buyers', 'value_aud'].every((k) => isNum(b.records[k])) && /^\d{4}-\d\d-\d\d$/.test(b.records.from) && /^\d{4}-\d\d-\d\d$/.test(b.records.to));
  check('replay: score agrees with the lists', b.score && b.score.named === b.named.length && b.score.official === b.official.count && b.score.found === b.official.found.length && b.score.marked_live === b.named.filter((n) => n.running_on_day).length && b.score.live_right === b.named.filter((n) => n.running_on_day && n.on_official_list).length, JSON.stringify(b.score));
  check('replay: named shape, largest first', b.named.every((n, i, a) => isStr(n.agency) && isNum(n.contracts) && isNum(n.value_aud) && typeof n.running_on_day === 'boolean' && typeof n.on_official_list === 'boolean' && (i === 0 || a[i - 1].value_aud >= n.value_aud)));
  check('replay: official found and not found add up', b.official.found.length + b.official.not_found.length === b.official.count && isStr(b.official.source));
  check('replay: others', b.others.length >= 3 && b.others.every((o) => isStr(o.supplier) && isNum(o.agencies) && isNum(o.value_aud)));
  errorOk('replay unknown case', await get('/api/replay?case=nope'), 404);

  // ---- incidents
  const inc = await get('/api/incidents'); const ib = inc.body || {};
  check('incidents: 200 and cache', inc.status === 200 && inc.cache === 'public, s-maxage=300', inc.status + ' ' + inc.cache);
  check('incidents: feeds counted', isIso(ib.read_at) && isNum(ib.feeds_read) && isNum(ib.feeds_total) && ib.feeds_read > 0 && ib.feeds_read <= ib.feeds_total, `${ib.feeds_read} of ${ib.feeds_total} feeds`);
  const incOk = (i, resolved) => isStr(i.id) && i.provider && isStr(i.provider.id) && isStr(i.title) && isStr(i.status) && isIso(i.started_at) && isIso(i.updated_at) && isStr(i.url) && Array.isArray(i.components) && [true, false, null].includes(i.touches_australia) && i.exposure && isNum(i.exposure.companies) && isNum(i.exposure.market_cap_aud) && (!resolved || (isIso(i.resolved_at) && nul(i.minutes, isNum)));
  check('incidents: open shape', Array.isArray(ib.open) && ib.open.every((i) => incOk(i, false)), ib.open.length + ' open');
  check('incidents: recent shape, newest first, at most 30', Array.isArray(ib.recent) && ib.recent.length > 0 && ib.recent.length <= 30 && ib.recent.every((i, k, a) => incOk(i, true) && (k === 0 || Date.parse(a[k - 1].started_at) >= Date.parse(i.started_at))), ib.recent.length + ' recent');
  const ROLE3 = ['front', 'dns', 'mail'];
  check('incidents: every incident says which roles it touched', [...ib.open, ...ib.recent].every((x) => Array.isArray(x.touches) && x.touches.every((r) => ROLE3.includes(r)) && (x.touches.length ? x.touched && isNum(x.touched.companies) && isNum(x.touched.market_cap_aud) : x.touched === null)), 'open and recent');
  check('incidents: felt holds only incidents that touched a role, newest first, at most 40', Array.isArray(ib.felt) && ib.felt.length <= 40 && ib.felt.every((x, k, a) => x.touches.length > 0 && x.touched && x.touched.companies > 0 && [true, false, null].includes(x.touches_australia) && (k === 0 || Date.parse(a[k - 1].started_at) >= Date.parse(x.started_at))), (ib.felt || []).length + ' felt');
  check('incidents: a side system touches nothing', [...ib.open, ...ib.recent].filter((x) => /support|billing|dashboard|advisory/i.test(x.title)).every((x) => x.touches.length === 0), 'titles about support, billing, dashboards, advisories');

  // ---- board
  const bd = await get('/api/board'); const bb = bd.body || {};
  check('board: 200 and cache', bd.status === 200 && bd.cache === 'public, s-maxage=600', bd.status + ' ' + bd.cache);
  check('board: totals agree with the rows', bb.totals && bb.totals.registered === bb.miners.length && bb.miners.length >= 17 && bb.totals.active === bb.miners.filter((x) => x.status === 'active').length && bb.totals.rounds_scored === bb.miners.reduce((a, x) => a + (x.rounds || 0), 0) && isNum(bb.totals.answers_right), JSON.stringify(bb.totals));
  check('board: miner rows', bb.miners.every((x) => /^backcast-/.test(x.slug) && isStr(x.name) && isStr(x.topic) && isNum(x.registration_id) && ['active', 'in line', null].includes(x.status) && nul(x.rounds, isNum) && nul(x.average, (a) => isNum(a) && a >= 0 && a <= 1) && nul(x.full_marks, isNum) && nul(x.half_or_better, isNum) && nul(x.firsts, isNum) && nul(x.best, isNum) && nul(x.last_round, isNum) && nul(x.last_score, isNum) && isPlainSentence(x.answers)));
  check('board: every miner has a plain name and its page on the network', bb.miners.every((x) => isStr(x.short_name) && !/backcast/i.test(x.short_name) && x.name === 'Backcast ' + x.short_name && x.network_url === 'https://anjoman.ai/dashboard/explore/miners/' + x.slug));
  check('board: every miner status was read', bb.miners.every((x) => x.status !== null), bb.miners.filter((x) => x.status === null).length + ' unread');

  // ---- company
  const answeredBy = (a) => a && /^backcast-/.test(a.miner) && isStr(a.name) && !/backcast/i.test(a.name) && isStr(a.topic) && ['direct', 'telegraph'].includes(a.via) && isNum(a.ms) && (a.via === 'telegraph' ? (a.cost_usd === null || isNum(a.cost_usd)) : a.cost_usd === null);
  for (const sym of ['BHP', 'WOW', 'NEM', 'tls']) {
    const r = await get('/api/company?symbol=' + sym); const c = r.body || {};
    check(`company ${sym}: shape`, r.status === 200 && c.symbol === sym.toUpperCase() && isStr(c.name) && isStr(c.industry) && nul(c.domain, isStr) && hqOk(c.hq) && 'price' in c && 'market_value' in c && 'storm' in c && 'power' in c && Array.isArray(c.stands_on), r.ms + ' ms');
    check(`company ${sym}: price and market value answered by a miner`, c.price && isNum(c.price.aud) && isStr(c.price.as_of) && answeredBy(c.price.answered_by) && c.market_value && isNum(c.market_value.usd) && isNum(c.market_value.aud) && answeredBy(c.market_value.answered_by));
    check(`company ${sym}: storm and power are answered or null, never a guess`, nul(c.storm, (s) => isNum(s.risk_score) && isStr(s.risk_level) && isNum(s.window_hours) && answeredBy(s.answered_by)) && nul(c.power, (p) => isStr(p.zone) && isNum(p.usd_per_mwh) && isIso(p.interval_start) && answeredBy(p.answered_by)));
    check(`company ${sym}: stands_on lines`, c.stands_on.length > 0 && c.stands_on.every((l) => ['front', 'dns', 'mail'].includes(l.role) && isStr(l.role_label) && l.provider && isStr(l.provider.id) && isPlainSentence(l.detail, true) && proofOk(l.proof)));
  }
  errorOk('company unknown symbol', await get('/api/company?symbol=ZZZZ'), 404);
  errorOk('company no symbol', await get('/api/company'), 400);

  // ---- footprint
  const timings = [];
  const fpOk = (f, domain) => f && f.domain === domain && isIso(f.read_at) && (f.company === null || (isStr(f.company.symbol) && isStr(f.company.name) && isNum(f.company.market_cap_aud))) && Array.isArray(f.stands_on) && f.stands_on.length > 0 && f.stands_on.every((l) => ['front', 'dns', 'mail', 'certificate', 'mail_rules'].includes(l.role) && isStr(l.role_label) && (l.provider === null || (isStr(l.provider.id) && isStr(l.provider.name))) && isPlainSentence(l.detail, true) && proofOk(l.proof) && answeredBy(l.answered_by) && nul(l.also_on, (a) => isNum(a.companies) && isNum(a.market_cap_aud))) && f.asks && isNum(f.asks.total) && isNum(f.asks.answered) && isNum(f.asks.ms) && f.asks.answered <= f.asks.total && Array.isArray(f.replays) && f.replays.length <= 5 && f.replays.every((p, i, a) => p.provider && isStr(p.provider.id) && isStr(p.title) && isIso(p.started_at) && nul(p.minutes, isNum) && isStr(p.url) && (i === 0 || Date.parse(a[i - 1].started_at) >= Date.parse(p.started_at)));
  const cases = [
    ['bhp.com', 'bhp.com', 'BHP'], ['commbank.com.au', 'commbank.com.au', 'CBA'], ['woolworths.com.au', 'woolworths.com.au', null], ['telstra.com.au', 'telstra.com.au', 'TLS'],
    ['a link', 'https://www.Telstra.com.au/support?x=1#top', 'telstra.com.au', 'TLS'], ['an email address', 'Someone.Name@CommBank.com.au', 'commbank.com.au', 'CBA'],
    ['upper case with a trailing dot', 'WWW.BHP.COM.', 'bhp.com', 'BHP'], ['a non listed domain', 'github.com', 'github.com', null],
  ];
  for (const c of cases) {
    const label = c.length === 3 ? c[0] : c[0], input = c.length === 3 ? c[0] : c[1], domain = c.length === 3 ? c[1] : c[2], sym = c.length === 3 ? c[2] : c[3];
    const r = await get('/api/footprint?domain=' + encodeURIComponent(input)); const f = r.body || {};
    timings.push(`${domain} ${r.ms} ms`);
    check(`footprint ${label}: 200`, r.status === 200, r.status + (r.body && r.body.error ? ' ' + r.body.error : ''));
    check(`footprint ${label}: contract shape`, fpOk(f, domain));
    check(`footprint ${label}: company ${sym || 'not in the list'}`, sym ? f.company && f.company.symbol === sym : f.company === null, f.company && f.company.symbol);
    check(`footprint ${label}: front, dns and mail lines read`, ['front', 'dns', 'mail'].every((role) => (f.stands_on || []).some((l) => l.role === role)), (f.stands_on || []).map((l) => l.role + ':' + (l.provider ? l.provider.id : '-')).join(' '));
    check(`footprint ${label}: under 5 seconds`, r.ms < 5000 && f.asks && f.asks.ms < 5000, r.ms + ' ms, asks ' + (f.asks && f.asks.ms));
    check(`footprint ${label}: cache header`, r.cache === 'public, s-maxage=1800');
  }
  console.log('footprint timings: ' + timings.join(', '));
  const bhp = (await get('/api/footprint?domain=bhp.com')).body;
  check('footprint bhp.com: names the providers the dataset names', bhp.stands_on.find((l) => l.role === 'dns').provider.id === 'cloudflare' && bhp.stands_on.find((l) => l.role === 'mail').provider.id === 'proofpoint' && bhp.stands_on.find((l) => l.role === 'front').provider.id === 'akamai');
  errorOk('footprint nonsense text', await get('/api/footprint?domain=' + encodeURIComponent('hello there, how are you?')), 400);
  errorOk('footprint no domain given', await get('/api/footprint'), 400);
  errorOk('footprint a number', await get('/api/footprint?domain=12345'), 400);
  errorOk('footprint an address with no dot', await get('/api/footprint?domain=localhost'), 400);
  errorOk('footprint a domain that does not exist', await get('/api/footprint?domain=this-name-does-not-exist-zzq81.com'), 404);

  // ---- detonate (simulation), calls and scoreboard
  const dt = await get('/api/detonate?provider=cloudflare&roles=front,dns&impact=major'); const db = dt.body || {};
  check('detonate: 200, labelled simulation, cache', dt.status === 200 && db.label === 'simulation' && isPlainSentence(db.words) && dt.cache === 'public, s-maxage=600', dt.ms + ' ms');
  check('detonate: chain levels with records and labels', db.chain && db.chain.levels.length >= 2 && db.chain.levels[1].companies > 0 && db.chain.levels.flatMap((L) => L.links).every((l) => proofOk(l.record) && ['confirmed', 'estimate', 'projection', 'simulation', 'unknown'].includes(l.label)) && isPlainSentence(db.chain.stopped, true));
  check('detonate: would call restore and dark, each a simulation with a probability', Array.isArray(db.would_call) && db.would_call.some((c) => c.type === 'restore') && db.would_call.some((c) => c.type === 'dark') && db.would_call.every((c) => c.label === 'simulation' && c.kind === 'simulation' && c.probability > 0 && c.probability < 1 && isIso(c.deadline)));
  errorOk('detonate no provider', await get('/api/detonate'), 400);
  errorOk('detonate unknown provider', await get('/api/detonate?provider=nosuch'), 404);
  errorOk('detonate bad role', await get('/api/detonate?provider=cloudflare&roles=sideways'), 400);
  errorOk('detonate bad impact', await get('/api/detonate?provider=cloudflare&impact=apocalyptic'), 400);
  if (!process.env.CASCADE_URL) errorOk('calls without the worker', await get('/api/calls'), 503);
  const sbd = await get('/api/scoreboard'); const sbb = sbd.body || {};
  check('scoreboard: backtest always there, live or a plain sentence', sbd.status === 200 && sbb.backtest && sbb.backtest.label === 'backtest' && isNum(sbb.backtest.score.overall.brier) && isNum(sbb.backtest.score.overall.baseline_brier) && (sbb.live || isPlainSentence(sbb.live_words)));

  // ---- unknown route
  errorOk('unknown route', await get('/api/nothing'), 404);
} catch (e) {
  check('test run finished without a crash', false, e && e.message);
} finally {
  stop();
}
console.log(`\n${passed} of ${total}`);
process.exit(passed === total ? 0 : 1);
