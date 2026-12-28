// Uptime check. Question: does this website answer right now?
// We make a real HTTPS GET from our own server (not a HEAD, which many sites answer differently), follow up to five
// redirects, read the start of the body and stop. "Up" means the server answered with a status below 500: a 403 or 404
// is the server answering, a 5xx, a refused or reset connection, a failed TLS handshake, a timeout or a name that does
// not resolve is the site failing. The whole check, every redirect included, has ten seconds.
//
// SAFETY: the address is chosen by a stranger. Private, loopback, link local, shared, multicast and reserved addresses
// and local looking names are refused, at the first request and at every redirect. The name is resolved by our own
// lookup, every address must be public, and the connection goes to the address that was checked.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';
import { domainToASCII } from 'node:url';
import { privateIp, badName } from '../cert/service.mjs';

const TOTAL_MS = 10_000;          // the whole check, redirects included
const MAX_REDIRECTS = 5;
const BODY_BYTES = 64 * 1024;     // read this much of the body, then stop
const CACHE_MS = 30_000;          // the same address asked twice within 30 seconds gets the same read
const PORTS = new Set([80, 443, 8080, 8443]);
const UA = 'Mozilla/5.0 (compatible; BackcastUptime/1.0; +https://backcast-two.vercel.app)';
const SOURCE_NAME = 'HTTPS GET from our own server';

// Confidence rule (fixed): 0.95 when the server answered with a status code; 0.9 when the connection failed in a way
// the network named (no such name, refused, reset, certificate); 0.85 for a timeout, which can also be a slow path from
// our one location.

const REFUSAL = {
  missing_url: [400, 'Name a website to check, for example https://www.bhp.com or bhp.com.'],
  invalid_url: [400, 'That does not look like a public website address. Use one such as https://www.bhp.com.'],
  private_address: [400, 'That name or address is private or reserved, so it cannot be checked. Use a public website.'],
  bad_port: [400, 'Only the usual web ports can be checked. Leave the port out to use the standard one.'],
};
const refusal = (reason, internal) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason }, internal }; };

const KIND_WORDS = {
  no_such_host: 'the name does not resolve to any address',
  refused: 'the server refused the connection',
  reset: 'the connection was cut before an answer came',
  timeout: 'no answer came within 10 seconds',
  certificate: 'the website certificate was not accepted',
  tls: 'the secure connection could not be set up',
  server_error: 'the server answered with an error status',
  too_many_redirects: 'it redirected more than 5 times',
  private_redirect: 'it redirected to a private address, which we do not follow',
  bad_redirect: 'it redirected to an address that is not a public website',
  unreachable: 'the address could not be reached',
};

const str = (v) => (v == null ? '' : String(Array.isArray(v) ? v[0] : v)).trim().slice(0, 2000);

// One piece of text: a full link, a host, host:port. Returns { url } or { bad } or null.
export function cleanUrl(text) {
  let s = str(text);
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.\-]*:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return { bad: 'invalid_url' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { bad: 'invalid_url' };
  if (u.username || u.password) return { bad: 'invalid_url' };
  let host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!host) return { bad: 'invalid_url' };
  if (!net.isIP(host)) { const a = domainToASCII(host); if (!a) return { bad: 'invalid_url' }; host = a; }
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
  if (!PORTS.has(port)) return { bad: 'bad_port' };
  if (net.isIP(host) ? privateIp(host) : badName(host)) return { bad: net.isIP(host) || !/[^a-z0-9_.\-]/.test(host) ? 'private_address' : 'invalid_url' };
  u.hash = '';
  return { url: u.toString(), host, port };
}

const URLLIKE = /https?:\/\/[^\s"'<>]+/i;
const HOSTLIKE = /\b[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?)*\.[a-z]{2,}(?::\d+)?(?:\/[^\s"'<>]*)?/i;
export function urlFromQuestion(text) {
  const t = str(text);
  if (!t) return '';
  const u = t.match(URLLIKE); if (u) return u[0].replace(/[).,;:!?]+$/, '');
  const m = t.match(HOSTLIKE); return m ? m[0].replace(/[).,;:!?]+$/, '') : '';
}

// Our own lookup: every address the name resolves to must be public, and the connection goes to the first one checked.
function safeLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  const done = (addrs) => {
    if (!addrs.length) return cb(Object.assign(new Error('no address'), { code: 'ENOTFOUND' }));
    if (addrs.some((a) => privateIp(a.address))) return cb(Object.assign(new Error('private'), { code: 'EPRIVATE' }));
    addrs.sort((a, b) => a.family - b.family);
    if (options && options.all) return cb(null, [addrs[0]]);
    return cb(null, addrs[0].address, addrs[0].family);
  };
  if (net.isIP(hostname)) return done([{ address: hostname, family: net.isIPv6(hostname) ? 6 : 4 }]);
  dns.lookup(hostname, { all: true }, (err, addrs) => (err ? cb(err) : done(addrs || [])));
}

function kindOf(code) {
  if (!code) return 'unreachable';
  if (code === 'EPRIVATE') return 'private_redirect';
  if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'EAI_NONAME') return 'no_such_host';
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED' || code === 'HPE_INVALID_CONSTANT') return 'reset';
  if (code === 'ETIMEDOUT' || code === 'TIMEOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|HOSTNAME_MISMATCH/.test(code)) return 'certificate';
  if (/^ERR_SSL|EPROTO|TLS/.test(code)) return 'tls';
  return 'unreachable';
}

// One GET. Resolves { status, headers, address } or { error: code, address }.
function oneGet(url, msLeft) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    let done = false, address = null;
    const end = (v) => { if (done) return; done = true; clearTimeout(timer); try { req.destroy(); } catch { /* closed */ } resolve({ ...v, address }); };
    const timer = setTimeout(() => end({ error: 'TIMEOUT' }), Math.max(msLeft, 1));
    const req = lib.request(url, {
      method: 'GET', lookup: safeLookup, agent: false,
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'accept-encoding': 'identity', connection: 'close' },
    }, (res) => {
      let got = 0;
      const finish = () => end({ status: res.statusCode, headers: res.headers });
      res.on('data', (c) => { got += c.length; if (got >= BODY_BYTES) finish(); });
      res.on('end', finish);
      res.on('error', finish);
    });
    req.on('socket', (s) => { s.on('connect', () => { address = s.remoteAddress || null; }); s.on('secureConnect', () => { address = s.remoteAddress || address; }); });
    req.on('error', (e) => end({ error: e.code || e.message || 'error' }));
    req.end();
  });
}

async function liveCheck(startUrl) {
  const t0 = Date.now();
  let url = startUrl, redirects = 0, last = null;
  for (;;) {
    last = await oneGet(url, TOTAL_MS - (Date.now() - t0));
    if (last.error) return { url: startUrl, final_url: url, redirects, ms: Date.now() - t0, status: null, kind: kindOf(last.error), address: last.address, code: last.error };
    const loc = last.headers && last.headers.location;
    if (last.status >= 300 && last.status < 400 && loc) {
      if (redirects >= MAX_REDIRECTS) return { url: startUrl, final_url: url, redirects, ms: Date.now() - t0, status: last.status, kind: 'too_many_redirects', address: last.address };
      let next;
      try { next = new URL(loc, url).toString(); } catch { return { url: startUrl, final_url: url, redirects, ms: Date.now() - t0, status: last.status, kind: 'bad_redirect', address: last.address }; }
      const c = cleanUrl(next);
      if (!c || c.bad) return { url: startUrl, final_url: url, redirects, ms: Date.now() - t0, status: last.status, kind: c && c.bad === 'private_address' ? 'private_redirect' : 'bad_redirect', address: last.address };
      url = c.url; redirects++;
      if (Date.now() - t0 >= TOTAL_MS) return { url: startUrl, final_url: url, redirects, ms: Date.now() - t0, status: null, kind: 'timeout', address: last.address };
      continue;
    }
    return { url: startUrl, final_url: url, redirects, ms: Date.now() - t0, status: last.status, kind: last.status >= 500 ? 'server_error' : null, address: last.address };
  }
}

const memory = new Map();   // url -> { at, rec }
const inflight = new Map();
function read(url) {
  const hit = memory.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve({ ...hit.rec, cached: true });
  if (inflight.has(url)) return inflight.get(url);
  const p = liveCheck(url).then((rec) => {
    rec.checked_at = new Date().toISOString();
    memory.set(url, { at: Date.now(), rec });
    if (memory.size > 2000) memory.delete(memory.keys().next().value);
    return { ...rec, cached: false };
  }).finally(() => inflight.delete(url));
  inflight.set(url, p);
  return p;
}

export async function uptimeCheck(q = {}) {
  const raw = str(q.url) || str(q.host) || urlFromQuestion(q.question);
  if (!raw) return refusal('missing_url', 'no url');
  const c = cleanUrl(raw);
  if (!c) return refusal('missing_url', 'empty');
  if (c.bad) return refusal(c.bad, 'refused input');
  const rec = await read(c.url);
  // The name itself resolves to a private address: that is a refused question, not a site that is down.
  if (rec.code === 'EPRIVATE' && rec.redirects === 0) return refusal('private_address', 'name resolves to a private address');
  const up = rec.status !== null && rec.status < 500 && !['too_many_redirects', 'private_redirect', 'bad_redirect'].includes(rec.kind);
  const shown = c.host;
  const secs = (rec.ms / 1000).toFixed(1);
  const verdict = up ? `Yes, ${shown} is up.` : `No, ${shown} is down.`;
  const more = up
    ? ` It answered with status ${rec.status} in ${secs} seconds${rec.redirects ? ` after ${rec.redirects} redirect${rec.redirects > 1 ? 's' : ''}` : ''}.`
    : ` The check failed because ${KIND_WORDS[rec.kind] || KIND_WORDS.unreachable}${rec.status ? ` (status ${rec.status})` : ''}.`;
  const confidence = rec.status !== null ? 0.95 : rec.kind === 'timeout' ? 0.85 : 0.9;
  const body = {
    answer: verdict + more,
    verdict,
    confidence,
    up,
    status_code: rec.status,
    response_ms: rec.ms,
    url: c.url,
    final_url: rec.final_url,
    redirects: rec.redirects,
    error_kind: up ? null : rec.kind || 'unreachable',
    error: up ? null : (KIND_WORDS[rec.kind] || KIND_WORDS.unreachable).replace(/^./, (x) => x.toUpperCase()) + '.',
    address: rec.address,
    checked_at: rec.checked_at,
    from_cache: rec.cached,
    as_of: rec.checked_at,
    source_name: SOURCE_NAME,
    source_url: c.url,
    fetched_at: rec.checked_at,
    limitations: [
      'This is one GET request from one place on the network. A site can be up for us and down for someone else, or the other way round.',
      'Up means the server answered with a status below 500. A page that asks for a login or blocks automated readers still counts as up.',
      'A check of the same address within 30 seconds returns the same read.',
    ],
  };
  return { status: 200, body, internal: `${rec.cached ? 'cached' : 'live'} ${rec.status ?? rec.code ?? rec.kind}` };
}
