// Replays the email domain security engine against the live resolvers.
// Run: node test/mail-replay.mjs
// Value checks ask Google Public DNS directly (dns.google, a second route) and compare the status and the records.
import { writeFileSync } from 'node:fs';
import { mailSecurity } from '../src/engines/mail/service.mjs';

const NX = 'no-such-domain-bc7731qz.com';
// [label, query, expect]
// expect: { ok, status, qn, qt, has, count0, conf, limit } for an answer, or { refuse: reason, code } for a refusal.
// second: true asks dns.google for the same name and type and compares.
const CASES = [
  ['MX plain', { domain: 'gmail.com', record_type: 'MX' }, { ok: true, qn: 'gmail.com', qt: 'MX', has: 'mail server', second: true }],
  ['TXT plain', { domain: 'gmail.com', record_type: 'TXT' }, { ok: true, qn: 'gmail.com', qt: 'TXT', has: 'TXT record', second: true }],
  ['A plain', { domain: 'gmail.com', record_type: 'A' }, { ok: true, qn: 'gmail.com', qt: 'A', has: 'A record' }],
  ['AAAA plain', { domain: 'gmail.com', record_type: 'AAAA' }, { ok: true, qn: 'gmail.com', qt: 'AAAA' }],
  ['NS plain', { domain: 'gmail.com', record_type: 'NS' }, { ok: true, qn: 'gmail.com', qt: 'NS', has: 'NS record', second: true }],
  ['CAA plain', { domain: 'gmail.com', record_type: 'CAA' }, { ok: true, qn: 'gmail.com', qt: 'CAA', has: 'CAA record', second: true }],
  ['SOA plain', { domain: 'gmail.com', record_type: 'SOA' }, { ok: true, qn: 'gmail.com', qt: 'SOA', has: 'primary name server', second: true }],
  ['DMARC word', { domain: 'gmail.com', record_type: 'DMARC' }, { ok: true, qn: '_dmarc.gmail.com', qt: 'TXT', has: 'DMARC policy', second: true }],
  ['SPF word', { domain: 'gmail.com', record_type: 'SPF' }, { ok: true, qn: 'gmail.com', qt: 'TXT', has: 'SPF record' }],
  ['DKIM word, no selector', { domain: 'gmail.com', record_type: 'DKIM' }, { ok: true, qn: 'gmail.com', qt: 'TXT', has: 'No selector', conf: 0.8 }],
  ['DKIM with selector param', { domain: 'gmail.com', record_type: 'DKIM', selector: '20230601' }, { ok: true, qn: '20230601._domainkey.gmail.com', qt: 'TXT', has: 'DKIM key is published', second: true }],
  ['DKIM selector in question', { question: 'Is there a DKIM record for gmail.com with selector 20230601?' }, { ok: true, qn: '20230601._domainkey.gmail.com', qt: 'TXT' }],
  ['full DKIM name as TXT', { domain: '20230601._domainkey.gmail.com', record_type: 'TXT' }, { ok: true, qn: '20230601._domainkey.gmail.com', qt: 'TXT' }],
  ['full DKIM name, no type', { domain: '20230601._domainkey.gmail.com' }, { ok: true, qn: '20230601._domainkey.gmail.com', qt: 'TXT', has: 'DKIM' }],
  ['DKIM selector that is missing', { domain: 'gmail.com', record_type: 'DKIM', selector: 'nosuchsel' }, { ok: false, status: 'NXDOMAIN', qn: 'nosuchsel._domainkey.gmail.com' }],
  ['lower case mx', { domain: 'gmail.com', record_type: 'mx' }, { ok: true, qt: 'MX' }],
  ['loose: mail servers', { domain: 'outlook.com', record_type: 'mail servers' }, { ok: true, qt: 'MX', qn: 'outlook.com' }],
  ['loose: dmarc policy', { domain: 'github.com', record_type: 'dmarc policy' }, { ok: true, qn: '_dmarc.github.com', has: 'quarantine' }],
  ['loose: Mx Records', { domain: 'w3.org', record_type: 'Mx Records' }, { ok: true, qt: 'MX', second: true }],
  ['loose: start of authority', { domain: 'ietf.org', record_type: 'start of authority' }, { ok: true, qt: 'SOA' }],
  ['loose: certificate authority', { domain: 'google.com', record_type: 'certificate authority authorization' }, { ok: true, qt: 'CAA' }],
  ['email address as domain', { domain: 'Someone.Else@Outlook.com', record_type: 'MX' }, { ok: true, qn: 'outlook.com', qt: 'MX' }],
  ['_dmarc already in name, DMARC', { domain: '_dmarc.gmail.com', record_type: 'DMARC' }, { ok: true, qn: '_dmarc.gmail.com', qt: 'TXT' }],
  ['_dmarc already in name, TXT', { domain: '_dmarc.freebsd.org', record_type: 'TXT' }, { ok: true, qn: '_dmarc.freebsd.org', qt: 'TXT', second: true }],
  ['domain that does not exist, MX', { domain: NX, record_type: 'MX' }, { ok: false, status: 'NXDOMAIN', has: 'does not exist', second: true }],
  ['domain that does not exist, DMARC', { domain: NX, record_type: 'DMARC' }, { ok: false, status: 'NXDOMAIN', qn: `_dmarc.${NX}` }],
  ['no DMARC name (NXDOMAIN at _dmarc)', { domain: 'info.cern.ch', record_type: 'DMARC' }, { ok: false, status: 'NXDOMAIN', has: 'no DMARC policy', second: true }],
  ['no mail at all, MX', { domain: 'neverssl.com', record_type: 'MX' }, { ok: true, count0: true, has: 'holds no MX record', limit: 'not about finding a record', second: true }],
  ['no mail at all, SPF', { domain: 'neverssl.com', record_type: 'SPF' }, { ok: true, has: 'no SPF record' }],
  ['null MX', { domain: 'example.com', record_type: 'MX' }, { ok: true, has: 'null MX', second: true }],
  ['question only: MX', { question: 'Which mail servers does mozilla.org list?' }, { ok: true, qn: 'mozilla.org', qt: 'MX' }],
  ['question only: DMARC', { question: 'Is DMARC set up for github.com?' }, { ok: true, qn: '_dmarc.github.com' }],
  ['question only: SPF', { question: 'check the spf record of python.org please' }, { ok: true, qn: 'python.org', has: 'SPF' }],
  ['question only: email address', { question: 'Who handles the mail for Jane.Doe@Debian.org' }, { ok: true, qn: 'debian.org', qt: 'MX' }],
  ['question only: TXT at _dmarc', { question: 'Does the TXT lookup for _dmarc.w3.org succeed?' }, { ok: true, qn: '_dmarc.w3.org', qt: 'TXT' }],
  ['question only: name servers', { question: 'name servers of freebsd.org' }, { ok: true, qn: 'freebsd.org', qt: 'NS', second: true }],
  ['question only: IPv6', { question: 'What is the IPv6 address of ietf.org?' }, { ok: true, qt: 'AAAA' }],
  ['question only: type= form', { question: 'lookup name=apache.org type=MX' }, { ok: true, qn: 'apache.org', qt: 'MX' }],
  ['question only: missing domain', { question: 'Is the SPF lookup ok for ' + NX + '?' }, { ok: false, status: 'NXDOMAIN' }],
  ['URL as domain', { domain: 'https://www.Apache.org/foo?x=1', record_type: 'ns' }, { ok: true, qn: 'www.apache.org', qt: 'NS' }],
  ['upper case, quotes, trailing dot', { domain: ' "GMAIL.COM." ', record_type: '"MX"' }, { ok: true, qn: 'gmail.com', qt: 'MX' }],
  ['international name', { domain: 'münchen.de', record_type: 'A' }, { ok: true, qn: 'xn--mnchen-3ya.de', qt: 'A' }],
  ['messy domain param holds the type', { domain: 'gmail.com mx' }, { ok: true, qn: 'gmail.com', qt: 'MX' }],
  ['domain only, no type', { domain: 'ietf.org' }, { ok: true, qt: 'MX', conf: 0.7, limit: 'No record type was named' }],
  ['MTA-STS', { domain: 'gmail.com', record_type: 'MTA-STS' }, { ok: true, qn: '_mta-sts.gmail.com', qt: 'TXT' }],
  ['TLSRPT', { domain: 'gmail.com', record_type: 'TLSRPT' }, { ok: true, qn: '_smtp._tls.gmail.com', qt: 'TXT' }],
  ['numeric type TYPE257', { domain: 'gmail.com', record_type: 'TYPE257' }, { ok: true, qt: 'CAA' }],
  ['HINFO (known by number)', { domain: 'gmail.com', record_type: 'HINFO' }, { ok: true, qt: 'HINFO', count0: true }],
  ['ANY (resolver may not support it)', { domain: 'gmail.com', record_type: 'ANY' }, { any: true }],
  ['refuse: nothing asked', {}, { refuse: 'missing_domain', code: 400 }],
  ['refuse: not a domain', { domain: 'not a domain!!', record_type: 'MX' }, { refuse: 'bad_domain', code: 400 }],
  ['refuse: an IP address', { domain: '8.8.8.8', record_type: 'A' }, { refuse: 'bad_domain', code: 400 }],
  ['refuse: unknown type', { domain: 'gmail.com', record_type: 'FOO' }, { refuse: 'unknown_type', code: 404 }],
  ['refuse: question with no domain', { question: 'hello there, how are you' }, { refuse: 'bad_domain', code: 400 }],
];

const words = (s) => s.trim().split(/\s+/).length;
// A hyphen may only sit inside a host name or a record value (a token with a dot, an equals sign or a digit).
const dashBetweenWords = (s) => /\s[-\u2013\u2014]\s|[\u2013\u2014]/.test(s) || s.split(/\s+/).some((t) => /[A-Za-z]-[A-Za-z]/.test(t) && !/[.=\d]/.test(t) && !/^[A-Z0-9-]+[.,:;]?$/.test(t));

let pass = 0;
const rows = [];
const secondQueue = [];
for (const [label, q, exp] of CASES) {
  const t0 = Date.now();
  let r, problems = [];
  try { r = await mailSecurity(q); } catch (e) { problems.push(`threw ${e.message}`); }
  const secs = (Date.now() - t0) / 1000;
  const b = r?.body || {};
  if (r && exp.refuse) {
    if (r.status !== exp.code) problems.push(`status ${r.status}, wanted ${exp.code}`);
    if (b.reason !== exp.refuse) problems.push(`reason ${b.reason}`);
    if (!b.error || (b.error.match(/\.\s/g) || []).length || /\d{3}/.test(b.error)) problems.push('error is not one plain sentence');
  } else if (r) {
    if (r.status !== 200) problems.push(`status ${r.status} ${b.error}`);
    else {
      if (Object.keys(b)[0] !== 'answer') problems.push('answer is not the first key');
      if (typeof b.lookup_ok !== 'boolean') problems.push('lookup_ok is not a boolean');
      if (b.lookup_ok !== (b.dns_status_code === 0)) problems.push('lookup_ok does not follow the status');
      if (!/^(Yes, the DNS |No\. The DNS )/.test(b.answer)) problems.push('answer does not lead with the fact');
      if (words(b.answer) > 60) problems.push(`answer is ${words(b.answer)} words`);
      if (dashBetweenWords(b.answer)) problems.push('dash between words');
      if (b.verdict !== b.answer.split(/(?<=\.)\s/)[0] && !b.answer.startsWith(b.verdict)) problems.push('verdict is not the first sentence');
      if (typeof b.confidence !== 'number' || b.confidence <= 0 || b.confidence > 1) problems.push('confidence');
      for (const k of ['dns_status', 'domain', 'record_type', 'queried_name', 'queried_type', 'records', 'as_of', 'source_name', 'source_url', 'fetched_at', 'limitations']) if (b[k] == null) problems.push(`missing ${k}`);
      if (!exp.any && b.lookup_ok !== exp.ok) problems.push(`lookup_ok ${b.lookup_ok}, wanted ${exp.ok}`);
      if (exp.status && b.dns_status !== exp.status) problems.push(`status ${b.dns_status}`);
      if (exp.qn && b.queried_name !== exp.qn) problems.push(`queried ${b.queried_name}`);
      if (exp.qt && b.queried_type !== exp.qt) problems.push(`type ${b.queried_type}`);
      if (exp.has && !b.answer.includes(exp.has)) problems.push(`answer lacks "${exp.has}"`);
      if (exp.count0 && b.record_count !== 0) problems.push(`record_count ${b.record_count}`);
      if (exp.conf != null && b.confidence !== exp.conf) problems.push(`confidence ${b.confidence}`);
      if (exp.limit && !b.limitations.some((l) => l.includes(exp.limit))) problems.push(`no limitation "${exp.limit}"`);
      if (b.records.length !== b.record_count) problems.push('record_count does not match records');
      if (b.lookup_ok && b.mail_domain && !exp.any && b.mx == null && b.spf == null && b.dmarc == null) problems.push('mail picture missing entirely');
      if (exp.second) secondQueue.push({ label, name: b.queried_name, type: b.queried_type, ours: b });
    }
  }
  const ok = problems.length === 0;
  if (ok) pass++;
  rows.push({ label, query: q, status: r?.status, lookup_ok: b.lookup_ok, dns_status: b.dns_status, queried: `${b.queried_name} ${b.queried_type}`, answer: b.answer || b.error, secs, ok, problems });
  console.log(`${ok ? 'pass' : 'FAIL'} | ${label.padEnd(38)} | ${secs.toFixed(2)}s | ${(b.answer || b.error || '').slice(0, 150)}${ok ? '' : ` | ${problems.join('; ')}`}`);
}

// ---- second route: Google Public DNS read directly
const norm = (type, d) => {
  let s = String(d).trim().toLowerCase().replace(/\.$/, '');
  if (type === 'TXT') s = (s.match(/"((?:[^"\\]|\\.)*)"/g) || [s]).map((p) => p.replace(/^"|"$/g, '')).join('');
  if (type === 'MX' || type === 'NS') s = s.replace(/\.$/, '');
  return s;
};
let secondOk = 0;
for (const c of secondQueue) {
  let line;
  try {
    const res = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(c.name)}&type=${c.type}`, { headers: { 'user-agent': 'backcast/0.1 (public data client)' }, signal: AbortSignal.timeout(8000) });
    const j = await res.json();
    const theirs = (j.Answer || []).filter((a) => a.type === { MX: 15, NS: 2, TXT: 16, SOA: 6, CAA: 257 }[c.type]).map((a) => norm(c.type, a.data)).sort();
    const ours = c.ours.records.map((r) => norm(c.type, r.data)).sort();
    let same = j.Status === c.ours.dns_status_code;
    // An SOA serial can move between two reads; compare the primary name server only.
    if (c.type === 'SOA') same = same && theirs.map((s) => s.split(' ')[0]).join() === ours.map((s) => s.split(' ')[0]).join();
    else same = same && theirs.join('|') === ours.join('|');
    if (same) secondOk++;
    line = `second route | ${c.label.padEnd(38)} | ${same ? 'pass' : 'FAIL'} | google status ${j.Status}, ours ${c.ours.dns_status_code}; google ${theirs.length} records, ours ${ours.length}${same ? '' : ` | google ${theirs.join(', ').slice(0, 200)} | ours ${ours.join(', ').slice(0, 200)}`}`;
  } catch (e) { line = `second route | ${c.label} | FAIL | ${e.message}`; }
  console.log(line);
}

const answered = rows.filter((r) => r.status === 200);
console.log(`\nSlowest ${Math.max(...rows.map((r) => r.secs)).toFixed(2)}s, average ${(rows.reduce((a, r) => a + r.secs, 0) / rows.length).toFixed(2)}s`);
console.log(`Answered ${answered.length}, refused ${rows.length - answered.length}`);
console.log(`Second route checks: ${secondOk} of ${secondQueue.length}`);
console.log(`${pass} of ${rows.length} behaved as expected`);
writeFileSync(new URL('./mail-last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
process.exitCode = pass === rows.length && secondOk === secondQueue.length && secondQueue.length >= 10 ? 0 : 1;
