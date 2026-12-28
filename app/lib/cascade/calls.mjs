// The call maker. When a real incident starts, Backcast writes dated yes or no calls with a probability and a deadline.
// Every number comes from app/data/cascade-rules.json and the providers' own status feed history; see that file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let rulesFile = null;
export function rules() {
  if (!rulesFile) rulesFile = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'data', 'cascade-rules.json'), 'utf8'));
  return rulesFile;
}

// ---- hashing: canonical JSON (keys sorted at every depth), sha256 hex
export function canonical(x) {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (x && typeof x === 'object') return '{' + Object.keys(x).filter((k) => x[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}';
  return JSON.stringify(x === undefined ? null : x);
}
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export function hashCall(call) { const { hash, ...rest } = call; return sha256(canonical(rest)); }
export function sealCall(call) { return { ...call, hash: hashCall(call) }; }

const smooth = (k, n) => (k + 1) / (n + 2);
const MIN = 60000;
const round = (p) => Math.round(p * 1000) / 1000;
const hrs = (m) => (m % 60 === 0 ? `${m / 60} h` : `${m} min`);

// ---- restore base rate
// history: normalised incidents (lib/incidents.mjs) with provider, touches, impact, minutes (resolved ones only count).
// Returns { probability, tier, sample, hits } for: resolved within horizon minutes of now, given it has lasted age minutes.
export function restoreRate(history, { provider, role, impact, age, horizon }) {
  const R = rules().restore;
  const done = history.filter((i) => typeof i.minutes === 'number' && i.minutes >= 0 && i.minutes > age);
  const tiers = [
    ['same provider, role and impact', (i) => i.provider.id === provider && i.touches.includes(role) && impact && i.impact === impact],
    ['same provider and role', (i) => i.provider.id === provider && i.touches.includes(role)],
    ['same provider', (i) => i.provider.id === provider],
    ['every provider, same role', (i) => i.touches.includes(role)],
    ['every provider', () => true],
  ];
  let pick = null, best = null;
  for (const [tier, f] of tiers) {
    const s = done.filter(f);
    if (s.length >= R.min_sample) { pick = { tier, s }; break; }
    if (!best || s.length > best.s.length) best = { tier, s };
  }
  pick = pick || best;
  const hits = pick.s.filter((i) => i.minutes <= age + horizon).length;
  return { probability: round(smooth(hits, pick.s.length)), tier: pick.tier, sample: pick.s.length, hits };
}

// ---- dark probability from the rule table
export function darkProbability({ role, impact, secondProvider, touchesAustralia }) {
  const D = rules().dark;
  let p = (D.base[role] || D.base.front)[impact || 'unknown'] ?? D.base[role].unknown;
  const applied = [];
  const mod = (when) => { const m = D.modifiers.find((x) => x.when === when); p *= m.times; applied.push({ when, times: m.times, words: m.words }); };
  if (secondProvider) mod('second_provider');
  if (touchesAustralia === false) mod('elsewhere');
  else if (touchesAustralia === null || touchesAustralia === undefined) mod('no_place');
  p = Math.min(D.ceiling, Math.max(D.floor, p));
  return { probability: round(p), base: (D.base[role] || D.base.front)[impact || 'unknown'], applied };
}

// The companies a dark call is written for: the largest on the provider in each website role, from a built chain.
export function darkCandidates(chain, asxData) {
  const D = rules().dark;
  const out = [];
  const bySym = new Map(asxData.companies.map((c) => [c.symbol, c]));
  const l1 = (chain.levels[1] || { links: [] }).links;
  for (const role of chain.hit.roles.filter((r) => D.roles.includes(r))) {
    const seen = new Set(out.map((x) => x.symbol));
    // Only the company's own front door or name server record counts here, not a subdomain served by a vendor.
    const own = l1.filter((l) => l.role === role && l.from.startsWith('company:') && l.label !== 'unknown').map((l) => ({ l, c: bySym.get(l.from.slice(8)) }))
      .filter((x) => x.c && x.c.domain && !seen.has(x.c.symbol) && x.l.record && (x.l.record.name === x.c.domain || x.l.record.name === 'www.' + x.c.domain));
    const cs = [...new Map(own.map((x) => [x.c.symbol, x])).values()].sort((a, b) => b.c.market_cap_aud - a.c.market_cap_aud).slice(0, D.top_companies_per_role);
    for (const { l, c } of cs) out.push({ symbol: c.symbol, name: c.name, domain: c.domain, url: 'https://www.' + c.domain + '/', role, record: l.record, record_label: l.label, second_provider: c.on[role].length > 1 });
  }
  return out;
}

// Writes the call set for one incident. Pure: everything it needs is passed in, nothing is stored here.
// incident: normalised incident; chain: from buildChain; history: all feed incidents; baseline: { [symbol]: uptime answer }
// Returns { calls: [unsealed calls], skipped: [{ symbol, reason }] }.
export function makeCalls({ incident, chain, history, asxData, baseline = {}, now = new Date().toISOString(), kind = 'live', impact }) {
  const R = rules();
  const t = Date.parse(now);
  const age = Math.max(0, Math.round((t - Date.parse(incident.started_at)) / MIN));
  const imp = impact || incident.impact || null;
  const role = (incident.touches || [])[0] || chain.hit.roles[0];
  const pname = chain.hit.provider.name;
  const inc = { id: incident.id, provider: chain.hit.provider, title: incident.title, started_at: incident.started_at, url: incident.url || null, impact: imp, touches: incident.touches || chain.hit.roles, touches_australia: incident.touches_australia ?? null };
  const chainSummary = { built_at: chain.built_at, companies: chain.totals.companies, vendors: chain.totals.vendors, market_value_aud: chain.totals.market_value_aud, confirmed_links: chain.totals.confirmed_links };
  const calls = [], skipped = [];
  for (const h of R.restore.horizons_minutes) {
    const b = restoreRate(history.filter((i) => i.id !== incident.id), { provider: chain.hit.provider.id, role, impact: imp, age, horizon: h });
    calls.push({
      type: 'restore', kind, created_at: now, incident: inc,
      claim: `${pname} marks this incident resolved within ${hrs(h)} of this call.`,
      horizon_minutes: h, deadline: new Date(t + h * MIN).toISOString(), probability: b.probability,
      basis: { rule: 'restore', words: `${b.hits} of ${b.sample} past incidents (${b.tier}) that had lasted ${age} minutes were resolved within ${hrs(h)} more.`, tier: b.tier, sample: b.sample, hits: b.hits, age_minutes: age },
      evidence: { chain: chainSummary, feed: incident.url || null },
    });
  }
  const D = R.dark;
  for (const c of darkCandidates(chain, asxData)) {
    const base = baseline[c.symbol];
    if (kind === 'live') {
      if (!base) { skipped.push({ symbol: c.symbol, reason: 'The check before the call did not answer, so no call was written.' }); continue; }
      if (!base.up) { skipped.push({ symbol: c.symbol, reason: 'The site already failed the check before the call, so a call would prove nothing.' }); continue; }
    }
    const dp = darkProbability({ role: c.role, impact: imp, secondProvider: c.second_provider, touchesAustralia: inc.touches_australia });
    calls.push({
      type: 'dark', kind, created_at: now, incident: inc,
      company: { symbol: c.symbol, name: c.name, domain: c.domain }, url: c.url, role: c.role,
      claim: `The website of ${c.name} (${c.url.replace(/^https:\/\//, '').replace(/\/$/, '')}) fails two live checks in a row while this incident is open, within ${D.window_hours} h.`,
      window_hours: D.window_hours, deadline: new Date(t + D.window_hours * 3600000).toISOString(), probability: dp.probability,
      basis: { rule: 'dark', words: `Base ${dp.base} for an incident of ${imp || 'unknown'} impact on the ${c.role === 'front' ? 'front door' : 'name lookups'}${dp.applied.length ? ', times ' + dp.applied.map((a) => a.times).join(' and ') + ' (' + dp.applied.map((a) => a.words.replace(/\.$/, '').toLowerCase()).join('; ') + ')' : ''}.`, base: dp.base, modifiers: dp.applied },
      evidence: { record: c.record, record_label: c.record_label, check_before: base ? { up: base.up, status_code: base.status_code ?? null, checked_at: base.checked_at || null, answered_by: base.answered_by || null } : null, chain: chainSummary },
    });
  }
  return { calls, skipped };
}
