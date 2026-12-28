// Builds app/data/vendors.json: the vendors each listed company relies on and what those vendors stand on, read from
// public DNS records through the Backcast miners (askMiner), never from a resolver directly.
//   1. Mail miner: the company's SPF record. Every include: target is a service allowed to send its email. An include
//      under the company's own domain is read again (DNS miner, TXT) one level down.
//   2. DNS miner: the CNAME of each common subdomain (investors., careers., shop. and so on), then the CNAME of that
//      target, and so on, up to 5 hops, then the address at the end. A random name is read first: a domain that answers
//      every name (a wildcard) has that answer ignored.
//   3. DNS miner: the name servers of every vendor domain met, named with the shared provider rules.
// Through Telegraph each ask costs money, so the build asks the miner service direct unless --telegraph is given.
// Usage: node scripts/build-vendors.mjs [--limit N] [--at-once N] [--telegraph] [--out path]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { asx } from '../lib/asx.mjs';
import { classify, cloudflareHit, awsLookup, provider } from '../lib/classify.mjs';
import { SUBDOMAINS, nameHop, vendorOf, baseDomain } from '../lib/cascade/vendors.mjs';

const args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
if (!args.includes('--telegraph')) delete process.env.TELEGRAPH_API_KEY;
const { askMiner } = await import('../lib/ask.mjs');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outFile = arg('--out', path.join(root, 'data', 'vendors.json'));
const LIMIT = Number(arg('--limit', 1000));
const AT_ONCE = Number(arg('--at-once', 8));

const stats = { total: 0, answered: 0, telegraph: 0, direct: 0, receipts: 0 };
const by = (r) => ({ miner: r.slug, via: r.via, receipt: r.receipt || null });
async function ask(slug, params) {
  for (let t = 0; t < 2; t++) {
    const r = await askMiner(slug, params, { timeoutMs: 15000 });
    stats.total++;
    if (r.ok) { stats.answered++; stats[r.via]++; if (r.receipt) stats.receipts++; return { ...r, slug }; }
    if (r.status >= 400 && r.status < 500) return { ...r, slug };
    await new Promise((x) => setTimeout(x, 600));
  }
  return { ok: false, slug, via: 'direct' };
}
const recs = (r) => (r && r.ok && r.body && Array.isArray(r.body.records) ? r.body.records : []);
const cnameOf = async (name) => { const r = await ask('backcast-dns', { name, record_type: 'CNAME' }); const h = recs(r).map((x) => x.host).filter(Boolean)[0]; return { host: h ? h.toLowerCase().replace(/\.$/, '') : null, r }; };

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// Follows a CNAME chain from name. Returns hops [{ record, name, value, node, answered_by }] and the final address hop.
async function follow(name, first) {
  const hops = [];
  let cur = name, next = first;
  for (let k = 0; k < 6 && next.host; k++) {
    hops.push({ record: 'CNAME', name: cur, value: next.host, node: nameHop(next.host), answered_by: by(next.r) });
    cur = next.host;
    if (k === 5) break;
    next = await cnameOf(cur);
  }
  const a = await ask('backcast-dns', { name: cur, record_type: 'A' });
  const addr = recs(a).map((x) => x.address).filter(Boolean)[0];
  if (addr) {
    let node = null;
    if (cloudflareHit(addr)) node = { kind: 'provider', ...provider('cloudflare') };
    else { const h = awsLookup(addr); if (h) node = { kind: 'provider', ...provider(h.service), region: h.region }; }
    hops.push({ record: 'A', name: cur, value: addr, node, answered_by: by(a) });
  }
  return hops;
}

const spfIncludes = (txt) => (String(txt || '').match(/\binclude:([^\s]+)/gi) || []).map((x) => x.slice(8).toLowerCase().replace(/\.$/, ''));

async function company(c) {
  const d = c.domain;
  const out = { symbol: c.symbol, domain: d, spf: [], paths: [], wildcard: null };
  // 1. mail: SPF includes, one level into the company's own includes
  const m = await ask('backcast-mail', { domain: d, record_type: 'MX' });
  const spf = m.ok && m.body && m.body.spf ? m.body.spf : null;
  const incs = spf && Array.isArray(spf.includes) ? spf.includes : [];
  for (const inc of incs) {
    const host = String(inc).toLowerCase();
    // An include that names no known service (often the company's own, such as spf1.cba.com.au) is read one level down.
    if (!(vendorOf(host) || nameHop(host, 'mail'))) {
      const t = await ask('backcast-dns', { name: host, record_type: 'TXT' });
      const own = recs(t).map((x) => x.text || x.data || '').find((x) => /v=spf1/i.test(x));
      for (const inner of spfIncludes(own)) out.spf.push({ include: inner, via: host, node: vendorOf(inner) || nameHop(inner, 'mail'), record: { record: 'SPF', name: host, value: 'include:' + inner }, answered_by: by(t) });
    } else {
      out.spf.push({ include: host, via: d, node: vendorOf(host) || nameHop(host, 'mail'), record: { record: 'SPF', name: d, value: 'include:' + host }, answered_by: by(m) });
    }
  }
  // 2. subdomains, after a wildcard probe
  const probe = await cnameOf('zz-backcast-probe-' + Math.random().toString(36).slice(2, 8) + '.' + d);
  out.wildcard = probe.host;
  for (const s of SUBDOMAINS) {
    const name = s + '.' + d;
    const first = await cnameOf(name);
    if (!first.host || (probe.host && first.host === probe.host)) continue;
    const hops = await follow(name, first);
    if (hops.some((h) => h.node)) out.paths.push({ use: s, name, hops });
  }
  return out;
}

const t0 = Date.now();
const cs = asx().companies.filter((c) => c.domain).slice(0, LIMIT);
console.log('reading', cs.length, 'companies,', AT_ONCE, 'at once');
let done = 0;
const companies = await pool(cs, AT_ONCE, async (c) => { const r = await company(c); if (++done % 20 === 0) console.log(done, 'companies read,', stats.total, 'asks,', Math.round((Date.now() - t0) / 1000), 's'); return r; });

// 3. the vendors met, and the name servers of their domains
const vendorDomains = new Map(); // domain -> vendor id
for (const c of companies) {
  for (const s of c.spf) if (s.node && s.node.kind === 'vendor') vendorDomains.set(baseDomain(s.include), s.node.id);
  for (const p of c.paths) for (const h of p.hops) if (h.node && h.node.kind === 'vendor' && h.record === 'CNAME') vendorDomains.set(baseDomain(h.value), h.node.id);
}
const vendorDns = (await pool([...vendorDomains.entries()], AT_ONCE, async ([dom, id]) => {
  const r = await ask('backcast-dns', { name: dom, record_type: 'NS' });
  const ns = recs(r).map((x) => x.host).filter(Boolean).map((v) => ({ record: 'NS', name: dom, value: String(v).toLowerCase().replace(/\.$/, '') }));
  const hits = classify('dns', ns);
  return { vendor: id, domain: dom, ns: ns.map((x) => x.value), on: hits.map((h) => h.provider.id), proof: Object.fromEntries(hits.map((h) => [h.provider.id, h.proof])), answered_by: by(r) };
})).filter(Boolean);

const out = {
  read_at: new Date(t0).toISOString(),
  built_at: new Date().toISOString(),
  method: 'Public DNS records read through the Backcast miners: the SPF record of each company (mail miner) and its own SPF includes one level down, the CNAME chain of ' + SUBDOMAINS.length + ' common subdomains followed to the address at the end (DNS miner), and the name servers of every vendor domain met (DNS miner). A subdomain that matches a wildcard answer is left out.',
  subdomains: SUBDOMAINS,
  asks: stats,
  companies: companies.filter((c) => c.spf.length || c.paths.length),
  vendor_dns: vendorDns,
};
fs.writeFileSync(outFile, JSON.stringify(out));
const nv = new Set([...companies.flatMap((c) => c.spf.filter((s) => s.node && s.node.kind === 'vendor').map((s) => s.node.id)), ...companies.flatMap((c) => c.paths.flatMap((p) => p.hops.filter((h) => h.node && h.node.kind === 'vendor').map((h) => h.node.id)))]);
console.log('written', outFile, fs.statSync(outFile).size, 'bytes in', Math.round((Date.now() - t0) / 1000), 's');
console.log('asks', JSON.stringify(stats), '| companies with a vendor or subdomain link', out.companies.length, '| vendors', nv.size, '| vendor domains read', vendorDns.length);
