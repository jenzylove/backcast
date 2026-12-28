// Replays the certificate engine against live hosts. Run: node test/cert-replay.mjs
// Value checks open a second handshake inside the test, with strict checking switched on, to the same address.
import tls from 'node:tls';
import { certCheck, warm, privateIp, cleanHost, hostFromQuestion } from '../src/engines/cert/service.mjs';

const Q = (k) => `Is the TLS certificate of ${k} currently valid and trusted?`;
let pass = 0, total = 0;
const fails = [];
const say = (group, label, ok, note = '') => { total++; if (ok) pass++; else fails.push(`${group}: ${label} ${note}`); console.log(`${group.padEnd(12)} | ${label.slice(0, 58).padEnd(58)} | ${ok ? 'ok  ' : 'FAIL'} ${note}`); };

// ---------- shape of every 200 body
function shapeProblems(b) {
  const p = [];
  if (Object.keys(b)[0] !== 'answer') p.push('answer not first');
  if (typeof b.certificate_valid !== 'boolean') p.push('certificate_valid not a boolean');
  if (!b.answer.startsWith('The TLS certificate of')) p.push('answer does not lead with the fact');
  if (b.answer.split(/\s+/).length > 60) p.push('answer over 60 words');
  const words = b.answer.split(/\s+/).filter((w) => !/[.:@\/]\w/.test(w.replace(/[.,]$/, ''))).join(' ');
  if (/[\u2013\u2014]|\s-\s|\w-\w/.test(words)) p.push('dash in words');
  if (b.verdict !== b.answer.split(/\.\s/)[0].replace(/\.$/, '') + '.') p.push('verdict is not the first sentence');
  if (typeof b.confidence !== 'number' || b.confidence < 0 || b.confidence > 1) p.push('confidence');
  for (const k of ['host', 'subject', 'issuer', 'valid_from', 'valid_to', 'days_left', 'names', 'protocol', 'as_of', 'source_name', 'source_url', 'fetched_at', 'limitations', 'records']) if (!(k in b)) p.push('missing ' + k);
  if (b.names.length > 20) p.push('more than 20 names');
  if (b.source_name !== 'TLS handshake from our own server') p.push('source_name');
  return p;
}

// ---------- the second route
function second(host, ip, strict, port = 443) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; clearTimeout(t); try { s.destroy(); } catch { /* closed */ } resolve(v); } };
    const t = setTimeout(() => end({ error: 'timeout' }), 3000);
    const s = tls.connect({ host: ip, port, servername: host, rejectUnauthorized: strict }, () => {
      const c = s.getPeerCertificate();
      end({ ok: true, authorized: s.authorized, valid_to: new Date(c.valid_to).toISOString().replace('.000Z', 'Z'), issuerO: c.issuer.O || c.issuer.CN, subject: c.subject.CN });
    });
    s.on('error', (e) => end({ error: e.code || 'error' }));
  });
}
async function secondRetry(host, ip, strict, port) { let r; for (let i = 0; i < 8; i++) { r = await second(host, ip, strict, port); if (r.ok || (strict && r.error !== 'timeout' && r.error !== 'ECONNRESET')) return r; await new Promise((x) => setTimeout(x, 600)); } return r; }

await warm();

// ---------- group 1: plain shapes
const PLAIN = [
  ['google.com', { host: 'google.com' }, true],
  ['github.com', { host: 'github.com' }, true],
  ['expired.badssl.com', { host: 'expired.badssl.com' }, false, 'expired'],
  ['self-signed.badssl.com', { host: 'self-signed.badssl.com' }, false, 'self_signed'],
  ['wrong.host.badssl.com', { host: 'wrong.host.badssl.com' }, false, 'wrong_name'],
  ['untrusted-root.badssl.com', { host: 'untrusted-root.badssl.com' }, false, 'untrusted_root'],
  ['cloudflare.com', { host: 'cloudflare.com' }, true],
  ['wikipedia.org', { host: 'wikipedia.org' }, true],
  ['mozilla.org', { host: 'mozilla.org' }, true],
  ['amazon.com', { host: 'amazon.com' }, true],
  ['example.com', { host: 'example.com' }, true],
  ['letsencrypt.org', { host: 'letsencrypt.org' }, true],
];
const bodies = {};
for (const [label, q, want, kind] of PLAIN) {
  const t0 = Date.now(); let r = await certCheck(q); if (r.status === 503 && /badssl/.test(label)) r = await certCheck(q); /* the badssl hosts drop connections now and then */ const ms = Date.now() - t0;
  const prob = r.status === 200 ? shapeProblems(r.body) : ['status ' + r.status];
  const ok = r.status === 200 && r.body.certificate_valid === want && (!kind || r.body.reason_kind === kind) && !prob.length;
  if (r.status === 200) bodies[label] = r.body;
  say('plain', label, ok, `${r.status} valid=${r.body.certificate_valid} ${r.body.reason_kind || r.body.error || ''} ${ms}ms ${prob.join(', ')}`);
}

// ---------- group 2: messy inputs
const MESSY = [
  ['upper case and spaces', { host: '  GOOGLE.COM ' }, true, 'google.com'],
  ['url as the host', { host: 'https://github.com/jenzylove/backcast?tab=readme' }, true, 'github.com'],
  ['url with user info and port 443', { host: 'https://me:pw@github.com:443/x' }, true, 'github.com'],
  ['trailing dot', { host: 'google.com.' }, true, 'google.com'],
  ['international name', { host: 'bücher.de' }, null, 'xn--bcher-kva.de'],
  ['whole question only', { question: Q('github.com') }, true, 'github.com'],
  ['question with a url', { question: 'Please tell me if https://www.wikipedia.org/wiki/Main_Page has a good certificate' }, true, 'www.wikipedia.org'],
  ['question for an expired host', { question: Q('expired.badssl.com') }, false, 'expired.badssl.com'],
  ['host wins over question', { host: 'google.com', question: Q('github.com') }, true, 'google.com'],
  ['mail server on 465', { host: 'smtp.gmail.com:465' }, true, 'smtp.gmail.com'],
  ['mail server on 993 in a url', { host: 'imap://imap.gmail.com:993' }, true, 'imap.gmail.com'],
];
for (const [label, q, want, host] of MESSY) {
  const r = await certCheck(q);
  const prob = r.status === 200 ? shapeProblems(r.body) : ['status ' + r.status];
  const ok = r.status === 200 && r.body.host === host && (want === null || r.body.certificate_valid === want) && !prob.length;
  say('messy', label, ok, `${r.status} host=${r.body.host || ''} valid=${r.body.certificate_valid} ${prob.join(', ')}`);
}

// ---------- group 3: the date rule, with a fixed clock on a cached read
const YEAR = 365 * 86400000;
{
  const now = Date.now();
  const future = await certCheck({ host: 'google.com' }, { nowMs: now + 5 * YEAR });
  say('clock', 'five years on a valid certificate has expired', future.status === 200 && future.body.certificate_valid === false && future.body.reason_kind === 'expired' && future.body.days_left < 0 && /expired on/.test(future.body.reason), `${future.body.days_left} ${future.body.reason}`);
  const past = await certCheck({ host: 'google.com' }, { nowMs: now - 20 * YEAR });
  say('clock', 'twenty years back is not yet valid', past.status === 200 && past.body.certificate_valid === false && past.body.reason_kind === 'not_yet', past.body.reason);
  const ok = await certCheck({ host: 'google.com' }, { nowMs: now });
  say('clock', 'now is valid, days_left is a positive number', ok.body.certificate_valid === true && ok.body.days_left > 0 && ok.body.reason === null, `${ok.body.days_left}`);
}

// ---------- group 4: refusals (nothing may open a connection to these)
const REFUSE = [
  ['nothing', {}, 400],
  ['empty host', { host: '' }, 400],
  ['loopback v4', { host: '127.0.0.1' }, 400],
  ['loopback short form', { host: '127.1' }, 400],
  ['decimal address', { host: '2130706433' }, 400],
  ['hex address', { host: '0x7f.0.0.1' }, 400],
  ['localhost', { host: 'localhost' }, 400],
  ['localhost in a url', { host: 'https://localhost:8443/' }, 400],
  ['private 10', { host: '10.1.2.3' }, 400],
  ['private 172.16', { host: '172.16.0.9' }, 400],
  ['private 192.168', { host: '192.168.1.1' }, 400],
  ['cloud metadata address', { host: '169.254.169.254' }, 400],
  ['cloud metadata in a url', { host: 'http://169.254.169.254/latest/meta-data' }, 400],
  ['carrier grade NAT', { host: '100.64.0.1' }, 400],
  ['multicast', { host: '224.0.0.1' }, 400],
  ['reserved 240', { host: '240.0.0.1' }, 400],
  ['unspecified', { host: '0.0.0.0' }, 400],
  ['loopback v6', { host: '[::1]' }, 400],
  ['loopback v6 bare', { host: '::1' }, 400],
  ['unspecified v6', { host: '::' }, 400],
  ['v4 mapped loopback', { host: '::ffff:127.0.0.1' }, 400],
  ['v4 mapped metadata, hex form', { host: '[::ffff:a9fe:a9fe]:443' }, 400],
  ['link local v6', { host: 'fe80::1' }, 400],
  ['unique local v6', { host: 'fd00::1' }, 400],
  ['NAT64 of loopback', { host: '64:ff9b::7f00:1' }, 400],
  ['6to4 of loopback', { host: '2002:7f00:1::1' }, 400],
  ['name ending .local', { host: 'printer.local' }, 400],
  ['name ending .internal', { host: 'db.internal' }, 400],
  ['name ending .localhost', { host: 'app.localhost' }, 400],
  ['name ending .lan', { host: 'router.lan' }, 400],
  ['name ending .home.arpa', { host: 'tv.home.arpa' }, 400],
  ['single label', { host: 'intranet' }, 400],
  ['port 22', { host: 'google.com:22' }, 400],
  ['port 80', { host: 'google.com:80' }, 400],
  ['port 0', { host: 'google.com:0' }, 400],
  ['question naming localhost', { question: Q('localhost') }, 400],
  ['a name that resolves to loopback', { host: 'localtest.me' }, 400],
  ['a name that resolves to loopback, nip.io', { host: '127.0.0.1.nip.io' }, 400],
  ['a name that resolves to a private 10 address', { host: '10.0.0.1.sslip.io' }, 400],
  ['unknown host', { host: 'no-such-host-backcast-check-zzq.com' }, 404],
];
let refusedFast = true;
for (const [label, q, status] of REFUSE) {
  const t0 = Date.now(); const r = await certCheck(q); const ms = Date.now() - t0;
  const plain = r.body.error && /\.$/.test(r.body.error) && !/\d{3}|ERR_|ENOTFOUND|undefined/.test(r.body.error) && r.body.error.length < 140 && !/[\u2013\u2014]|\s-\s/.test(r.body.error);
  const ok = r.status === status && plain && r.body.certificate_valid === undefined && r.body.reason;
  say('refuse', label, ok, `${r.status} ${r.body.reason || ''} ${ms}ms`);
}
{
  const g = privateIp('93.184.216.34') === false && privateIp('2606:4700:4700::1111') === false && privateIp('8.8.8.8') === false && privateIp('1.1.1.1') === false;
  say('refuse', 'public addresses are not blocked by mistake', g);
  const c = cleanHost('HTTPS://User@Example.COM:8443/a?b#c');
  say('refuse', 'cleanHost reduces a url', c.host === 'example.com' && c.port === 8443, JSON.stringify(c));
  say('refuse', 'hostFromQuestion finds the host', hostFromQuestion(Q('www.example.org')) === 'www.example.org', hostFromQuestion(Q('www.example.org')));
}

// ---------- group 5: values against a second route (strict handshake to the same address)
const CHECK = ['google.com', 'github.com', 'cloudflare.com', 'wikipedia.org', 'mozilla.org', 'amazon.com', 'expired.badssl.com', 'self-signed.badssl.com', 'wrong.host.badssl.com', 'untrusted-root.badssl.com'];
for (const h of CHECK) {
  const b = bodies[h] || (await certCheck({ host: h })).body;
  if (!b.address) { say('value', h, false, 'no address in the body'); continue; }
  const strict = await secondRetry(h, b.address, true);
  const loose = await secondRetry(h, b.address, false);
  const agreeTrust = b.certificate_valid ? strict.ok === true : strict.ok !== true;
  const sameDate = loose.ok && loose.valid_to === b.valid_to;
  const sameIssuer = loose.ok && (loose.issuerO === b.issuer_organisation);
  say('value', h, agreeTrust && sameDate && sameIssuer, `ours=${b.certificate_valid} ${b.valid_to} ${b.issuer_organisation} | strict ${strict.ok ? 'passed' : strict.error} | ${loose.valid_to} ${loose.issuerO}`);
}

// ---------- group 6: speed, memory and shared reads
{
  await certCheck({ host: 'google.com' }); const t0 = Date.now(); await certCheck({ host: 'google.com' }); const ms = Date.now() - t0;
  say('speed', 'a warm host answers under 50 ms', ms < 50, `${ms}ms`);
  const t1 = Date.now(); const [a, c] = await Promise.all([certCheck({ host: 'example.org' }), certCheck({ host: 'example.org' })]);
  const ok = a.status === 200 && c.status === 200 && a.body.fetched_at === c.body.fetched_at && a.body.address === c.body.address;
  say('speed', 'two callers at once share one handshake', ok, `${Date.now() - t1}ms`);
  const t2 = Date.now(); await certCheck({ host: 'www.mozilla.org' }); const cold = Date.now() - t2;
  say('speed', 'a cold host answers inside the hard limit', cold < 4300, `${cold}ms`);
  const t3 = Date.now(); const bad = await certCheck({ host: 'no-such-host-backcast-check-zzq.com' }); const dns = Date.now() - t3;
  say('speed', 'a missing name is answered fast', bad.status === 404 && dns < 2000, `${dns}ms`);
}

console.log('');
for (const f of fails) console.log('FAILED ' + f);
console.log(`${pass} of ${total} behaved as expected`);
process.exit(pass === total ? 0 : 1);
