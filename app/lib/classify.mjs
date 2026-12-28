// Names the provider behind a public DNS record. One set of rules for the dataset build and the live footprint route.
// Rules are ported from the first real run (asx-analyse.mjs). A value that matches no rule names no provider.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

export const PROVIDERS = {
  microsoft365: 'Microsoft 365', googleworkspace: 'Google Workspace', proofpoint: 'Proofpoint', mimecast: 'Mimecast',
  symantec: 'Broadcom (Symantec)', cisco: 'Cisco', barracuda: 'Barracuda', trendmicro: 'Trend Micro', forcepoint: 'Forcepoint',
  trellix: 'Trellix', sophos: 'Sophos', mailguard: 'MailGuard', abnormal: 'Abnormal Security',
  route53: 'Amazon Route 53', azuredns: 'Microsoft Azure DNS', akamai: 'Akamai', cloudflare: 'Cloudflare', ultradns: 'UltraDNS',
  ns1: 'NS1', dnsmadeeasy: 'DNS Made Easy', godaddy: 'GoDaddy', google: 'Google', oracledyn: 'Oracle Dyn', verisign: 'Verisign',
  webcentral: 'Webcentral', csc: 'CSC', markmonitor: 'MarkMonitor', telstra: 'Telstra', squarespace: 'Squarespace', wix: 'Wix',
  digitalocean: 'DigitalOcean',
  cloudfront: 'Amazon CloudFront', fastly: 'Fastly', azure: 'Microsoft Azure', imperva: 'Imperva', aws: 'Amazon Web Services',
  vercel: 'Vercel', netlify: 'Netlify', shopify: 'Shopify', wpengine: 'WP Engine', kinsta: 'Kinsta', pantheon: 'Pantheon',
  hubspot: 'HubSpot', sucuri: 'Sucuri', stackpath: 'StackPath', webflow: 'Webflow', q4: 'Q4', acquia: 'Acquia',
};

export const provider = (id) => ({ id, name: PROVIDERS[id] || id });

// [regex on the record value, provider id]. First rule that matches a value names it.
export const RULES = {
  mail: [[/outlook\.com$|protection\.outlook/, 'microsoft365'], [/google\.com$|googlemail\.com$/, 'googleworkspace'], [/pphosted\.com$/, 'proofpoint'], [/mimecast/, 'mimecast'], [/messagelabs|symantec/, 'symantec'], [/iphmx\.com$/, 'cisco'], [/barracuda/, 'barracuda'], [/trendmicro/, 'trendmicro'], [/mailcontrol|forcepoint/, 'forcepoint'], [/fireeyecloud|trellix/, 'trellix'], [/sophos|reflexion/, 'sophos'], [/mailguard/, 'mailguard'], [/abnormalsecurity/, 'abnormal']],
  dns: [[/awsdns/, 'route53'], [/azure-dns/, 'azuredns'], [/akam\.net$/, 'akamai'], [/cloudflare\.com$/, 'cloudflare'], [/ultradns/, 'ultradns'], [/nsone\.net$/, 'ns1'], [/dnsmadeeasy/, 'dnsmadeeasy'], [/domaincontrol\.com$/, 'godaddy'], [/googledomains|google\.com$/, 'google'], [/dynect|oraclecloud/, 'oracledyn'], [/verisigndns/, 'verisign'], [/netregistry|melbourneit|webcentral/, 'webcentral'], [/cscdns|cscglobal/, 'csc'], [/markmonitor/, 'markmonitor'], [/telstra/, 'telstra'], [/squarespace/, 'squarespace'], [/wixdns/, 'wix'], [/digitalocean/, 'digitalocean']],
  front: [[/edgekey\.net$|akamaiedge\.net$|edgesuite\.net$|akamai/, 'akamai'], [/cloudfront\.net$/, 'cloudfront'], [/cloudflare/, 'cloudflare'], [/fastly|fastlylb/, 'fastly'], [/azureedge\.net$|azurefd\.net$|trafficmanager\.net$|azurewebsites\.net$|cloudapp\.azure\.com$|windows\.net$/, 'azure'], [/incapdns|impervadns/, 'imperva'], [/amazonaws\.com$|elb\.|awsglobalaccelerator/, 'aws'], [/vercel/, 'vercel'], [/netlify/, 'netlify'], [/shopify/, 'shopify'], [/squarespace/, 'squarespace'], [/wixdns|wix\.com/, 'wix'], [/wpengine|wpeproxy/, 'wpengine'], [/kinsta/, 'kinsta'], [/pantheon/, 'pantheon'], [/hubspot|hs-sites|hubspotemail/, 'hubspot'], [/sucuri/, 'sucuri'], [/stackpath|netdna/, 'stackpath'], [/googlehosted|ghs\.google|googleusercontent/, 'google'], [/webflow/, 'webflow'], [/q4inc|q4web/, 'q4'], [/acquia/, 'acquia']],
};

// Cloudflare address ranges, for an A record that has no CNAME in front of it.
export const CLOUDFLARE_RANGES = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'];

const ip2n = (ip) => ip.split('.').reduce((a, b) => a * 256 + +b, 0);
const isV4 = (ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
const inCidr = (ip, c) => { const [b, m] = c.split('/'); const sz = 2 ** (32 - +m); const n = ip2n(ip), s = ip2n(b); return n >= s && n < s + sz; };

// AWS ranges: app/data/aws-ranges.json, written by scripts/build-asx.mjs. { regions: [..], cloudfront: [cidr], aws: [[cidr, regionIndex]] }
let awsRanges = null;
function loadAws() {
  if (awsRanges !== null) return awsRanges;
  try { awsRanges = JSON.parse(fs.readFileSync(path.join(here, '..', 'data', 'aws-ranges.json'), 'utf8')); } catch (e) { awsRanges = false; }
  return awsRanges;
}
export function awsLookup(ip) {
  const r = loadAws();
  if (!r || !isV4(ip)) return null;
  for (const c of r.cloudfront) if (inCidr(ip, c)) return { service: 'cloudfront', region: null };
  for (const [c, i] of r.aws) if (inCidr(ip, c)) return { service: 'aws', region: r.regions[i] };
  return null;
}
export function cloudflareHit(ip) { return isV4(ip) && CLOUDFLARE_RANGES.some((c) => inCidr(ip, c)); }

// Names the providers behind a list of record values.
// values: [{ record: 'NS', name: 'bhp.com', value: 'kia.ns.cloudflare.com' }]
// Returns [{ provider: { id, name }, proof: { record, name, value } }], one per provider, in the order first seen.
export function classify(role, values) {
  const out = new Map();
  for (const v of values || []) {
    const val = String(v.value || '').toLowerCase().replace(/\.$/, '');
    for (const [rx, id] of RULES[role] || []) {
      if (rx.test(val)) { if (!out.has(id)) out.set(id, { provider: provider(id), proof: { record: v.record, name: v.name, value: val } }); break; }
    }
  }
  return [...out.values()];
}

// Front door of the website: the CNAME chain first; with no CNAME match, the address itself.
// cnames: [{ record: 'CNAME', name, value }], addresses: [{ record: 'A', name, value }]
export function classifyFront(cnames, addresses) {
  let hits = classify('front', cnames);
  if (hits.length) return hits;
  for (const a of addresses || []) {
    if (cloudflareHit(a.value)) return [{ provider: provider('cloudflare'), proof: { record: 'A', name: a.name, value: a.value } }];
    const h = awsLookup(a.value);
    if (h) return [{ provider: provider(h.service), proof: { record: 'A', name: a.name, value: a.value }, region: h.region }];
  }
  return [];
}
