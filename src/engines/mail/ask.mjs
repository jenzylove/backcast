// Reads what was asked: the domain and the record type, from the params or from the whole request in plain words.
import { domainToASCII } from 'node:url';
import { TYPES } from '../../lib/doh.mjs';

// DNS types doh.mjs does not name but that the resolvers still answer by number.
export const EXTRA_TYPES = {
  HINFO: 13, RP: 17, AFSDB: 18, LOC: 29, KX: 36, CERT: 37, DNAME: 39, APL: 42, SSHFP: 44, IPSECKEY: 45,
  RRSIG: 46, NSEC: 47, DHCID: 49, NSEC3: 50, NSEC3PARAM: 51, SMIMEA: 53, HIP: 55, CDS: 59, CDNSKEY: 60,
  OPENPGPKEY: 61, CSYNC: 62, ZONEMD: 63, EUI48: 108, EUI64: 109, URI: 256, ANY: 255,
};
// Mail words that are not DNS types. Each is read as a TXT lookup at a fixed name (see mailTarget).
export const MAIL_KINDS = ['DMARC', 'SPF', 'DKIM', 'MTA-STS', 'TLSRPT', 'BIMI'];

const str = (v) => (v == null ? '' : String(Array.isArray(v) ? v[0] : v)).slice(0, 600);
export const isDnsType = (t) => t in TYPES || t in EXTRA_TYPES;
export const codeOf = (t) => TYPES[t] ?? EXTRA_TYPES[t] ?? null;

// ---- record type
// Loose words, most specific first. Mail words come before plain DNS words, so "DMARC TXT record" is DMARC
// (which is a TXT lookup anyway).
const LOOSE = [
  [/\bdmarc\b/i, 'DMARC'],
  [/\bspf\b|sender policy framework/i, 'SPF'],
  [/\bdkim\b|domain ?keys?\b|\b_domainkey\b/i, 'DKIM'],
  [/\bmta[\s_-]?sts\b/i, 'MTA-STS'],
  [/\btls[\s_-]?rpt\b|\btls reporting\b/i, 'TLSRPT'],
  [/\bbimi\b/i, 'BIMI'],
  [/\bmx\b|\bmail ?(servers?|exchangers?|exchange|hosts?|routing|records?)\b|\bmailservers?\b|\bmail server\b/i, 'MX'],
  [/\baaaa\b|\bipv6\b/i, 'AAAA'],
  [/\bcaa\b|certificat(e|ion) authority/i, 'CAA'],
  [/\bsoa\b|start of authority/i, 'SOA'],
  [/\bname ?servers?\b|\bnameservers?\b|\bns records?\b/i, 'NS'],
  [/\bcname\b|canonical name/i, 'CNAME'],
  [/\btxt\b|\btext records?\b/i, 'TXT'],
  [/\bsrv\b|\bservice records?\b/i, 'SRV'],
  [/\bptr\b|\breverse (dns|lookup)\b/i, 'PTR'],
  [/\bipv4\b|\baddress records?\b|\bip address(es)?\b/i, 'A'],
];

// One record type written on its own, as a param would carry it.
function typeFromWord(raw) {
  let s = str(raw).trim().replace(/^["'`\s]+|["'`\s]+$/g, '');
  if (!s) return null;
  const up = s.toUpperCase().replace(/\s+RECORDS?$/, '').replace(/^TYPE\s*[:=]?\s*/, '').trim();
  const compact = up.replace(/[\s_]/g, '');
  if (compact === 'MTASTS' || compact === 'MTA-STS') return 'MTA-STS';
  if (compact === 'TLSRPT' || compact === 'TLS-RPT') return 'TLSRPT';
  if (MAIL_KINDS.includes(compact)) return compact;
  if (isDnsType(compact)) return compact;
  const num = /^(?:TYPE)?(\d{1,5})$/.exec(compact);
  if (num && +num[1] > 0 && +num[1] < 65536) {
    const named = Object.entries({ ...TYPES, ...EXTRA_TYPES }).find(([, c]) => c === +num[1]);
    return named ? named[0] : `TYPE${+num[1]}`;
  }
  for (const [re, t] of LOOSE) if (re.test(s)) return t;
  return null;
}

// A record type inside a sentence. Plain English words that are also type names (A, ANY) count only when
// they are written in capitals next to a DNS word, so "a record" in a sentence is not read as the A type.
function typeFromText(text) {
  if (!text) return null;
  const tagged = /\b(?:record[\s_]?type|type|rrtype|qtype)\s*[:=]\s*["']?([A-Za-z0-9-]+)/i.exec(text);
  if (tagged) { const t = typeFromWord(tagged[1]); if (t) return t; }
  for (const [re, t] of LOOSE.slice(0, 6)) if (re.test(text)) return t;
  const caps = /\b(A|ANY)\s+(?:records?|lookups?|query|queries|type)\b/.exec(text) || /\b(?:records?|lookup|query) (?:of )?type (A|ANY)\b/i.exec(text);
  const words = text.match(/\b[A-Za-z][A-Za-z0-9]{1,9}\b/g) || [];
  const exact = words.find((w) => w === w.toUpperCase() && w !== 'A' && w !== 'ANY' && w !== 'DNS' && isDnsType(w));
  if (exact) return exact;
  if (caps) return caps[1].toUpperCase();
  for (const [re, t] of LOOSE.slice(6)) if (re.test(text)) return t;
  return null;
}

// ---- domain
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

// Cleans one domain as typed: an email address to its domain, a URL to its host, quotes, spaces, case,
// a trailing dot, and international names to their ASCII form. Returns null when it is not a domain name.
export function cleanDomain(raw, { needDot = false } = {}) {
  let s = str(raw).trim().replace(/^[\s"'`<(\[]+|[\s"'`>)\].,;:!?]+$/g, '');
  if (!s) return null;
  s = s.replace(/^mailto:/i, '');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) { try { s = new URL(s).hostname; } catch { return null; } }
  if (s.includes('@')) s = s.slice(s.lastIndexOf('@') + 1);
  s = s.replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^\.+|\.+$/g, '').toLowerCase();
  if (!s || /\s/.test(s)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]/.test(s)) { s = domainToASCII(s); if (!s) return null; }
  if (s.length > 253 || IPV4.test(s)) return null;
  const labels = s.split('.');
  if (needDot && labels.length < 2) return null;
  if (!labels.every((l) => LABEL.test(l))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return s;
}

// The first domain name written in a sentence: an email address, a URL or a bare name with a dot.
const NAME_RE = /(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^\s@<>"'(),;]+@)?(?:[\p{L}\p{N}_](?:[\p{L}\p{N}_-]{0,61}[\p{L}\p{N}_])?\.)+(?:\p{L}{2,63}|xn--[a-z0-9-]{1,59})\.?(?=$|[\s/?#:"'),;!>]|\.(?:\s|$))/giu;
export function domainFromText(text) {
  const t = str(text);
  for (const m of t.matchAll(NAME_RE)) {
    const d = cleanDomain(m[0], { needDot: true });
    if (d && !/^(e\.g|i\.e|v=)/.test(d)) return { domain: d, span: m[0] };
  }
  return null;
}

// ---- the whole request
// -> { domain, recordType, selector, notes, typeDefaulted } or { reason }
export function readRequest(q) {
  q = q || {};
  const question = str(q.question ?? q.query ?? q.prompt).trim();
  const dParam = str(q.domain ?? q.name ?? q.host ?? q.email ?? q.hostname).trim();
  const tParam = str(q.record_type ?? q.type ?? q.rrtype ?? q.recordType).trim();
  const notes = [];

  let domain = dParam ? cleanDomain(dParam) : null;
  let leftover = question;
  if (!domain && dParam) {
    const f = domainFromText(dParam);
    if (f) domain = f.domain;
  }
  if (!domain && question) {
    const f = domainFromText(question);
    if (f) { domain = f.domain; leftover = question.replace(f.span, ' '); }
  } else if (domain && question) {
    leftover = question.split(/\s+/).filter((w) => cleanDomain(w, { needDot: true }) !== domain).join(' ');
  }
  if (!domain) return { reason: dParam || question ? 'bad_domain' : 'missing_domain' };

  let recordType = tParam ? typeFromWord(tParam) : null;
  if (!recordType && tParam) recordType = typeFromText(tParam);
  if (!recordType && leftover) recordType = typeFromText(leftover);
  if (!recordType && dParam && dParam !== domain) recordType = typeFromText(dParam.replace(/\S*\.\S*/g, ' '));
  // A name that already carries a mail label says what it is: _dmarc, _domainkey, _mta-sts, _smtp._tls, _bimi.
  let typeDefaulted = false;
  if (!recordType && tParam) return { reason: 'unknown_type' };
  if (!recordType) {
    if (/^_dmarc\./.test(domain)) recordType = 'DMARC';
    else if (/\._domainkey\./.test(domain)) recordType = 'DKIM';
    else { recordType = 'MX'; typeDefaulted = true; notes.push('No record type was named, so this looked up MX, the mail servers of the domain.'); }
  }
  const selRaw = str(q.selector).trim() || (/\bselector\s*[:=]?\s*["']?([a-z0-9][a-z0-9_-]{0,62})\b/i.exec(question)?.[1] ?? '');
  const selector = selRaw && LABEL.test(selRaw.toLowerCase()) && !/^(is|was|of|for|the|named|called)$/i.test(selRaw) ? selRaw.toLowerCase() : null;
  return { domain, recordType, selector, notes, typeDefaulted, asked: tParam || recordType };
}

// The domain a mail setup belongs to: the name without leading service labels such as _dmarc or a DKIM selector.
export function mailDomain(name) {
  let s = name.replace(/^(?:[^.]+\.)?_domainkey\./, '');
  while (/^_[^.]*\./.test(s)) s = s.replace(/^_[^.]*\./, '');
  return s;
}

// What a mail word really looks up: the name and the DNS type.
export const DKIM_SELECTORS = ['default', 'google', 'selector1', 'selector2', 'k1', 's1'];
export function mailTarget(domain, kind, selector) {
  const pre = (p) => (domain.startsWith(p) ? domain : p + domain);
  switch (kind) {
    case 'DMARC': return { name: pre('_dmarc.'), type: 'TXT' };
    case 'SPF': return { name: domain, type: 'TXT' };
    case 'MTA-STS': return { name: pre('_mta-sts.'), type: 'TXT' };
    case 'TLSRPT': return { name: pre('_smtp._tls.'), type: 'TXT' };
    case 'BIMI': return { name: /\._bimi\./.test(domain) ? domain : `default._bimi.${domain}`, type: 'TXT' };
    case 'DKIM':
      if (/\._domainkey\./.test(domain)) return { name: domain, type: 'TXT', selector: domain.split('.')[0] };
      if (selector) return { name: `${selector}._domainkey.${domain}`, type: 'TXT', selector };
      return { name: domain, type: 'TXT', noSelector: true };
    default: return null;
  }
}
