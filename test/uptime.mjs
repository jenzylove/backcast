// Real run test of the uptime engine against live hosts. Run: node test/uptime.mjs
// Each value check is compared with a second, independent GET made inside the test with fetch.
import { uptimeCheck, cleanUrl, urlFromQuestion } from '../src/engines/uptime/service.mjs';

let pass = 0, total = 0;
const say = (label, ok, note = '') => { total++; if (ok) pass++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${note ? '  (' + note + ')' : ''}`); return ok; };
const plain = (s) => typeof s === 'string' && /[.]$/.test(s) && !/[\u2013\u2014]|\s-\s/.test(s) && !/\b(ECONN|ENOTFOUND|ETIMEDOUT|EPROTO|undefined|null|stack)\b/.test(s);
const iso = (s) => typeof s === 'string' && !isNaN(Date.parse(s));

function shape(b) {
  const p = [];
  if (Object.keys(b)[0] !== 'answer') p.push('answer not first');
  if (typeof b.up !== 'boolean') p.push('up');
  if (b.verdict !== b.answer.split(/\.\s/)[0].replace(/\.$/, '') + '.') p.push('verdict is not the first sentence');
  if (!plain(b.answer)) p.push('answer not plain');
  if (typeof b.confidence !== 'number' || b.confidence <= 0 || b.confidence > 1) p.push('confidence');
  if (!(b.status_code === null || Number.isInteger(b.status_code))) p.push('status_code');
  if (!Number.isFinite(b.response_ms) || b.response_ms < 0 || b.response_ms > 11000) p.push('response_ms');
  if (!iso(b.checked_at) || !iso(b.as_of) || !iso(b.fetched_at)) p.push('times');
  for (const k of ['url', 'final_url', 'redirects', 'error_kind', 'error', 'address', 'source_name', 'source_url', 'limitations']) if (!(k in b)) p.push('missing ' + k);
  if (b.up && (b.error_kind !== null || b.error !== null)) p.push('error on an up answer');
  if (!b.up && (!b.error_kind || !plain(b.error))) p.push('down answer without a plain reason');
  return p;
}

async function second(url) {
  try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; BackcastUptime/1.0)' } }); return { status: r.status }; }
  catch (e) { return { error: true }; }
}

// ---- parsing
say('cleanUrl: bare host gets https', cleanUrl('BHP.com').url === 'https://bhp.com/');
say('cleanUrl: link keeps its path', cleanUrl('https://www.bhp.com/about?x=1#top').url === 'https://www.bhp.com/about?x=1');
say('cleanUrl: http allowed', cleanUrl('http://github.com').url === 'http://github.com/');
say('cleanUrl: odd port refused', cleanUrl('https://example.com:22').bad === 'bad_port');
say('cleanUrl: ftp refused', cleanUrl('ftp://example.com').bad === 'invalid_url');
say('cleanUrl: user info refused', cleanUrl('https://a:b@example.com').bad === 'invalid_url');
say('cleanUrl: localhost refused', cleanUrl('localhost').bad === 'private_address');
say('cleanUrl: private v4 refused', cleanUrl('http://192.168.1.1').bad === 'private_address');
say('cleanUrl: v6 loopback refused', cleanUrl('http://[::1]/').bad === 'private_address');
say('urlFromQuestion: link', urlFromQuestion('Is https://www.bhp.com/ up right now?') === 'https://www.bhp.com/');
say('urlFromQuestion: host', urlFromQuestion('Is commbank.com.au online?') === 'commbank.com.au');

// ---- refusals
for (const [label, q, reason, status] of [
  ['nothing asked', {}, 'missing_url', 400],
  ['private address', { url: 'http://10.0.0.1' }, 'private_address', 400],
  ['name that resolves to a private address', { url: 'https://10.255.255.1.nip.io/' }, 'private_address', 400],
  ['bad port', { url: 'https://example.com:22' }, 'bad_port', 400],
]) {
  const r = await uptimeCheck(q);
  say(`refusal ${label}: status and reason`, r.status === status && r.body.reason === reason, `${r.status} ${r.body.reason}`);
  say(`refusal ${label}: one plain sentence`, plain(r.body.error) && Object.keys(r.body).length === 2, r.body.error);
}

// ---- live answers, each with a second read
const cases = [
  ['a big site that is up', 'https://www.commbank.com.au', true],
  ['a redirect followed', 'http://github.com', true],
  ['a question in words', null, true, { question: 'Is https://github.com up right now?' }],
  ['a 404 counts as answering', 'https://httpbin.org/status/404', true],
  ['a 500 counts as down', 'https://the-internet.herokuapp.com/status_codes/500', false, null, 'server_error'],
  ['too many redirects', 'https://httpbin.org/redirect/6', false, null, 'too_many_redirects'],
  ['a name that does not exist', 'https://this-name-does-not-exist-zzq81.com', false, null, 'no_such_host'],
  ['an expired certificate', 'https://expired.badssl.com', false, null, 'certificate'],
  ['a wrong name certificate', 'https://wrong.host.badssl.com', false, null, 'certificate'],
];
for (const [label, url, wantUp, q, kind] of cases) {
  const r = await uptimeCheck(q || { url });
  const b = r.body;
  say(`${label}: 200 answer`, r.status === 200, r.status + ' ' + (b.error || ''));
  if (r.status !== 200) continue;
  const p = shape(b);
  say(`${label}: shape`, p.length === 0, p.join(', '));
  say(`${label}: up is ${wantUp}`, b.up === wantUp, b.answer);
  if (kind) say(`${label}: error kind ${kind}`, b.error_kind === kind, b.error_kind);
  if (wantUp) {
    const s = await second(b.url);
    say(`${label}: a second GET agrees on the status`, !s.error && s.status === b.status_code, `ours ${b.status_code}, second ${s.status}`);
    say(`${label}: reached a public address`, typeof b.address === 'string' && b.address.length > 0, b.address);
  }
}
// The same address within 30 seconds is the same read.
const a1 = await uptimeCheck({ url: 'https://www.commbank.com.au' });
say('repeat within 30 seconds comes from memory', a1.body.from_cache === true && a1.body.checked_at);

console.log(`\n${pass} of ${total}`);
process.exit(pass === total ? 0 : 1);
