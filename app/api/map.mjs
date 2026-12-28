import { asx, ROLES, onProvider } from '../lib/asx.mjs';
import { ok } from '../lib/http.mjs';

export default async function handler(req, res) {
  const d = asx();
  const sum = (cs) => cs.reduce((a, c) => a + c.market_cap_aud, 0);
  const providers = d.providers.map((p) => {
    const roles = {};
    for (const r of ROLES) {
      const cs = d.companies.filter((c) => onProvider(c, p.id, r));
      roles[r] = cs.length ? { companies: cs.length, market_cap_aud: sum(cs) } : null;
    }
    const any = d.companies.filter((c) => onProvider(c, p.id));
    return { id: p.id, name: p.name, roles, companies: any.length, market_cap_aud: sum(any) };
  }).sort((a, b) => b.market_cap_aud - a.market_cap_aud);
  ok(res, {
    read_at: d.read_at,
    totals: { companies: d.companies.length, market_cap_aud: sum(d.companies) },
    companies: d.companies.map(({ symbol, name, industry, market_cap_aud, domain, hq, on }) => ({ symbol, name, industry, market_cap_aud, domain, hq, on })),
    providers,
  }, 'public, s-maxage=3600, stale-while-revalidate=86400');
}
