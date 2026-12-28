// One way to ask a Backcast miner a question.
// With a Telegraph key in the environment the question goes through the Telegraph network first, which pays the
// miner from the escrow and counts as real use. Without a key, or when Telegraph does not answer in time, the
// question goes straight to the miner service. Every answer says which way it came (via).
import { UA } from './http.mjs';
import { MINERS } from './miners.mjs';

// BACKCAST_MINER_BASE points the direct way at another copy of the miner service (a local one while testing).
const BASE = process.env.BACKCAST_MINER_BASE || 'https://backcast-production.up.railway.app';
const ROUTES = {
  'backcast-dns': '/v1/dns/record',
  'backcast-mail': '/v1/mail/security',
  'backcast-cert': '/v1/cert/check',
  'backcast-asx': '/v1/asx/price',
  'backcast-cap': '/v1/cap/value',
  'backcast-storm': '/v1/storm/risk',
  'backcast-grid': '/v1/grid/price',
  'backcast-uptime': '/v1/uptime/check',
};
export const TOPICS = {
  'backcast-dns': 'DNS_RECORD_LOOKUP_GENERAL', 'backcast-mail': 'EMAIL_SECURITY_GENERAL', 'backcast-cert': 'SSL_VERIFICATION_CERT',
  'backcast-asx': 'STOCK_PRICE_ASX_EQUITY', 'backcast-cap': 'FINANCIAL_DATA_GENERAL', 'backcast-storm': 'STORM_ALERT_GENERAL', 'backcast-grid': 'GRID_POWER_PRICE_GENERAL',
  'backcast-uptime': 'SERVER_UPTIME_MONITOR_GENERAL',
};

// The plain name of a miner, without the word Backcast: 'DNS Records'.
const NAMES = new Map(MINERS.map((m) => ['backcast-' + m.name, m.display.replace(/^Backcast\s+/, '')]));
// Miners whose file is written but not yet registered on the network: asked direct until they are.
NAMES.set('backcast-uptime', 'Uptime Check');
export const minerName = (slug) => NAMES.get(slug) || slug;
// Who answered one line: the miner, how the question reached it, how long it took and what it cost.
// cost_usd is a number only when the question went through Telegraph and the network stated the price.
export const answeredBy = (slug, r) => ({ miner: slug, name: minerName(slug), topic: TOPICS[slug], via: r.via, ms: r.ms, cost_usd: r.via === 'telegraph' && typeof r.cost_usd === 'number' ? r.cost_usd : null, receipt: r.via === 'telegraph' && r.receipt ? r.receipt : null });

// ---- the Telegraph leg
const IDS = new Map(MINERS.map((m) => ['backcast-' + m.name, m.id]));
// The endpoint name each miner declares in its public file. The network takes this name, not the service path.
const DECLARED = {
  'backcast-dns': '/dns', 'backcast-mail': '/mail', 'backcast-cert': '/check', 'backcast-asx': '/price',
  'backcast-cap': '/cap', 'backcast-storm': '/storm', 'backcast-grid': '/price', 'backcast-uptime': '/uptime',
};
// One field every real answer of a miner carries. An answer without it is not the miner's own answer, so it is not used.
const MUST_HAVE = { 'backcast-dns': 'record_type', 'backcast-mail': 'domain', 'backcast-cert': 'host', 'backcast-asx': 'ticker', 'backcast-cap': 'asset', 'backcast-storm': 'location', 'backcast-grid': 'node_or_zone', 'backcast-uptime': 'up' };
const PER_MINUTE = 24;   // the network allows 30 asks a minute for one key; stay under it
const AT_ONCE = 6;       // and only a few at the same time (one company check asks five)
const NETWORK_MS = 9000; // measured 27 Dec: 3 to 7 s end to end through the network, the miner itself 0.5 to 2.6 s
const REST_MS = 60000;   // after a refusal of the key or the escrow, leave Telegraph alone for a minute
const tg = { stamps: [], flying: 0, restUntil: 0 };

function telegraphOpen() {
  if (!process.env.TELEGRAPH_API_KEY) return false;
  const now = Date.now();
  if (now < tg.restUntil || tg.flying >= AT_ONCE) return false;
  tg.stamps = tg.stamps.filter((x) => now - x < 60000);
  return tg.stamps.length < PER_MINUTE;
}

// Returns the same shape as askMiner with via: 'telegraph', or null when the direct way should be used.
async function askTelegraph(slug, params, timeoutMs, t0) {
  const base = process.env.TELEGRAPH_ASK_BASE || 'https://backend.telegraphprotocol.com';
  const payload = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') payload[k] = v;
  tg.stamps.push(Date.now()); tg.flying++;
  try {
    const r = await fetch(base + '/engine/ask/' + IDS.get(slug), {
      method: 'POST',
      headers: { authorization: 'Bearer ' + process.env.TELEGRAPH_API_KEY, 'content-type': 'application/json', accept: 'application/json', 'user-agent': UA },
      body: JSON.stringify({ method: 'GET', endpoint: DECLARED[slug], payload }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.status === 401 || r.status === 402 || r.status === 403) { tg.restUntil = Date.now() + REST_MS; return null; }
    if (!r.ok) return null;
    const j = await r.json();
    // The network wraps the miner's own answer: { result: { result: <answer>, cost_usd, duration_ms, ... }, receipt: { receipt_hash, ... } }.
    const parse = (x) => { if (typeof x !== 'string') return x; try { return JSON.parse(x); } catch (e) { return null; } };
    const outer = parse(j && j.result);
    const wrapped = outer && typeof outer === 'object' && 'result' in outer && typeof outer.answer !== 'string';
    const body = wrapped ? parse(outer.result) : outer;
    if (!body || typeof body !== 'object' || typeof body.answer !== 'string' || !(MUST_HAVE[slug] in body)) return null;
    const receipt = (j && j.receipt) || {};
    const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
    const cost = num(wrapped ? outer.cost_usd : null) ?? num(j.cost_usd) ?? num(receipt.cost_usd) ?? (receipt.amount_uusdc != null && isFinite(Number(receipt.amount_uusdc)) ? Number(receipt.amount_uusdc) / 1e6 : null);
    const hash = typeof receipt.receipt_hash === 'string' && /^0x[0-9a-f]{64}$/i.test(receipt.receipt_hash) ? receipt.receipt_hash : null;
    return { ok: true, status: 200, body, ms: Date.now() - t0, via: 'telegraph', cost_usd: cost, receipt: hash };
  } catch (e) {
    return null;
  } finally {
    tg.flying--;
  }
}

// askMiner('backcast-dns', { name: 'bhp.com', record_type: 'NS' })
// -> { ok, status, body, ms, via: 'telegraph' | 'direct', cost_usd? }. ok is false on a timeout, a network failure or a non 2xx answer; body is then null.
export async function askMiner(slug, params = {}, { timeoutMs = 12000 } = {}) {
  const route = ROUTES[slug];
  const t0 = Date.now();
  if (!route) return { ok: false, status: 0, body: null, ms: 0, via: 'direct' };

  // Telegraph first, for a bounded share of the time allowed; anything that does not answer falls through to the direct call.
  // Only a miner with a registration id can be asked through the network; the others go straight to the service.
  if (IDS.has(slug) && telegraphOpen()) {
    const viaNetwork = await askTelegraph(slug, params, Math.min(NETWORK_MS, Math.round(timeoutMs * 0.75)), t0);
    if (viaNetwork) return viaNetwork;
  }

  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  try {
    // Whatever time the Telegraph leg used comes off the time left for the direct call, with a floor so it still gets a fair try.
    const left = Math.max(2500, timeoutMs - (Date.now() - t0));
    const r = await fetch(BASE + route + '?' + qs, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(left) });
    let body = null;
    try { body = await r.json(); } catch (e) { body = null; }
    return { ok: r.ok && body !== null, status: r.status, body: r.ok ? body : null, ms: Date.now() - t0, via: 'direct' };
  } catch (e) {
    return { ok: false, status: 0, body: null, ms: Date.now() - t0, via: 'direct' };
  }
}
