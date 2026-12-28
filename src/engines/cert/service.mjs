// TLS certificate check. Question: is the certificate a host serves right now valid and trusted?
// We open a real TLS handshake from our own server and read what Node's own trust store says about the chain for that
// name. "Valid" means the chain is trusted for the name asked AND today is inside the certificate dates. Revocation is
// not checked. A host we cannot reach is never called invalid: no certificate was read, so the answer is a refusal.
//
// SAFETY: the host is chosen by a stranger. Private, loopback, link local, shared, multicast and reserved addresses
// (v4, v6, v4 mapped, NAT64, 6to4) and local looking names are refused. A name is resolved first, every address it
// resolves to must be public, and the handshake goes to the address that was checked (the name is only the SNI and the
// name to verify), so the name cannot change between the check and the connection.
import tls from 'node:tls';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { domainToASCII } from 'node:url';
import { isoZ as isoRaw } from '../../lib/time.mjs';
const isoZ = (ms) => (ms == null || !Number.isFinite(ms) ? null : isoRaw(ms));

const DAY = 86400000;
const HARD_MS = 4000;                 // the whole check, name lookup included
const HEDGE_MS = 450;                 // a new handshake try starts when the last one is still not done after this long
const CACHE_MS = 60_000;              // memory per host and port
const STALE_MS = 6 * 3600_000;        // an earlier read may stand in, labelled, when the host will not answer now
const PORTS = new Set([443, 8443, 993, 995, 465, 636, 853]);
const KNOWN = ['google.com', 'github.com', 'expired.badssl.com', 'self-signed.badssl.com'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SOURCE_NAME = 'TLS handshake from our own server';

// Confidence rule (fixed): 0.95 when the handshake finished and Node named the exact trust failure or none;
// 0.85 when the handshake finished but Node gave a failure code we have no plain wording for;
// 0.7 when an earlier read of the same host stands in because the host would not answer now.

const REFUSAL = {
  missing_host: [400, 'Name a website to check, for example google.com.'],
  invalid_host: [400, 'That does not look like a public website name. Use a name such as google.com.'],
  private_address: [400, 'That name or address is private or reserved, so it cannot be checked. Use a public website name.'],
  bad_port: [400, 'Only the usual secure ports can be checked. Leave the port out to use the standard one.'],
  no_such_host: [404, 'That website name does not exist, so no certificate could be read.'],
  no_certificate: [404, 'That host answered but did not show a certificate, so none could be read.'],
  unreachable: [503, 'That host did not answer a secure connection in time, so no certificate could be read. Try again shortly.'],
  lookup_failed: [503, 'The name could not be looked up right now, so no certificate could be read. Try again shortly.'],
};
const refusal = (reason, internal) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason }, internal }; };
class Refuse extends Error { constructor(reason, internal) { super(reason); this.reason = reason; this.internal = internal; } }

// ---------------------------------------------------------------- reading the request
const str = (v) => (v == null ? '' : String(Array.isArray(v) ? v[0] : v)).trim().slice(0, 600);

// One piece of text typed into the host box: a name, a URL, host:port, an IP, [v6]:port.
export function cleanHost(text) {
  let s = str(text).toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.\-]*:\/\//, '');          // scheme
  s = s.split(/[/?#\\]/)[0];                              // path, query, fragment
  s = s.replace(/^[^@]*@/, '');                           // user info
  let port = null, host = s;
  const br = host.match(/^\[([^\]]*)\](?::(\d{1,6}))?$/);
  if (br) { host = br[1]; port = br[2] ? Number(br[2]) : null; }
  else if ((host.match(/:/g) || []).length === 1) {
    const [h, p] = host.split(':'); host = h;
    if (p !== '') { if (!/^\d{1,6}$/.test(p)) return { bad: 'invalid_host' }; port = Number(p); }
  }
  host = host.replace(/\.+$/, '');
  if (!host) return null;
  if (!net.isIP(host)) { const a = domainToASCII(host); if (!a) return { bad: 'invalid_host' }; host = a; }
  return { host, port };
}

const HOSTLIKE = /(?:\[[0-9a-f:.]+\](?::\d+)?|(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?|[a-z0-9\u00a1-\uffff](?:[a-z0-9\u00a1-\uffff.\-]*[a-z0-9\u00a1-\uffff])?\.[a-z\u00a1-\uffff][a-z0-9\u00a1-\uffff\-]*(?::\d+)?)/i;
const URLLIKE = /https?:\/\/[^\s"'<>]+/i;
// The whole question in words: take the URL or the first host looking word, else the word after "of" or "for".
export function hostFromQuestion(text) {
  const t = str(text);
  if (!t) return '';
  const u = t.match(URLLIKE); if (u) return u[0].replace(/[).,;:!?]+$/, '');
  const m = t.match(HOSTLIKE); if (m) return m[0];
  const w = t.match(/\b(?:of|for|at|on)\s+([^\s?,;:!"']+)/i);
  return w ? w[1] : '';
}

// ---------------------------------------------------------------- what is public
function ip4(s) { const p = s.split('.').map(Number); return p.length === 4 && p.every((n) => n >= 0 && n <= 255) ? p : null; }
export function privateV4(s) {
  const p = ip4(s); if (!p) return true;
  const [a, b, c] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0) || (a === 192 && b === 0 && c === 2) || (a === 192 && b === 88 && c === 99)
    || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113);
}
function groups6(s) {
  let x = s.toLowerCase().split('%')[0];
  const v4 = x.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) { const p = ip4(v4[1]); if (!p) return null; x = x.slice(0, -v4[1].length) + ((p[0] << 8) | p[1]).toString(16) + ':' + ((p[2] << 8) | p[3]).toString(16); }
  const halves = x.split('::'); if (halves.length > 2) return null;
  const a = halves[0] ? halves[0].split(':') : [], b = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - a.length - b.length : 0;
  const all = [...a, ...Array(Math.max(fill, 0)).fill('0'), ...b];
  if (all.length !== 8) return null;
  const g = all.map((h) => parseInt(h || '0', 16));
  return g.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? g : null;
}
export function privateV6(s) {
  const g = groups6(s); if (!g) return true;
  const embed = (hi, lo) => privateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0)) return embed(g[6], g[7]) || (g[5] === 0 && g[6] === 0 && g[7] <= 1); // mapped, compatible, :: and ::1
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0)) return embed(g[6], g[7]);                  // NAT64
  if (g[0] === 0x2002) return embed(g[1], g[2]);                                                                          // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true;                                                                         // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true;                                                                     // documentation
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;                                              // discard
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00) return true; // unique local, link local, site local, multicast
  return (g[0] & 0xe000) !== 0x2000;                                                                                      // only global unicast 2000::/3 is public
}
export const privateIp = (s) => (net.isIPv4(s) ? privateV4(s) : net.isIPv6(s) ? privateV6(s) : true);
const BAD_SUFFIX = /\.(local|localhost|internal|lan|home\.arpa|localdomain|intranet|corp|home|private|invalid|test|example|onion)$/;
export function badName(h) {
  if (h === 'localhost' || !h.includes('.')) return true;                  // single label
  if (BAD_SUFFIX.test(h)) return true;
  if (h.length > 253 || h.split('.').some((l) => !l || l.length > 63)) return true;
  const tld = h.split('.').pop();
  if (!/[a-z]/.test(tld)) return true;                                     // 127.1, 2130706433, 0x7f.1 style numbers
  return !/^[a-z0-9_.\-]+$/.test(h);
}

// ---------------------------------------------------------------- one handshake
const sleepless = (ms, f) => { const t = setTimeout(f, ms); t.unref?.(); return t; };
function handshake(ip, family, host, port, ms) {
  let cancel = () => {};
  const promise = new Promise((resolve) => {
    let done = false, sock;
    cancel = () => { if (done) return; done = true; clearTimeout(timer); try { sock?.destroy(); } catch { /* closed */ } resolve({ error: 'cancelled' }); };
    const end = (v) => { if (done) return; done = true; clearTimeout(timer); try { sock?.destroy(); } catch { /* closed */ } resolve(v); };
    const timer = sleepless(ms, () => end({ error: 'timeout' }));
    try {
      const opts = { host: ip, family, port, rejectUnauthorized: false, timeout: ms, ALPNProtocols: ['http/1.1'] };
      if (!net.isIP(host)) opts.servername = host;
      sock = tls.connect(opts, () => {
        const cert = sock.getPeerCertificate(true);
        end({ authorized: sock.authorized, authError: sock.authorizationError ? String(sock.authorizationError.code || sock.authorizationError) : null, authMessage: sock.authorizationError?.message || '', protocol: sock.getProtocol(), cert });
      });
      sock.on('timeout', () => end({ error: 'timeout' }));
      sock.on('error', (e) => end({ error: e.code || 'error' }));
    } catch (e) { end({ error: e.code || 'error' }); }
  });
  return { promise, cancel: () => cancel() };
}

// ---------------------------------------------------------------- reading the certificate
const num = (v) => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? t : null; };
const orgOf = (n) => (n && (n.O || n.CN || n.OU)) || '';
const nameOf = (n) => (n && (n.CN || n.O || n.OU)) || '';
function sans(c) {
  const out = [];
  for (const part of String(c.subjectaltname || '').split(/,\s*/)) {
    const m = part.match(/^(?:DNS|IP Address):(.*)$/); if (m) out.push(m[1].trim());
  }
  return out;
}
function chainOf(leaf) {
  const out = []; const seen = new Set(); let c = leaf;
  while (c && c.raw && !seen.has(c.fingerprint256 || c.serialNumber) && out.length < 8) {
    seen.add(c.fingerprint256 || c.serialNumber);
    out.push(c);
    c = c.issuerCertificate && c.issuerCertificate !== c ? c.issuerCertificate : null;
  }
  return out;
}
const slim = (c, role) => ({
  role, subject: nameOf(c.subject), issuer: nameOf(c.issuer), issuer_organisation: orgOf(c.issuer),
  valid_from: isoZ(num(c.validFromDate ?? c.valid_from)), valid_to: isoZ(num(c.validToDate ?? c.valid_to)),
  serial_number: c.serialNumber || null, fingerprint256: c.fingerprint256 || null,
});

function buildRecord(host, port, ip, hs, atMs) {
  const leaf = hs.cert;
  const from = num(leaf.validFromDate ?? leaf.valid_from), to = num(leaf.validToDate ?? leaf.valid_to);
  const names = sans(leaf);
  const chain = chainOf(leaf);
  const records = chain.map((c, i) => slim(c, i === 0 ? 'leaf' : (c.issuerCertificate === c || !c.issuerCertificate || nameOf(c.subject) === nameOf(c.issuer)) ? 'root' : 'intermediate'));
  return {
    host, port, ip, protocol: hs.protocol || null, authorized: hs.authorized, authError: hs.authError, authMessage: hs.authMessage,
    from, to, subject: nameOf(leaf.subject), subjectOrg: orgOf(leaf.subject), issuer: nameOf(leaf.issuer), issuerOrg: orgOf(leaf.issuer),
    names, serial: leaf.serialNumber || null, fingerprint256: leaf.fingerprint256 || null, bits: leaf.bits || null,
    selfIssued: !!leaf.subject && !!leaf.issuer && nameOf(leaf.subject) === nameOf(leaf.issuer) && orgOf(leaf.subject) === orgOf(leaf.issuer),
    records, readAt: atMs,
  };
}

const fmtDate = (ms) => { const u = new Date(ms); return `${u.getUTCDate()} ${MON[u.getUTCMonth()]} ${u.getUTCFullYear()}`; };
function judge(rec, nowMs) {
  const inside = rec.from != null && rec.to != null && nowMs >= rec.from && nowMs <= rec.to;
  const code = rec.authError;
  if (rec.authorized && inside) return { valid: true, kind: 'ok', reason: null, known: true };
  if (rec.to != null && nowMs > rec.to) return { valid: false, kind: 'expired', reason: `The certificate expired on ${fmtDate(rec.to)}.`, known: true };
  if (rec.from != null && nowMs < rec.from) return { valid: false, kind: 'not_yet', reason: `The certificate is not valid until ${fmtDate(rec.from)}.`, known: true };
  const map = {
    CERT_HAS_EXPIRED: ['expired', `The certificate or one in its chain has expired.`],
    CERT_NOT_YET_VALID: ['not_yet', 'The certificate or one in its chain is not valid yet.'],
    DEPTH_ZERO_SELF_SIGNED_CERT: ['self_signed', 'The certificate is self signed, so no trusted authority vouches for it.'],
    SELF_SIGNED_CERT_IN_CHAIN: ['untrusted_root', 'The chain ends in a root that is not in the trusted list.'],
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: ['incomplete_chain', 'The server did not send the full chain, so the certificate cannot be tied to a trusted authority.'],
    UNABLE_TO_GET_ISSUER_CERT_LOCALLY: ['incomplete_chain', 'The issuer of the certificate is not in the trusted list.'],
    UNABLE_TO_GET_ISSUER_CERT: ['incomplete_chain', 'The issuer of the certificate is not in the trusted list.'],
    ERR_TLS_CERT_ALTNAME_INVALID: ['wrong_name', 'The certificate was issued for other names, not this one.'],
    HOSTNAME_MISMATCH: ['wrong_name', 'The certificate was issued for other names, not this one.'],
    CERT_REVOKED: ['revoked', 'The certificate has been revoked.'],
    CERT_UNTRUSTED: ['untrusted_root', 'The chain is not trusted.'],
    CERT_CHAIN_TOO_LONG: ['untrusted_root', 'The chain is too long to be trusted.'],
  };
  if (code && map[code]) return { valid: false, kind: map[code][0], reason: map[code][1], known: true };
  if (!rec.authorized) return { valid: false, kind: 'not_trusted', reason: 'The chain is not trusted by the list of authorities we check against.', known: false };
  return { valid: false, kind: 'dates', reason: 'The certificate dates could not be read.', known: false };
}

// ---------------------------------------------------------------- the check, with memory and one shared read
const memory = new Map();   // key -> { at, rec }  last good read
const inflight = new Map(); // key -> promise
const remember = (key, rec) => { memory.set(key, { at: Date.now(), rec }); if (memory.size > 500) memory.delete(memory.keys().next().value); };

async function liveRead(host, port) {
  const deadline = Date.now() + HARD_MS;
  let addrs;
  if (net.isIP(host)) {
    if (privateIp(host)) throw new Refuse('private_address', 'ip literal in a private range');
    addrs = [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
  } else {
    if (badName(host)) throw new Refuse(/[^a-z0-9_.\-]/.test(host) || host.length > 253 ? 'invalid_host' : 'private_address', 'name refused');
    try {
      addrs = await Promise.race([lookup(host, { all: true }), new Promise((_, rej) => sleepless(Math.max(deadline - Date.now(), 1), () => rej(Object.assign(new Error('t'), { code: 'EAI_AGAIN' }))))]);
    } catch (e) {
      if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') throw new Refuse('no_such_host', 'dns says no');
      throw new Refuse('lookup_failed', `dns ${e.code}`);
    }
    if (!addrs.length) throw new Refuse('no_such_host', 'no addresses');
    if (addrs.some((a) => privateIp(a.address))) throw new Refuse('private_address', 'name resolves to a private address');
    addrs.sort((a, b) => a.family - b.family);                             // version 4 first, it is the route most hosts answer on
  }
  // Hedged tries: a second handshake starts when the first is slow or fails, the first good one wins. A lost
  // packet or a reset then costs a fraction of a second instead of the whole limit.
  const hs = await new Promise((resolve) => {
    let started = 0, open = 0, last = 'timeout', finished = false; const socks = [];
    const finish = (v) => { if (finished) return; finished = true; clearTimeout(hedge); clearTimeout(stop); for (const x of socks) x.cancel(); resolve(v); };
    const stop = sleepless(Math.max(deadline - Date.now(), 1), () => finish({ error: last }));
    let hedge;
    const launch = () => {
      if (finished || started >= 6 || Date.now() > deadline - 80) { if (!open) finish({ error: last }); return; }
      const a = addrs[started++ % addrs.length]; open++;
      const h = handshake(a.address, a.family, host, port, Math.max(deadline - Date.now(), 100), a);
      socks.push(h);
      h.promise.then((r) => {
        open--;
        if (!r.error) return finish({ ...r, ip: a.address });
        last = r.error;
        if (/^ERR_SSL|WRONG_VERSION|PROTOCOL/.test(last)) return finish({ tlsRefused: last });
        launch();
      });
      clearTimeout(hedge); hedge = sleepless(HEDGE_MS, launch);
    };
    launch();
  });
  if (hs.tlsRefused) throw new Refuse('no_certificate', `tls refused: ${hs.tlsRefused}`);
  if (hs.error) throw new Refuse('unreachable', `no handshake: ${hs.error}`);
  if (!hs.cert || !hs.cert.raw) throw new Refuse('no_certificate', 'handshake without a certificate');
  return buildRecord(host, port, hs.ip, hs, Date.now());
}

function read(host, port, fresh = false) {
  const key = `${host}:${port}`;
  const hit = memory.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve({ rec: hit.rec, cached: true, stale: false });
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try { const rec = await liveRead(host, port); remember(key, rec); return { rec, cached: false, stale: false }; }
    catch (e) {
      if (e instanceof Refuse && e.reason === 'unreachable' && hit && Date.now() - hit.at < STALE_MS) return { rec: hit.rec, cached: true, stale: true };
      throw e;
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// ---------------------------------------------------------------- the handler
export async function certCheck(q = {}, { nowMs = Date.now() } = {}) {
  const raw = str(q.host) || hostFromQuestion(q.question);
  if (!raw) return refusal('missing_host', 'no host');
  const c = cleanHost(raw);
  if (!c) return refusal('missing_host', 'empty host');
  if (c.bad) return refusal(c.bad, 'bad characters');
  const port = c.port ?? 443;
  if (!PORTS.has(port)) return refusal('bad_port', `port ${port}`);
  let got;
  try { got = await read(c.host, port); }
  catch (e) { return e instanceof Refuse ? refusal(e.reason, e.internal) : refusal('unreachable', `unexpected ${e.code || e.message}`); }
  const { rec, stale } = got;
  const j = judge(rec, nowMs);
  const shown = rec.port === 443 ? rec.host : `${rec.host}:${rec.port}`;
  const daysDiff = rec.to == null ? null : (rec.to - nowMs) / DAY;
  const days_left = daysDiff == null ? null : daysDiff >= 0 ? Math.floor(daysDiff) : -Math.floor(-daysDiff);
  const issuerWords = rec.issuerOrg || rec.issuer || 'an unnamed issuer';
  const verdict = j.valid
    ? `The TLS certificate of ${shown} is valid and trusted.`
    : `The TLS certificate of ${shown} is not valid or not trusted.`;
  const more = j.valid
    ? ` It was issued by ${issuerWords} and runs to ${fmtDate(rec.to)}, which is ${days_left} days from now.`
    : ` ${j.reason}`;
  const limitations = [
    'Revocation is not checked, so a certificate that was revoked but is still inside its dates would show as valid.',
    'Trust is judged against the list of authorities that ships with our server software, which follows the Mozilla list.',
    'This is one handshake from one place on the network, on the port named in the answer.',
  ];
  if (stale) limitations.unshift(`The host did not answer just now, so this is the read taken at ${isoZ(rec.readAt)}. The validity dates were checked against the time of this answer.`);
  const body = {
    answer: verdict + more,
    verdict,
    confidence: stale ? 0.7 : j.known ? 0.95 : 0.85,
    certificate_valid: j.valid,
    host: rec.host,
    port: rec.port,
    reason: j.reason,
    reason_kind: j.kind,
    subject: rec.subject,
    issuer: rec.issuer,
    issuer_organisation: rec.issuerOrg,
    valid_from: isoZ(rec.from),
    valid_to: isoZ(rec.to),
    days_left,
    names: rec.names.slice(0, 20),
    names_total: rec.names.length,
    protocol: rec.protocol,
    address: rec.ip,
    serial_number: rec.serial,
    fingerprint256: rec.fingerprint256,
    chain_length: rec.records.length,
    records: rec.records,
    from_earlier_read: stale,
    as_of: isoZ(stale ? rec.readAt : nowMs),
    source_name: SOURCE_NAME,
    source_url: `https://${rec.host.includes(':') ? `[${rec.host}]` : rec.host}${rec.port === 443 ? '' : ':' + rec.port}/`,
    fetched_at: isoZ(rec.readAt),
    limitations,
  };
  return { status: 200, body, internal: `${got.cached ? 'cached' : 'live'} ${rec.authError || 'authorized'}` };
}

// Checks the four hosts the network is known to ask about, so the first question already has a warm name lookup.
// They are then read again every 45 seconds, so an answer about them always rests on a read under a minute old.
let keeper = null;
export async function warm() {
  await Promise.allSettled(KNOWN.map((h) => read(h, 443)));
  if (!keeper) {
    keeper = setInterval(() => { for (const h of KNOWN) read(h, 443, true).catch(() => {}); }, 45_000);
    keeper.unref?.();
  }
}
