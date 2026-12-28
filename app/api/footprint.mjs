import { cleanDomain } from '../lib/domain.mjs';
import { footprint } from '../lib/footprint.mjs';
import { incidentsFor } from '../lib/incidents.mjs';
import { ok, fail } from '../lib/http.mjs';

export default async function handler(req, res) {
  const c = cleanDomain(req.query && req.query.domain);
  if (c.error) return fail(res, 400, c.error);
  const domain = c.domain;
  const f = await footprint(domain);
  if (f.asks.answered === 0) return fail(res, 503, 'Our live sources did not answer in time, so please try again in a moment.');
  if (!f.stands_on.length) return fail(res, 404, 'We found no public records for that name, so check the spelling or try another address.');
  // Past incidents of the providers this domain stands on. Never allowed to hold the answer up.
  const pairs = f.stands_on.filter((l) => l.provider && ['front', 'dns', 'mail'].includes(l.role)).map((l) => ({ id: l.provider.id, role: l.role }));
  const replays = await Promise.race([incidentsFor(pairs, 5).catch(() => []), new Promise((r) => setTimeout(() => r([]), 1500))]);
  ok(res, { domain, read_at: new Date().toISOString(), company: f.company, stands_on: f.stands_on, asks: f.asks, replays }, 'public, s-maxage=1800');
}
