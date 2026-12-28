// Detonate: what if one provider failed now. The chain, and the calls Backcast WOULD write. A simulation: nothing is
// stored and nothing is scored. The records under it are real and each link says how fresh it is.
import { asx, ROLES } from '../lib/asx.mjs';
import { getIncidents } from '../lib/incidents.mjs';
import { buildChain } from '../lib/cascade/chain.mjs';
import { makeCalls } from '../lib/cascade/calls.mjs';
import { ok, fail } from '../lib/http.mjs';

const IMPACTS = ['minor', 'major', 'critical'];

export default async function handler(req, res) {
  const q = req.query || {};
  const id = String(q.provider || '').trim().toLowerCase();
  if (!id) return fail(res, 400, 'Tell us which provider to detonate, for example cloudflare.');
  const p = asx().byProvider.get(id);
  if (!p) return fail(res, 404, 'We have no record of that provider.');
  const plays = ROLES.filter((r) => asx().companies.some((c) => c.on[r].includes(id)));
  let roles = plays;
  if (q.roles) {
    roles = String(q.roles).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!roles.length || roles.some((r) => !ROLES.includes(r))) return fail(res, 400, 'The roles must be front, dns or mail, separated by commas.');
    roles = roles.filter((r) => plays.includes(r));
    if (!roles.length) return fail(res, 400, `No listed company uses ${p.name} in that role, so there is nothing to detonate.`);
  }
  const impact = String(q.impact || 'major').toLowerCase();
  if (!IMPACTS.includes(impact)) return fail(res, 400, 'The impact must be minor, major or critical.');
  const region = q.region ? String(q.region).trim().slice(0, 40) : null;
  const now = new Date().toISOString();
  const [chain, g] = await Promise.all([buildChain({ provider: id, region, roles }, { recheck: 6, money: 6, now, budgetMs: 4000 }), getIncidents()]);
  const incident = { id: 'simulation:' + id, title: `Simulated ${impact} outage of ${p.name} (${roles.join(', ')})`, started_at: now, impact, touches: roles, touches_australia: region ? true : null, url: null };
  const { calls } = makeCalls({ incident, chain, history: g.all, asxData: asx(), now, kind: 'simulation' });
  ok(res, {
    label: 'simulation',
    words: 'This is a simulation, so nothing here happened and these calls are never stored or scored.',
    scenario: { provider: { id, name: p.name }, roles, region, impact, at: now },
    chain,
    would_call: calls.map((c) => ({ ...c, label: 'simulation' })),
    history: { feeds_read: g.feeds_read, incidents: g.all.length },
  }, 'public, s-maxage=600');
}
