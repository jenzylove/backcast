import { asx, ROLES, onProvider } from '../lib/asx.mjs';
import { ok, fail } from '../lib/http.mjs';

export default async function handler(req, res) {
  const d = asx();
  const id = String((req.query && req.query.id) || '').toLowerCase();
  const role = String((req.query && req.query.role) || 'any').toLowerCase();
  if (!id) return fail(res, 400, 'Tell us which provider to look up.');
  const p = d.byProvider.get(id);
  if (!p) return fail(res, 404, 'We have no record of that provider.');
  if (role !== 'any' && !ROLES.includes(role)) return fail(res, 400, 'The role must be front, dns, mail or any.');
  const cs = d.companies.filter((c) => onProvider(c, id, role));
  const total = d.companies.reduce((a, c) => a + c.market_cap_aud, 0);
  const cap = cs.reduce((a, c) => a + c.market_cap_aud, 0);
  const states = new Map();
  for (const c of cs) {
    if (!c.hq) continue;
    const s = states.get(c.hq.state) || { state: c.hq.state, companies: 0, market_cap_aud: 0 };
    s.companies++; s.market_cap_aud += c.market_cap_aud; states.set(c.hq.state, s);
  }
  const companies = cs.map((c) => {
    const roles = ROLES.filter((r) => c.on[r].includes(id));
    const shown = role === 'any' ? roles[0] : role;
    return { symbol: c.symbol, name: c.name, industry: c.industry, market_cap_aud: c.market_cap_aud, domain: c.domain, roles, proof: c.proof[shown][id], hq: c.hq };
  });
  ok(res, {
    provider: { id: p.id, name: p.name }, role, read_at: d.read_at,
    totals: { companies: cs.length, market_cap_aud: cap, share_of_market: total ? cap / total : 0 },
    by_state: [...states.values()].sort((a, b) => b.market_cap_aud - a.market_cap_aud),
    companies,
  }, 'public, s-maxage=3600, stale-while-revalidate=86400');
}
