// The chain: who is hit when one provider fails in one role, level by level, every link backed by a record.
// Level 1 is everything that stands on the provider itself: listed companies (from app/data/asx.json) and vendors (from
// app/data/vendors.json). Level 2 is what stands on a level 1 vendor, and so on, while records show a further link.
// Records in the stored datasets were read through the miners at the dataset's read time; the builder reads the most
// valuable links again now (recheck) so those carry the label confirmed. Market value comes from the market value miner
// for the largest companies; the rest show the exchange list value, labelled estimate. Market value is the value of the
// companies in the chain, never a loss.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { asx, ROLES } from '../asx.mjs';
import { classify, classifyFront, awsLookup, provider as providerName } from '../classify.mjs';
import { VENDORS, USE_WORDS, baseDomain } from './vendors.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let vendorsFile;
export function vendorsData() {
  if (vendorsFile === undefined) { try { vendorsFile = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'data', 'vendors.json'), 'utf8')); } catch (e) { vendorsFile = null; } }
  return vendorsFile;
}

export const LABELS = ['confirmed', 'estimate', 'projection', 'simulation', 'unknown'];
const MAX_LEVEL = 8;
const key = (n) => n.kind + ':' + (n.kind === 'company' ? n.symbol : n.id);
const ROLE_WORDS = { front: 'website front door', dns: 'name lookups (DNS)', mail: 'email' };
const fmtDay = (iso) => (iso ? String(iso).slice(0, 10) : 'an earlier date');

// hit: { provider: 'cloudflare', region: 'ap-southeast-2' | null, roles: ['front'] | null }
// opts: { data: { asx, vendors }, ask: askMiner, recheck: N links read again now, money: N companies asked for market value, now }
export async function buildChain(hit, opts = {}) {
  const d = (opts.data && opts.data.asx) || asx();
  const v = opts.data && 'vendors' in opts.data ? opts.data.vendors : vendorsData();
  const now = opts.now || new Date().toISOString();
  const P = String(hit.provider || '').toLowerCase();
  const prov = d.providers.find((p) => p.id === P) || (VENDORS[P] ? null : providerName(P));
  const plays = ROLES.filter((r) => d.companies.some((c) => c.on[r].includes(P)));
  const roles = (hit.roles && hit.roles.length ? hit.roles.filter((r) => ROLES.includes(r)) : plays);
  const region = hit.region ? String(hit.region).toLowerCase() : null;
  const regionFilters = region && P === 'aws';
  const bySym = new Map(d.companies.map((c) => [c.symbol, c]));

  const nodes = new Map(); // key -> node with level
  const links = [];
  const put = (n, level) => { const k = key(n); const cur = nodes.get(k); if (!cur || cur.level > level) nodes.set(k, { ...(cur || {}), ...n, level }); return k; };
  const root = put({ kind: 'provider', id: P, name: prov ? prov.name : P, region }, 0);
  const companyNode = (c) => ({ kind: 'company', symbol: c.symbol, name: c.name, domain: c.domain, industry: c.industry, hq: c.hq, market_cap_aud: c.market_cap_aud });
  const vendorNode = (id) => ({ kind: 'vendor', id, name: VENDORS[id] || id });
  const notes = [];

  // ---- level 1: listed companies on the provider itself, in each role hit
  for (const c of d.companies) for (const r of roles) {
    if (!c.on[r].includes(P)) continue;
    const proof = c.proof[r][P];
    let region_match = null, label = 'estimate';
    if (regionFilters) {
      const reg = proof && proof.record === 'A' ? (awsLookup(proof.value) || {}).region : null;
      if (reg && reg !== region) continue; // the record shows another region: not hit
      region_match = reg === region ? 'yes' : 'unknown';
      if (!reg) label = 'unknown';
    }
    const k = put(companyNode(c), 1);
    links.push({ from: k, to: root, level: 1, role: r, use: USE_WORDS[r], detail: `${c.name} uses ${nodes.get(root).name} for its ${ROLE_WORDS[r]}.`, record: proof, read_at: d.read_at, source: { method: 'dataset', dataset: 'asx.json', read_at: d.read_at }, label, region_match });
  }
  if (regionFilters) notes.push(`Only companies whose record does not show another region are kept. Where the record does not show a region at all, the link is labelled unknown.`);
  else if (region) notes.push(`The incident names ${hit.region}. The records do not show which place serves each company, so every company on ${nodes.get(root).name} is kept.`);

  // ---- vendors: subdomain chains that pass through the provider, and vendor name servers on it
  if (v) {
    const vDns = new Map(); // vendor domain -> { vendor, proof }
    for (const x of v.vendor_dns || []) if (x.on.includes(P)) vDns.set(x.domain, x);
    for (const vc of v.companies || []) {
      const c = bySym.get(vc.symbol);
      if (!c) continue;
      // subdomain paths: company -> hop nodes ... -> P. Only a front door outage travels down a CNAME chain.
      if (roles.includes('front')) for (const p of vc.paths || []) {
        const at = p.hops.findIndex((h) => h.node && h.node.kind === 'provider' && h.node.id === P);
        if (at < 0) continue;
        if (regionFilters) { const rg = p.hops[at].node.region; if (rg && rg !== region) continue; }
        // named hops before P, nearest first
        const before = p.hops.slice(0, at).map((h, i) => ({ h, i })).filter((x) => x.h.node && !(x.h.node.kind === 'provider' && x.h.node.id === P)).reverse();
        let prevKey = root, level = 1, prevHop = p.hops[at];
        for (const { h } of before) {
          const n = h.node.kind === 'vendor' ? vendorNode(h.node.id) : { kind: 'provider', id: h.node.id, name: h.node.name };
          // Two hops inside the same vendor (tenant name to the vendor's own pool) are one node, not a level.
          if (key(n) === prevKey) { prevHop = h; continue; }
          const k = put(n, level);
          links.push({ from: k, to: prevKey, level, role: 'front', use: 'serves pages for its customers', detail: `${n.name} hands ${p.name} on to ${nodes.get(prevKey).name}.`, record: { record: prevHop.record, name: prevHop.name, value: prevHop.value }, read_at: v.read_at, source: { method: 'dataset', dataset: 'vendors.json', read_at: v.read_at, ...(prevHop.answered_by || {}) }, label: 'estimate', for_host: p.name });
          prevKey = k; prevHop = h; level++;
        }
        const k = put(companyNode(c), level);
        const first = p.hops[0];
        links.push({ from: k, to: prevKey, level, role: 'front', use: USE_WORDS[p.use] || 'serves some of its pages', detail: `${p.name} ${USE_WORDS[p.use] || 'serves some of its pages'} through ${nodes.get(prevKey).name}.`, record: { record: first.record, name: first.name, value: first.value }, read_at: v.read_at, source: { method: 'dataset', dataset: 'vendors.json', read_at: v.read_at, ...(first.answered_by || {}) }, label: 'estimate', for_host: p.name });
      }
      // vendors whose own name servers are on P: everything a company reaches under that vendor domain depends on it
      if (roles.includes('dns') && vDns.size) {
        const uses = [];
        for (const s of vc.spf || []) { const dom = baseDomain(s.include); if (vDns.has(dom)) uses.push({ dom, use: 'spf', rec: s.record, by: s.answered_by }); }
        for (const p of vc.paths || []) for (const h of p.hops) if (h.record === 'CNAME') { const dom = baseDomain(h.value); if (vDns.has(dom)) { uses.push({ dom, use: p.use, rec: { record: 'CNAME', name: h.name, value: h.value }, by: h.answered_by }); break; } }
        for (const u of uses) {
          const x = vDns.get(u.dom);
          const vn = vendorNode(x.vendor);
          const vk = put(vn, 1);
          if (!links.some((l) => l.from === vk && l.to === root)) links.push({ from: vk, to: root, level: 1, role: 'dns', use: 'answers its name lookups', detail: `${vn.name} has the names under ${x.domain} looked up through ${nodes.get(root).name}.`, record: x.proof[P], read_at: v.read_at, source: { method: 'dataset', dataset: 'vendors.json', read_at: v.read_at, ...(x.answered_by || {}) }, label: 'estimate' });
          const ck = put(companyNode(c), 2);
          if (!links.some((l) => l.from === ck && l.to === vk)) links.push({ from: ck, to: vk, level: 2, role: u.use === 'spf' ? 'mail' : 'front', use: USE_WORDS[u.use] || 'relies on it', detail: u.use === 'spf' ? `${c.name} lets ${vn.name} send email for it, and that permission is looked up under ${u.dom}.` : `${u.rec.name} points at ${vn.name} under ${u.dom}.`, record: u.rec, read_at: v.read_at, source: { method: 'dataset', dataset: 'vendors.json', read_at: v.read_at, ...(u.by || {}) }, label: 'estimate' });
        }
      }
      // SPF includes that name the provider itself: the company sends email through it
      if (roles.includes('mail')) for (const s of vc.spf || []) {
        if (!(s.node && s.node.kind === 'provider' && s.node.id === P)) continue;
        const ck = put(companyNode(c), 1);
        if (!links.some((l) => l.from === ck && l.to === root && l.use === USE_WORDS.spf)) links.push({ from: ck, to: root, level: 1, role: 'mail', use: USE_WORDS.spf, detail: `${c.name} lets ${nodes.get(root).name} send email for it.`, record: s.record, read_at: v.read_at, source: { method: 'dataset', dataset: 'vendors.json', read_at: v.read_at, ...(s.answered_by || {}) }, label: 'estimate' });
      }
    }
  } else notes.push('The vendor records have not been built yet, so the chain stops at the companies that stand on the provider directly.');

  // A company reached more than one way keeps its nearest level; the other ways are listed as also via.
  for (const n of nodes.values()) n.also_via = [...new Set(links.filter((l) => l.from === key(n) && nodes.get(l.to) && nodes.get(l.to).level !== n.level - 1).map((l) => nodes.get(l.to).name))];

  // ---- read again now: the largest companies' level 1 links, through the miners
  const ask0 = opts.ask || (await import('../ask.mjs')).askMiner;
  // A time budget per ask: a record that does not come back in time keeps its stored value and says so.
  const ask = opts.budgetMs
    ? (slug, args) => Promise.race([ask0(slug, args), new Promise((r) => setTimeout(() => r(null), opts.budgetMs))]).catch(() => null)
    : ask0;
  const by = opts.answeredBy || (await import('../ask.mjs')).answeredBy;
  const recheck = Math.max(0, opts.recheck ?? 10);
  const l1 = links.filter((l) => l.level === 1 && nodes.get(l.from).kind === 'company' && l.source.dataset === 'asx.json').sort((a, b) => nodes.get(b.from).market_cap_aud - nodes.get(a.from).market_cap_aud).slice(0, recheck);
  const rechecking = Promise.all(l1.map(async (l) => {
    const r = await reread(l.record, l.role, P, ask);
    if (!r) return;
    l.source = { method: 'miner', ...by(r.slug, r.res), read_at: r.at };
    l.read_at = r.at;
    if (r.still) { l.label = l.label === 'unknown' ? 'unknown' : 'confirmed'; l.record = r.record; }
    else { l.label = 'unknown'; l.note = `The record read now no longer shows ${nodes.get(root).name}; it showed it on ${fmtDay(d.read_at)}.`; }
  }));
  // ---- market value, asked at the same time as the rechecks
  const companies = [...nodes.values()].filter((n) => n.kind === 'company').sort((a, b) => b.market_cap_aud - a.market_cap_aud);
  const moneyN = Math.max(0, opts.money ?? 8);
  const pricing = Promise.all(companies.map(async (n, i) => {
    n.market_value = { aud: n.market_cap_aud, label: 'estimate', as_of: d.read_at, source: 'The exchange company list, read ' + fmtDay(d.read_at) + '.' };
    if (i >= moneyN) return;
    const res = await ask('backcast-cap', { asset: `${n.name} on the ASX` });
    const m = res && res.ok && res.body ? String(res.body.metrics || '').match(/Market capitalisation ([\d,]+) Australian dollars/) : null;
    if (m) n.market_value = { aud: Number(m[1].replace(/,/g, '')), usd: res.body.market_cap_usd ?? null, label: 'confirmed', as_of: res.body.as_of || now, answered_by: by('backcast-cap', res) };
  }));
  await Promise.all([rechecking, pricing]);
  for (const l of links) if (l.label === 'estimate' && !l.note) l.note = `Record read on ${fmtDay(l.read_at)}, not read again now.`;

  for (const n of companies) delete n.market_cap_aud;

  // ---- levels
  const maxLevel = Math.min(MAX_LEVEL, Math.max(0, ...[...nodes.values()].map((n) => n.level)));
  const levels = [];
  for (let L = 0; L <= maxLevel; L++) {
    const ns = [...nodes.values()].filter((n) => n.level === L);
    const cs = ns.filter((n) => n.kind === 'company');
    levels.push({
      level: L,
      nodes: ns.sort((a, b) => (b.market_value ? b.market_value.aud : 0) - (a.market_value ? a.market_value.aud : 0)),
      links: links.filter((l) => l.level === L),
      companies: cs.length,
      vendors: ns.filter((n) => n.kind === 'vendor').length,
      market_value_aud: cs.reduce((a, n) => a + n.market_value.aud, 0),
    });
  }
  const total = companies.reduce((a, n) => a + n.market_value.aud, 0);
  const lastWithNodes = levels.length - 1;
  const stopped = lastWithNodes === 0
    ? `No record we hold shows any listed company or vendor standing on ${nodes.get(root).name} in the roles hit, so there is no chain.`
    : `No record we read shows anything standing on the nodes at level ${lastWithNodes}, so the chain stops there.`;
  return {
    hit: { provider: { id: P, name: nodes.get(root).name }, region, roles, provider_plays: plays },
    built_at: now,
    levels,
    totals: { companies: companies.length, vendors: [...nodes.values()].filter((n) => n.kind === 'vendor').length, links: links.length, confirmed_links: links.filter((l) => l.label === 'confirmed').length, market_value_aud: total, market_value_label: 'Market value of the companies in the chain. It is the value at stake, not a loss.' },
    stopped,
    notes: [...notes, 'Shared infrastructure is not causation: a company that stands on a provider is exposed when it fails, not proven to fail with it.', 'Records cover the 200 largest companies on the ASX and the vendors their own records name.'],
    sources: { asx: { read_at: d.read_at, method: d.method }, vendors: v ? { read_at: v.read_at, method: v.method } : null },
  };
}

// Reads one proof record again through the miners. Returns { still, record, res, slug, at } or null when no miner answered.
async function reread(proof, role, P, ask) {
  if (!proof) return null;
  const at = new Date().toISOString();
  const recs = (r) => (r && r.ok && r.body && Array.isArray(r.body.records) ? r.body.records : []);
  if (role === 'mail') {
    const res = await ask('backcast-mail', { domain: proof.name, record_type: 'MX' });
    if (!res || !res.ok) return null;
    const vals = recs(res).filter((r) => r.host).map((r) => ({ record: 'MX', name: proof.name, value: r.host }));
    const hit = classify('mail', vals).find((h) => h.provider.id === P);
    return { still: !!hit, record: hit ? hit.proof : proof, res, slug: 'backcast-mail', at };
  }
  if (role === 'dns') {
    const res = await ask('backcast-dns', { name: proof.name, record_type: 'NS' });
    if (!res || !res.ok) return null;
    const vals = recs(res).filter((r) => r.host).map((r) => ({ record: 'NS', name: proof.name, value: r.host }));
    const hit = classify('dns', vals).find((h) => h.provider.id === P);
    return { still: !!hit, record: hit ? hit.proof : proof, res, slug: 'backcast-dns', at };
  }
  const res = await ask('backcast-dns', { name: proof.name, record_type: 'A' });
  if (!res || !res.ok) return null;
  const ad = recs(res).filter((r) => r.address).map((r) => ({ record: 'A', name: proof.name, value: r.address }));
  // A CNAME proof is confirmed only by what the A lookup shows now: its alias target or its address.
  const now = classifyFront(res.body.alias_of ? [{ record: 'CNAME', name: proof.name, value: res.body.alias_of }] : [], ad);
  const hit = now.find((h) => h.provider.id === P);
  return { still: !!hit, record: hit ? hit.proof : proof, res, slug: 'backcast-dns', at };
}
