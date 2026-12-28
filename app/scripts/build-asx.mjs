// Builds app/data/asx.json: who the largest ASX listed companies stand on, read from public DNS records,
// plus each company's head office. Default input is the seed file from the first real run.
// With --fresh it re-reads the exchange list live and every DNS record through the Backcast miners (4 companies at a
// time, short pauses), then rebuilds.
// Usage: node scripts/build-asx.mjs [--fresh] [--telegraph] [--out path] [--limit N] [--no-save-seed]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, classifyFront, provider, PROVIDERS } from '../lib/classify.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const seedFile = path.join(root, 'data', 'seed', 'asx-footprint.json');
const aboutCache = path.join(root, 'data', 'seed', 'asx-about.json');
const awsFile = path.join(root, 'data', 'aws-ranges.json');
const args = process.argv.slice(2);
const FRESH = args.includes('--fresh');
const outFile = args.includes('--out') ? args[args.indexOf('--out') + 1] : path.join(root, 'data', 'asx.json');
const UA = 'backcast/0.1 (public data client)';
const N = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, headers = {}) {
  for (let t = 0; t < 3; t++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, ...headers }, signal: AbortSignal.timeout(15000) });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
      if (r.status === 401 || r.status === 403) return null; // a block is recorded and dropped, never worked around
    } catch (e) { /* retry */ }
    await sleep(800 * (t + 1));
  }
  return null;
}

// ---- 1. AWS ranges, stored compact for the classifier
async function buildAws() {
  const j = await getJson('https://ip-ranges.amazonaws.com/ip-ranges.json');
  if (!j || !j.prefixes) { console.log('AWS ranges: could not be read', fs.existsSync(awsFile) ? '(keeping the stored file)' : '(none stored; AWS address lookups will not run)'); return; }
  const regions = [], ri = new Map(), cloudfront = new Set(), aws = new Map();
  const idx = (r) => { if (!ri.has(r)) { ri.set(r, regions.length); regions.push(r); } return ri.get(r); };
  for (const p of j.prefixes) {
    if (p.service === 'CLOUDFRONT') cloudfront.add(p.ip_prefix);
  }
  // Same rule as the first run: a range of a named service beats the generic AMAZON range.
  for (const p of j.prefixes) {
    if (p.service === 'CLOUDFRONT') continue;
    const cur = aws.get(p.ip_prefix);
    if (!cur || (cur.service === 'AMAZON' && p.service !== 'AMAZON')) aws.set(p.ip_prefix, { service: p.service, region: p.region });
  }
  const out = { source: 'https://ip-ranges.amazonaws.com/ip-ranges.json', sync_token: j.syncToken, created: j.createDate, regions, cloudfront: [...cloudfront], aws: [...aws.entries()].map(([c, v]) => [c, idx(v.region)]) };
  fs.writeFileSync(awsFile, JSON.stringify(out));
  console.log('AWS ranges stored:', out.cloudfront.length, 'CloudFront,', out.aws.length, 'other AWS, file', fs.statSync(awsFile).size, 'bytes');
}

// ---- 2. the companies and their DNS records
async function readFresh() {
  let items = [];
  for (let page = 0; items.length < N + 80 && page < 8; page++) {
    const j = await getJson(`https://asx.api.markitdigital.com/asx-research/1.0/companies/directory?page=${page}&itemsPerPage=100&order=descending&orderBy=marketCap&includeFilterOptions=false&recentListingsOnly=false`);
    const got = (j && j.data && j.data.items) || [];
    if (!got.length) break;
    items.push(...got);
    await sleep(300);
  }
  items = items.filter((x) => x.industry && x.industry !== 'Not Applic' && x.marketCap > 0).sort((a, b) => b.marketCap - a.marketCap).slice(0, N);
  const dom = (u) => { try { return new URL(/^https?:/.test(u) ? u : 'http://' + u).hostname.toLowerCase().replace(/^www\d?\./, ''); } catch (e) { return null; } };
  for (const c of items) {
    const j = await getJson(`https://asx.api.markitdigital.com/asx-research/1.0/companies/${c.symbol}/about`);
    c.site = (j && j.data && j.data.websiteUrl) || '';
    c.domain = c.site ? dom(c.site) : null;
    await sleep(150);
  }
  // DNS records are read through the Backcast miners (DNS Records and Mail Records), not from a resolver directly.
  // Through Telegraph each ask costs money, so they go to the miner service direct unless --telegraph is given.
  if (!args.includes('--telegraph')) delete process.env.TELEGRAPH_API_KEY;
  const { askMiner } = await import('../lib/ask.mjs');
  const recs = (r) => (r && r.ok && r.body && Array.isArray(r.body.records) ? r.body.records : []);
  const low = (x) => String(x).replace(/\.$/, '').toLowerCase();
  const dnsAsk = (name, record_type) => askMiner('backcast-dns', { name, record_type }, { timeoutMs: 15000 });
  async function one(c) {
    const d = c.domain;
    const [mx, txt, ns, wa, wc] = await Promise.all([askMiner('backcast-mail', { domain: d, record_type: 'MX' }, { timeoutMs: 15000 }), dnsAsk(d, 'TXT'), dnsAsk(d, 'NS'), dnsAsk('www.' + d, 'A'), dnsAsk('www.' + d, 'CNAME')]);
    c.mx = recs(mx).map((r) => r.host).filter(Boolean).map(low);
    c.txt = recs(txt).map((r) => r.text).filter((x) => typeof x === 'string');
    c.ns = recs(ns).map((r) => r.host).filter(Boolean).map(low);
    c.cname = [...new Set([...recs(wc).map((r) => r.host).filter(Boolean), wa.ok && wa.body && wa.body.alias_of].filter(Boolean).map(low))];
    c.a = recs(wa).map((r) => r.address).filter(Boolean);
    c.read_via = [mx, txt, ns, wa, wc].map((r) => r.via);
  }
  const todo = items.filter((c) => c.domain);
  for (let i = 0; i < todo.length; i += 4) { await Promise.all(todo.slice(i, i + 4).map(one)); await sleep(250); }
  return { read_at: new Date().toISOString(), companies: items };
}

// ---- 3. head office
const STATES = { 'new south wales': 'NSW', victoria: 'VIC', queensland: 'QLD', 'western australia': 'WA', 'south australia': 'SA', tasmania: 'TAS', 'australian capital territory': 'ACT', 'northern territory': 'NT' };
const STATE_FULL = Object.fromEntries(Object.entries(STATES).map(([k, v]) => [v, k]));
const ACRONYMS = new Set(['ALS', 'AUB', 'NIB', 'NRW', 'IGO', 'TPG', 'AMP', 'AGL', 'ARB', 'EVT', 'PLS', 'BSP', 'GR', 'EQ', 'PDI', 'SGH', 'REA', 'REIT', 'NL', 'APA', 'ASX', 'DPM', 'NEXTDC', 'JB', 'NZ', 'AGL', 'ANZ', 'CSL', 'QBE', 'BHP', 'TNE', 'TWE', 'MP1', 'L1']);
const SMALL = new Set(['of', 'and', 'the', 'for', 'in', 'y']);
function nameCase(raw, symbol) {
  const words = raw.trim().replace(/[.\s]+$/, '').toLowerCase().split(/(\s+)/);
  return words.map((w, i) => {
    if (!w.trim()) return w;
    const bare = w.replace(/[^a-z0-9]/g, '');
    if (bare === 'ltd' || bare === 'tbk') return bare[0].toUpperCase() + bare.slice(1);
    if (bare === symbol.toLowerCase() || ACRONYMS.has(bare.toUpperCase()) || (bare.length >= 2 && bare.length <= 4 && !/[aeiouy0-9]/.test(bare))) return w.toUpperCase();
    if (i > 0 && SMALL.has(w)) return w;
    return w.replace(/(^|[\s\-(&#])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/'S\b/, "'s");
  }).join('');
}
const title = (s) => s.toLowerCase().replace(/(^|[\s\-'(])([a-z])/g, (m, a, b) => a + b.toUpperCase());

// "Level 18, 171 Collins Street, MELBOURNE, VIC, AUSTRALIA, 3000" -> { city, state, country }
// Read from the end: postal code (has a digit), country, then the state for an Australian address, or the city abroad.
const PROVINCES = /^(bc|ab|sk|mb|on|qc|nb|ns|pe|nl|yt|nt|nu|british columbia|alberta|ontario|quebec|nz|akl|ncd|[a-z]{2})$/i;
export function parseAddress(addr) {
  if (!addr) return null;
  const parts = String(addr).split(',').map((s) => s.trim()).filter((s) => s && s !== '.');
  let i = parts.length - 1;
  while (i > 0 && /\d/.test(parts[i])) i--; // postal code
  if (i < 1) return null;
  const country = parts[i];
  if (!country || /\d/.test(country)) return null;
  if (country.toLowerCase() === 'australia') {
    if (i < 2) return null;
    return { city: title(parts[i - 2]), state: parts[i - 1].toUpperCase(), country: 'Australia' };
  }
  let j = i - 1;
  const usa = /united states/i.test(country);
  if (usa && !/^[A-Za-z]{2}$/.test(parts[j] || '')) return { city: null, state: null, country: 'United States' }; // no state code: the city is not clear
  while (j > 0 && PROVINCES.test(parts[j])) j--;
  if (j < 0) return null;
  return { city: title(parts[j]), state: null, country: title(country).replace(/ Of /, ' of ').replace('United States of America', 'United States') };
}

async function geocode(city, state, cache) {
  const key = city + '|' + state;
  if (key in cache) return cache[key];
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=100&language=en&format=json`);
  await sleep(200);
  const au = ((j && j.results) || []).filter((r) => r.country_code === 'AU');
  const want = STATE_FULL[state];
  const hit = au.find((r) => String(r.admin1 || '').toLowerCase() === want);
  const res = hit ? { lat: +hit.latitude.toFixed(4), lon: +hit.longitude.toFixed(4) } : null;
  cache[key] = res;
  return res;
}

async function readAbout(symbols, fresh) {
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(aboutCache, 'utf8')); } catch (e) { /* none yet */ }
  cache.addresses = cache.addresses || {};
  cache.geo = cache.geo || {};
  for (const s of symbols) {
    if (!fresh && s in cache.addresses) continue;
    const j = await getJson(`https://asx.api.markitdigital.com/asx-research/1.0/companies/${s}/about`);
    cache.addresses[s] = (j && j.data && j.data.addressContact && j.data.addressContact.address) || null;
    await sleep(150);
  }
  cache.read_at = new Date().toISOString();
  return cache;
}

async function headOffice(symbols, fresh) {
  const cache = await readAbout(symbols, fresh);
  const hq = {};
  for (const s of symbols) {
    const p = parseAddress(cache.addresses[s]);
    if (!p) { hq[s] = null; continue; }
    if (p.country === 'Australia' && STATE_FULL[p.state]) {
      const g = await geocode(p.city, p.state, cache.geo);
      hq[s] = { city: p.city, state: p.state, lat: g ? g.lat : null, lon: g ? g.lon : null };
    } else if (p.country === 'Australia') {
      hq[s] = null; // a state we do not recognise: no guess
    } else {
      hq[s] = { city: p.city, state: p.country, lat: null, lon: null };
    }
  }
  fs.writeFileSync(aboutCache, JSON.stringify(cache));
  return hq;
}

// ---- 4. build
if (!args.includes('--no-aws')) await buildAws();
const src = FRESH ? await readFresh() : JSON.parse(fs.readFileSync(seedFile, 'utf8'));
if (FRESH && !args.includes('--no-save-seed') && src.companies.length >= 150) fs.writeFileSync(seedFile, JSON.stringify(src));
console.log(FRESH ? 'read live' : 'read seed', src.read_at, '|', src.companies.length, 'companies');

const hq = await headOffice(src.companies.map((c) => c.symbol), FRESH);

const companies = [];
for (const c of src.companies) {
  const d = c.domain;
  const mx = (c.mx || []).map((v) => ({ record: 'MX', name: d, value: v }));
  const ns = (c.ns || []).map((v) => ({ record: 'NS', name: d, value: v }));
  const cn = (c.cname || []).map((v) => ({ record: 'CNAME', name: 'www.' + d, value: v }));
  const aa = (c.a || []).map((v) => ({ record: 'A', name: 'www.' + d, value: v }));
  const roles = { front: d ? classifyFront(cn, aa) : [], dns: d ? classify('dns', ns) : [], mail: d ? classify('mail', mx) : [] };
  const on = {}, proof = {};
  for (const r of Object.keys(roles)) {
    on[r] = roles[r].map((h) => h.provider.id);
    proof[r] = Object.fromEntries(roles[r].map((h) => [h.provider.id, h.proof]));
  }
  companies.push({ symbol: c.symbol, name: nameCase(c.displayName, c.symbol), industry: c.industry, market_cap_aud: c.marketCap, domain: d || null, on, proof, hq: hq[c.symbol] });
}
companies.sort((a, b) => b.market_cap_aud - a.market_cap_aud);

const used = new Set(companies.flatMap((c) => [...c.on.front, ...c.on.dns, ...c.on.mail]));
const providers = [...used].map((id) => provider(id)).sort((a, b) => a.name.localeCompare(b.name));
const withRecords = src.companies.filter((c) => c.domain && ((c.mx || []).length || (c.ns || []).length)).length;
const out = {
  read_at: src.read_at,
  built_at: new Date().toISOString(),
  method: (FRESH ? 'Read through the Backcast DNS Records and Mail Records miners. ' : '') + 'Public DNS records of each company website: name servers (DNS), MX records (mail), www CNAME or address (front door of the website). Head office from the exchange company record.',
  totals: { companies: companies.length, companies_with_records: withRecords, market_cap_aud: companies.reduce((a, c) => a + c.market_cap_aud, 0), head_offices_found: companies.filter((c) => c.hq).length },
  providers,
  companies,
};
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(out));
const withHq = companies.filter((c) => c.hq).length, withLatLon = companies.filter((c) => c.hq && c.hq.lat !== null).length;
console.log('written', outFile);
console.log('companies', companies.length, '| with records', withRecords, '| providers found', providers.length);
console.log('head office found for', withHq, 'of', companies.length, '| with map position', withLatLon, '| abroad', companies.filter((c) => c.hq && c.hq.lat === null && !STATE_FULL[c.hq.state]).length);
const noPos = companies.filter((c) => c.hq && c.hq.lat === null && STATE_FULL[c.hq.state]).map((c) => c.symbol + ' ' + c.hq.city + ' ' + c.hq.state);
if (noPos.length) console.log('Australian head office but suburb not found by the geocoder:', noPos.join('; '));
console.log('no address read:', companies.filter((c) => !c.hq).map((c) => c.symbol).join(' ') || 'none');
