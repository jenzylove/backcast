// Tests of the Cascade loop from fixed fixtures: the chain, the call maker, the checker (including could not be checked),
// the Brier score and its baseline, the append only log, the anchor, and the worker's HTTP routes on a fixture log.
// No miner is asked: a stand in answers. Usage: node test/cascade.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildChain } from '../lib/cascade/chain.mjs';
import { makeCalls, restoreRate, darkProbability, canonical, hashCall, sealCall, rules } from '../lib/cascade/calls.mjs';
import { resolveRestore, resolveDark, scoreboard } from '../lib/cascade/check.mjs';
import { openStore, verifyCalls } from '../lib/cascade/store.mjs';
import { merkleRoot, anchorRecord, verifyAnchor, publishAnchor, anchorData } from '../lib/cascade/anchor.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, total = 0;
function check(name, cond, extra = '') { total++; if (cond) passed++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); return !!cond; }
const near = (a, b, e = 1e-9) => Math.abs(a - b) < e;
const plain = (s) => typeof s === 'string' && /[.]$/.test(s) && !/[\u2013\u2014]|\s-\s/.test(s);

// ---------------------------------------------------------------- fixtures
const READ = '2026-12-01T00:00:00.000Z';
const co = (symbol, cap, on, proof, domain) => ({ symbol, name: symbol + ' Ltd', industry: 'Test', market_cap_aud: cap, domain: domain || symbol.toLowerCase() + '.com.au', on, proof, hq: null });
const NS = (d, v) => ({ record: 'NS', name: d, value: v });
const ASX = {
  read_at: READ, method: 'fixture',
  providers: [{ id: 'cloudflare', name: 'Cloudflare' }, { id: 'aws', name: 'Amazon Web Services' }, { id: 'akamai', name: 'Akamai' }, { id: 'route53', name: 'Amazon Route 53' }],
  companies: [
    co('AAA', 900, { front: ['cloudflare'], dns: ['cloudflare'], mail: [] }, { front: { cloudflare: { record: 'CNAME', name: 'www.aaa.com.au', value: 'www.aaa.com.au.cdn.cloudflare.net' } }, dns: { cloudflare: NS('aaa.com.au', 'kia.ns.cloudflare.com') }, mail: {} }),
    co('BBB', 800, { front: ['akamai'], dns: ['cloudflare', 'route53'], mail: [] }, { front: { akamai: { record: 'CNAME', name: 'www.bbb.com.au', value: 'www.bbb.com.au.edgekey.net' } }, dns: { cloudflare: NS('bbb.com.au', 'a.ns.cloudflare.com'), route53: NS('bbb.com.au', 'ns-1.awsdns-01.org') }, mail: {} }),
    co('CCC', 700, { front: ['akamai'], dns: ['route53'], mail: [] }, { front: { akamai: { record: 'CNAME', name: 'www.ccc.com.au', value: 'x.edgekey.net' } }, dns: { route53: NS('ccc.com.au', 'ns-2.awsdns-02.org') }, mail: {} }),
    co('DDD', 600, { front: ['aws'], dns: ['route53'], mail: [] }, { front: { aws: { record: 'A', name: 'www.ddd.com.au', value: '3.24.0.1' } }, dns: { route53: NS('ddd.com.au', 'ns-3.awsdns-03.org') }, mail: {} }),
    co('EEE', 500, { front: ['akamai'], dns: ['route53'], mail: [] }, { front: { akamai: { record: 'CNAME', name: 'www.eee.com.au', value: 'y.edgekey.net' } }, dns: { route53: NS('eee.com.au', 'ns-4.awsdns-04.org') }, mail: {} }),
  ],
};
const hop = (record, name, value, node) => ({ record, name, value, node, answered_by: { miner: 'backcast-dns', via: 'direct', receipt: null } });
const VEND = {
  read_at: '2026-12-02T00:00:00.000Z', method: 'fixture',
  companies: [
    // CCC careers -> Workday tenant -> Workday pool -> Cloudflare: Workday at level 1, CCC at level 2
    { symbol: 'CCC', domain: 'ccc.com.au', spf: [], paths: [{ use: 'careers', name: 'careers.ccc.com.au', hops: [hop('CNAME', 'careers.ccc.com.au', 'ccc.wd3.myworkdayjobs.com', { kind: 'vendor', id: 'workday' }), hop('CNAME', 'ccc.wd3.myworkdayjobs.com', 'pool.myworkdayjobs.com', { kind: 'vendor', id: 'workday' }), hop('CNAME', 'pool.myworkdayjobs.com', 'pool.cdn.cloudflare.net', { kind: 'provider', id: 'cloudflare' })] }] },
    // EEE investors -> Q4 -> Okta (made up order to get two vendors) -> Cloudflare: level 1 Okta, level 2 Marketo, level 3 EEE
    { symbol: 'EEE', domain: 'eee.com.au', spf: [{ include: 'mail.sendgrid.net', via: 'eee.com.au', node: { kind: 'vendor', id: 'sendgrid' }, record: { record: 'SPF', name: 'eee.com.au', value: 'include:mail.sendgrid.net' } }],
      paths: [{ use: 'investors', name: 'investors.eee.com.au', hops: [hop('CNAME', 'investors.eee.com.au', 'eee.mktoweb.com', { kind: 'vendor', id: 'marketo' }), hop('CNAME', 'eee.mktoweb.com', 'eee.okta.com', { kind: 'vendor', id: 'okta' }), hop('A', 'eee.okta.com', '104.16.1.1', { kind: 'provider', id: 'cloudflare' })] }] },
    // DDD shop on AWS in another region: dropped when the region is asked
    { symbol: 'DDD', domain: 'ddd.com.au', spf: [], paths: [{ use: 'shop', name: 'shop.ddd.com.au', hops: [hop('A', 'shop.ddd.com.au', '52.0.0.1', { kind: 'provider', id: 'aws', region: 'us-east-1' })] }] },
  ],
  vendor_dns: [{ vendor: 'sendgrid', domain: 'sendgrid.net', ns: ['kia.ns.cloudflare.com'], on: ['cloudflare'], proof: { cloudflare: NS('sendgrid.net', 'kia.ns.cloudflare.com') }, answered_by: { miner: 'backcast-dns', via: 'direct' } }],
};
// The stand in for askMiner: AAA's records still show Cloudflare, BBB's name servers moved away, market value for AAA.
const asked = [];
async function ask(slug, params) {
  asked.push([slug, params]);
  if (slug === 'backcast-dns' && params.name === 'aaa.com.au' && params.record_type === 'NS') return { ok: true, via: 'direct', ms: 5, body: { records: [{ host: 'kia.ns.cloudflare.com' }] } };
  if (slug === 'backcast-dns' && params.name === 'www.aaa.com.au' && params.record_type === 'A') return { ok: true, via: 'direct', ms: 5, body: { alias_of: 'www.aaa.com.au.cdn.cloudflare.net', records: [{ address: '104.16.1.1' }] } };
  if (slug === 'backcast-dns' && params.name === 'bbb.com.au' && params.record_type === 'NS') return { ok: true, via: 'direct', ms: 5, body: { records: [{ host: 'ns-1.awsdns-01.org' }] } };
  if (slug === 'backcast-cap' && /^AAA Ltd/.test(params.asset)) return { ok: true, via: 'telegraph', ms: 5, cost_usd: 0.01, receipt: '0x' + 'a'.repeat(64), body: { market_cap_usd: 600, metrics: 'Market capitalisation 950 Australian dollars', as_of: '2026-12-27T00:00:00Z' } };
  return { ok: false, via: 'direct', ms: 1, body: null };
}
const answeredBy = (slug, r) => ({ miner: slug, via: r.via, ms: r.ms, cost_usd: r.cost_usd ?? null, receipt: r.receipt ?? null });
const data = { asx: { ...ASX, byProvider: new Map(ASX.providers.map((p) => [p.id, p])) }, vendors: VEND };
const NOW = '2026-12-27T10:00:00.000Z';

// ---------------------------------------------------------------- chain
const ch = await buildChain({ provider: 'cloudflare', roles: ['front', 'dns'] }, { data, ask, answeredBy, recheck: 10, money: 1, now: NOW });
const lvl = (k) => { for (const L of ch.levels) if (L.nodes.some((n) => (n.kind === 'company' ? 'company:' + n.symbol : n.kind + ':' + n.id) === k)) return L.level; return null; };
check('chain: level 0 is the provider', ch.levels[0].nodes.length === 1 && ch.levels[0].nodes[0].id === 'cloudflare');
check('chain: direct companies at level 1', lvl('company:AAA') === 1 && lvl('company:BBB') === 1);
check('chain: a vendor whose pool is on the provider is level 1, its customer level 2', lvl('vendor:workday') === 1 && lvl('company:CCC') === 2);
check('chain: two hops inside one vendor make one node, not a level', ch.levels[2].links.every((l) => l.from !== l.to) && ch.levels.flatMap((L) => L.links).every((l) => l.from !== l.to));
check('chain: goes on while records go on (vendor behind vendor, level 3)', lvl('vendor:okta') === 1 && lvl('vendor:marketo') === 2 && lvl('company:EEE') <= 3, `EEE at ${lvl('company:EEE')}`);
check('chain: a vendor whose name servers are on the provider pulls in the companies that use it', lvl('vendor:sendgrid') === 1 && ch.levels.flatMap((L) => L.links).some((l) => l.from === 'company:EEE' && l.to === 'vendor:sendgrid' && l.role === 'mail'));
check('chain: a company reached two ways keeps its nearest level', ch.levels.flatMap((L) => L.nodes).filter((n) => n.symbol === 'EEE').length === 1 && lvl('company:EEE') === 2);
check('chain: stops with a plain sentence', plain(ch.stopped) && /level \d/.test(ch.stopped), ch.stopped);
const links = ch.levels.flatMap((L) => L.links);
const aaaDns = links.find((l) => l.from === 'company:AAA' && l.role === 'dns');
check('chain: a link read again now and still there is confirmed, with the miner that answered', aaaDns.label === 'confirmed' && aaaDns.source.method === 'miner' && aaaDns.source.miner === 'backcast-dns');
const bbbDns = links.find((l) => l.from === 'company:BBB' && l.role === 'dns');
check('chain: a link whose record changed is unknown, with a note', bbbDns.label === 'unknown' && plain(bbbDns.note), bbbDns.note);
check('chain: links not read again are estimate with their read date', links.filter((l) => l.label === 'estimate').every((l) => /not read again now/.test(l.note)) && links.some((l) => l.label === 'estimate'));
check('chain: every link carries a record and a label from the list', links.every((l) => l.record && l.record.record && l.record.name && l.record.value && ['confirmed', 'estimate', 'projection', 'simulation', 'unknown'].includes(l.label)));
const aaa = ch.levels[1].nodes.find((n) => n.symbol === 'AAA');
check('chain: market value asked of the miner is confirmed, with receipt', aaa.market_value.label === 'confirmed' && aaa.market_value.aud === 950 && aaa.market_value.answered_by.receipt);
check('chain: other market values are estimates from the exchange list', ch.levels.flatMap((L) => L.nodes).filter((n) => n.kind === 'company' && n.symbol !== 'AAA').every((n) => n.market_value.label === 'estimate'));
check('chain: totals say value at stake, not a loss', /not a loss/.test(ch.totals.market_value_label) && ch.totals.market_value_aud === ch.levels.reduce((a, L) => a + L.market_value_aud, 0));
check('chain: notes say shared infrastructure is not causation', ch.notes.some((n) => /not causation/.test(n)));
const awsChain = await buildChain({ provider: 'aws', region: 'ap-southeast-2', roles: ['front'] }, { data, ask, answeredBy, recheck: 0, money: 0, now: NOW });
check('chain: a record in another region is left out', !awsChain.levels.flatMap((L) => L.nodes).some((n) => n.symbol === 'DDD' && n.level === 1 && awsChain.levels[1].links.some((l) => l.from === 'company:DDD' && /shop/.test(l.record.name))));
const noV = await buildChain({ provider: 'cloudflare', roles: ['front'] }, { data: { asx: data.asx, vendors: null }, ask, answeredBy, recheck: 0, money: 0, now: NOW });
check('chain: without vendor records it says so and stops at level 1', noV.levels.length === 2 && noV.notes.some((n) => /vendor records have not been built/.test(n)));

// ---------------------------------------------------------------- base rates and probabilities
const H = (id, prov, role, minutes, impact = 'major') => ({ id, provider: { id: prov }, touches: [role], impact, minutes, resolved_at: '2026-12-01T00:00:00Z' });
const hist = [...[10, 20, 30, 50, 70, 90, 200, 400, 600, 2000].map((m, i) => H('h' + i, 'cloudflare', 'front', m)), H('x1', 'akamai', 'front', 5)];
const r1 = restoreRate(hist, { provider: 'cloudflare', role: 'front', impact: 'major', age: 0, horizon: 60 });
check('restore rate: smoothed share resolved in time', r1.sample === 10 && r1.hits === 4 && near(r1.probability, 0.417), JSON.stringify(r1));
const r2 = restoreRate(hist, { provider: 'cloudflare', role: 'front', impact: 'major', age: 60, horizon: 60 });
check('restore rate: only incidents that had lasted as long count', r2.sample === 6 && r2.hits === 2 && near(r2.probability, 0.375), JSON.stringify(r2));
const r3 = restoreRate(hist, { provider: 'akamai', role: 'front', impact: 'major', age: 0, horizon: 60 });
check('restore rate: a thin group falls back to a wider one and says which', r3.tier === 'every provider, same role' && r3.sample === 11, r3.tier);
const d1 = darkProbability({ role: 'front', impact: 'major', secondProvider: false, touchesAustralia: true });
const d2 = darkProbability({ role: 'dns', impact: 'critical', secondProvider: true, touchesAustralia: false });
check('dark probability: base from the table', d1.probability === rules().dark.base.front.major && d1.applied.length === 0);
check('dark probability: modifiers multiply and are listed', near(d2.probability, Math.max(0.02, 0.4 * 0.3 * 0.5), 1e-3) && d2.applied.length === 2);

// ---------------------------------------------------------------- call maker
const inc = { id: 'cloudflare:abc', provider: { id: 'cloudflare', name: 'Cloudflare' }, title: 'Elevated errors in Sydney', started_at: '2026-12-27T09:50:00.000Z', impact: 'major', touches: ['front', 'dns'], touches_australia: true, url: 'https://www.cloudflarestatus.com/incidents/abc' };
const made = makeCalls({ incident: inc, chain: ch, history: hist, asxData: ASX, baseline: { AAA: { up: true, status_code: 200, checked_at: NOW }, BBB: { up: false, status_code: null } }, now: NOW });
const restore = made.calls.filter((c) => c.type === 'restore'), dark = made.calls.filter((c) => c.type === 'dark');
check('calls: three restore calls, 1 h, 4 h and 24 h from the call', restore.length === 3 && restore.map((c) => c.horizon_minutes).join() === '60,240,1440' && restore[0].deadline === '2026-12-27T11:00:00.000Z');
check('calls: restore probabilities rise with the horizon and show their basis', restore[0].probability < restore[1].probability && restore[1].probability <= restore[2].probability && restore.every((c) => c.basis.sample > 0 && plain(c.basis.words) && c.basis.age_minutes === 10));
check('calls: dark call only for a site that passed the check before', dark.length === 1 && dark[0].company.symbol === 'AAA' && dark[0].evidence.check_before.up === true);
const down = makeCalls({ incident: inc, chain: ch, history: hist, asxData: ASX, baseline: { AAA: { up: false } }, now: NOW });
const silent = makeCalls({ incident: inc, chain: ch, history: hist, asxData: ASX, baseline: {}, now: NOW });
check('calls: a site already down gets no call, with a reason', !down.calls.some((c) => c.type === 'dark') && down.skipped.some((x) => x.symbol === 'AAA' && /already failed/.test(x.reason)));
check('calls: a site whose check did not answer gets no call, with a reason', !silent.calls.some((c) => c.type === 'dark') && silent.skipped.some((x) => x.symbol === 'AAA' && /did not answer/.test(x.reason)) && [...down.skipped, ...silent.skipped].every((x) => plain(x.reason)));
check('calls: a link whose record no longer shows the provider gets no dark call', !made.calls.some((c) => c.company && c.company.symbol === 'BBB'));
check('calls: every claim is a plain sentence with a probability between 0 and 1', made.calls.every((c) => plain(c.claim) && c.probability > 0 && c.probability < 1 && !isNaN(Date.parse(c.deadline))));
const sim = makeCalls({ incident: { ...inc, id: 'simulation:cloudflare' }, chain: ch, history: hist, asxData: ASX, now: NOW, kind: 'simulation' });
check('calls: a simulation needs no check before and is marked simulation', sim.calls.every((c) => c.kind === 'simulation') && sim.calls.some((c) => c.type === 'dark'));

// ---------------------------------------------------------------- hashing
check('canonical JSON ignores key order', canonical({ b: 1, a: [2, { d: 1, c: 2 }] }) === canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
const s1 = sealCall({ id: 'c-1', ...restore[0] });
check('seal: hash is sha256 of the canonical call without its hash', s1.hash === crypto.createHash('sha256').update(canonical({ id: 'c-1', ...restore[0] })).digest('hex') && hashCall(s1) === s1.hash);
check('seal: any change breaks the hash', hashCall({ ...s1, probability: s1.probability + 0.01 }) !== s1.hash);

// ---------------------------------------------------------------- checker: restore
const rc = { ...restore[0], deadline: '2026-12-27T11:00:00.000Z', created_at: NOW };
check('restore check: resolved before the deadline came true', resolveRestore(rc, { resolved_at: '2026-12-27T10:40:00Z' }, '2026-12-27T10:45:00Z').outcome === true);
check('restore check: resolved after the deadline did not', resolveRestore(rc, { resolved_at: '2026-12-27T11:30:00Z' }, '2026-12-27T12:00:00Z').outcome === false);
check('restore check: still open after the deadline did not', resolveRestore(rc, { last_seen_open_at: '2026-12-27T11:05:00Z' }, '2026-12-27T11:05:00Z').status === 'did_not');
check('restore check: dropped by the feed before the deadline came true', resolveRestore(rc, { last_seen_open_at: '2026-12-27T10:30:00Z', first_seen_gone_at: '2026-12-27T10:35:00Z' }, '2026-12-27T10:35:00Z').outcome === true);
const straddle = resolveRestore(rc, { last_seen_open_at: '2026-12-27T10:58:00Z', first_seen_gone_at: '2026-12-27T11:20:00Z' }, '2026-12-27T11:20:00Z');
check('restore check: dropped with readings either side of the deadline could not be checked', straddle.status === 'could_not_check' && straddle.outcome === null && plain(straddle.words));
check('restore check: no reading long after the deadline could not be checked', resolveRestore(rc, { last_seen_open_at: '2026-12-27T10:10:00Z' }, '2026-12-27T14:00:00Z').status === 'could_not_check');
check('restore check: still open before the deadline stays open', resolveRestore(rc, { last_seen_open_at: '2026-12-27T10:30:00Z' }, '2026-12-27T10:30:00Z') === null);

// ---------------------------------------------------------------- checker: dark
const dc = { ...dark[0], created_at: '2026-12-27T10:00:00.000Z', deadline: '2026-12-28T10:00:00.000Z' };
const at = (m) => new Date(Date.parse(dc.created_at) + m * 60000).toISOString();
const every5 = (n, upAt = () => true) => Array.from({ length: n }, (_, i) => ({ at: at(5 * (i + 1)), up: upAt(i) }));
const t1 = resolveDark(dc, every5(6, (i) => !(i === 2 || i === 3)), null, at(31));
check('dark check: two failures in a row came true at once, while still open', t1 && t1.outcome === true && t1.evidence.came_true_at === at(20));
check('dark check: one failure alone is not enough', resolveDark(dc, every5(6, (i) => i !== 2), at(30), at(70)).outcome === false);
check('dark check: a check the miner did not answer counts for nothing', resolveDark(dc, [{ at: at(5), up: false }, { at: at(10), up: null }, { at: at(15), up: true }, { at: at(20), up: true }, { at: at(25), up: true }, { at: at(30), up: true }], at(30), at(70)).outcome === false);
check('dark check: waits for the check after the incident ends', resolveDark(dc, every5(6), at(30), at(35)) === null);
check('dark check: with the check after, a clean window did not come true', resolveDark(dc, [...every5(6), { at: at(36), up: true }], at(30), at(37)).status === 'did_not');
const gap = resolveDark(dc, [{ at: at(5), up: true }, { at: at(60), up: true }, { at: at(65), up: true }], at(65), at(120));
check('dark check: a gap over 30 minutes could not be checked', gap.status === 'could_not_check' && gap.outcome === null && gap.evidence.longest_gap_minutes === 55, gap.words);
check('dark check: no checks at all could not be checked', resolveDark(dc, [], at(60), at(200)).status === 'could_not_check');

// ---------------------------------------------------------------- score
const P = (type, p, o, made, res) => ({ call: { type, kind: 'live', probability: p, created_at: made }, outcome: { status: o === null ? 'could_not_check' : o ? 'came_true' : 'did_not', outcome: o, resolved_at: res } });
const pairs = [
  P('restore', 0.8, true, '2026-12-01T00:00:00Z', '2026-12-01T01:00:00Z'),
  P('restore', 0.6, false, '2026-12-02T00:00:00Z', '2026-12-02T01:00:00Z'),
  P('restore', 0.9, true, '2026-12-03T00:00:00Z', '2026-12-03T01:00:00Z'),
  P('dark', 0.2, false, '2026-12-01T00:00:00Z', '2026-12-01T02:00:00Z'),
  P('dark', 0.3, null, '2026-12-02T00:00:00Z', '2026-12-02T02:00:00Z'),
  { call: { type: 'restore', kind: 'simulation', probability: 0.1, created_at: '2026-12-02T00:00:00Z' }, outcome: { status: 'came_true', outcome: true, resolved_at: '2026-12-02T01:00:00Z' } },
];
const sb = scoreboard(pairs);
const brierR = ((0.2 ** 2) + (0.6 ** 2) + (0.1 ** 2)) / 3;
check('score: Brier per type by hand', near(sb.by_type.restore.brier, Math.round(brierR * 1e4) / 1e4) && near(sb.by_type.dark.brier, 0.04), JSON.stringify(sb.by_type));
// baseline for restore: first call sees no earlier (1/2), second sees one true (2/3), third sees 1 true of 2 (2/4)
const bR = ((0.5 - 1) ** 2 + (2 / 3) ** 2 + (0.5 - 1) ** 2) / 3;
check('score: baseline uses only calls resolved before, smoothed', near(sb.by_type.restore.baseline_brier, Math.round(bR * 1e4) / 1e4), sb.by_type.restore.baseline_brier + ' vs ' + bR);
check('score: skill is 1 minus Brier over baseline', near(sb.by_type.restore.skill, Math.round((1 - sb.by_type.restore.brier / sb.by_type.restore.baseline_brier) * 1e4) / 1e4, 1e-3));
check('score: could not be checked and simulations are left out', sb.overall.calls === 4 && sb.could_not_check === 1);
check('score: calibration table in words', sb.calibration.overall.length > 0 && sb.calibration.overall.every((b) => /Calls made at about \d+ percent came true \d+ of \d+\./.test(b.words)) && sb.calibration.overall.reduce((a, b) => a + b.calls, 0) === 4);

// ---------------------------------------------------------------- append only log
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-'));
const st = openStore(dir);
const w1 = st.appendCalls(made.calls.slice(0, 2), { anchor_id: 'a-1' });
const w2 = st.appendCalls(made.calls.slice(2), { anchor_id: 'a-2' });
const all = st.read('calls');
check('log: ids unique, each call points at the one before', new Set(all.map((c) => c.id)).size === all.length && all[0].prev === null && all.slice(1).every((c, i) => c.prev === all[i].hash));
check('log: a clean log verifies', verifyCalls(all).ok);
const callsFile = path.join(dir, 'calls.jsonl');
const lines = fs.readFileSync(callsFile, 'utf8').trim().split('\n');
const tampered = JSON.parse(lines[1]); tampered.probability = 0.99;
fs.writeFileSync(path.join(dir, 'tampered.jsonl'), [lines[0], JSON.stringify(tampered), ...lines.slice(2)].join('\n'));
check('log: a changed line shows as broken', !verifyCalls([JSON.parse(lines[0]), tampered, ...lines.slice(2).map((l) => JSON.parse(l))]).ok);
check('log: a removed line shows as broken', !verifyCalls([JSON.parse(lines[0]), ...lines.slice(2).map((l) => JSON.parse(l))]).ok);
const before = fs.readFileSync(callsFile, 'utf8');
st.append('outcomes', { call_id: w1[0].id, call_hash: w1[0].hash, resolved_at: NOW, status: 'came_true', outcome: true, words: 'Fixture.' });
check('log: writing an outcome never touches the call lines', fs.readFileSync(callsFile, 'utf8') === before);

// ---------------------------------------------------------------- anchor
const hx = (s) => crypto.createHash('sha256').update(s).digest('hex');
const L = ['a', 'b', 'c'].map(hx);
const pair = (a, b) => crypto.createHash('sha256').update(Buffer.concat([Buffer.from(a, 'hex'), Buffer.from(b, 'hex')])).digest('hex');
check('anchor: Merkle root of three by hand', merkleRoot(L) === pair(pair(L[0], L[1]), pair(L[2], L[2])));
check('anchor: one leaf is hashed once more, never equal to the call hash', merkleRoot([L[0]]) === pair(L[0], L[0]) && merkleRoot([L[0]]) !== L[0]);
const ar = anchorRecord('a-1', w1);
const byId = new Map(all.map((c) => [c.id, c]));
check('anchor: every call names its anchor inside its own hash, and the root rebuilds from the log', w1.every((c) => c.anchor_id === 'a-1') && verifyAnchor(ar, byId));
check('anchor: a call from another batch does not verify', !verifyAnchor({ ...ar, calls: [w1[0].id, w2[0].id], call_hashes: [w1[0].hash, w2[0].hash] }, byId));
check('anchor: data is the tag and the root', anchorData(ar.root) === '0x' + Buffer.from('backcast:').toString('hex') + ar.root);
const off = await publishAnchor(ar.root, {});
check('anchor: off unless switched on, nothing sent', off.published === false && plain(off.reason));
const noKey = await publishAnchor(ar.root, { CASCADE_ANCHOR: 'sepolia' });
check('anchor: switched on without a key sends nothing', noKey.published === false && /key/.test(noKey.reason));

// ---------------------------------------------------------------- worker routes on the fixture log
st.append('checks', { call_id: dark[0] ? w2.find((c) => c.type === 'dark').id : w1[0].id, url: 'https://www.aaa.com.au/', at: NOW, up: true, status_code: 200 });
st.append('anchors', { ...anchorRecord('a-1', w1), publish: off });
const free = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const port = await free();
const child = spawn(process.execPath, [path.join(root, '..', 'src', 'cascade', 'worker.mjs')], { env: { ...process.env, PORT: String(port), CASCADE_DATA_DIR: dir, CASCADE_EVERY_MS: '3600000', TELEGRAPH_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', () => {}); child.stderr.on('data', () => {});
const stop = () => { try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }); } catch (e) { try { process.kill(child.pid); } catch (e2) { /* gone */ } } };
process.on('exit', stop);
const base = `http://127.0.0.1:${port}`;
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json(), cors: r.headers.get('access-control-allow-origin') }; };
for (let i = 0; i < 80; i++) { try { await fetch(base + '/health'); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
try {
  const h = await get('/health');
  check('worker: health', h.status === 200 && h.body.ok === true && h.cors === '*');
  const cl = await get('/calls');
  check('worker /calls: every call with status, newest first, log verified', cl.status === 200 && cl.body.calls.length >= made.calls.length && cl.body.log.ok && cl.body.calls.some((c) => c.status === 'came_true') && cl.body.calls.every((c) => ['open', 'came_true', 'did_not', 'could_not_check'].includes(c.status) && c.hash && c.anchor_id));
  const open = await get('/calls?status=open&type=restore');
  check('worker /calls: filters', open.body.calls.every((c) => c.status === 'open' && c.type === 'restore'));
  const one = await get('/calls/' + w1[0].id);
  check('worker /calls/:id: the call, its outcome and its anchor, verified', one.status === 200 && one.body.call.hash === w1[0].hash && one.body.outcome.status === 'came_true' && one.body.anchor && one.body.anchor.verified === true);
  const none = await get('/calls/c-nope');
  check('worker /calls/:id unknown: 404 plain sentence', none.status === 404 && plain(none.body.error));
  const sbr = await get('/scoreboard');
  check('worker /scoreboard: score with baseline, calibration, open calls', sbr.status === 200 && sbr.body.score.overall.calls === 1 && 'baseline_brier' in sbr.body.score.overall && 'skill' in sbr.body.score.overall && Array.isArray(sbr.body.score.calibration.overall) && sbr.body.open.length > 0 && sbr.body.log.ok);
  const an = await get('/anchors');
  check('worker /anchors: listed and verified', an.status === 200 && an.body.anchors.length === 1 && an.body.anchors[0].verified === true);
  const bad = await get('/chain?provider=nosuch');
  check('worker /chain unknown provider: 400 plain sentence', bad.status === 400 && plain(bad.body.error));
  const nr = await get('/nothing');
  check('worker unknown route: 404', nr.status === 404 && plain(nr.body.error));
} catch (e) {
  check('worker routes ran without a crash', false, e && e.message);
} finally {
  stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} of ${total}`);
process.exit(passed === total ? 0 : 1);
