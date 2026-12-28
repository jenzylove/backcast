import { asx, ROLES } from '../lib/asx.mjs';
import { askMiner, answeredBy } from '../lib/ask.mjs';
import { ROLE_LABELS, alsoOn } from '../lib/footprint.mjs';
import { ok, fail } from '../lib/http.mjs';

const ZONES = { NSW: 'NSW1', VIC: 'VIC1', QLD: 'QLD1', SA: 'SA1', TAS: 'TAS1' };
const STATE_NAMES = { NSW: 'New South Wales', VIC: 'Victoria', QLD: 'Queensland', WA: 'Western Australia', SA: 'South Australia', TAS: 'Tasmania', ACT: 'Australian Capital Territory', NT: 'Northern Territory' };
const by = answeredBy;
const DETAIL = { front: (n) => `Its website is served through ${n}.`, dns: (n) => `Its name is looked up through ${n}.`, mail: (n) => `Its email is received by ${n}.` };

export default async function handler(req, res) {
  const symbol = String((req.query && req.query.symbol) || '').trim().toUpperCase();
  if (!symbol) return fail(res, 400, 'Tell us which company, for example BHP.');
  const c = asx().bySymbol.get(symbol);
  if (!c) return fail(res, 404, 'That company is not in our list of the largest listed companies.');
  const hq = c.hq;
  const inAu = !!(hq && STATE_NAMES[hq.state]);
  const place = hq && hq.city ? (inAu ? `${hq.city}, ${STATE_NAMES[hq.state]}, Australia` : `${hq.city}, ${hq.state}`) : null;
  const zone = inAu ? ZONES[hq.state] || null : null;
  const [p, v, s, g] = await Promise.all([
    askMiner('backcast-asx', { ticker: symbol }),
    askMiner('backcast-cap', { asset: `${c.name} on the ASX` }),
    place ? askMiner('backcast-storm', { location: place, window_hours: 24 }) : null,
    zone ? askMiner('backcast-grid', { node_or_zone: zone }) : null,
  ]);
  const price = p.ok && typeof p.body.price_aud === 'number' ? { aud: p.body.price_aud, as_of: p.body.as_of, answered_by: by('backcast-asx', p) } : null;
  let market_value = null;
  if (v.ok && typeof v.body.market_cap_usd === 'number') {
    // The miner states the exchange's Australian dollar figure in its own metrics line; read it from there or leave it null.
    const m = String(v.body.metrics || '').match(/Market capitalisation ([\d,]+) Australian dollars/);
    market_value = { usd: v.body.market_cap_usd, aud: m ? Number(m[1].replace(/,/g, '')) : null, as_of: v.body.as_of, answered_by: by('backcast-cap', v) };
  }
  const storm = s && s.ok && typeof s.body.risk_score === 'number' ? { risk_score: s.body.risk_score, risk_level: s.body.risk_level, window_hours: s.body.window_hours, answered_by: by('backcast-storm', s) } : null;
  const power = g && g.ok && typeof g.body.lmp_usd_per_mwh === 'number' ? { zone, usd_per_mwh: g.body.lmp_usd_per_mwh, aud_per_mwh: g.body.native_currency === 'AUD' && typeof g.body.native_price === 'number' ? g.body.native_price : null, interval_start: g.body.interval_start, answered_by: by('backcast-grid', g) } : null;
  const stands_on = [];
  for (const role of ROLES) for (const id of c.on[role]) {
    const prov = asx().byProvider.get(id);
    stands_on.push({ role, role_label: ROLE_LABELS[role], provider: { id: prov.id, name: prov.name }, detail: DETAIL[role](prov.name), proof: c.proof[role][id], answered_by: null, also_on: alsoOn(id, role, c.symbol) });
  }
  ok(res, { symbol: c.symbol, name: c.name, industry: c.industry, domain: c.domain, hq, price, market_value, storm, power, stands_on }, 'public, s-maxage=300');
}
