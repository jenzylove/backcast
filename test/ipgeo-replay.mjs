// Replays the IP geolocation engine: address parsing and special ranges offline, then live lookups.
// Run: node test/ipgeo-replay.mjs
// Live value checks ask ipwho.is directly and compare the country, so the test does not trust the engine's own read.
import { ipLocate, targets, readQuestion, holderName, readWhen } from '../src/engines/ipgeo/service.mjs';
import { parseIp, special, anycastService } from '../src/engines/ipgeo/ranges.mjs';

let pass = 0, fail = 0;
const ok = (cond, label, detail = '') => { if (cond) pass++; else { fail++; console.log('FAIL', label, detail); } };

// ---- parsing, offline
const P = [
  ['8.8.8.8', '8.8.8.8'], ['2001:4860:4860::8888', '2001:4860:4860::8888'], ['2001:4860:4860:0:0:0:0:8888', '2001:4860:4860::8888'],
  ['::1', '::1'], ['::ffff:1.1.1.1', '::ffff:101:101'], ['256.1.1.1', null], ['1.2.3', null], ['010.1.1.1', null], ['1:2:3:4:5:6:7:8:9', null], ['[2606:4700::1111]', '2606:4700::1111'],
];
for (const [s, want] of P) { const p = parseIp(s); ok((p ? p.ip : null) === want, `parse ${s}`, JSON.stringify(p && p.ip)); }

const SPECIAL = ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '127.0.0.53', '100.64.0.1', '100.127.255.255', '169.254.1.1', '192.0.2.1', '198.51.100.7', '203.0.113.9', '203.0.113.77', '224.0.0.1', '240.0.0.1', '255.255.255.255', '0.0.0.0', '198.18.0.1', '::1', 'fe80::1', 'fd00::1', '2001:db8::1', 'ff02::1', '::ffff:192.168.0.1'];
for (const s of SPECIAL) ok(!!special(parseIp(s)), `special ${s}`);
const PUBLIC = ['8.8.8.8', '1.1.1.1', '100.63.255.255', '100.128.0.0', '172.32.0.1', '203.0.114.1', '2606:4700:4700::1111', '2a00:1450:4001:80b::200e', '::ffff:8.8.8.8'];
for (const s of PUBLIC) ok(!special(parseIp(s)), `public ${s}`);

// ---- what the question names, offline
const T = [
  [{ question: 'Where is the IP address 8.8.8.8 located?' }, ['8.8.8.8']],
  [{ question: 'Where is 81.2.69.142 located, and 2a00:1450:4001:80b::200e?' }, ['81.2.69.142', '2a00:1450:4001:80b::200e']],
  [{ question: 'Geolocate 1.1.1.1:53 please' }, ['1.1.1.1']],
  [{ ip: ' 185.228.168.9 ' }, ['185.228.168.9']],
  [{ ip: '[2606:4700:4700::1111]' }, ['2606:4700:4700::1111']],
  [{ question: 'what about ::ffff:1.1.1.1' }, ['::ffff:101:101']],
  [{ question: 'Where is github.com hosted?' }, ['github.com']],
  [{ question: 'Where is version 1.2.3 of the app?' }, []],
  [{ ip: '8.8.8.8', question: 'Where is the IP address 8.8.8.8 located?' }, ['8.8.8.8']],
];
for (const [q, want] of T) { const got = targets(q).map((t) => t.ip || t.host); ok(JSON.stringify(got) === JSON.stringify(want), `targets ${JSON.stringify(q)}`, JSON.stringify(got)); }

// ---- anycast service list, offline
const ANY_YES = ['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.11', '149.112.112.112', '4.2.2.2', '208.67.222.222', '208.67.220.220', '2402:4e00::1', '223.5.5.5', '223.6.6.6', '114.114.114.114', '77.88.8.8', '198.41.0.4', '193.0.14.129', '2606:4700:4700::1111', '2001:4860:4860::8888', '2620:fe::fe', '::ffff:9.9.9.11'];
for (const s of ANY_YES) ok(!!anycastService(parseIp(s)), `anycast listed ${s}`);
const ANY_NO = ['81.2.69.142', '8.8.9.1', '4.2.3.1', '104.16.132.229', '2606:4700::1', '41.58.0.1', '223.5.6.1'];
for (const s of ANY_NO) ok(!anycastService(parseIp(s)), `not listed ${s}`);
ok(/Quad9/.test(anycastService(parseIp('9.9.9.10')).operator), 'quad9 operator named');

// ---- reading the question, offline (paraphrased asks of each kind)
const RQ = [
  ['What causes lookup services to put 208.67.222.222 in two separate towns?', { why: true }],
  ['Explain the place mismatch across providers for 77.88.8.8', { why: true }],
  ['Which BGP prefix carries 64.6.64.6, and which registry and country code is it filed under?', { routing: true }],
  ['Which RIR holds 81.2.69.142 and what does RDAP say?', { routing: true }],
  ['Who runs 94.140.14.14? Name the network operator and its AS number, then a location.', { attribution: true, why: false, routing: false }],
  ['Pin 41.58.0.1 to a town and a country, and tell me on what date the reading was taken.', { date: true, why: false, routing: false, attribution: false }],
  ['Where is 8.8.8.8 located?', { why: false, routing: false, attribution: false }],
];
for (const [text, want] of RQ) { const m = readQuestion(text); ok(Object.entries(want).every(([k, v]) => m[k] === v), `reads ${text}`, JSON.stringify(m)); }
ok(holderName('QUAD9-AS-1 - Quad9') === 'Quad9', 'holder name after handle');
ok(holderName('LEVEL3 - Level 3 Parent, LLC') === 'Level 3 Parent, LLC', 'holder name with comma');
ok(holderName('AS20712 Andrews & Arnold Ltd') === 'Andrews & Arnold Ltd', 'holder name without AS number');
ok(readWhen('2026-03-04T05:06:07Z') === '4 March 2026 at 05:06 UTC', 'read time in words', readWhen('2026-03-04T05:06:07Z'));

// ---- live
async function ipwhoCountry(ip) { try { const j = await (await fetch(`https://ipwho.is/${ip}`)).json(); return j.success ? j.country_code : null; } catch { return null; } }
const LIVE = ['8.8.8.8', '1.1.1.1', '81.2.69.142', '2a00:1450:4001:80b::200e', '41.58.0.1', '200.160.2.3', '133.242.0.3', '196.25.1.1', '185.199.108.153', '102.89.85.252'];
for (const ip of LIVE) {
  const r = await ipLocate({ question: `Where is the IP address ${ip} located?` });
  const b = r.body;
  ok(r.status === 200, `live ${ip} status`, r.status + ' ' + (b.error || ''));
  if (r.status !== 200) continue;
  ok(typeof b.latitude === 'number' && b.latitude >= -90 && b.latitude <= 90 && typeof b.longitude === 'number', `live ${ip} coordinates`, `${b.latitude},${b.longitude}`);
  ok(b.country && b.city && b.isp, `live ${ip} fields`, JSON.stringify({ c: b.country, city: b.city, isp: b.isp }));
  const cc = await ipwhoCountry(ip);
  if (cc) ok(cc === b.country_code || b.confidence <= 0.85, `live ${ip} country vs ipwho.is`, `${b.country_code} vs ${cc}`);
  console.log(`  ${ip}: ${b.verdict} (${b.confidence})`);
}
for (const ip of ['198.51.100.140', '127.0.0.53', '100.88.12.5', 'fd12:3456::1']) {
  const r = await ipLocate({ ip });
  ok(r.status === 200 && r.body.country === null && /no geographic location/.test(r.body.answer), `reserved ${ip} answered normally`, r.status);
}
// Every answer states when it was read.
const DATE_RE = /\b\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December) \d{4} at \d{2}:\d{2} UTC\b/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
// Live RIPEstat read for the routing checks, so the test does not trust the engine's own read.
async function ripeOrigin(ip) { try { const j = await (await fetch(`https://stat.ripe.net/data/prefix-overview/data.json?resource=${ip}`)).json(); return { prefix: j.data.resource, asns: j.data.asns.map((x) => Number(x.asn)) }; } catch { return null; } }
const noDash = (t) => !/[A-Za-z][\u2010-\u2015][A-Za-z]/.test(t) && !/(?<=[A-Za-z])-(?=[A-Za-z])/.test(t);

// 1. a why question about anycast addresses: the explanation leads, the databases are examples
{
  const r = await ipLocate({ ip: '208.67.220.220', question: 'How come location databases disagree about the town behind 208.67.220.220 and 77.88.8.8?' });
  const b = r.body;
  ok(r.status === 200 && /^Databases report different places for anycast addresses/.test(b.answer), 'why: explanation leads', b.answer.slice(0, 120));
  ok(/nearest/.test(b.answer) && /registered/.test(b.answer) && /no single true city|None of these addresses has a single true city/i.test(b.answer), 'why: routing, registration and no single city explained');
  ok(/ipwho\.is lists/.test(b.details), 'why: database examples given in details');
  ok(b.anycast === true && DATE_RE.test(b.details) && ISO_RE.test(b.retrieved_at), 'why: anycast flag and read time (details and field)');
  ok(b.verdict === 'anycast' && /^Databases disagree on/.test(b.summary), 'why: verdict word anycast, summary answers why', b.verdict);
  const one = await ipLocate({ question: 'How come one lookup site and another put 114.114.114.114 in different spots?' });
  ok(/^Databases report different places for 114\.114\.114\.114 because it is an anycast address/.test(one.body.answer), 'why one address: explanation leads', one.body.answer.slice(0, 100));
  const plain = await ipLocate({ question: 'Why might geolocation providers disagree about 81.2.69.142?' });
  ok(/not a known anycast address/.test(plain.body.answer) && plain.body.anycast === false, 'why on a plain address: no anycast claim');
}
// 2. a place question that asks for the read date, on an anycast resolver
{
  const r = await ipLocate({ ip: '223.5.5.5', question: 'Where on the map is 223.5.5.5? I need the town and the country, plus the date you pulled the data.' });
  const b = r.body;
  ok(r.status === 200 && DATE_RE.test(b.answer.split(/\.\s/)[0] + '.' + b.answer.split(/\.\s/)[1]), 'place: read date in the first sentence', b.answer.slice(0, 80));
  ok(b.country && b.city && b.anycast === true && /anycast/.test(b.answer), 'place: city, country and anycast note', JSON.stringify({ c: b.country, city: b.city, any: b.anycast }));
}
// 3. a routing question: prefix, origin, holder, registry and its country lead, each checked against RIPEstat
{
  const r = await ipLocate({ ip: '208.67.222.222', question: 'For 208.67.222.222, list the BGP prefix it sits in, the origin AS and who holds it, the registry with its country code, and whether it is anycast.' });
  const b = r.body;
  const want = await ripeOrigin('208.67.222.222');
  ok(r.status === 200 && /^Routing facts for 208\.67\.222\.222/.test(b.answer), 'routing: routing facts lead', b.answer.slice(0, 80));
  if (want) ok(b.announced_prefix === want.prefix && want.asns.includes(b.asn), 'routing: prefix and origin match RIPEstat', `${b.announced_prefix} AS${b.asn} vs ${want.prefix} ${want.asns}`);
  ok(b.as_holder && b.rir === 'ARIN' && b.rir_country === 'US' && b.anycast === true, 'routing: holder, RIR, country code, anycast', JSON.stringify({ h: b.as_holder, rir: b.rir, cc: b.rir_country }));
  ok(/RIPEstat/.test(b.answer) && /Team Cymru|RDAP/.test(b.answer), 'routing: sources named');
  ok(b.answer.indexOf('Announced prefix') < b.answer.indexOf('Geolocation databases list'), 'routing: city only after the routing facts');
}
// 4. documentation range keeps its plain answer, now with the check time
{
  const r = await ipLocate({ ip: '198.51.100.23', question: 'Where is 198.51.100.23?' });
  ok(r.status === 200 && /documentation range/.test(r.body.answer) && DATE_RE.test(r.body.answer) && ISO_RE.test(r.body.retrieved_at), 'documentation range: plain answer with read time');
}
// 5. ISP and ASN attribution for an anycast resolver: anycast first, then the network, then the database places
{
  const r = await ipLocate({ ip: '94.140.14.14', question: 'Place 94.140.14.14 on the map and tell me which provider and AS number it belongs to.' });
  const b = r.body;
  const want = await ripeOrigin('94.140.14.14');
  ok(r.status === 200 && /^Geolocation databases place 94\.140\.14\.14 in /.test(b.answer) && /anycast/.test(b.answer), 'attribution: place leads, anycast said', b.answer.slice(0, 80));
  if (want) ok(want.asns.includes(b.asn) && b.announced_prefix === want.prefix, 'attribution: ASN and prefix match RIPEstat', `AS${b.asn} ${b.announced_prefix}`);
  ok(b.answer.includes('AS' + b.asn) && b.details.indexOf('AS' + b.asn) < b.details.indexOf('What the databases list'), 'attribution: network in the answer, before database places in details');
  ok(/not where a given user's queries are answered/.test(b.details) && DATE_RE.test(b.details), 'attribution: not where queries are answered (details), read time');
}
// Every public answer: retrieved_at set, the routing fields present, no hyphen joined words.
for (const ip of ['8.8.8.8', '81.2.69.142', '2606:4700:4700::1111']) {
  const b = (await ipLocate({ question: `Where is ${ip}?` })).body;
  ok(ISO_RE.test(b.retrieved_at) && DATE_RE.test(b.details), `read time ${ip}`);
  ok(typeof b.anycast === 'boolean' && 'announced_prefix' in b && 'as_holder' in b && 'rir' in b && 'rir_country' in b, `new fields ${ip}`);
  ok(noDash(b.answer), `no hyphen joined words ${ip}`, b.answer.match(/\S*-\S*/g));
}
const plainPlace = await ipLocate({ question: 'Where is 81.2.69.142?' });
ok(plainPlace.body.anycast === false, 'plain address not called anycast');

const multi = await ipLocate({ question: 'Where are 8.8.8.8 and 192.168.1.1 located?' });
ok(multi.status === 200 && multi.body.results && multi.body.results.length === 2, 'list of two answered');
const host = await ipLocate({ question: 'Where is example.com located?' });
ok(host.status === 200 && /points to/.test(host.body.answer), 'host name resolved and located');
const none = await ipLocate({ question: 'Where is my server?' });
ok(none.status === 400 && none.body.reason === 'missing', 'no address refused in one sentence');
const nx = await ipLocate({ question: 'Where is no-such-host-zz9.invalid located?' });
ok(nx.status === 404 || nx.status === 400, 'unknown host refused', nx.status);

console.log(`\nipgeo: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
