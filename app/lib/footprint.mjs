// Asks the live miners what a domain stands on, then names the providers with the shared rules.
import { askMiner, answeredBy } from './ask.mjs';
import { classify, classifyFront } from './classify.mjs';
import { asx, ROLES } from './asx.mjs';

export const ROLE_LABELS = {
  front: 'Front door of the website',
  dns: 'Where its name is looked up (DNS)',
  mail: 'Who receives its email',
  certificate: 'Who vouches for its website certificate',
  mail_rules: 'Rules that protect its email name',
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const niceDate = (iso) => { const d = new Date(iso); return isNaN(d) ? null : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

// How many companies in the dataset stand on this provider in this role, other than the one asked about.
export function alsoOn(providerId, role, exceptSymbol) {
  if (!providerId || !ROLES.includes(role)) return null;
  const cs = asx().companies.filter((c) => c.on[role].includes(providerId) && c.symbol !== exceptSymbol);
  return { companies: cs.length, market_cap_aud: cs.reduce((a, c) => a + c.market_cap_aud, 0) };
}

const by = answeredBy;
const recs = (r) => (r && r.ok && r.body && Array.isArray(r.body.records) ? r.body.records : []);

export async function footprint(domain, { timeoutMs = 18000 } = {}) {
  const t0 = Date.now();
  const www = 'www.' + domain;
  const opt = { timeoutMs };
  const calls = { ns: ['backcast-dns', { name: domain, record_type: 'NS' }], wa: ['backcast-dns', { name: www, record_type: 'A' }], wc: ['backcast-dns', { name: www, record_type: 'CNAME' }], mail: ['backcast-mail', { domain, record_type: 'MX' }], cert: ['backcast-cert', { host: domain }] };
  const keys = Object.keys(calls);
  const results = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await askMiner(calls[k][0], calls[k][1], opt)])));
  let total = keys.length;
  // Nothing at www: look at the bare domain as the front door instead.
  const wwwHas = recs(results.wa).length || recs(results.wc).length;
  let front = { name: www, a: results.wa, c: results.wc };
  if (!wwwHas && Date.now() - t0 < timeoutMs) {
    const [ba, bc] = await Promise.all([askMiner('backcast-dns', { name: domain, record_type: 'A' }, { timeoutMs: Math.max(1500, timeoutMs - (Date.now() - t0)) }), askMiner('backcast-dns', { name: domain, record_type: 'CNAME' }, { timeoutMs: Math.max(1500, timeoutMs - (Date.now() - t0)) })]);
    total += 2;
    if (recs(ba).length || recs(bc).length) front = { name: domain, a: ba, c: bc };
    results.ba = ba; results.bc = bc;
  }
  const answered = Object.values(results).filter((r) => r.ok).length;
  const lines = [];

  // front door
  {
    const cn = [];
    for (const r of recs(front.c)) if (r.host) cn.push({ record: 'CNAME', name: front.name, value: r.host });
    if (front.a.ok && front.a.body && front.a.body.alias_of) cn.push({ record: 'CNAME', name: front.name, value: front.a.body.alias_of });
    const ad = recs(front.a).filter((r) => r.address).map((r) => ({ record: 'A', name: front.name, value: r.address }));
    const hit = classifyFront(cn, ad)[0];
    const slug = 'backcast-dns';
    const src = (cn.length || !ad.length) ? (front.c.ok && recs(front.c).length ? front.c : front.a) : front.a;
    if (hit) lines.push({ role: 'front', provider: hit.provider, detail: `Its website is served through ${hit.provider.name}.`, proof: hit.proof, answered_by: by(slug, src) });
    else if (cn.length || ad.length) { const p = cn[0] || ad[0]; lines.push({ role: 'front', provider: null, detail: 'Its website address does not point at a provider we know.', proof: p, answered_by: by(slug, src) }); }
  }
  // DNS
  {
    const ns = recs(results.ns).filter((r) => r.host).map((r) => ({ record: 'NS', name: domain, value: r.host }));
    const hit = classify('dns', ns)[0];
    if (hit) lines.push({ role: 'dns', provider: hit.provider, detail: `Its name is looked up through ${hit.provider.name}.`, proof: hit.proof, answered_by: by('backcast-dns', results.ns) });
    else if (ns.length) lines.push({ role: 'dns', provider: null, detail: 'Its name servers do not belong to a provider we know.', proof: { ...ns[0], value: ns[0].value.toLowerCase() }, answered_by: by('backcast-dns', results.ns) });
  }
  // mail, and the rules that protect it
  const mb = results.mail.ok ? results.mail.body : null;
  if (mb) {
    const mx = recs(results.mail).filter((r) => r.host).map((r) => ({ record: 'MX', name: domain, value: r.host }));
    const hit = classify('mail', mx)[0];
    if (hit) lines.push({ role: 'mail', provider: hit.provider, detail: `Its email is received by ${hit.provider.name}.`, proof: hit.proof, answered_by: by('backcast-mail', results.mail) });
    else if (mx.length) lines.push({ role: 'mail', provider: null, detail: 'Its email goes to a mail server we do not know as a provider.', proof: { ...mx[0], value: mx[0].value.toLowerCase() }, answered_by: by('backcast-mail', results.mail) });
    const spf = mb.spf && mb.spf.record ? mb.spf.record : null;
    const dm = mb.dmarc && mb.dmarc.record ? mb.dmarc : null;
    if (mx.length || spf || dm) {
      const spfEnd = spf ? (/\s-all\b/.test(spf) ? 'refuses mail from anyone it does not list' : /\s~all\b/.test(spf) ? 'marks mail from anyone it does not list as suspect' : /\s\?all\b|\s\+all\b/.test(spf) ? 'does not say who may not send' : 'lists who may send') : null;
      const spfPart = spf ? `its sender list (SPF) ${spfEnd}` : 'it publishes no sender list (SPF)';
      const dmPart = dm ? `its DMARC rule is set to ${dm.p || 'no policy'}` : 'it publishes no DMARC rule';
      const detail = (spfPart + ', and ' + dmPart + '.').replace(/^./, (ch) => ch.toUpperCase());
      lines.push({ role: 'mail_rules', provider: null, detail, proof: dm ? { record: 'DMARC', name: '_dmarc.' + domain, value: dm.record } : spf ? { record: 'SPF', name: domain, value: spf } : { record: 'DMARC', name: '_dmarc.' + domain, value: 'none published' }, answered_by: by('backcast-mail', results.mail) });
    }
  }
  // certificate
  if (results.cert.ok && results.cert.body && results.cert.body.issuer_organisation) {
    const b = results.cert.body;
    const until = niceDate(b.valid_to);
    lines.push({ role: 'certificate', provider: null, detail: `Its website certificate was issued by ${b.issuer_organisation}${until ? ' and runs to ' + until : ''}.`, proof: { record: 'CERT', name: b.host || domain, value: `${b.issuer_organisation}${b.issuer ? ' (' + b.issuer + ')' : ''}` }, answered_by: by('backcast-cert', results.cert) });
  }
  const order = ['front', 'dns', 'mail', 'certificate', 'mail_rules'];
  lines.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
  const company = asx().byDomain.get(domain) || null;
  const stands_on = lines.map((l) => ({ role: l.role, role_label: ROLE_LABELS[l.role], provider: l.provider, detail: l.detail, proof: l.proof, answered_by: l.answered_by, also_on: l.provider ? alsoOn(l.provider.id, l.role, company && company.symbol) : null }));
  return { company: company ? { symbol: company.symbol, name: company.name, market_cap_aud: company.market_cap_aud } : null, stands_on, asks: { total, answered, ms: Date.now() - t0 } };
}
