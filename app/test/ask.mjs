// Real run test of the Telegraph leg of lib/ask.mjs, without spending anything.
// A small stand in for the Telegraph ask route runs on this machine. In its good mode it does what the network does:
// it takes the question, asks the live Backcast miner service, and wraps the miner's own answer with a price.
// The other modes refuse, break, stall or answer nonsense, and each time the app must fall back to the miner itself.
// The real key is never used here: the test sets its own key and its own address before the code under test loads.
// Usage: node test/ask.mjs
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, total = 0;
function check(name, cond, extra = '') { total++; if (cond) passed++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); return !!cond; }

const MINER = 'https://backcast-production.up.railway.app';
const CANNED = { answer: 'A stand in answer.', record_type: 'NS', has_record: true, records: [], limitations: [] };
const seen = { calls: 0, flying: 0, peak: 0, last: null };
const DECLARED_TO_PATH = { '/dns': '/v1/dns/record' };
const RECEIPT = '0x' + 'a'.repeat(64);
let mode = 'good';
const stub = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  seen.calls++; seen.flying++; seen.peak = Math.max(seen.peak, seen.flying);
  seen.last = { method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body: (() => { try { return JSON.parse(raw); } catch (e) { return null; } })() };
  const send = (code, obj) => { seen.flying--; res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  try {
    if (mode === 'busy') return send(429, { error: 'rate_limited' });
    if (mode === 'broken') return send(500, { error: 'upstream' });
    if (mode === 'badkey') return send(401, { error: 'invalid_key' });
    if (mode === 'stall') { await new Promise((r) => setTimeout(r, 6000)); return send(200, { result: CANNED }); }
    if (mode === 'nonsense') return send(200, { result: { hello: 1 }, result_shape: 'raw', cost_usd: 0.01 });
    if (mode === 'canned') { await new Promise((r) => setTimeout(r, 40)); return send(200, { result: CANNED, result_shape: 'raw', cost_usd: 0.01 }); }
    // good and text: what the network does (shape seen on the real network, 27 Dec). It takes the endpoint name the
    // miner declares, asks the miner itself, and wraps its own answer one level down, with the price and a receipt.
    const b = seen.last.body || {};
    const path = DECLARED_TO_PATH[b.endpoint];
    if (!path) return send(400, { error: 'endpoint_not_declared' });
    const qs = new URLSearchParams(Object.entries(b.payload || {}).map(([k, v]) => [k, String(v)]));
    const r = await fetch(MINER + path + '?' + qs, { headers: { 'user-agent': 'backcast/0.1 (public data client)' } });
    const body = await r.json();
    return send(200, {
      result: { cost_usd: 0.01, duration_ms: 1, miner_id: req.url.split('/').pop(), result: mode === 'text' ? JSON.stringify(body) : body, result_shape: 'raw', signal_hash: '0x' + 'b'.repeat(64) },
      receipt: { receipt_hash: RECEIPT, rail: 'escrow', amount_uusdc: '10000', settlement: 'epoch' },
    });
  } catch (e) { return send(500, { error: 'stub' }); }
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + stub.address().port;

// A fresh copy of the module for each case, so one case's rest period or count never leaks into the next.
let n = 0;
const fresh = () => import(pathToFileURL(path.join(root, 'lib', 'ask.mjs')).href + '?case=' + (++n));
const Q = ['backcast-dns', { name: 'bhp.com', record_type: 'NS' }];

// 1. no key: straight to the miner, the stand in never hears of it
delete process.env.TELEGRAPH_API_KEY; process.env.TELEGRAPH_ASK_BASE = base;
{
  const { askMiner, answeredBy } = await fresh();
  const r = await askMiner(...Q); const by = answeredBy(Q[0], r);
  check('no key: answered straight by the miner', r.ok && r.via === 'direct' && r.body.record_type === 'NS' && seen.calls === 0, `via ${r.via}, stand in calls ${seen.calls}`);
  check('no key: the line names the miner and states no price', by.name === 'DNS Records' && by.miner === 'backcast-dns' && by.cost_usd === null && by.via === 'direct', JSON.stringify(by));
}

process.env.TELEGRAPH_API_KEY = 'stand-in-key';

// 2. good: through the network, the miner's own answer comes back with the price
{
  mode = 'good'; seen.calls = 0;
  const { askMiner, answeredBy } = await fresh();
  const r = await askMiner(...Q); const by = answeredBy(Q[0], r); const s = seen.last;
  check('with a key: the question goes to the ask route of the right miner', s && s.method === 'POST' && s.url === '/engine/ask/7153' && s.auth === 'Bearer stand-in-key' && /application\/json/.test(s.type), s && s.method + ' ' + s.url);
  check('with a key: the question is sent in the miner\'s own form', s && s.body && s.body.method === 'GET' && s.body.endpoint === '/dns' && s.body.payload.name === 'bhp.com' && s.body.payload.record_type === 'NS' && !('intent' in s.body), s && JSON.stringify(s.body));
  check('with a key: the miner\'s own answer comes back through the network', r.ok && r.via === 'telegraph' && r.body.record_type === 'NS' && Array.isArray(r.body.records) && r.body.records.length > 0 && seen.calls === 1, `via ${r.via}, ${r.ms} ms`);
  check('with a key: the line states the price the network charged and its receipt', by.via === 'telegraph' && by.cost_usd === 0.01 && by.receipt === RECEIPT && by.name === 'DNS Records', JSON.stringify(by));
  mode = 'text';
  const r2 = await askMiner(...Q);
  check('an answer that arrives as text is still read', r2.ok && r2.via === 'telegraph' && r2.body.record_type === 'NS', `via ${r2.via}`);
}

// 3 to 6. every way the network can fail falls back to the miner itself, and the visitor still gets the answer
for (const [m, label] of [['busy', 'the network says slow down'], ['broken', 'the network breaks'], ['nonsense', 'the network answers something that is not the miner\'s answer']]) {
  mode = m; seen.calls = 0;
  const { askMiner, answeredBy } = await fresh();
  const r = await askMiner(...Q);
  check(`${label}: the miner answers anyway`, r.ok && r.via === 'direct' && r.body.record_type === 'NS' && seen.calls === 1 && answeredBy(Q[0], r).cost_usd === null, `via ${r.via}, stand in calls ${seen.calls}`);
}
{
  mode = 'stall'; seen.calls = 0;
  const { askMiner } = await fresh();
  const t = Date.now(); const r = await askMiner(Q[0], Q[1], { timeoutMs: 3000 }); const took = Date.now() - t;
  check('the network stalls: the miner answers anyway, inside the time allowed', r.ok && r.via === 'direct' && took < 5500, `${took} ms`);
}

// 7. a refused key: stop asking the network for a while instead of failing on every question
{
  mode = 'badkey'; seen.calls = 0;
  const { askMiner } = await fresh();
  const a = await askMiner(...Q); const b = await askMiner(...Q); const c = await askMiner(...Q);
  check('a refused key: answered by the miner, and the network is left alone after the first refusal', a.ok && b.ok && c.ok && [a, b, c].every((x) => x.via === 'direct') && seen.calls === 1, `stand in calls ${seen.calls}`);
}

// 8. the limits: never more than a few at once, never more than 24 in a minute; the rest go straight to the miner
{
  // the stalled request of the case above is still open in the stand in; let it drain so it is not counted here
  for (let i = 0; i < 80 && seen.flying > 0; i++) await new Promise((r) => setTimeout(r, 100));
  mode = 'canned'; seen.calls = 0; seen.peak = 0;
  const { askMiner } = await fresh();
  const burst = await Promise.all(Array.from({ length: 8 }, () => askMiner(...Q)));
  const burst2 = await Promise.all(Array.from({ length: 4 }, () => askMiner(...Q))); burst.push(...burst2);
  check('twelve questions in two waves: at most six reach the network at the same time, all are answered', burst.every((x) => x.ok) && seen.peak <= 6 && seen.calls <= 10 && burst.filter((x) => x.via === 'direct').length === burst.length - seen.calls, `peak ${seen.peak}, network ${seen.calls}, direct ${burst.filter((x) => x.via === 'direct').length}`);
}
{
  mode = 'canned'; seen.calls = 0;
  const { askMiner } = await fresh();
  const out = []; for (let i = 0; i < 27; i++) out.push(await askMiner(...Q));
  const viaNet = out.filter((x) => x.via === 'telegraph').length;
  check('twenty seven questions in a row: twenty four go through the network, the rest straight to the miner', out.every((x) => x.ok) && viaNet === 24 && seen.calls === 24, `network ${viaNet}, direct ${out.length - viaNet}`);
}

// 9. an unknown miner is refused without a call
{
  seen.calls = 0;
  const { askMiner } = await fresh();
  const r = await askMiner('backcast-nothing', {});
  check('a miner the app does not know: no call at all', !r.ok && r.body === null && seen.calls === 0);
}

stub.close();
console.log(`\n${passed} of ${total}`);
process.exit(passed === total ? 0 : 1);
