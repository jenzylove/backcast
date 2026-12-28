// Probes each provider's own public status feed and writes app/data/feeds.json with the ones that answer with
// JSON we can parse. A feed that does not answer, answers with a page that is not JSON, or blocks us is
// recorded in `dropped` with the reason and is never worked around.
// Usage: node scripts/build-feeds.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFeed } from '../lib/incidents.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sp = (host) => `https://${host}/api/v2/incidents.json`;
const candidates = [
  { provider: 'cloudflare', name: 'Cloudflare', kind: 'statuspage', url: sp('www.cloudflarestatus.com') },
  { provider: 'akamai', name: 'Akamai', kind: 'statuspage', url: sp('www.akamaistatus.com') },
  { provider: 'vercel', name: 'Vercel', kind: 'statuspage', url: sp('www.vercel-status.com') },
  { provider: 'netlify', name: 'Netlify', kind: 'statuspage', url: sp('www.netlifystatus.com') },
  { provider: 'imperva', name: 'Imperva', kind: 'statuspage', url: sp('status.imperva.com') },
  { provider: 'godaddy', name: 'GoDaddy', kind: 'statuspage', url: sp('status.godaddy.com') },
  { provider: 'wpengine', name: 'WP Engine', kind: 'statuspage', url: sp('wpenginestatus.com') },
  { provider: 'webflow', name: 'Webflow', kind: 'statuspage', url: sp('status.webflow.com') },
  { provider: 'hubspot', name: 'HubSpot', kind: 'statuspage', url: sp('status.hubspot.com') },
  { provider: 'shopify', name: 'Shopify', kind: 'statuspage', url: sp('www.shopifystatus.com') },
  { provider: 'proofpoint', name: 'Proofpoint', kind: 'statuspage', url: sp('status.proofpoint.com') },
  { provider: 'mimecast', name: 'Mimecast', kind: 'statuspage', url: sp('status.mimecast.com') },
  { provider: 'ns1', name: 'NS1', kind: 'statuspage', url: sp('status.ns1.com') },
  { provider: 'dnsmadeeasy', name: 'DNS Made Easy', kind: 'statuspage', url: sp('status.dnsmadeeasy.com') },
  { provider: 'ultradns', name: 'UltraDNS', kind: 'statuspage', url: sp('status.ultradns.com') },
  { provider: 'fastly', name: 'Fastly', kind: 'statuspage', url: sp('www.fastlystatus.com') },
  { provider: 'sophos', name: 'Sophos', kind: 'statuspage', url: sp('status.sophos.com') },
  { provider: 'cisco', name: 'Cisco', kind: 'statuspage', url: sp('ciscosecurity.statuspage.io') },
  { provider: 'googleworkspace', name: 'Google Workspace', kind: 'google', url: 'https://www.google.com/appsstatus/dashboard/incidents.json' },
  { provider: 'aws', name: 'Amazon Web Services', kind: 'aws', url: 'https://health.aws.amazon.com/public/currentevents' },
  { provider: 'microsoft365', name: 'Microsoft 365', kind: 'statuspage', url: 'https://status.office365.com/api/feed/mac' },
  { provider: 'azure', name: 'Microsoft Azure', kind: 'statuspage', url: 'https://azure.status.microsoft/en-us/status/feed/' },
  { provider: null, name: 'Atlassian', kind: 'statuspage', url: sp('status.atlassian.com') },
];
const feeds = [], dropped = [];
await Promise.all(candidates.map(async (c) => {
  const r = await readFeed(c, { probe: true });
  if (r.ok) feeds.push({ provider: c.provider, name: c.name, kind: c.kind, url: c.url, incidents_seen: r.count });
  else dropped.push({ provider: c.provider, name: c.name, url: c.url, reason: r.reason });
}));
const noProvider = feeds.filter((f) => f.provider === null);
for (const f of noProvider) { dropped.push({ provider: null, name: f.name, url: f.url, reason: 'it answers, but ' + f.name + ' is not a provider in the dataset' }); feeds.splice(feeds.indexOf(f), 1); }
const order = candidates.map((c) => c.url);
feeds.sort((a, b) => order.indexOf(a.url) - order.indexOf(b.url));
dropped.sort((a, b) => order.indexOf(a.url) - order.indexOf(b.url));
fs.writeFileSync(path.join(root, 'data', 'feeds.json'), JSON.stringify({ probed_at: new Date().toISOString(), feeds, dropped }, null, 1));
console.log('feeds that answer:', feeds.map((f) => f.name).join(', '));
console.log('dropped:'); for (const d of dropped) console.log(' ', d.name, '|', d.reason);
