// DNS lookups over HTTPS, shared by every engine that reads DNS.
// Two public resolvers that speak the same JSON: Cloudflare first, Google as the second route.
// No key, no account. One question is one small GET.
//
//   const r = await resolve('example.com', 'MX');
//   r.status      DNS response code as a number (0 NOERROR, 2 SERVFAIL, 3 NXDOMAIN, 5 REFUSED ...)
//   r.statusName  the same as a word
//   r.answers     every record in the answer section: { name, type (word), typeCode, ttl, data }
//   r.records     only the records of the type that was asked (a CNAME on the way is left out)
//   r.authority   records of the authority section (the SOA of the zone when there is no answer)
//   r.resolver    'cloudflare' or 'google'
//   r.ms          how long the lookup took
//
// A lookup that neither resolver answers throws a SourceError of kind unreachable; an unknown record type
// or an empty name throws one of kind unsupported.

import { unsupported, unreachable } from './errors.mjs';

export const TYPES = {
  A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, NAPTR: 35, DS: 43,
  DNSKEY: 48, TLSA: 52, SVCB: 64, HTTPS: 65, SPF: 99, CAA: 257,
};
const TYPE_NAMES = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k]));
export const RCODES = ['NOERROR', 'FORMERR', 'SERVFAIL', 'NXDOMAIN', 'NOTIMP', 'REFUSED', 'YXDOMAIN', 'YXRRSET', 'NXRRSET', 'NOTAUTH', 'NOTZONE'];

const UA = 'backcast/0.1 (public data client)';
const ROUTES = [
  { id: 'cloudflare', url: (n, t) => `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(n)}&type=${t}` },
  { id: 'google', url: (n, t) => `https://dns.google/resolve?name=${encodeURIComponent(n)}&type=${t}` },
];

export function typeCode(type) {
  if (typeof type === 'number') return type;
  const s = String(type || '').trim().toUpperCase();
  if (TYPES[s]) return TYPES[s];
  const m = /^(?:TYPE)?(\d{1,5})$/.exec(s);
  return m ? +m[1] : null;
}
export const typeName = (code) => TYPE_NAMES[code] || `TYPE${code}`;

// Short memory: the same question inside 30 seconds is answered from the last reply, and two callers
// asking the same thing at once share one request.
const MEMO_MS = 30_000;
const memo = new Map();

async function ask(route, name, code, timeoutMs) {
  const t0 = Date.now();
  const res = await fetch(route.url(name, code), { headers: { accept: 'application/dns-json', 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`resolver replied ${res.status}`);
  const j = await res.json();
  if (typeof j.Status !== 'number') throw new Error('resolver reply had no status');
  const shape = (x) => ({ name: String(x.name || '').replace(/\.$/, ''), type: typeName(x.type), typeCode: x.type, ttl: x.TTL, data: String(x.data ?? '') });
  const answers = (j.Answer || []).map(shape);
  return {
    name, type: typeName(code), typeCode: code,
    status: j.Status, statusName: RCODES[j.Status] || `RCODE${j.Status}`,
    answers, records: answers.filter((a) => a.typeCode === code),
    authority: (j.Authority || []).map(shape),
    authenticated: j.AD === true, truncated: j.TC === true,
    resolver: route.id, ms: Date.now() - t0, at: new Date(t0).toISOString(),
  };
}

export async function resolve(name, type, { timeoutMs = 2500, fresh = false } = {}) {
  const code = typeCode(type);
  if (!code) throw unsupported('That record type is not one this lookup knows.');
  const host = String(name || '').trim().replace(/\.$/, '').toLowerCase();
  if (!host) throw unsupported('Give a domain name to look up.');
  const key = `${host}|${code}`;
  const hit = memo.get(key);
  if (!fresh && hit && Date.now() - hit.t < MEMO_MS) return hit.p;
  const p = (async () => {
    let last = null;
    // A resolver that does not answer, or answers that the zone's servers failed (SERVFAIL) or refused, is not
    // the last word: the second resolver is asked too, and a clean reply from it wins.
    let shaky = null;
    for (const route of ROUTES) {
      try {
        const r = await ask(route, host, code, timeoutMs);
        if (r.status !== 2 && r.status !== 5) return r;
        shaky = shaky || r;
      } catch (e) { last = e; }
    }
    if (shaky) return shaky;
    const err = unreachable('The DNS resolvers did not answer just now. Try again in a moment.'); err.detail = String((last && last.message) || last); throw err;
  })();
  memo.set(key, { t: Date.now(), p });
  p.catch(() => memo.delete(key));
  if (memo.size > 5000) for (const [k, v] of memo) { if (Date.now() - v.t > MEMO_MS) memo.delete(k); }
  return p;
}

// TXT data arrives quoted and may be split in several strings: "v=spf1 ..." "... -all". This joins them.
export function txtValue(data) {
  const parts = String(data || '').match(/"((?:[^"\\]|\\.)*)"/g);
  if (!parts) return String(data || '');
  return parts.map((p) => p.slice(1, -1).replace(/\\(.)/g, '$1')).join('');
}

// IPv4 or IPv6 address to the name a PTR lookup asks for.
export function reverseName(ip) {
  const s = String(ip || '').trim();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4 && v4.slice(1).every((n) => +n <= 255)) return `${v4[4]}.${v4[3]}.${v4[2]}.${v4[1]}.in-addr.arpa`;
  if (/^[0-9a-f:]+$/i.test(s) && s.includes(':')) {
    let [head, tail] = s.split('::');
    const h = head ? head.split(':') : []; const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
    if (s.includes('::')) { const fill = 8 - h.length - t.length; if (fill < 0) return null; h.push(...Array(fill).fill('0'), ...t); }
    if (h.length !== 8 || h.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
    return h.map((g) => g.padStart(4, '0')).join('').split('').reverse().join('.').toLowerCase() + '.ip6.arpa';
  }
  return null;
}
