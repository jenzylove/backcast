// IP address parsing and the special purpose ranges that have no place on the map.
// The ranges are the IANA special purpose registries (RFC 6890 and the RFCs each entry names).
// Every address is turned into a BigInt so one compare works for IPv4 and IPv6.

export function parseV4(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(s || '').trim());
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((n) => n > 255)) return null;
  // Leading zeros are refused: 010.1.1.1 is read as octal by some tools and decimal by others.
  if (m.slice(1).some((x) => x.length > 1 && x[0] === '0')) return null;
  return p.reduce((a, n) => (a << 8n) + BigInt(n), 0n);
}

export function parseV6(s) {
  let t = String(s || '').trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!t.includes(':') || !/^[0-9a-fA-F:.]+$/.test(t)) return null;
  // An IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(t);
  if (v4) {
    const n = parseV4(v4[1]);
    if (n === null) return null;
    t = t.slice(0, -v4[1].length) + ((n >> 16n).toString(16)) + ':' + ((n & 0xffffn).toString(16));
  }
  const halves = t.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if ([...head, ...tail].some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  return groups.reduce((a, g) => (a << 16n) + BigInt(parseInt(g, 16)), 0n);
}

// -> { ip (normal form), version, n } or null
export function parseIp(s) {
  const v4 = parseV4(s);
  if (v4 !== null) return { ip: v4Text(v4), version: 4, n: v4 };
  const v6 = parseV6(s);
  if (v6 !== null) return { ip: v6Text(v6), version: 6, n: v6 };
  return null;
}
export const v4Text = (n) => [24n, 16n, 8n, 0n].map((k) => String((n >> k) & 255n)).join('.');
export function v6Text(n) {
  const g = [];
  for (let i = 7; i >= 0; i--) g.push(((n >> BigInt(i * 16)) & 0xffffn).toString(16));
  // Longest run of zero groups becomes ::
  let best = -1, bestLen = 1, i = 0;
  while (i < 8) {
    if (g[i] === '0') { let j = i; while (j < 8 && g[j] === '0') j++; if (j - i > bestLen) { best = i; bestLen = j - i; } i = j; } else i++;
  }
  if (best < 0) return g.join(':');
  return (g.slice(0, best).join(':') + '::' + g.slice(best + bestLen).join(':'));
}

// [prefix, length, what it is, the RFC]
const V4 = [
  ['0.0.0.0', 8, 'the "this network" range', 'RFC 791'],
  ['10.0.0.0', 8, 'a private network range', 'RFC 1918'],
  ['100.64.0.0', 10, 'the shared address space used inside carrier grade NAT', 'RFC 6598'],
  ['127.0.0.0', 8, 'the loopback range (the machine itself)', 'RFC 1122'],
  ['169.254.0.0', 16, 'the link local range', 'RFC 3927'],
  ['172.16.0.0', 12, 'a private network range', 'RFC 1918'],
  ['192.0.0.0', 24, 'the IETF protocol assignments range', 'RFC 6890'],
  ['192.0.2.0', 24, 'a documentation range (TEST-NET-1)', 'RFC 5737'],
  ['192.88.99.0', 24, 'the retired 6to4 relay anycast range', 'RFC 7526'],
  ['192.168.0.0', 16, 'a private network range', 'RFC 1918'],
  ['198.18.0.0', 15, 'the network benchmark testing range', 'RFC 2544'],
  ['198.51.100.0', 24, 'a documentation range (TEST-NET-2)', 'RFC 5737'],
  ['203.0.113.0', 24, 'a documentation range (TEST-NET-3)', 'RFC 5737'],
  ['224.0.0.0', 4, 'the multicast range', 'RFC 5771'],
  ['240.0.0.0', 4, 'the reserved range for future use', 'RFC 1112'],
  ['255.255.255.255', 32, 'the limited broadcast address', 'RFC 919'],
];
const V6 = [
  ['::', 128, 'the unspecified address', 'RFC 4291'],
  ['::1', 128, 'the loopback address (the machine itself)', 'RFC 4291'],
  ['64:ff9b:1::', 48, 'the local use IPv4/IPv6 translation range', 'RFC 8215'],
  ['100::', 64, 'the discard only range', 'RFC 6666'],
  ['2001::', 32, 'the Teredo tunnelling range', 'RFC 4380'],
  ['2001:2::', 48, 'the benchmarking range', 'RFC 5180'],
  ['2001:db8::', 32, 'the documentation range', 'RFC 3849'],
  ['2001:10::', 28, 'the deprecated ORCHID range', 'RFC 4843'],
  ['2001:20::', 28, 'the ORCHIDv2 range', 'RFC 7343'],
  ['3fff::', 20, 'the documentation range', 'RFC 9637'],
  ['fc00::', 7, 'a unique local (private) range', 'RFC 4193'],
  ['fe80::', 10, 'the link local range', 'RFC 4291'],
  ['ff00::', 8, 'the multicast range', 'RFC 4291'],
];
const build = (rows, parse, bits) => rows.map(([p, len, what, rfc]) => ({ base: parse(p), len, what, rfc, bits, cidr: `${p}/${len}` }));
const S4 = build(V4, parseV4, 32n);
const S6 = build(V6, parseV6, 128n);

const inNet = (n, r) => (n >> (r.bits - BigInt(r.len))) === (r.base >> (r.bits - BigInt(r.len)));

// -> { what, rfc, cidr } for an address with no public location, or null for a public address.
export function special(p) {
  if (p.version === 4) return S4.find((r) => inNet(p.n, r)) || null;
  // IPv4 mapped (::ffff:a.b.c.d) is the IPv4 address itself.
  if (p.n >> 32n === 0xffffn) { const s = special({ version: 4, n: p.n & 0xffffffffn }); return s; }
  const hit = S6.find((r) => inNet(p.n, r));
  if (hit) return hit;
  // Only 2000::/3 is handed out as global unicast.
  if (p.n >> 125n !== 1n) return { what: 'an IPv6 range that is not handed out for public use', rfc: 'RFC 4291', cidr: 'outside 2000::/3' };
  return null;
}
// The IPv4 address inside a mapped IPv6 address, or null.
export function mapped4(p) { return p.version === 6 && p.n >> 32n === 0xffffn ? v4Text(p.n & 0xffffffffn) : null; }

// ---- well known anycast service addresses
// Each row: [prefix, length, service, operator, source note]. Every block here is a public service address that its
// operator announces from many sites at once (anycast), so routing sends each user to the nearest site and no single
// city is the true location. Only service blocks are listed, never an operator's whole address space.
const ANY = [
  // Public DNS resolvers
  ['1.1.1.0', 24, 'Cloudflare public DNS (1.1.1.1)', 'Cloudflare', 'Cloudflare documents 1.1.1.1 as served from its anycast network: developers.cloudflare.com/1.1.1.1'],
  ['1.0.0.0', 24, 'Cloudflare public DNS (1.0.0.1)', 'Cloudflare', 'Cloudflare documents 1.1.1.1 as served from its anycast network: developers.cloudflare.com/1.1.1.1'],
  ['2606:4700:4700::', 48, 'Cloudflare public DNS', 'Cloudflare', 'Cloudflare documents 1.1.1.1 as served from its anycast network: developers.cloudflare.com/1.1.1.1'],
  ['8.8.8.0', 24, 'Google Public DNS (8.8.8.8)', 'Google', 'Google Public DNS FAQ, anycast routing: developers.google.com/speed/public-dns/faq'],
  ['8.8.4.0', 24, 'Google Public DNS (8.8.4.4)', 'Google', 'Google Public DNS FAQ, anycast routing: developers.google.com/speed/public-dns/faq'],
  ['2001:4860:4860::', 48, 'Google Public DNS', 'Google', 'Google Public DNS FAQ, anycast routing: developers.google.com/speed/public-dns/faq'],
  ['9.9.9.0', 24, 'Quad9 public DNS (9.9.9.9)', 'Quad9', 'Quad9 service addresses, served from its anycast sites: quad9.net/service/service-addresses-and-features'],
  ['149.112.112.0', 24, 'Quad9 public DNS (149.112.112.112)', 'Quad9', 'Quad9 service addresses, served from its anycast sites: quad9.net/service/service-addresses-and-features'],
  ['2620:fe::', 48, 'Quad9 public DNS', 'Quad9', 'Quad9 service addresses, served from its anycast sites: quad9.net/service/service-addresses-and-features'],
  ['4.2.2.0', 24, 'the Level 3 (now Lumen) resolvers 4.2.2.1 to 4.2.2.6', 'Lumen (formerly Level 3)', 'long running open resolvers answered from many Lumen sites inside AS3356; not an official public service'],
  ['208.67.222.0', 24, 'OpenDNS (208.67.222.222)', 'Cisco OpenDNS', 'OpenDNS resolvers are anycast across Cisco Umbrella data centres: opendns.com'],
  ['208.67.220.0', 24, 'OpenDNS (208.67.220.220)', 'Cisco OpenDNS', 'OpenDNS resolvers are anycast across Cisco Umbrella data centres: opendns.com'],
  ['2620:119:35::', 48, 'OpenDNS', 'Cisco OpenDNS', 'OpenDNS resolvers are anycast across Cisco Umbrella data centres: opendns.com'],
  ['2620:119:53::', 48, 'OpenDNS', 'Cisco OpenDNS', 'OpenDNS resolvers are anycast across Cisco Umbrella data centres: opendns.com'],
  ['119.29.29.0', 24, 'DNSPod public DNS (119.29.29.29)', 'DNSPod (Tencent)', 'DNSPod public DNS runs on anycast nodes: dnspod.cn/products/publicdns'],
  ['2402:4e00::', 48, 'DNSPod public DNS', 'DNSPod (Tencent)', 'DNSPod public DNS runs on anycast nodes: dnspod.cn/products/publicdns'],
  ['223.5.5.0', 24, 'AliDNS (223.5.5.5)', 'Alibaba Cloud', 'AliDNS public resolvers are anycast: alidns.com'],
  ['223.6.6.0', 24, 'AliDNS (223.6.6.6)', 'Alibaba Cloud', 'AliDNS public resolvers are anycast: alidns.com'],
  ['2400:3200::', 48, 'AliDNS', 'Alibaba Cloud', 'AliDNS public resolvers are anycast: alidns.com'],
  ['2400:3200:baba::', 48, 'AliDNS', 'Alibaba Cloud', 'AliDNS public resolvers are anycast: alidns.com'],
  ['114.114.114.0', 24, '114DNS (114.114.114.114)', '114DNS', '114DNS describes its resolvers as anycast nodes across China: 114dns.com'],
  ['114.114.115.0', 24, '114DNS (114.114.115.115)', '114DNS', '114DNS describes its resolvers as anycast nodes across China: 114dns.com'],
  ['77.88.8.0', 24, 'Yandex DNS (77.88.8.8)', 'Yandex', 'Yandex DNS is served from anycast sites: dns.yandex.com'],
  ['77.88.8.88', 32, 'Yandex DNS', 'Yandex', 'Yandex DNS is served from anycast sites: dns.yandex.com'],
  ['94.140.14.0', 24, 'AdGuard DNS', 'AdGuard', 'AdGuard DNS public servers are anycast: adguard-dns.io/en/public-dns.html'],
  ['94.140.15.0', 24, 'AdGuard DNS', 'AdGuard', 'AdGuard DNS public servers are anycast: adguard-dns.io/en/public-dns.html'],
  ['2a10:50c0::', 48, 'AdGuard DNS', 'AdGuard', 'AdGuard DNS public servers are anycast: adguard-dns.io/en/public-dns.html'],
  ['76.76.2.0', 24, 'Control D free DNS', 'Control D', 'Control D resolvers are anycast: controld.com/free-dns'],
  ['76.76.10.0', 24, 'Control D free DNS', 'Control D', 'Control D resolvers are anycast: controld.com/free-dns'],
  ['185.228.168.0', 24, 'CleanBrowsing DNS', 'CleanBrowsing', 'CleanBrowsing filters are served from anycast sites: cleanbrowsing.org'],
  // The DNS root servers: every one of the 13 letters is anycast (root-servers.org lists the sites)
  ['198.41.0.0', 24, 'the A root server', 'Verisign', 'root-servers.org lists the anycast sites of each root server'],
  ['170.247.170.0', 24, 'the B root server', 'USC ISI', 'root-servers.org lists the anycast sites of each root server'],
  ['199.9.14.0', 24, 'the B root server (old address)', 'USC ISI', 'root-servers.org lists the anycast sites of each root server'],
  ['192.33.4.0', 24, 'the C root server', 'Cogent', 'root-servers.org lists the anycast sites of each root server'],
  ['199.7.91.0', 24, 'the D root server', 'University of Maryland', 'root-servers.org lists the anycast sites of each root server'],
  ['192.203.230.0', 24, 'the E root server', 'NASA Ames', 'root-servers.org lists the anycast sites of each root server'],
  ['192.5.5.0', 24, 'the F root server', 'Internet Systems Consortium', 'root-servers.org lists the anycast sites of each root server'],
  ['192.112.36.0', 24, 'the G root server', 'US Department of Defense (DISA)', 'root-servers.org lists the anycast sites of each root server'],
  ['198.97.190.0', 24, 'the H root server', 'US Army Research Lab', 'root-servers.org lists the anycast sites of each root server'],
  ['192.36.148.0', 24, 'the I root server', 'Netnod', 'root-servers.org lists the anycast sites of each root server'],
  ['192.58.128.0', 24, 'the J root server', 'Verisign', 'root-servers.org lists the anycast sites of each root server'],
  ['193.0.14.0', 24, 'the K root server', 'RIPE NCC', 'root-servers.org lists the anycast sites of each root server'],
  ['199.7.83.0', 24, 'the L root server', 'ICANN', 'root-servers.org lists the anycast sites of each root server'],
  ['202.12.27.0', 24, 'the M root server', 'WIDE Project', 'root-servers.org lists the anycast sites of each root server'],
];
const ANY_ROWS = ANY.map(([p, len, service, operator, source]) => {
  const v6 = p.includes(':');
  return { base: v6 ? parseV6(p) : parseV4(p), len, bits: v6 ? 128n : 32n, version: v6 ? 6 : 4, service, operator, source, cidr: `${p}/${len}` };
});
// -> { service, operator, source, cidr } when the address is a well known anycast service address, else null.
export function anycastService(p) {
  const n = p.version === 6 && p.n >> 32n === 0xffffn ? { version: 4, n: p.n & 0xffffffffn } : p;
  return ANY_ROWS.filter((r) => r.version === n.version && inNet(n.n, r)).sort((x, y) => y.len - x.len)[0] || null;
}

// Networks whose operators run anycast CDN or DNS services. Membership alone does not make an address anycast;
// it only counts together with the databases disagreeing on where the address is.
export const ANYCAST_OPERATOR_ASN = new Map([
  [13335, 'Cloudflare'], [209242, 'Cloudflare'], [15169, 'Google'], [19281, 'Quad9'], [36692, 'Cisco OpenDNS'],
  [20940, 'Akamai'], [16625, 'Akamai'], [21342, 'Akamai'], [54113, 'Fastly'], [42, 'Packet Clearing House'], [3856, 'Packet Clearing House'],
  [397213, 'NS1'], [212772, 'AdGuard'], [12008, 'Neustar UltraDNS'], [19551, 'Imperva'], [60068, 'CDN77'],
]);
