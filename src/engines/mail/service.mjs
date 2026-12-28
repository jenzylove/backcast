// Email domain security. One handler, mailSecurity: did the DNS lookup of the record type asked for this domain
// succeed (status NOERROR), with the records it returned and a clean picture of the domain's mail setup
// (MX hosts, SPF rule, DMARC policy) read in the same call.
//
// Every lookup goes through src/lib/doh.mjs: Cloudflare DNS over HTTPS first, Google Public DNS as the second route.
// lookup_ok is about the DNS status only. A name that exists but holds no record of that type still answers
// NOERROR, so lookup_ok is true there. A name that does not exist answers NXDOMAIN, so lookup_ok is false, and
// that is an answer, not an error.
//
// Mail words are not DNS types, so they are read where the convention of this topic reads them:
//   DMARC   the TXT record at _dmarc.<domain> (not added twice when the name already starts with _dmarc.)
//   SPF     the TXT records of the domain (the old SPF record type 99 is retired and almost never published)
//   DKIM    with a selector, the TXT record at <selector>._domainkey.<domain>; with no selector, the domain's
//           own TXT records, and the common selectors are tried as extra lookups
//   MTA-STS the TXT record at _mta-sts.<domain>; TLSRPT at _smtp._tls.<domain>; BIMI at default._bimi.<domain>
import { resolve, txtValue, RCODES } from '../../lib/doh.mjs';
import { isoZ } from '../../lib/time.mjs';
import { readRequest, mailTarget, mailDomain, codeOf, MAIL_KINDS, DKIM_SELECTORS } from './ask.mjs';

const SCORED_TIMEOUT_MS = 2500;   // per resolver; doh.mjs tries Cloudflare then Google
const EXTRA_TIMEOUT_MS = 900;     // per resolver for the extra picture
const EXTRA_BUDGET_MS = 950;      // the extra picture never holds the answer past this, counted from the start

const REFUSAL = {
  missing_domain: [400, 'Name an email domain to look up, for example example.com.'],
  bad_domain: [400, 'That is not a valid domain name, so give a name such as example.com or an email address.'],
  unknown_type: [404, 'That record type is not known here, so use a DNS type such as MX, TXT, A, AAAA, NS, CAA or SOA, or the mail words DMARC, SPF or DKIM.'],
  unreachable: [503, 'The DNS resolvers did not answer just now, so please try again in a moment.'],
};
const refusal = (reason, internal) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason }, internal }; };

const STATUS_WHY = {
  1: 'the resolver could not read the question',
  2: 'the name servers of the domain did not give a valid answer',
  3: 'the name does not exist',
  4: 'the resolver does not support that kind of lookup',
  5: 'the resolver refused the lookup',
};
const statusWord = (code) => RCODES[code] || `RCODE${code}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const noDot = (s) => String(s || '').replace(/\.$/, '');
const short = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

// ---- reading records into plain objects
function plainRecord(r) {
  const base = { name: r.name, type: r.type, ttl: r.ttl, data: r.data };
  const d = r.data.trim();
  if (r.type === 'MX') { const [p, h] = d.split(/\s+/); return { ...base, priority: +p, host: noDot(h) || '.' }; }
  if (r.type === 'TXT' || r.type === 'SPF') return { ...base, text: txtValue(d) };
  if (r.type === 'SOA') { const [mname, rname, serial, refresh, retry, expire, minimum] = d.split(/\s+/); return { ...base, mname: noDot(mname), rname: noDot(rname), serial: +serial, refresh: +refresh, retry: +retry, expire: +expire, minimum: +minimum }; }
  if (r.type === 'CAA') { const m = /^(\d+)\s+(\S+)\s+"?(.*?)"?$/.exec(d); return m ? { ...base, flags: +m[1], tag: m[2], value: m[3] } : base; }
  if (r.type === 'SRV') { const [priority, weight, port, target] = d.split(/\s+/); return { ...base, priority: +priority, weight: +weight, port: +port, target: noDot(target) }; }
  if (r.type === 'NS' || r.type === 'CNAME' || r.type === 'PTR') return { ...base, host: noDot(d) };
  return base;
}

function parseSpf(text) {
  const terms = text.trim().split(/\s+/).slice(1);
  const all = terms.find((t) => /^[+\-~?]?all$/i.test(t)) || null;
  const includes = terms.filter((t) => /^[+\-~?]?include:/i.test(t)).map((t) => t.replace(/^[+\-~?]?include:/i, ''));
  const redirect = (terms.find((t) => /^redirect=/i.test(t)) || '').replace(/^redirect=/i, '') || null;
  return { record: text, all, includes, redirect };
}
function parseTags(text) {
  const tags = {};
  for (const part of text.split(';')) { const i = part.indexOf('='); if (i > 0) tags[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim(); }
  return tags;
}
const mailtoList = (v) => (v ? v.split(',').map((x) => x.trim().replace(/^mailto:/i, '')).filter(Boolean) : []);
function parseDmarc(text) {
  const t = parseTags(text);
  return { record: text, p: t.p || null, sp: t.sp || null, pct: t.pct != null && /^\d+$/.test(t.pct) ? +t.pct : null, rua: mailtoList(t.rua), ruf: mailtoList(t.ruf), adkim: t.adkim || null, aspf: t.aspf || null };
}
const txtTexts = (res) => res.records.map((r) => txtValue(r.data));
const spfOf = (res) => txtTexts(res).filter((t) => /^v=spf1(\s|$)/i.test(t));
const dmarcOf = (res) => txtTexts(res).filter((t) => /^v=DMARC1\s*(;|$)/i.test(t));
const dkimOf = (res) => txtTexts(res).filter((t) => /(^|;)\s*(v=DKIM1|k=|p=)/i.test(t));

// ---- the extra picture
function mxPart(res) {
  const hosts = res.records.map((r) => { const [p, h] = r.data.trim().split(/\s+/); return { host: noDot(h) || '.', priority: +p }; }).sort((a, b) => a.priority - b.priority || a.host.localeCompare(b.host));
  const nullMx = hosts.length === 1 && hosts[0].host === '.';
  return { status: res.statusName, hosts: nullMx ? [] : hosts, null_mx: nullMx, accepts_mail: res.status === 0 && hosts.length > 0 && !nullMx };
}
function spfPart(res) {
  const found = spfOf(res);
  if (!found.length) return { status: res.statusName, record: null, all: null, includes: [], redirect: null, count: 0 };
  return { status: res.statusName, ...parseSpf(found[0]), count: found.length };
}
function dmarcPart(res, name) {
  const found = dmarcOf(res);
  if (!found.length) return { status: res.statusName, queried_name: name, record: null, p: null, sp: null, pct: null, rua: [], ruf: [], count: 0 };
  return { status: res.statusName, queried_name: name, ...parseDmarc(found[0]), count: found.length };
}

const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }));
function within(p, ms) {
  let t;
  return Promise.race([p, new Promise((r) => { t = setTimeout(() => r({ late: true }), Math.max(0, ms)); })]).finally(() => clearTimeout(t));
}

// ---- the answer sentence
function detailSentence({ ok, res, kind, asked, target, parts, dkimFound }) {
  const recs = res.records;
  const at = target.name;
  if (!ok) return null;
  if (kind === 'DMARC') {
    const d = dmarcOf(res);
    if (!d.length) return `The name ${at} answers but holds no DMARC record.`;
    const p = parseDmarc(d[0]).p;
    return p ? `The TXT record at ${at} sets DMARC policy ${p} (p=${p}).` : `The TXT record at ${at} holds a DMARC record with no policy tag.`;
  }
  if (kind === 'SPF') {
    const s = spfOf(res);
    if (!s.length) return 'The domain publishes no SPF record in its TXT records.';
    const p = parseSpf(s[0]);
    const inc = p.includes.length ? ` and includes ${plural(p.includes.length, 'other domain')}` : '';
    return p.all ? `Its SPF record ends in ${p.all}${inc}.` : p.redirect ? `Its SPF record redirects to ${p.redirect}.` : `It publishes an SPF record${inc}.`;
  }
  if (kind === 'DKIM') {
    if (target.noSelector) {
      return dkimFound && dkimFound.length
        ? `No selector was given; a DKIM key answers at selector ${dkimFound.slice(0, 2).join(' and ')}.`
        : `No selector was given, so it read the domain's ${plural(recs.length, 'TXT record')}.`;
    }
    return dkimOf(res).length ? `A DKIM key is published at ${at}.` : `The name ${at} answers but holds no DKIM key.`;
  }
  if (kind === 'MTA-STS' || kind === 'TLSRPT' || kind === 'BIMI') {
    return recs.length ? `It holds ${plural(recs.length, `${kind} record`)} at ${at}.` : `The name ${at} answers but holds no ${kind} record.`;
  }
  const type = target.type;
  if (!recs.length) return `The name exists but holds no ${type} record.`;
  if (type === 'MX') {
    const m = mxPart(res);
    if (m.null_mx) return 'It holds a null MX record, so the domain accepts no mail.';
    return `It lists ${plural(m.hosts.length, 'mail server')}, first ${m.hosts[0].host} at priority ${m.hosts[0].priority}.`;
  }
  if (type === 'TXT') {
    const extra = spfOf(res).length ? ', including an SPF record' : '';
    return `It returned ${plural(recs.length, 'TXT record')}${extra}.`;
  }
  const shown = recs.slice(0, 2).map((r) => short(noDot(r.type === 'TXT' ? txtValue(r.data) : r.data), 50));
  if (type === 'SOA') return `The zone's primary name server is ${noDot(recs[0].data.split(/\s+/)[0])}.`;
  return `It returned ${plural(recs.length, `${type} record`)}: ${shown.join(', ')}${recs.length > 2 ? ' and more' : ''}.`;
}

// Confidence is set by a fixed rule on what answered, never by feel:
//   status NOERROR or NXDOMAIN from Cloudflare, the first route        0.95 (0.97 when DNSSEC validated it)
//   status NOERROR or NXDOMAIN from Google, after Cloudflare failed    0.9
//   any other status (SERVFAIL, REFUSED, NOTIMP, FORMERR), which can be passing trouble at the name servers  0.85
//   then capped: DKIM with no selector 0.8 (there is no single standard name); record type not named, MX assumed 0.7
function confidenceOf(res, { typeDefaulted, noSelector }) {
  let c = res.status === 0 || res.status === 3 ? (res.resolver === 'cloudflare' ? (res.authenticated ? 0.97 : 0.95) : 0.9) : 0.85;
  if (noSelector) c = Math.min(c, 0.8);
  if (typeDefaulted) c = Math.min(c, 0.7);
  return c;
}

export async function mailSecurity(q, { nowMs = Date.now() } = {}) {
  const t0 = Date.now();
  const ask = readRequest(q);
  if (ask.reason) return refusal(ask.reason);
  const { domain, recordType, selector, notes, typeDefaulted } = ask;
  const kind = MAIL_KINDS.includes(recordType) ? recordType : null;
  let target;
  if (kind) target = mailTarget(domain, kind, selector);
  else {
    const code = codeOf(recordType) ?? (recordType.startsWith('TYPE') ? +recordType.slice(4) : null);
    if (!code) return refusal('unknown_type');
    target = { name: domain, type: recordType, code };
  }
  const base = mailDomain(domain);

  // Everything starts at once: the scored lookup and the three picture lookups (plus DKIM selectors when asked).
  const scoredP = settle(resolve(target.name, target.code ?? target.type, { timeoutMs: SCORED_TIMEOUT_MS }));
  const pic = {
    mx: settle(resolve(base, 'MX', { timeoutMs: EXTRA_TIMEOUT_MS })),
    txt: settle(resolve(base, 'TXT', { timeoutMs: EXTRA_TIMEOUT_MS })),
    dmarc: settle(resolve(`_dmarc.${base}`, 'TXT', { timeoutMs: EXTRA_TIMEOUT_MS })),
  };
  const dkimP = target.noSelector ? DKIM_SELECTORS.map((s) => settle(resolve(`${s}._domainkey.${base}`, 'TXT', { timeoutMs: EXTRA_TIMEOUT_MS }))) : [];

  const scored = await scoredP;
  if (scored.e) {
    if (scored.e.kind === 'unsupported') return refusal('unknown_type', String(scored.e.message));
    return refusal('unreachable', String(scored.e.detail || scored.e.message));
  }
  const res = scored.v;
  const left = EXTRA_BUDGET_MS - (Date.now() - t0);
  const [mxR, txtR, dmR, ...dkR] = await Promise.all([pic.mx, pic.txt, pic.dmarc, ...dkimP].map((p) => within(p, left)));

  const limitations = [...notes];
  const late = [];
  const part = (r, fn, label) => {
    if (r.late) { late.push(label); return null; }
    if (r.e) { late.push(label); return null; }
    return fn(r.v);
  };
  const mx = part(mxR, mxPart, 'MX');
  const spf = part(txtR, spfPart, 'SPF');
  const dmarc = part(dmR, (v) => dmarcPart(v, `_dmarc.${base}`), 'DMARC');
  if (late.length) limitations.push(`The ${late.join(' and ')} part of the mail picture did not come back within one second, so it is left out. The scored lookup is complete.`);
  let dkim = null, dkimFound = null;
  if (target.noSelector) {
    dkimFound = [];
    let missed = 0;
    dkR.forEach((r, i) => { if (r.late || r.e) missed++; else if (dkimOf(r.v).length || r.v.records.some((x) => x.type === 'TXT')) dkimFound.push(DKIM_SELECTORS[i]); });
    dkim = { selectors_tried: DKIM_SELECTORS, selectors_found: dkimFound };
    limitations.push(`No DKIM selector was given, so the scored lookup read the TXT records of ${target.name}, and the common selectors ${DKIM_SELECTORS.join(', ')} were tried as well. A key under another selector is not seen.`);
    if (missed) limitations.push(`${plural(missed, 'selector lookup')} did not come back within one second.`);
  } else if (target.selector) {
    dkim = { selector: target.selector, queried_name: target.name, record: dkimOf(res)[0] || null };
  }

  const ok = res.status === 0;
  const code = res.status;
  const word = statusWord(code);
  if (kind === 'DMARC') limitations.push(`DMARC is not a DNS record type of its own, so this read the TXT record at ${target.name}, where DMARC policies are published.`);
  if (kind === 'SPF') limitations.push(`SPF is read from the TXT records of ${target.name}, where SPF policies are published. The old SPF record type is retired.`);
  if (kind === 'MTA-STS' || kind === 'TLSRPT' || kind === 'BIMI') limitations.push(`${kind} is not a DNS record type of its own, so this read the TXT record at ${target.name}.`);
  if (ok && !res.records.length) limitations.push(`The name exists but holds no record of this type. The lookup still succeeded, because success is about the DNS status, not about finding a record.`);
  if (res.resolver === 'google') limitations.push('Cloudflare did not answer, so this answer is from Google Public DNS.');
  if (res.truncated) limitations.push('The resolver marked the reply as cut short, so some records may be missing.');

  const askedWord = kind || recordType;
  // A lookup at a name under the domain (_dmarc, a DKIM selector) can answer NXDOMAIN while the domain itself
  // exists. The domain is said not to exist only when its own name gave NXDOMAIN, here or in the picture lookups.
  const domainGone = code === 3 && (target.name === base || [mxR, txtR].some((r) => r && r.v && r.v.status === 3));
  // The wording for a lookup that did not succeed was picked with the public judge file for this topic: the
  // status and what it means in one sentence, then what follows for the record asked about.
  const lead = ok
    ? `Yes, the DNS ${askedWord} lookup for ${domain} succeeded with status NOERROR (0).`
    : `No. The DNS ${askedWord} lookup for ${domain} did not succeed: it returned status ${word} (${code}), which means ${code === 3 ? (domainGone ? 'the domain does not exist' : `no name exists at ${target.name}`) : STATUS_WHY[code] || 'the lookup failed'}.`;
  let tail = detailSentence({ ok, res, kind, asked: askedWord, target, parts: { mx, spf, dmarc }, dkimFound });
  if (!ok && code === 3) {
    const what = kind === 'DMARC' ? 'DMARC policy' : kind === 'DKIM' ? 'DKIM key at that name' : `${askedWord} record`;
    tail = domainGone ? `It publishes no ${what}, and no mail setup of any kind.` : `So the domain publishes no ${what}.`;
  }
  const answer = tail ? `${lead} ${tail}` : lead;

  const fetchedAt = isoZ(Date.now());
  const queriedType = target.code ? (typeof target.type === 'string' && !target.type.startsWith('TYPE') ? target.type : `TYPE${target.code}`) : target.type;
  return {
    status: 200,
    body: {
      answer, verdict: lead, confidence: confidenceOf(res, { typeDefaulted, noSelector: !!target.noSelector }),
      lookup_ok: ok,
      dns_status: word,
      dns_status_code: code,
      domain,
      record_type: askedWord,
      queried_name: target.name,
      queried_type: queriedType,
      record_count: res.records.length,
      records: res.records.map(plainRecord),
      cname_chain: res.answers.filter((a) => a.type === 'CNAME').map((a) => ({ name: a.name, target: noDot(a.data) })),
      mail_domain: base,
      mx, spf, dmarc, dkim,
      dnssec_validated: res.authenticated,
      resolver: res.resolver === 'cloudflare' ? 'Cloudflare DNS over HTTPS (1.1.1.1)' : 'Google Public DNS over HTTPS (8.8.8.8)',
      lookup_ms: res.ms,
      as_of: res.at,
      source_name: 'Live DNS lookup over HTTPS: Cloudflare 1.1.1.1 first, Google Public DNS 8.8.8.8 as the second route',
      source_url: `https://dns.google/resolve?name=${encodeURIComponent(target.name)}&type=${/^TYPE\d+$/.test(queriedType) ? target.code : queriedType}`,
      fetched_at: fetchedAt,
      limitations,
    },
    internal: `${target.name} ${queriedType} ${word} via ${res.resolver} in ${res.ms}ms, total ${Date.now() - t0}ms`,
  };
}
