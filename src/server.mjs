// Backcast: answer services for the Telegraph network. One process, one route per engine.
// Requests are logged to stdout only (private). Nothing asked is ever shown on a public page.
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const MINERS_DIR = join(here, '..', 'miners');
const PORT = Number(process.env.PORT || 8080);
const started = new Date().toISOString();
const stats = { started, requests: 0, answered: 0, refused: 0, failed: 0, last_answer_at: null, by_route: {} };

// One route per engine. An engine that fails to load is left out and the others keep serving.
// An engine may also export warm(), run once after start up so the first request does not wait.
const ENGINES = {
  '/v1/grid/price': ['./engines/grid/service.mjs', 'gridPrice'],
  '/v1/air/quality': ['./engines/air/service.mjs', 'airQuality'],
  '/v1/asx/price': ['./engines/asx/service.mjs', 'asxPrice'],
  '/v1/cap/value': ['./engines/cap/service.mjs', 'marketCap'],
  '/v1/storm/risk': ['./engines/storm/service.mjs', 'stormRisk'],
  '/v1/macro/indicator': ['./engines/macro/service.mjs', 'macroIndicator'],
  '/v1/weather/past': ['./engines/weather/service.mjs', 'pastWeather'],
  '/v1/fx/rate': ['./engines/fx/service.mjs', 'fxRate'],
  '/v1/fx/convert': ['./engines/fx/service.mjs', 'fxConvert'],
  '/v1/filings/count': ['./engines/filings/service.mjs', 'filingCount'],
  '/v1/cve/score': ['./engines/cve/service.mjs', 'cveScore'],
  // The same engine under a second path, for the vulnerability score miner: the network does not allow two miners on one endpoint.
  '/v1/cve/cvss': ['./engines/cve/service.mjs', 'cveScore'],
  // The triage miner: its own handler. Urgency first (act now, patch soon, routine), decided by the known exploited
  // list, EPSS and the score, with each fact and its source.
  '/v1/cve/triage': ['./engines/cve/service.mjs', 'cveTriage'],
  '/v1/us/price': ['./engines/us/service.mjs', 'usPrice'],
  '/v1/rates/quote': ['./engines/rates/service.mjs', 'rateQuote'],
  '/v1/dns/record': ['./engines/dns/service.mjs', 'dnsRecord'],
  '/v1/mail/security': ['./engines/mail/service.mjs', 'mailSecurity'],
  '/v1/cert/check': ['./engines/cert/service.mjs', 'certCheck'],
  '/v1/registry/company': ['./engines/registry/service.mjs', 'companyStatus'],
  '/v1/crypto/price': ['./engines/crypto/service.mjs', 'cryptoPrice'],
  '/v1/weather/now': ['./engines/temp/service.mjs', 'tempNow'],
  '/v1/ip/locate': ['./engines/ipgeo/service.mjs', 'ipLocate'],
  '/v1/validator/performance': ['./engines/validator/service.mjs', 'validatorPerf'],
  // Does a website answer right now: a real GET with redirects followed. Feeds the Cascade "dark" calls.
  '/v1/uptime/check': ['./engines/uptime/service.mjs', 'uptimeCheck'],
};
const ROUTES = {};
const WARM = [];
for (const [path, [file, name]] of Object.entries(ENGINES)) {
  try {
    const m = await import(file);
    if (typeof m[name] !== 'function') throw new Error('handler missing');
    ROUTES[path] = m[name];
    if (typeof m.warm === 'function' && !WARM.includes(m.warm)) WARM.push(m.warm);
  }
  catch (e) { console.log(JSON.stringify({ t: new Date().toISOString(), msg: 'engine not loaded', path, why: String(e?.message || e).slice(0, 200) })); }
}
const busy = { status: 503, body: { error: 'The data source did not respond in time. Please try again shortly.', reason: 'unreachable' }, internal: 'time limit' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  res.end(data);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Only GET is supported.' });
  if (path === '/' ) return send(res, 200, { service: 'backcast', status: 'ok', engines: Object.keys(ROUTES) });
  if (path === '/health') return send(res, 200, { ok: true, started });
  if (path === '/stats') return send(res, 200, stats);
  const y = /^\/miners\/([a-z0-9-]+\.yaml)$/.exec(path);
  if (y) {
    try {
      if (!readdirSync(MINERS_DIR).includes(y[1])) throw new Error('missing');
      return send(res, 200, readFileSync(join(MINERS_DIR, y[1])), 'text/yaml; charset=utf-8');
    } catch { return send(res, 404, { error: 'No such file.' }); }
  }
  const handler = ROUTES[path];
  if (!handler) return send(res, 404, { error: 'No such route.' });

  const q = Object.fromEntries(url.searchParams);
  const t0 = Date.now();
  const r = (stats.by_route[path] ||= { requests: 0, answered: 0, refused: 0, failed: 0 });
  stats.requests++; r.requests++;
  let out;
  try {
    out = await Promise.race([
      handler(q),
      new Promise((ok) => setTimeout(() => ok(busy), 45000)),
    ]);
  } catch (e) {
    out = { status: 500, body: { error: 'Something went wrong while reading the source. Please try again.', reason: 'internal' }, internal: String(e?.message || e).slice(0, 300) };
  }
  const ok = out.status === 200;
  if (ok) { stats.answered++; r.answered++; stats.last_answer_at = new Date().toISOString(); }
  else if (out.status >= 500) { stats.failed++; r.failed++; }
  else { stats.refused++; r.refused++; }
  // Private log line: what was asked and what was answered. Read with the host's log viewer only.
  console.log(JSON.stringify({
    t: new Date().toISOString(), path, q, status: out.status, ms: Date.now() - t0,
    ua: String(req.headers['user-agent'] || '').slice(0, 80),
    said: ok ? String(out.body.answer || '').slice(0, 240) : null,
    reason: ok ? null : out.body.reason, internal: out.internal || null,
  }));
  send(res, out.status, out.body);
});

server.listen(PORT, () => {
  console.log(JSON.stringify({ t: new Date().toISOString(), msg: 'backcast listening', port: PORT }));
  for (const warm of WARM) Promise.resolve().then(warm).catch(() => {});
});
