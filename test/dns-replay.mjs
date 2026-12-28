// Replays the DNS record engine against live public resolvers.
// Run: node test/dns-replay.mjs
// Value checks ask the other resolver directly (the engine reads Cloudflare first, so the test asks Google, and the other way round
// when Google answered) and compare the records.
import { dnsRecord, cleanHost } from '../src/engines/dns/service.mjs';
import { txtValue } from '../src/lib/doh.mjs';

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'SOA', 'CAA', 'SRV', 'PTR'];
// [group, label, query, expect]
// expect: { has, type, name, status (dns word), alias, cmp (true: compare with the other resolver), contains, status200 }
// or { refuse: reason, code: 400 }
const E = (o) => o;
const R = (reason, code = 400) => ({ refuse: reason, code });
const CASES = [
  // every record type, plain shapes
  ['types', 'A example.com', { name: 'example.com', record_type: 'A' }, E({ has: true, type: 'A', cmp: true })],
  ['types', 'AAAA cloudflare.com', { name: 'cloudflare.com', record_type: 'AAAA' }, E({ has: true, type: 'AAAA' })],
  ['types', 'CNAME on an alias', { name: 'www.github.com', record_type: 'CNAME' }, E({ has: true, type: 'CNAME', cmp: true })],
  ['types', 'CNAME on a name that is not an alias', { name: 'github.com', record_type: 'CNAME' }, E({ has: false, type: 'CNAME', status: 'NOERROR' })],
  ['types', 'MX gmail.com', { name: 'gmail.com', record_type: 'MX' }, E({ has: true, type: 'MX', cmp: true })],
  ['types', 'MX null record', { name: 'example.com', record_type: 'MX' }, E({ has: true, type: 'MX', cmp: true })],
  ['types', 'NS google.com', { name: 'google.com', record_type: 'NS' }, E({ has: true, type: 'NS', cmp: true })],
  ['types', 'NS cloudflare.com', { name: 'cloudflare.com', record_type: 'NS' }, E({ has: true, type: 'NS', cmp: true })],
  ['types', 'TXT example.com', { name: 'example.com', record_type: 'TXT' }, E({ has: true, type: 'TXT', cmp: true })],
  ['types', 'SOA google.com', { name: 'google.com', record_type: 'SOA' }, E({ has: true, type: 'SOA', cmp: true })],
  ['types', 'CAA google.com', { name: 'google.com', record_type: 'CAA' }, E({ has: true, type: 'CAA', cmp: true })],
  ['types', 'SRV gmail imaps', { name: '_imaps._tcp.gmail.com', record_type: 'SRV' }, E({ has: true, type: 'SRV', cmp: true })],
  ['types', 'PTR by reverse name', { name: '8.8.8.8.in-addr.arpa', record_type: 'PTR' }, E({ has: true, type: 'PTR', cmp: true })],
  // underscore names
  ['underscore', '_dmarc.google.com TXT', { name: '_dmarc.google.com', record_type: 'TXT' }, E({ has: true, type: 'TXT', cmp: true, name: '_dmarc.google.com' })],
  ['underscore', '_dmarc.gmail.com TXT', { name: '_dmarc.gmail.com', record_type: 'TXT' }, E({ has: true, type: 'TXT', cmp: true })],
  ['underscore', '_spf.google.com TXT', { name: '_spf.google.com', record_type: 'TXT' }, E({ has: true, type: 'TXT', cmp: true })],
  ['underscore', 'selector style name, no such record', { name: 'selector1._domainkey.example.com', record_type: 'CNAME' }, E({ has: false, type: 'CNAME', name: 'selector1._domainkey.example.com' })],
  ['underscore', '_dmarc under upper case', { name: '_DMARC.Google.COM', record_type: 'txt' }, E({ has: true, type: 'TXT', name: '_dmarc.google.com' })],
  // name shapes
  ['name', 'URL with path', { name: 'https://www.google.com/search?q=dns', record_type: 'A' }, E({ has: true, type: 'A', name: 'www.google.com' })],
  ['name', 'URL with port and user', { name: 'http://user@example.com:8080/x', record_type: 'A' }, E({ has: true, type: 'A', name: 'example.com' })],
  ['name', 'email address', { name: 'someone@gmail.com', record_type: 'MX' }, E({ has: true, type: 'MX', name: 'gmail.com' })],
  ['name', 'trailing dot and capitals', { name: 'GOOGLE.COM.', record_type: 'NS' }, E({ has: true, type: 'NS', name: 'google.com' })],
  ['name', 'quotes and spaces', { name: '  "example.com"  ', record_type: 'A' }, E({ has: true, type: 'A', name: 'example.com' })],
  ['name', 'international name', { name: 'münchen.de', record_type: 'NS' }, E({ has: true, type: 'NS', name: 'xn--mnchen-3ya.de' })],
  ['name', 'IP with PTR (v4)', { name: '8.8.8.8', record_type: 'PTR' }, E({ has: true, type: 'PTR', name: '8.8.8.8.in-addr.arpa', cmp: true, contains: 'dns.google' })],
  ['name', 'IP with PTR (v6)', { name: '2001:4860:4860::8888', record_type: 'PTR' }, E({ has: true, type: 'PTR', cmp: true, contains: 'dns.google' })],
  ['name', 'IP with PTR, no record', { name: '192.0.2.55', record_type: 'PTR' }, E({ has: false, type: 'PTR' })],
  ['name', 'IP and no type becomes PTR', { name: '1.1.1.1' }, E({ has: true, type: 'PTR', contains: 'one.one.one.one' })],
  // absent
  ['absent', 'name does not exist', { name: 'no-such-name-xq7.google.com', record_type: 'A' }, E({ has: false, type: 'A', status: 'NXDOMAIN', cmp: true })],
  ['absent', 'invalid top level', { name: 'something.invalid', record_type: 'MX' }, E({ has: false, type: 'MX', status: 'NXDOMAIN' })],
  ['absent', 'exists, no CAA', { name: 'example.com', record_type: 'CAA' }, E({ has: false, type: 'CAA', status: 'NOERROR', cmp: true })],
  ['absent', 'exists, no SRV', { name: 'example.com', record_type: 'SRV' }, E({ has: false, type: 'SRV', status: 'NOERROR' })],
  ['absent', 'google.com is not an alias', { name: 'google.com', record_type: 'CNAME' }, E({ has: false, type: 'CNAME', status: 'NOERROR' })],
  ['absent', 'SRV at a name that does not exist', { name: '_xmpp-client._tcp.gmail.com', record_type: 'SRV' }, E({ has: false, type: 'SRV', status: 'NXDOMAIN', cmp: true })],
  ['absent', 'alias followed for A', { name: 'www.github.com', record_type: 'A' }, E({ has: true, type: 'A', alias: 'github.com' })],
  // loose type words
  ['loose', 'mx record', { name: 'gmail.com', record_type: 'mx record' }, E({ has: true, type: 'MX' })],
  ['loose', 'mail servers', { name: 'gmail.com', record_type: 'mail servers' }, E({ has: true, type: 'MX' })],
  ['loose', 'name servers', { name: 'google.com', record_type: 'name servers' }, E({ has: true, type: 'NS' })],
  ['loose', 'IPv6 address', { name: 'cloudflare.com', record_type: 'IPv6 address' }, E({ has: true, type: 'AAAA' })],
  ['loose', 'text record', { name: 'example.com', record_type: 'text record' }, E({ has: true, type: 'TXT' })],
  ['loose', 'TYPE16', { name: 'example.com', record_type: 'TYPE16' }, E({ has: true, type: 'TXT' })],
  ['loose', 'number 15', { name: 'gmail.com', record_type: '15' }, E({ has: true, type: 'MX' })],
  ['loose', 'lower case aaaa with spaces', { name: 'cloudflare.com', record_type: ' aaaa ' }, E({ has: true, type: 'AAAA' })],
  ['loose', 'no type, name only', { name: 'example.com' }, E({ has: true, type: 'A', limit: 'No record type' })],
  // whole request in the question
  ['question', 'MX in a sentence', { question: 'Does google.com have an MX record?' }, E({ has: true, type: 'MX', name: 'google.com' })],
  ['question', 'name servers in a sentence', { question: 'What are the name servers of cloudflare.com?' }, E({ has: true, type: 'NS', name: 'cloudflare.com' })],
  ['question', 'TXT at an underscore name', { question: 'Is there a TXT record at _dmarc.google.com?' }, E({ has: true, type: 'TXT', name: '_dmarc.google.com' })],
  ['question', 'PTR for an IP', { question: 'Look up the PTR record for 8.8.8.8' }, E({ has: true, type: 'PTR', name: '8.8.8.8.in-addr.arpa' })],
  ['question', 'IPv6 in a sentence', { question: 'Is there an IPv6 address for cloudflare.com?' }, E({ has: true, type: 'AAAA' })],
  ['question', 'missing record, in a sentence', { question: 'Does no-such-name-xq7.google.com have an A record?' }, E({ has: false, type: 'A', status: 'NXDOMAIN' })],
  ['question', 'messy name param, type param ok', { name: 'Does google.com have records', record_type: 'NS' }, E({ has: true, type: 'NS', name: 'google.com' })],
  ['question', 'params win over question', { name: 'gmail.com', record_type: 'MX', question: 'Find the A record for example.org' }, E({ has: true, type: 'MX', name: 'gmail.com' })],
  // must refuse
  ['refuse', 'nothing', {}, R('missing_name')],
  ['refuse', 'type only', { record_type: 'MX' }, R('missing_name')],
  ['refuse', 'empty name', { name: '', record_type: 'A' }, R('missing_name')],
  ['refuse', 'not a domain', { name: 'not a domain at all!!!', record_type: 'A' }, R('bad_name')],
  ['refuse', 'chat only', { question: 'hello how are you today' }, R('bad_name')],
  ['refuse', 'label too long', { name: `${'a'.repeat(64)}.com`, record_type: 'A' }, R('bad_name')],
  ['refuse', 'unknown type word', { name: 'example.com', record_type: 'blorp' }, R('unknown_type')],
];

// ---- the second route
const SECOND = {
  google: (n, t) => `https://dns.google/resolve?name=${encodeURIComponent(n)}&type=${t}`,
  cloudflare: (n, t) => `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(n)}&type=${t}`,
};
async function other(usedResolver, name, type) {
  const route = usedResolver === 'cloudflare' ? 'google' : 'cloudflare';
  const res = await fetch(SECOND[route](name, type), { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) });
  const j = await res.json();
  const code = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, CAA: 257 }[type];
  const rows = (j.Answer || []).filter((a) => a.type === code).map((a) => String(a.data));
  return { route, status: j.Status, rows };
}
const nd = (s) => String(s).replace(/\.$/, '').toLowerCase();
function ours(type, records) {
  switch (type) {
    case 'A': case 'AAAA': return records.map((r) => r.address.toLowerCase());
    case 'NS': case 'CNAME': case 'PTR': return records.map((r) => nd(r.host));
    case 'MX': return records.map((r) => `${r.priority} ${nd(r.host)}`);
    case 'TXT': return records.map((r) => r.text);
    case 'SOA': return records.map((r) => nd(r.primary_server));
    case 'SRV': return records.map((r) => `${r.priority} ${r.weight} ${r.port} ${nd(r.target)}`);
    default: return records.map(() => 'x');
  }
}
function theirs(type, rows) {
  switch (type) {
    case 'A': case 'AAAA': return rows.map((s) => s.toLowerCase());
    case 'NS': case 'CNAME': case 'PTR': return rows.map(nd);
    case 'MX': return rows.map((s) => { const [p, ...h] = s.split(/\s+/); return `${p} ${nd(h.join(' '))}`; });
    case 'TXT': return rows.map(txtValue);
    case 'SOA': return rows.map((s) => nd(s.split(/\s+/)[0]));
    case 'SRV': return rows.map((s) => { const p = s.split(/\s+/); return `${p[0]} ${p[1]} ${p[2]} ${nd(p[3])}`; });
    default: return rows.map(() => 'x');
  }
}
const sameSet = (a, b) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

// ---- shape checks that apply to every answer
function shapeProblems(b) {
  const bad = [];
  if (Object.keys(b)[0] !== 'answer') bad.push('answer is not the first key');
  if (!/^(Yes|No)[,.]/.test(b.answer)) bad.push('answer does not start with the fact');
  if (/\s[-\u2013\u2014]\s|[\u2013\u2014]/.test(b.answer + ' ' + b.verdict)) bad.push('dash in the answer');
  if (b.answer.split(/\s+/).length > 60) bad.push('answer too long');
  if (typeof b.has_record !== 'boolean') bad.push('has_record is not a boolean');
  if (!b.answer.startsWith(b.verdict)) bad.push('verdict is not the start of the answer');
  if (!(b.confidence >= 0 && b.confidence <= 1)) bad.push('confidence out of range');
  for (const k of ['name', 'record_type', 'record_count', 'records', 'dns_status', 'dns_status_code', 'resolver', 'as_of', 'source_name', 'source_url', 'fetched_at', 'limitations']) if (!(k in b)) bad.push('missing ' + k);
  if (b.record_count !== undefined && b.has_record !== (b.record_count > 0)) bad.push('has_record disagrees with record_count');
  if (!Array.isArray(b.records) || !Array.isArray(b.limitations)) bad.push('records or limitations is not an array');
  return bad;
}

let pass = 0, total = 0, cmpDone = 0, slowest = 0;
for (const [group, label, q, ex] of CASES) {
  total++;
  const t0 = Date.now();
  const r = await dnsRecord(q);
  const ms = Date.now() - t0; slowest = Math.max(slowest, ms);
  const problems = [];
  let note = '';
  if (ex.refuse) {
    if (r.status !== ex.code) problems.push(`status ${r.status}`);
    if (r.body.reason !== ex.refuse) problems.push(`reason ${r.body.reason}`);
    const e = String(r.body.error || '');
    if (!e || /\d{3}|undefined|Error:/.test(e) || e.split(/[.!?]\s/).length > 1 || /\s[-\u2013\u2014]\s/.test(e)) problems.push('error is not one plain sentence');
    if (q.name && e.includes(q.name)) problems.push('error echoes the request');
    note = e;
  } else {
    const b = r.body;
    if (r.status !== 200) problems.push(`status ${r.status}: ${b.error}`);
    else {
      problems.push(...shapeProblems(b));
      if (b.has_record !== ex.has) problems.push(`has_record ${b.has_record}, wanted ${ex.has}`);
      if (b.record_type !== ex.type) problems.push(`type ${b.record_type}`);
      if (ex.name && b.name !== ex.name) problems.push(`name ${b.name}`);
      if (ex.status && b.dns_status !== ex.status) problems.push(`dns_status ${b.dns_status}`);
      if (ex.alias && b.alias_of !== ex.alias) problems.push(`alias_of ${b.alias_of}`);
      if (ex.contains && !JSON.stringify(b.records).includes(ex.contains)) problems.push(`records lack ${ex.contains}`);
      if (ex.limit && !b.limitations.some((l) => l.includes(ex.limit))) problems.push('limitation missing');
      if (ms > 5000) problems.push('slower than 5 seconds');
      if (b.has_record && !b.records.length) problems.push('true with no records');
      if (!b.has_record && b.records.length) problems.push('false with records');
      if (ex.cmp) {
        try {
          const o = await other(b.resolver, b.name, b.record_type);
          cmpDone++;
          const mine = ours(b.record_type, b.records), their = theirs(b.record_type, o.rows);
          const stable = ['NS', 'MX', 'TXT', 'SOA', 'CAA', 'CNAME', 'PTR', 'SRV'].includes(b.record_type);
          if ((o.rows.length > 0) !== b.has_record) problems.push(`${o.route} says has_record ${o.rows.length > 0}`);
          else if (b.record_type === 'CAA' ? o.rows.length !== b.record_count : stable ? !sameSet(mine, their) : !mine.some((x) => their.includes(x)) && b.has_record) problems.push(`records differ from ${o.route}: ${mine.join('|').slice(0, 80)} vs ${their.join('|').slice(0, 80)}`);
          note = `also ${o.route}: ${o.rows.length} records`;
        } catch (e) { problems.push('second route failed: ' + e.message); }
      }
      if (!note) note = b.answer.slice(0, 90);
    }
  }
  const ok = problems.length === 0;
  if (ok) pass++;
  console.log(`${group.padEnd(10)} | ${label.slice(0, 40).padEnd(40)} | ${ok ? 'ok  ' : 'FAIL'} ${r.status} | ${String(ms).padStart(4)}ms | ${note}`);
  if (!ok) console.log('      ' + problems.join('; '));
}

// ---- the cleaning helper by itself
const CLEAN = [['HTTPS://Example.COM/a/b?c=d#e', 'example.com'], ['a.b@Sub.Example.org.', 'sub.example.org'], ['_dmarc.example.com', '_dmarc.example.com'], ['*.example.com', '*.example.com'], ['example.com:443', 'example.com'], ['-bad.example.com', null], ['a..b.com', null], ['', null]];
for (const [raw, want] of CLEAN) {
  total++;
  const c = cleanHost(raw); const got = c && c.host ? c.host : null;
  const ok = got === want;
  if (ok) pass++;
  console.log(`clean      | ${JSON.stringify(raw).slice(0, 40).padEnd(40)} | ${ok ? 'ok  ' : 'FAIL'} | ${got}`);
}
// two asks at once and a repeat are fast
const t1 = Date.now(); await dnsRecord({ name: 'example.com', record_type: 'A' }); const repeatMs = Date.now() - t1;
console.log(`\nValue checks against the other resolver: ${cmpDone}. Slowest ${slowest} ms, a repeat ${repeatMs} ms`);
console.log(`${pass} of ${total} behaved as expected`);
process.exit(pass === total && cmpDone >= 10 ? 0 : 1);
