// Backcast Cascade worker. Runs on its own (start command: node src/cascade/worker.mjs), never inside the miner service.
// Every few minutes it reads the providers' status feeds and:
//   1. writes a dated call set the first time it sees a new open incident that touches a role companies lean on
//      (the chain it rests on is stored beside it, and the new calls are anchored in one Merkle root);
//   2. checks the websites named in open dark calls through the uptime miner, every 5 minutes while the incident is open
//      and once after;
//   3. resolves calls from the feed and the checks, writing each outcome once.
// Everything goes to an append only log in CASCADE_DATA_DIR (default ./data/cascade). It also serves the log over HTTP.
// Env: PORT, CASCADE_DATA_DIR, CASCADE_EVERY_MS (default 150000), CASCADE_ONCE=1 (one pass, then exit),
//      CASCADE_ANCHOR=sepolia with TELEGRAPH_PAYER_KEY to publish anchors (off by default), BACKCAST_MINER_BASE.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getIncidents } from '../../app/lib/incidents.mjs';
import { asx, ROLES } from '../../app/lib/asx.mjs';
import { askMiner, answeredBy } from '../../app/lib/ask.mjs';
import { buildChain } from '../../app/lib/cascade/chain.mjs';
import { makeCalls, darkCandidates, rules } from '../../app/lib/cascade/calls.mjs';
import { resolveRestore, resolveDark, scoreboard } from '../../app/lib/cascade/check.mjs';
import { openStore, verifyCalls } from '../../app/lib/cascade/store.mjs';
import { anchorRecord, publishAnchor, verifyAnchor } from '../../app/lib/cascade/anchor.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = process.env.CASCADE_DATA_DIR || path.join(here, '..', '..', 'data', 'cascade');
const EVERY = Number(process.env.CASCADE_EVERY_MS || 150000);
const PORT = Number(process.env.PORT || 8090);
const ONCE = process.env.CASCADE_ONCE === '1';
const store = openStore(DIR);
const started = new Date().toISOString();
const state = { ticks: 0, last_tick: null, last_tick_ms: null, busy: false, last_error: null };
const log = (msg, extra = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));
const MIN = 60000;
const REGION = /\b(?:us|eu|ap|ca|sa|me|af|il|mx)-(?:north|south|east|west|central|northeast|southeast|northwest|southwest)-\d\b/i;

async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k]); } })); }

// What the log knows about each incident with calls: { resolved_at, last_seen_open_at, first_seen_gone_at }
function observations() {
  const obs = new Map();
  for (const s of store.read('seen')) {
    const o = obs.get(s.incident_id) || { resolved_at: null, last_seen_open_at: null, first_seen_gone_at: null };
    if (s.state === 'resolved' && !o.resolved_at) o.resolved_at = s.resolved_at;
    if (s.state === 'open' && !o.first_seen_gone_at) o.last_seen_open_at = s.at;
    if (s.state === 'gone' && !o.first_seen_gone_at) o.first_seen_gone_at = s.at;
    obs.set(s.incident_id, o);
  }
  return obs;
}
const endOf = (o) => (o ? o.resolved_at || o.first_seen_gone_at || null : null);

async function tick() {
  if (state.busy) return;
  state.busy = true;
  const t0 = Date.now();
  const now = () => new Date().toISOString();
  try {
    const g = await getIncidents();
    if (g.feeds_read === 0) { log('no feed answered; nothing observed this pass'); return; }
    const byId = new Map(g.all.map((i) => [i.id, i]));
    const providersRead = new Set(g.all.map((i) => i.provider.id));
    let calls = store.read('calls');
    const outcomes = new Map(store.read('outcomes').map((o) => [o.call_id, o]));
    const withCalls = new Set(calls.map((c) => c.incident.id));
    const openCalls = calls.filter((c) => !outcomes.has(c.id));

    // 1. observe the incidents that have open calls
    const prevObs = observations();
    for (const id of new Set(openCalls.map((c) => c.incident.id))) {
      const inc = byId.get(id), o = prevObs.get(id);
      if (o && (o.resolved_at || o.first_seen_gone_at)) continue;
      if (inc && inc.resolved_at) store.append('seen', { incident_id: id, at: now(), state: 'resolved', resolved_at: inc.resolved_at });
      else if (inc) store.append('seen', { incident_id: id, at: now(), state: 'open', status: inc.status });
      else if (providersRead.has(id.split(':')[0])) store.append('seen', { incident_id: id, at: now(), state: 'gone' });
    }

    // 2. new incidents: write the call set
    const T = rules().trigger;
    const fresh = g.all.filter((i) => !i.resolved_at && i.touches.length && i.touches_australia !== false && i.started_at && Date.now() - Date.parse(i.updated_at || i.started_at) <= T.updated_within_hours * 3600000 && !withCalls.has(i.id));
    const anchor_id = 'a-' + now().replace(/[-:TZ.]/g, '').slice(0, 14);
    const written = [];
    for (const inc of fresh) {
      const region = ((inc.title + ' ' + inc.components.join(' ')).match(REGION) || [null])[0];
      const chain = await buildChain({ provider: inc.provider.id, region, roles: inc.touches }, { recheck: 10, money: 8 });
      const baseline = {};
      await pool(darkCandidates(chain, asx()), 5, async (c) => {
        const r = await askMiner('backcast-uptime', { url: c.url }, { timeoutMs: 15000 });
        if (r.ok && r.body && typeof r.body.up === 'boolean') baseline[c.symbol] = { up: r.body.up, status_code: r.body.status_code, checked_at: r.body.checked_at, answered_by: answeredBy('backcast-uptime', r) };
      });
      const made = makeCalls({ incident: inc, chain, history: g.all, asxData: asx(), baseline, now: now() });
      const sealed = store.appendCalls(made.calls, { anchor_id });
      store.append('chains', { incident_id: inc.id, at: now(), call_ids: sealed.map((c) => c.id), skipped: made.skipped, chain });
      store.append('seen', { incident_id: inc.id, at: now(), state: 'open', status: inc.status });
      written.push(...sealed);
      log('calls written', { incident: inc.id, calls: sealed.length, skipped: made.skipped.length });
    }
    if (written.length) {
      const prev = store.read('anchors').slice(-1)[0];
      const rec = anchorRecord(anchor_id, written, prev ? prev.root : null);
      rec.publish = await publishAnchor(rec.root);
      store.append('anchors', rec);
      log('anchor', { anchor_id, root: rec.root, published: rec.publish.published });
    }

    // 3. live checks for open dark calls
    calls = store.read('calls');
    const obs = observations();
    const checks = store.read('checks');
    const lastCheck = new Map();
    for (const c of checks) lastCheck.set(c.call_id, c);
    const D = rules().dark;
    const due = calls.filter((c) => c.type === 'dark' && !outcomes.has(c.id)).filter((c) => {
      const end = Math.min(Date.parse(c.deadline), endOf(obs.get(c.incident.id)) ? Date.parse(endOf(obs.get(c.incident.id))) : Infinity);
      const last = lastCheck.get(c.id);
      if (Date.now() <= end) return !last || Date.now() - Date.parse(last.at) >= (D.check_every_minutes - 0.5) * MIN;
      return !checks.some((x) => x.call_id === c.id && Date.parse(x.at) > end); // the one check after
    });
    // One live read per address per pass, shared by every call that names it.
    const byUrl = new Map();
    for (const c of due) { if (!byUrl.has(c.url)) byUrl.set(c.url, []); byUrl.get(c.url).push(c); }
    await pool([...byUrl.keys()], 6, async (url) => {
      const r = await askMiner('backcast-uptime', { url }, { timeoutMs: 15000 });
      const ok = r.ok && r.body && typeof r.body.up === 'boolean';
      for (const c of byUrl.get(url)) store.append('checks', { call_id: c.id, url, at: ok ? r.body.checked_at : now(), up: ok ? r.body.up : null, status_code: ok ? r.body.status_code : null, error_kind: ok ? r.body.error_kind : null, response_ms: ok ? r.body.response_ms : null, answered_by: answeredBy('backcast-uptime', r), note: ok ? null : 'The uptime miner did not answer, so this check counts for nothing.' });
    });

    // 4. resolve
    const allChecks = store.read('checks');
    let resolved = 0;
    for (const c of store.read('calls')) {
      if (outcomes.has(c.id)) continue;
      const o = obs.get(c.incident.id) || {};
      const r = c.type === 'restore' ? resolveRestore(c, o, now()) : resolveDark(c, allChecks.filter((x) => x.call_id === c.id), endOf(o), now());
      if (!r) continue;
      store.append('outcomes', { call_id: c.id, call_hash: c.hash, resolved_at: now(), ...r });
      resolved++;
    }
    log('pass done', { new_incidents: fresh.length, calls_written: written.length, checks: byUrl.size, resolved, ms: Date.now() - t0 });
  } catch (e) {
    state.last_error = String(e && e.message || e).slice(0, 300);
    log('pass failed', { why: state.last_error });
  } finally {
    state.busy = false; state.ticks++; state.last_tick = new Date().toISOString(); state.last_tick_ms = Date.now() - t0;
  }
}

// ---------------------------------------------------------------- HTTP
const summary = (c, o) => ({
  id: c.id, type: c.type, claim: c.claim, probability: c.probability, created_at: c.created_at, deadline: c.deadline,
  incident: { id: c.incident.id, provider: c.incident.provider, title: c.incident.title, url: c.incident.url, impact: c.incident.impact },
  company: c.company || null, basis: c.basis.words,
  status: o ? o.status : 'open', outcome: o ? o.outcome : null, outcome_words: o ? o.words : null, resolved_at: o ? o.resolved_at : null,
  hash: c.hash, anchor_id: c.anchor_id,
});
function view() {
  const calls = store.read('calls');
  const outcomes = new Map(store.read('outcomes').map((o) => [o.call_id, o]));
  return { calls, outcomes };
}
const chainCache = new Map();
async function routes(p, q) {
  if (p === '/' || p === '/health') return [200, { ok: true, service: 'backcast-cascade', started, ...state, busy: undefined }];
  if (p === '/calls') {
    const { calls, outcomes } = view();
    let list = calls.map((c) => summary(c, outcomes.get(c.id))).reverse();
    if (q.status === 'open') list = list.filter((c) => c.status === 'open');
    else if (q.status === 'resolved') list = list.filter((c) => c.status !== 'open');
    if (q.type) list = list.filter((c) => c.type === q.type);
    if (q.incident) list = list.filter((c) => c.incident.id === q.incident);
    const limit = Math.min(500, Math.max(1, Number(q.limit) || 100));
    return [200, { read_at: new Date().toISOString(), totals: { calls: calls.length, open: calls.filter((c) => !outcomes.has(c.id)).length, resolved: outcomes.size }, log: verifyCalls(calls), calls: list.slice(0, limit) }];
  }
  const one = /^\/calls\/([a-z0-9-]+)$/.exec(p);
  if (one) {
    const { calls, outcomes } = view();
    const c = calls.find((x) => x.id === one[1]);
    if (!c) return [404, { error: 'There is no call with that id.' }];
    const chainRec = store.read('chains').find((x) => x.call_ids.includes(c.id)) || null;
    const anchor = store.read('anchors').find((a) => a.anchor_id === c.anchor_id) || null;
    const byId = new Map(calls.map((x) => [x.id, x]));
    return [200, { call: c, outcome: outcomes.get(c.id) || null, checks: store.read('checks').filter((x) => x.call_id === c.id), chain: chainRec ? chainRec.chain : null, skipped: chainRec ? chainRec.skipped : [], anchor: anchor ? { ...anchor, verified: verifyAnchor(anchor, byId) } : null }];
  }
  if (p === '/scoreboard') {
    const { calls, outcomes } = view();
    const pairs = calls.map((c) => ({ call: c, outcome: outcomes.get(c.id) || null }));
    const open = calls.filter((c) => !outcomes.has(c.id)).slice(-20).reverse().map((c) => summary(c, null));
    const recent = calls.filter((c) => outcomes.has(c.id)).sort((a, b) => Date.parse(outcomes.get(b.id).resolved_at) - Date.parse(outcomes.get(a.id).resolved_at)).slice(0, 20).map((c) => summary(c, outcomes.get(c.id)));
    return [200, { read_at: new Date().toISOString(), since: calls[0] ? calls[0].created_at : null, totals: { calls: calls.length, open: calls.length - outcomes.size, resolved: outcomes.size, incidents: new Set(calls.map((c) => c.incident.id)).size }, score: scoreboard(pairs), open, recent, log: verifyCalls(calls), anchors: store.read('anchors').length }];
  }
  if (p === '/anchors') {
    const byId = new Map(store.read('calls').map((x) => [x.id, x]));
    return [200, { anchors: store.read('anchors').map((a) => ({ ...a, verified: verifyAnchor(a, byId) })).reverse() }];
  }
  if (p === '/chain') {
    const provider = String(q.provider || '').toLowerCase();
    if (!provider || !asx().byProvider.has(provider)) return [400, { error: 'Name a provider we hold records for, such as cloudflare.' }];
    const roles = q.roles ? String(q.roles).split(',').map((s) => s.trim().toLowerCase()).filter((r) => ROLES.includes(r)) : null;
    const k = [provider, q.region || '', (roles || []).join(',')].join('|');
    const hit = chainCache.get(k);
    if (hit && Date.now() - hit.at < 10 * MIN) return [200, hit.chain];
    const chain = await buildChain({ provider, region: q.region || null, roles }, { recheck: 10, money: 8 });
    chainCache.set(k, { at: Date.now(), chain });
    return [200, chain];
  }
  return [404, { error: 'No such route.' }];
}

if (ONCE) {
  await tick();
  log('one pass finished', { dir: DIR });
} else {
  http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    let status = 200, body;
    if (req.method !== 'GET' && req.method !== 'HEAD') [status, body] = [405, { error: 'Only GET is supported.' }];
    else {
      try { [status, body] = await routes(p, Object.fromEntries(url.searchParams)); }
      catch (e) { log('route failed', { p, why: String(e && e.message || e).slice(0, 200) }); [status, body] = [500, { error: 'Something went wrong on our side. Please try again.' }]; }
    }
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': status === 200 ? 'public, max-age=30' : 'no-store' });
    res.end(JSON.stringify(body));
  }).listen(PORT, () => log('cascade worker listening', { port: PORT, dir: DIR, every_ms: EVERY }));
  await tick();
  setInterval(tick, EVERY);
}
