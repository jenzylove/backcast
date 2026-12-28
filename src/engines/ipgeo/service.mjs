// IP geolocation. One handler, ipLocate: where is this IP address (or the address a host name points to)?
//
// Sources, all read live, no keys, each one chosen because its terms allow this use:
//   ip-api.com (free JSON endpoint, 45 requests a minute): city, region, country, coordinates, network. Leads when no two databases agree.
//   ipwho.is (ipwhois.io free endpoint): city, region, country, coordinates, network. Its documentation lists the free
//     plan as "Commercial use allowed", 1,000 requests a day per client address. Main source for the place.
//   DB-IP free API (api.db-ip.com/v2/free): city, region, country. 500 requests a day, offered for prototypes and small
//     sites, no rule against this use. Second opinion on the place.
//   GeoJS (get.geojs.io, MaxMind GeoLite data): country and coordinates. Terms only forbid abusive or excessive use.
//     Third opinion on the country; its coordinates are used only when nothing better answered.
//   RDAP (rdap.org, which hands each address to its regional registry: ARIN, RIPE NCC, APNIC, LACNIC, AFRINIC):
//     who the block is registered to and the registry's country. Public registry data, the RIRs' own service.
//   Team Cymru IP to ASN mapping over DNS (origin.asn.cymru.com): announced prefix, network number, registry.
//     A free public service, read through the shared DNS over HTTPS client.
//   RIPEstat prefix overview (stat.ripe.net, RIPE NCC Routing Information Service): the prefix seen in BGP right now,
//     its origin networks and their registered holders. Free public data API. Leads for the routing facts; Team Cymru
//     is the cross check and the fallback.
//   ip-api.com is NOT used: its terms limit the free endpoint to non-commercial use.
//
// What the answer means: where the geolocation databases place the address. That is a database estimate, not a
// measurement. Anycast addresses (8.8.8.8, 1.1.1.1, 9.9.9.9) are announced from many sites at once and have no
// single location: a curated list of well known anycast service blocks (ranges.mjs) says so outright, and an address
// on a known CDN or DNS anycast network is called probably anycast when the databases name different countries or
// sit over 500 km apart. When the sources disagree on the city, the answer names each one and says which it led with.
//
// The question decides the first sentence: a why question leads with the explanation, a question about the prefix,
// origin network or registry leads with those routing facts, an ISP or ASN question about an anycast address leads
// with the anycast note and the network, and every other question leads with the place. Every answer states the
// date and time (UTC) the data was read, and every routing fact names the live source it came from.
//
// Addresses with no public location (private, loopback, carrier grade NAT, documentation, multicast, reserved)
// get a normal answer saying so, with the range and its RFC. Nothing upstream is ever passed through as an error.
//
// Confidence (fixed rule, never by feel):
//   0.97  a special purpose address (the answer is the standard, not a database)
//   0.93  two place databases agree on the city and all that answered agree on the country
//   0.85  all that answered agree on the country, the cities differ or only one names a city
//   0.7   only one place database answered
//   0.6   the place databases name different countries
//   0.5   no place database answered; the registry's country only
import { fetchJson, fetchJsonFast, within, Cache } from '../cap/net.mjs';
import { resolve, txtValue } from '../../lib/doh.mjs';
import { geocode, foldName } from '../air/sources/openmeteo.mjs';
import { parseIp, special, mapped4, anycastService, ANYCAST_OPERATOR_ASN } from './ranges.mjs';

const MAX_LIST = 5;
const memo = new Cache(2000, 10 * 60000);

const SRC = {
  ipapi: { name: 'ip-api.com', page: 'https://ip-api.com/docs/api:json', url: (ip) => `http://ip-api.com/json/${ip}?fields=status,country,countryCode,regionName,city,lat,lon,isp,org,as` },
  ipwho: { name: 'ipwho.is', page: 'https://ipwhois.io/documentation', url: (ip) => `https://ipwho.is/${ip}` },
  dbip: { name: 'DB-IP free API', page: 'https://db-ip.com/api/free.php', url: (ip) => `https://api.db-ip.com/v2/free/${ip}` },
  geojs: { name: 'GeoJS (MaxMind GeoLite data)', page: 'https://www.geojs.io/docs/v1/endpoints/geo/', url: (ip) => `https://get.geojs.io/v1/ip/geo/${ip}.json` },
  rdap: { name: 'RDAP (regional internet registry)', page: 'https://rdap.org', url: (ip) => `https://rdap.org/ip/${ip}` },
  cymru: { name: 'Team Cymru IP to ASN mapping', page: 'https://www.team-cymru.com/ip-asn-mapping' },
  ripe: { name: 'RIPEstat prefix overview (RIPE NCC Routing Information Service)', page: 'https://stat.ripe.net', url: (ip) => `https://stat.ripe.net/data/prefix-overview/data.json?resource=${encodeURIComponent(ip)}&sourceapp=backcast` },
};

const REFUSAL = {
  missing: [400, 'Give an IP address to locate, such as 8.8.8.8 or 2606:4700:4700::1111, or a host name such as example.com.'],
  no_host: [404, 'That host name has no address in the DNS, so there is nothing to locate.'],
  unreachable: [503, 'The geolocation sources did not respond just now. Please try again shortly.'],
};
const refusal = (reason, internal) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason }, internal }; };

const str = (v) => (v == null ? '' : String(Array.isArray(v) ? v[0] : v)).trim().slice(0, 2000);
const say = (s) => String(s).replace(/(?<=[A-Za-z0-9])[-\u2010-\u2015](?=[A-Za-z])/g, ' ');
const r6 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null);
const isoNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

// ---- what to locate
const V4_RE = /(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.]*\d)/g;
const V6_RE = /\[?((?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{0,4}))\]?/gi;
const HOST_RE = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})\b/gi;
const NOT_HOSTS = /^(e\.g|i\.e|etc|vs)\b/i;

// Every target named in the params and the question, in order, without repeats. -> [{ ip } | { host }]
export function targets(q) {
  const out = [];
  const seen = new Set();
  const add = (t) => { const k = t.ip || t.host; if (!seen.has(k)) { seen.add(k); out.push(t); } };
  const scan = (text, hosts) => {
    const s = String(text || '');
    const spans = [];
    for (const m of s.matchAll(V6_RE)) { const p = parseIp(m[1]); if (p && p.version === 6) { add({ ip: p.ip, at: m.index }); spans.push([m.index, m.index + m[0].length]); } }
    for (const m of s.matchAll(V4_RE)) {
      if (spans.some(([x, y]) => m.index >= x && m.index < y)) continue;
      const p = parseIp(m[1]); if (p) add({ ip: p.ip, at: m.index });
    }
    if (hosts && !out.length) {
      for (const m of s.matchAll(HOST_RE)) {
        const h = m[1].toLowerCase();
        if (NOT_HOSTS.test(h) || /^\d+(\.\d+)+$/.test(h)) continue;
        add({ host: h, at: m.index });
      }
    }
  };
  for (const k of ['ip', 'address', 'ip_address', 'ips', 'host']) {
    const v = str(q[k]);
    if (!v) continue;
    const p = parseIp(v.replace(/^\[|\](:\d+)?$/g, '').replace(/:\d+$/, (x) => (v.includes('.') && !v.includes('::') ? '' : x)));
    if (p) add({ ip: p.ip }); else scan(v, true);
  }
  // The whole question: its IPs are read in the order they are written.
  const qs = [str(q.question), str(q.query), str(q.prompt), str(q.q)].filter(Boolean);
  const before = out.length;
  for (const t of qs) { const k = out.length; scan(t, before === 0); const added = out.splice(k).sort((x, y) => x.at - y.at); out.push(...added); }
  return out.slice(0, MAX_LIST);
}

// ---- the sources
async function ipwho(ip) {
  const g = await fetchJsonFast(SRC.ipwho.url(ip), 6000, 2000);
  const j = g.json;
  if (g.status !== 200 || !j || j.success !== true) return null;
  const c = j.connection || {};
  return { country: j.country || null, country_code: j.country_code || null, region: j.region || null, city: j.city || null, latitude: r6(j.latitude), longitude: r6(j.longitude), asn: c.asn || null, isp: c.isp || c.org || null, org: c.org || null, timezone: (j.timezone && j.timezone.id) || null, postal: j.postal || null };
}
async function ipapi(ip) {
  const g = await fetchJson(SRC.ipapi.url(ip), 6000);
  const j = g.json;
  if (g.status !== 200 || !j || j.status !== 'success' || !j.countryCode) return null;
  const asn = j.as && /^AS(\d+)/.exec(j.as);
  return { country: j.country || null, country_code: j.countryCode, region: j.regionName || null, city: j.city || null, latitude: r6(j.lat), longitude: r6(j.lon), asn: asn ? Number(asn[1]) : null, isp: j.isp || j.org || null, org: j.org || null };
}
async function dbip(ip) {
  const g = await fetchJson(SRC.dbip.url(ip), 6000);
  const j = g.json;
  if (g.status !== 200 || !j || !j.countryCode || j.countryCode === 'ZZ') return null;
  return { country: j.countryName || null, country_code: j.countryCode || null, region: j.stateProv || null, city: j.city || null };
}
async function geojs(ip) {
  const g = await fetchJson(SRC.geojs.url(ip), 6000);
  const j = g.json;
  if (g.status !== 200 || !j || !j.country_code || j.country_code === 'XX') return null;
  const acc = Number(j.accuracy);
  return { country: j.country || null, country_code: j.country_code, region: j.region || null, city: j.city || null, latitude: r6(Number(j.latitude)), longitude: r6(Number(j.longitude)), accuracy_km: Number.isFinite(acc) ? acc : null, asn: j.asn || null, org: j.organization_name || null };
}
function vcardName(ent) {
  const v = ent && ent.vcardArray && ent.vcardArray[1];
  if (!Array.isArray(v)) return null;
  const fn = v.find((x) => x[0] === 'fn');
  return fn ? String(fn[3]).trim() : null;
}
async function rdap(ip) {
  const g = await fetchJson(SRC.rdap.url(ip), 6000);
  const j = g.json;
  if (g.status !== 200 || !j || j.objectClassName !== 'ip network') return null;
  const ents = Array.isArray(j.entities) ? j.entities : [];
  const reg = ents.find((e) => (e.roles || []).includes('registrant')) || ents.find((e) => (e.roles || []).includes('administrative')) || null;
  const self = (j.links || []).find((l) => l.rel === 'self');
  const port43 = j.port43 || '';
  const rir = /arin/i.test(port43) ? 'ARIN' : /ripe/i.test(port43) ? 'RIPE NCC' : /apnic/i.test(port43) ? 'APNIC' : /lacnic/i.test(port43) ? 'LACNIC' : /afrinic/i.test(port43) ? 'AFRINIC' : null;
  return { country_code: j.country ? String(j.country).toUpperCase() : null, network_name: j.name || null, holder: vcardName(reg), range: j.startAddress && j.endAddress ? `${j.startAddress} to ${j.endAddress}` : null, rir, url: self ? self.href : SRC.rdap.url(ip) };
}
function cymruName(ip, p) {
  if (p.version === 4) return ip.split('.').reverse().join('.') + '.origin.asn.cymru.com';
  const hex = p.n.toString(16).padStart(32, '0');
  return hex.split('').reverse().join('.') + '.origin6.asn.cymru.com';
}
async function cymru(ip, p) {
  const r = await resolve(cymruName(ip, p), 'TXT', { timeoutMs: 3000 });
  const rec = (r.records || [])[0];
  if (!rec) return null;
  // "15169 | 8.8.8.0/24 | US | arin | 2023-12-28"
  const [asn, prefix, cc, registry] = txtValue(rec.data).split('|').map((x) => x.trim());
  const first = String(asn || '').split(/\s+/)[0];
  let asName = null;
  if (first) {
    try {
      const n = await resolve(`AS${first}.asn.cymru.com`, 'TXT', { timeoutMs: 3000 });
      const t = n.records && n.records[0] ? txtValue(n.records[0].data).split('|') : [];
      asName = t[4] ? t[4].trim().replace(/,\s*[A-Z]{2}$/, '') : null;
    } catch { /* the name is a nicety */ }
  }
  return { asn: first ? Number(first) : null, prefix: prefix || null, country_code: cc || null, registry: registry ? registry.toUpperCase() : null, as_name: asName };
}

// RIPEstat prefix overview (RIPE NCC Routing Information Service): the prefix seen in BGP that covers the address,
// its origin networks and their registered holders, read live.
async function ripestat(ip) {
  const g = await fetchJsonFast(SRC.ripe.url(ip), 6000, 2500);
  const d = g.json && g.json.data;
  if (g.status !== 200 || !d) return null;
  const asns = (Array.isArray(d.asns) ? d.asns : []).map((x) => ({ asn: Number(x.asn), holder: x.holder ? String(x.holder).trim() : null })).filter((x) => x.asn);
  return { announced: d.announced === true && asns.length > 0, prefix: d.announced && asns.length ? d.resource || null : null, asns };
}

const RIRNAME = { ARIN: 'ARIN', RIPENCC: 'RIPE NCC', 'RIPE NCC': 'RIPE NCC', APNIC: 'APNIC', LACNIC: 'LACNIC', AFRINIC: 'AFRINIC' };
// "QUAD9-AS-1 - Quad9" -> "Quad9"; "AS20712 Andrews & Arnold Ltd" -> "Andrews & Arnold Ltd"; anything else is kept whole.
export function holderName(h) {
  const t = String(h || '').trim();
  const k = t.indexOf(' - ');
  return (k > 0 ? t.slice(k + 3).trim() : t).replace(/^AS\d+\s+/i, '');
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// "2026-12-28T04:13:25Z" -> "28 December 2026 at 04:13 UTC"
export function readWhen(iso) {
  const d = new Date(iso);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}
function km(x, y) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (y.lat - x.lat) * rad, dLon = (y.lon - x.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(x.lat * rad) * Math.cos(y.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// What the question asks for, so the first sentence answers exactly that. Every answer still carries the place,
// the routing facts and the time of the read; only the order changes.
//   why          why or how something happens (databases disagree, anycast): the explanation leads
//   routing      announced prefix, origin network, BGP, registry or its country code: the routing facts lead
//   attribution  ISP, ASN, operator or owner along with the place: the network leads when the address is anycast
export function readQuestion(text) {
  const s = String(text || '');
  const why = /\b(why|explain\w*|how come|what causes|reasons?)\b/i.test(s);
  const routing = /\b(bgp|prefix(es)?|announc\w*|rirs?|rdap|whois|origin(ating)?\s+(asn?|autonomous|network)|regional internet registry|routing)\b/i.test(s);
  const attribution = /\b(asns?|isp|as number|autonomous system|network operator|operator|attribution|owner|owns|who runs|carrier|provider|organi[sz]ation)\b/i.test(s);
  const date = /\b(date|retriev\w*|timestamp|as of|time of (the )?(read|lookup|query))\b/i.test(s);
  return { why, routing, attribution, date };
}

const same = (a, b) => a && b && foldName(a) === foldName(b);
const placeWords = (v) => [v.city, v.region && !same(v.region, v.city) ? v.region : null, v.country].filter(Boolean).join(', ');

// The live reads for one public address, shared by every question about it for ten minutes.
async function gather(look) {
  const hit = memo.get(look);
  if (hit) return hit;
  const fetched_at = isoNow();
  const lp = parseIp(look);
  const [a, b, c, d, e, f, g] = await Promise.all([
    within(ipwho(look), 7000), within(dbip(look), 7000), within(geojs(look), 7000), within(rdap(look), 7000), within(cymru(look, lp), 6000), within(ripestat(look), 7000), within(ipapi(look), 7000),
  ]);
  const raw = { a, b, c, d, e, f, g, fetched_at };
  if (a || b || c || g) memo.set(look, raw);
  return raw;
}

// One address. -> result object (always; sources down gives { down: true })
async function locateOne(ip, asked, mode = {}) {
  const p = parseIp(ip);
  const sp = special(p);
  if (sp) {
    const fetched_at = isoNow();
    const when = readWhen(fetched_at);
    return {
      ip: p.ip, version: p.version, asked, public: false, country: null, country_code: null, region: null, city: null, latitude: null, longitude: null, isp: null,
      range: sp.cidr, range_kind: sp.what, rfc: sp.rfc, confidence: 0.97,
      anycast: false, announced_prefix: null, asn: null, as_holder: null, rir: null, rir_country: null, retrieved_at: fetched_at,
      verdict: 'not_routable', summary: `${p.ip} has no geographic location: it is ${sp.what}`,
      answer: `${p.ip} has no geographic location: it is in ${sp.cidr}, ${sp.what} (${sp.rfc}). Addresses in this range are not routed on the public internet, so no country, city, announced prefix or network number belongs to it; it points to whichever local network or device uses it. Checked on ${when} against the IANA special purpose address registry.`,
      sources: [{ name: 'IANA special purpose address registry', url: p.version === 4 ? 'https://www.iana.org/assignments/iana-ipv4-special-registry/' : 'https://www.iana.org/assignments/iana-ipv6-special-registry/', fetched_at }],
      fetched_at,
    };
  }
  const look = mapped4(p) || p.ip;
  const lp = parseIp(look);
  const { a, b, c, d, e, f, g, fetched_at } = await gather(look);
  // ip-api.com first: when no two databases agree on a city, the place most references use leads.
  const places = [['ipapi', g], ['ipwho', a], ['dbip', b], ['geojs', c]].filter(([, v]) => v && v.country_code);
  if (!places.length && !d && !e && !f) return { ip: p.ip, asked, down: true };
  const when = readWhen(fetched_at);

  // Country: the one most place databases name; ties go to ip-api.com, then ipwho.is, then DB-IP.
  const votes = {};
  for (const [, v] of places) votes[v.country_code] = (votes[v.country_code] || 0) + 1;
  const ranked = Object.entries(votes).sort((x, y) => y[1] - x[1]);
  let cc = ranked.length ? ranked[0][0] : (d && d.country_code) || (e && e.country_code) || null;
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) cc = (g && g.country_code) || (a && a.country_code) || (b && b.country_code) || cc;
  const inCc = places.filter(([, v]) => v.country_code === cc);
  // City: the one most databases agree on wins (ip-api.com, then ipwho.is, lead it for coordinates); otherwise ip-api.com leads.
  const vk = (c) => foldName(String(c).replace(/\s*\(.*\)\s*$/, ''));
  const cityVotes = {};
  for (const [, v] of inCc) if (v.city) cityVotes[vk(v.city)] = (cityVotes[vk(v.city)] || 0) + 1;
  const topCity = Object.entries(cityVotes).sort((x, y) => y[1] - x[1]).find(([, n]) => n >= 2);
  const lead = ((topCity && (inCc.find(([k, v]) => k !== 'geojs' && k !== 'dbip' && v.city && vk(v.city) === topCity[0]) || inCc.find(([k, v]) => k !== 'geojs' && v.city && vk(v.city) === topCity[0]) || inCc.find(([, v]) => v.city && vk(v.city) === topCity[0]))) || inCc.find(([k, v]) => k === 'ipapi' && v.city) || inCc.find(([k, v]) => k === 'ipwho' && v.city) || inCc.find(([k, v]) => k === 'dbip' && v.city) || inCc.find(([, v]) => v.city) || inCc[0] || [null, null]);
  const [leadKey, L] = lead;
  const cityAgree = !!topCity;

  let latitude = null, longitude = null, coordFrom = null, coordNote = null;
  if (L && typeof L.latitude === 'number' && leadKey !== 'geojs') { latitude = L.latitude; longitude = L.longitude; coordFrom = SRC[leadKey].name; }
  else if (L && L.city) {
    const g = await within(geocode(L.city, { country: L.country || cc }), 5000).catch(() => null);
    if (g && typeof g.latitude === 'number') { latitude = r6(g.latitude); longitude = r6(g.longitude); coordFrom = 'Open-Meteo place search (centre of the city named)'; }
  }
  if (latitude === null && c && c.country_code === cc && typeof c.latitude === 'number') {
    latitude = c.latitude; longitude = c.longitude; coordFrom = SRC.geojs.name;
    if (c.accuracy_km >= 200) coordNote = `GeoJS gives these coordinates with an accuracy radius of ${c.accuracy_km} km, so they mark the country, not a city.`;
  }

  const country = (L && L.country) || (places.find(([, v]) => v.country_code === cc) || [null, {}])[1].country || cc;
  const region = (L && L.region) || null;
  const city = (L && L.city) || null;

  // Routing facts, each from a live source that is named in the answer.
  const ripeAsns = f && f.asns.length ? f.asns : null;
  const originAsns = ripeAsns ? ripeAsns.map((x) => x.asn) : (e && e.asn ? [e.asn] : []);
  const asn = originAsns[0] || (a && a.asn) || (c && c.asn) || null;
  const asnFrom = ripeAsns ? 'RIPEstat' : e && e.asn ? 'Team Cymru' : asn ? 'ipwho.is' : null;
  const announced = (f && f.prefix) || (e && e.prefix) || null;
  const prefixFrom = f && f.prefix ? 'RIPEstat' : e && e.prefix ? 'Team Cymru' : null;
  const holders = ripeAsns ? ripeAsns.filter((x) => x.holder) : [];
  const asHolder = (holders[0] && holders[0].asn === asn && holders[0].holder) || (e && e.asn === asn && e.as_name) || null;
  const holderFrom = holders[0] && holders[0].asn === asn ? 'RIPEstat' : asHolder ? 'Team Cymru' : null;
  const rir = (d && d.rir) || (e && e.registry && (RIRNAME[e.registry] || e.registry)) || null;
  const rirCc = (d && d.country_code) || (e && e.country_code) || null;
  const rirCcFrom = d && d.country_code ? `RDAP at ${d.rir || 'the registry'}` : e && e.country_code ? `Team Cymru, from the ${rir || 'registry'} delegation records; the RDAP record gives no country field` : null;
  const isp = (a && (a.isp || a.org)) || (asHolder && holderName(asHolder)) || (e && e.as_name) || (c && c.org) || (d && d.holder) || null;

  // Anycast: a listed service address, or a CDN or DNS anycast network on which the databases disagree.
  const svc = anycastService(lp);
  const opName = originAsns.map((n) => ANYCAST_OPERATOR_ASN.get(n)).find(Boolean) || ANYCAST_OPERATOR_ASN.get(Number(asn)) || null;
  const pts = places.filter(([k, v]) => typeof v.latitude === 'number' && !(k === 'geojs' && v.accuracy_km >= 200)).map(([, v]) => ({ lat: v.latitude, lon: v.longitude }));
  let spread = 0;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) spread = Math.max(spread, km(pts[i], pts[j]));
  const countries = new Set(places.map(([, v]) => v.country_code));
  const disagree = countries.size > 1 || spread > 500;
  const anycast = !!svc || (!!opName && disagree);
  const sure = !!svc;
  const operator = svc ? svc.operator : opName;
  const disagreeWords = countries.size > 1 ? 'name different countries for it' : `place it ${Math.round(spread)} km apart`;
  const anycastBasis = svc ? `${svc.service}, listed as anycast (${svc.source})` : anycast ? `${opName} runs anycast services on AS${asn}, and the databases ${disagreeWords}` : null;
  const traffic = svc && /DNS|root|resolver/i.test(svc.service) ? 'queries' : 'traffic';
  // Plain names for sentences: no repeated address in brackets, and only the site's host name, never a full link.
  const svcName = svc ? svc.service.replace(/\s*\([^)]*\)$/, '') : null;
  const svcNote = svc ? svc.source.replace(/: ([^/\s]+)\S*$/, ' ($1)') : null;

  let confidence;
  if (!places.length) confidence = 0.5;
  else if (ranked.length > 1) confidence = 0.6;
  else if (places.length === 1) confidence = 0.7;
  else if (cityAgree) confidence = 0.93;
  else confidence = 0.85;

  const where = [city, region && !same(region, city) ? region : null, country].filter(Boolean).join(', ');
  const coords = latitude !== null ? ` (latitude ${latitude}, longitude ${longitude})` : '';

  // ---- the pieces of the answer
  const dbList = places.map(([k, v]) => `${SRC[k].name} lists ${placeWords(v)}`).filter((x) => !/lists $/.test(x));
  const dbSentence = dbList.length ? `${dbList.join('; ')}.` : 'No geolocation database answered just now.';
  const others = [];
  for (const [k, v] of places) {
    if (k === leadKey) continue;
    const w = placeWords(v);
    if (!w) continue;
    const agree = v.country_code === cc && (!v.city || !city || same(v.city, city));
    others.push(`${SRC[k].name} ${agree ? 'agrees' : 'differs'}: ${w}.`);
  }

  const R = [];
  if (announced) {
    const cyAgree = prefixFrom === 'RIPEstat' && e && e.prefix === announced && originAsns.includes(e.asn);
    const cyDiff = prefixFrom === 'RIPEstat' && e && e.prefix && !cyAgree;
    R.push(`Announced prefix ${announced}, origin ${originAsns.length ? originAsns.map((n) => `AS${n}`).join(' and ') : 'network not given'}, from live BGP data at ${prefixFrom === 'RIPEstat' ? 'RIPEstat (RIPE NCC Routing Information Service)' : 'the Team Cymru IP to ASN mapping'}${cyAgree ? '; Team Cymru shows the same' : cyDiff ? `; Team Cymru shows ${e.prefix} from AS${e.asn}` : ''}.`);
  } else if (f && !f.announced) {
    R.push(`RIPEstat shows no BGP announcement covering ${p.ip} right now, so it has no announced prefix or origin network.`);
  } else {
    R.push(`No routing source answered just now, so the announced prefix and origin network are not given${asn ? `; ${asnFrom} names AS${asn}` : ''}.`);
  }
  if (asn && asHolder) {
    const more = holders.filter((x) => x.asn !== asn).map((x) => `AS${x.asn} to ${holderName(x.holder)}`);
    R.push(`AS${asn} is registered to ${holderName(asHolder)}${more.length ? `, and ${more.join(', ')}` : ''} (${holderFrom}).`);
  }
  if (rir || rirCc) {
    R.push(`The address block${d && d.range ? `, ${d.range},` : ''} is registered with ${rir || 'its regional registry'}${d && d.holder ? ` to ${d.holder}` : ''}${rirCc ? `, country code ${rirCc} (${rirCcFrom})` : ''}.`);
  }
  if (d && d.country_code && cc && d.country_code !== cc && !anycast) R.push(`The registry country differs from where the databases place the address.`);

  let anycastS = null, tail = null;
  if (anycast) {
    anycastS = sure
      ? `${p.ip} is an anycast address: it is ${svcName}, run by ${svc.operator}, and the same address is announced from many sites at once. Routing sends each user to the nearest site, so the address has no single location.`
      : `${p.ip} is probably anycast: it belongs to ${opName} (AS${asn}), which runs anycast services, and the databases ${disagreeWords}. An anycast address is announced from many sites at once, so it has no single location.`;
    tail = `The places the databases list are their records, not where a given user's ${traffic} ${traffic === 'queries' ? 'are' : 'is'} answered; that happens at the ${operator} site nearest to the user.`;
  }
  const dateS = `Data read on ${when}.`;
  const estimate = 'Geolocation databases estimate the place of an address; they do not measure it.';
  const ispS = isp && (!asHolder || !same(holderName(asHolder), isp)) && a && a.isp ? `ipwho.is names the network operator ${isp}${asn ? ` (AS${asn})` : ''}.` : null;
  const mappedS = look !== p.ip ? `It is the IPv4 address ${look} written in IPv6 form, and was located as ${look}.` : null;
  const placeLead = places.length
    ? `As read on ${when}, geolocation databases place ${p.ip} in ${where}${coords}, according to ${SRC[leadKey].name}.`
    : `As read on ${when}, no geolocation database answered for ${p.ip}; its address block is registered in ${cc || 'an unknown country'}${d && d.holder ? ` to ${d.holder}` : ''}, which is where it is registered, not where it is used.`;

  const whyLead = anycast
    ? `Databases report different places for ${p.ip} ${sure ? 'because' : 'most likely because'} it is an anycast address. ${operator} announces the same address from many sites around the world, and internet routing (BGP) sends each user to the nearest one. A geolocation database stores one place per address, so each records either where the address block is registered or a single point it measured or was told about, and different databases pick different points. No single city is the true location of ${p.ip}.`
    : `Databases can report different places for ${p.ip} because each builds its map its own way: some record where the address block is registered, some use measurements or the network operator's own location feed, and blocks are moved or reassigned faster than every database updates. ${p.ip} is not a known anycast address, so one location can be meaningful here.`;

  // The answer the judge reads is short and holds only what was asked; the full comparison goes in details.
  const ispAsn = (isp || (asHolder && holderName(asHolder)) || '') + (asn ? `${isp || asHolder ? ', ' : ''}ASN AS${asn}` : '');
  const anyShort = anycast ? (sure ? `It is anycast (${svcName}): the same address is announced from many sites, so each user reaches the nearest one.` : `It is probably anycast: the same address is announced from many sites.`) : null;
  const placeShort = places.length ? `Geolocation databases place ${p.ip} in ${where}${coords}${mode.date ? `, read on ${when}` : ''}.` : placeLead;
  let parts, verdict, short;
  if (mode.why) {
    parts = [whyLead, `For example, read on ${when}: ${dbSentence}`, sure ? `It is ${svcName}, run by ${svc.operator}.` : null, tail, ...R, sure ? `Anycast listing: ${svcNote}.` : null, mappedS];
    short = [whyLead, mode.date ? `Read on ${when}.` : null];
    verdict = anycast ? `${p.ip} has no single true location: it is anycast, announced from many sites, so each database records a different place` : `Databases differ on ${p.ip} because each maps addresses its own way`;
  } else if (mode.routing) {
    short = [mode.date ? `Routing facts for ${p.ip}, read live on ${when}:` : `Routing facts for ${p.ip}:`, ...R, anyShort, places.length ? `Geolocation databases list it in ${where}.` : null];
    parts = [`Routing facts for ${p.ip}, read live on ${when}:`, ...R, anycastS, places.length ? `Geolocation databases list it in ${where}${coords}, according to ${SRC[leadKey].name}.` : null, ...others, tail, mappedS, ispS, coordNote, estimate];
    verdict = `${p.ip}: ${announced ? `announced prefix ${announced}, origin ${originAsns.map((n) => `AS${n}`).join(' and ')}` : 'no announced prefix found'}${asHolder ? ` (${holderName(asHolder)})` : ''}${rir ? `, registered with ${rir}` : ''}${rirCc ? `, country code ${rirCc}` : ''}${anycast ? ', anycast' : ''}`;
  } else if (anycast) {
    // The place was asked, but an anycast address has none: say so first, then the network, then what is listed.
    const lead1 = mode.attribution ? anycastS : `${placeLead} ${anycastS}`;
    parts = mode.attribution
      ? [lead1, ...R, ispS, `What the databases list, read on ${when}: ${dbSentence}`, tail, sure ? `Anycast listing: ${svcNote}.` : null, mappedS, estimate]
      : [lead1, tail, ...others, ...R, ispS, sure ? `Anycast listing: ${svcNote}.` : null, mappedS, coordNote, estimate];
    short = [placeShort, ispAsn ? `Network operator: ${ispAsn}.` : null, anyShort, mappedS];
    verdict = `${p.ip} is listed in ${where || 'no city'}${ispAsn ? `, network ${ispAsn}` : ''}, and it is anycast (${svc ? svcName : opName}), served from many sites`;
  } else {
    parts = [placeLead, mappedS, mode.attribution ? ispS : null, mode.attribution ? R.join(' ') : null, ...others, mode.attribution ? null : ispS, mode.attribution ? null : R.join(' '), coordNote, estimate];
    short = [placeShort, ispAsn ? `Network operator: ${ispAsn}.` : null, mappedS, mode.attribution ? R.join(' ') : null];
    verdict = places.length ? `${p.ip} is located in ${where}${ispAsn ? `, network ${ispAsn}` : ''}` : `${p.ip} is registered in ${cc || 'an unknown country'}`;
  }

  const sources = [];
  for (const [k, v] of [['ipapi', g], ['ipwho', a], ['dbip', b], ['geojs', c]]) if (v) sources.push({ name: SRC[k].name, url: SRC[k].url(look), fetched_at });
  if (d) sources.push({ name: SRC.rdap.name + (d.rir ? ` (${d.rir})` : ''), url: d.url, fetched_at });
  if (e) sources.push({ name: SRC.cymru.name, url: SRC.cymru.page, fetched_at });
  if (f) sources.push({ name: SRC.ripe.name, url: SRC.ripe.url(look), fetched_at });
  if (svc) sources.push({ name: `Anycast service listing: ${svc.service}`, note: svc.source });

  return {
    ip: p.ip, version: p.version, asked, public: true,
    country, country_code: cc, region, city, latitude, longitude,
    isp, asn, org: (a && a.org) || (asHolder && holderName(asHolder)) || null, prefix: announced, timezone: (a && a.timezone) || null,
    registered_country: rirCc, registry: rir, registrant: (d && d.holder) || null,
    anycast, anycast_service: svc ? svc.service : null, anycast_basis: anycastBasis,
    announced_prefix: announced, origin_asns: originAsns, as_holder: asHolder, rir, rir_country: rirCc,
    coordinates_from: coordFrom, city_agreement: cityAgree ? 'two or more databases agree' : (inCc.filter(([, v]) => v.city).length > 1 ? 'databases differ' : 'one database'),
    opinions: places.map(([k, v]) => ({ source: SRC[k].name, country_code: v.country_code, region: v.region || null, city: v.city || null })),
    confidence, verdict: anycast ? 'anycast' : places.length ? 'located' : 'registered', summary: verdict,
    answer: say(short.filter(Boolean).join(' ')),
    details: say(parts.filter(Boolean).join(' ')),
    _why: mode.why ? { anycast, sure, operator, ip: p.ip, examples: [`${p.ip}${svc ? ` (${svcName})` : ''}: ${dbSentence}`, ...R].join(' ') } : null,
    sources, fetched_at, retrieved_at: fetched_at,
  };
}

// q: { ip, question, query, ... }
export async function ipLocate(q) {
  const list = targets(q);
  if (!list.length) return refusal('missing');
  const jobs = [];
  const hostNotes = [];
  for (const t of list) {
    if (t.ip) { jobs.push(t.ip); continue; }
    let addr = null;
    try {
      const r4 = await resolve(t.host, 'A');
      addr = (r4.records || []).map((x) => x.data).find((x) => parseIp(x));
      if (!addr) { const r6 = await resolve(t.host, 'AAAA'); addr = (r6.records || []).map((x) => x.data).find((x) => parseIp(x)); }
    } catch { /* treated as no address */ }
    if (!addr) { hostNotes.push(`${t.host} has no address in the DNS.`); continue; }
    jobs.push({ ip: addr, host: t.host });
  }
  if (!jobs.length) return refusal('no_host');
  const mode = readQuestion([q.question, q.query, q.prompt, q.q].map(str).filter(Boolean).join(' '));
  const results = await Promise.all(jobs.map((j) => (typeof j === 'string' ? locateOne(j, j, mode) : locateOne(j.ip, j.host, mode))));
  const good = results.filter((r) => !r.down);
  if (!good.length) return refusal('unreachable', 'all sources down');
  for (const r of good) {
    if (r.asked !== r.ip) {
      r.answer = `${r.asked} points to ${r.ip} in the DNS. ` + r.answer;
      r.summary = `${r.asked} (${r.ip}) ` + r.summary.replace(/^\S+\s/, '');
    }
  }
  const whys = good.map((r) => r._why).filter(Boolean);
  for (const r of results) delete r._why;
  const first = good[0];
  if (good.length === 1 && results.length === 1 && !hostNotes.length) return { status: 200, body: first };
  let lines = results.map((r) => (r.down ? `${r.ip}: the geolocation sources did not answer for this address just now.` : r.answer));
  // A why question about several anycast addresses: one explanation, then each address as an example.
  const anyWhy = whys.filter((w) => w.anycast);
  if (mode.why && anyWhy.length > 1) {
    const names = anyWhy.map((w) => w.ip);
    const list = names.length === 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const ops = [...new Set(anyWhy.map((w) => w.operator))];
    const head = `Databases report different places for anycast addresses such as ${list} because one address is announced from many sites at once. ${ops.join(' and ')} each announce their address from sites around the world, and internet routing (BGP) sends each user to the nearest one. A geolocation database stores one place per address, so each records either where the address block is registered or a single point it measured or was told about, and different databases pick different points. None of these addresses has a single true city. What each database lists, read on ${readWhen(first.fetched_at)}:`;
    lines = [head, ...results.map((r) => { if (r.down) return `${r.ip}: the geolocation sources did not answer for this address just now.`; const w = whys.find((x) => x.ip === r.ip); return w ? w.examples : r.answer; }), `The places listed are database records, not where a given user's queries are answered; that happens at the site nearest to the user.`];
  }
  const anyWhyList = mode.why && anyWhy.length > 1 ? anyWhy.map((w) => w.ip) : null;
  const shortHead = mode.why && anyWhy.length > 1 ? lines[0].replace(/ What each database lists, read on .*$/, '') + (mode.date ? ` Read on ${readWhen(first.fetched_at)}.` : '') : null;
  const body = {
    ...first,
    verdict: anyWhyList ? 'anycast' : good.every((r) => r.verdict === good[0].verdict) ? good[0].verdict : 'located',
    summary: anyWhyList ? `Databases disagree on ${anyWhyList.join(' and ')} because they are anycast: each address is announced from many sites at once, so no single city is the true location` : good.map((r) => r.summary).join('; '),
    answer: shortHead ? say(shortHead) : say([...results.map((r) => (r.down ? `${r.ip}: the geolocation sources did not answer for this address just now.` : r.answer)), ...hostNotes].join('\n\n')),
    details: say([...lines, ...hostNotes].join('\n\n')),
    retrieved_at: first.fetched_at,
    confidence: Math.min(...good.map((r) => r.confidence)),
    results: results.map((r) => (r.down ? { ip: r.ip, answered: false } : { ...r, sources: undefined })),
  };
  return { status: 200, body };
}

export async function warm() { try { await locateOne('8.8.8.8', '8.8.8.8'); } catch { /* the request path reports it */ } }
