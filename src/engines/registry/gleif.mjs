// GLEIF, the global Legal Entity Identifier index. Keyless, CC0. "active" is the ENTITY status (ACTIVE or INACTIVE),
// never the LEI renewal status (ISSUED, LAPSED and so on), which only says whether the LEI fee is paid.
import { getJ, okOrMiss } from './net.mjs';
import { placeLabel } from './places.mjs';

const API = 'https://api.gleif.org/api/v1/lei-records';
export const GLEIF_URL = (lei) => `${API}/${lei}`;
export const GLEIF_PAGE = (lei) => `https://search.gleif.org/#/record/${lei}`;
const q = (params) => `${API}?${Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`;

// Registration authorities this engine also reads directly, and a few common ones by name.
export const RA = { NO: 'RA000472', FR: 'RA000189', FI: 'RA000188', CZ: 'RA000163', GB: 'RA000585' };
const RA_NAMES = { RA000472: 'Norwegian business register', RA000189: 'French Sirene register', RA000188: 'Finnish Trade Register', RA000163: 'Czech public register', RA000585: 'Companies House', RA000602: 'Delaware Division of Corporations', RA000598: 'California Secretary of State' };

const day = (s) => (s ? String(s).slice(0, 10) : null);
function address(a) {
  if (!a) return null;
  const lines = [...(a.addressLines || [])].filter(Boolean);
  const town = [a.postalCode, a.city].filter(Boolean).join(' ');
  // A region is kept only where it is a US state or Canadian province code ("US-DE" -> "DE"); other region codes are numbers.
  const region = /^(?:US|CA)-[A-Z]{2}$/.test(a.region || '') ? a.region.slice(3) : '';
  return [...lines, town, region && region !== a.country ? region : '', a.country].filter(Boolean).join(', ');
}

// Words in a registered legal name that say the company is being wound up ("Hashdex AG in Liquidation",
// "ILVO S.R.L. IN LIQUIDAZIONE", "Rumko Oy konkurssipesä"). The name is the register's own text.
const WINDING_NAME = /\b(?:in liquidation|en liquidation|in liquidazione|in liquidatie|in liquidación|en liquidación|in insolvenz|in administration|in receivership|under administration|i\.\s?l\.|i\.\s?i\.|v likvidaci|under avvikling|under konkursbehandling|konkursbo|konkurssipesä|selvitystilassa|i likvidation|i konkurs|under tvangsavvikling)(?=$|[\s,.)])/i;
const WIND_TYPES = { LIQUIDATION: 'in liquidation', BANKRUPTCY: 'bankrupt', INSOLVENCY: 'insolvent', DISSOLUTION: 'dissolved' };
const GONE_TYPES = { ABSORPTION: 'absorbed', MERGERS_AND_ACQUISITIONS: 'merged', BREAKUP: 'broken up' };

// What the LEI record says about whether the entity still exists. Read from the record only:
//  - registration status ANNULLED: the LEI was issued in error, so the record says nothing (active null);
//    DUPLICATE: the record is a copy, the real one is the successor LEI (active null, followed by the caller).
//  - the legal entity events: for each event type the latest one by recorded date counts; a LIQUIDATION, BANKRUPTCY,
//    INSOLVENCY or DISSOLUTION event that is IN_PROGRESS or COMPLETED means not active, whatever the entity status.
//    A WITHDRAWN_CANCELLED event is ignored.
//  - entity status INACTIVE, an expiration date, or a legal name that says it is in liquidation: not active.
//  - otherwise ACTIVE is active.
function gleifStatus(e, r) {
  if (r?.status === 'ANNULLED') return { active: null, why: 'its LEI was annulled', kind: 'annulled' };
  if (r?.status === 'DUPLICATE') return { active: null, why: 'its LEI record is a duplicate', kind: 'duplicate' };
  const latest = new Map();
  for (const g of e.eventGroups || []) for (const ev of g.events || []) {
    const prev = latest.get(ev.type);
    if (!prev || String(ev.recordedDate || '') > String(prev.recordedDate || '')) latest.set(ev.type, ev);
  }
  const live = (t) => { const ev = latest.get(t); return ev && (ev.status === 'IN_PROGRESS' || ev.status === 'COMPLETED') ? ev : null; };
  const succ = e.successorEntity?.name || e.successorEntity?.lei || ((e.successorEntities || [])[0] || {}).name || ((e.successorEntities || [])[0] || {}).lei || null;
  // A record the index marks INACTIVE with a completed merger and a successor: the merger is the plain reason,
  // even when a dissolution is also recorded (the merged company is dissolved by the merger).
  if (e.status === 'INACTIVE' && succ) {
    for (const t of Object.keys(GONE_TYPES)) {
      const ev = live(t);
      // The merger event can carry the date the index was updated; a recorded dissolution with an earlier effective
      // date is the day the company went, so the earlier of the two is given.
      const dis = live('DISSOLUTION');
      const dates = [ev?.effectiveDate, dis?.effectiveDate].filter(Boolean).sort();
      if (ev && ev.status === 'COMPLETED') { const d = day(dates[0]); return { active: false, why: `${GONE_TYPES[t]} into ${succ}${d ? ` on ${d}` : ''}`, date: d, kind: `event ${t} ${ev.status}` }; }
    }
  }
  for (const t of ['DISSOLUTION', 'BANKRUPTCY', 'INSOLVENCY', 'LIQUIDATION']) {
    const ev = live(t);
    if (!ev) continue;
    const d = day(ev.effectiveDate);
    const done = ev.status === 'COMPLETED';
    // An event still in progress carries the date the index recorded it from, which can be later than the real start
    // (UK liquidations from years before show one shared 2024 date), so it is given as "as of", never "since".
    const why = t === 'DISSOLUTION' ? (done ? `dissolved${d ? ` on ${d}` : ''}` : `being dissolved${d ? ` as of ${d}` : ''}`)
      : t === 'LIQUIDATION' ? (done ? `liquidated${d ? ` on ${d}` : ''}` : `in liquidation${d ? ` as of ${d}` : ''}`)
        : `${WIND_TYPES[t]}${d ? ` as of ${d}` : ''}`;
    return { active: false, why, date: d, kind: `event ${t} ${ev.status}` };
  }
  if (e.status === 'INACTIVE') {
    for (const t of Object.keys(GONE_TYPES)) {
      const ev = live(t);
      if (ev) { const d = day(ev.effectiveDate); return { active: false, why: `${GONE_TYPES[t]}${succ ? ` into ${succ}` : ''}${d ? ` on ${d}` : ''}`, date: d, kind: `event ${t}` }; }
    }
    const d = day(e.expiration?.date);
    if (e.expiration?.reason === 'CORPORATE_ACTION' && succ) return { active: false, why: `merged into ${succ}${d ? ` on ${d}` : ''}`, date: d, kind: 'expired corporate action' };
    if (d) return { active: false, why: `no longer exists since ${d}`, date: d, kind: 'expired' };
    if (succ) return { active: false, why: `replaced by ${succ}`, date: null, kind: 'successor' };
    return { active: false, why: 'its entity status in the global LEI index is INACTIVE', date: null, kind: 'inactive' };
  }
  if (e.expiration?.date) { const d = day(e.expiration.date); return { active: false, why: `no longer exists since ${d}`, date: d, kind: 'expired' }; }
  if (WINDING_NAME.test(e.legalName?.name || '')) return { active: false, why: 'in liquidation, as its registered legal name says', date: null, kind: 'name says winding up' };
  if (e.status === 'ACTIVE') return { active: true, why: null, date: null, kind: 'active' };
  return { active: null, why: 'its entity status is not given', kind: 'none' };
}

// The same company's legal name in another language or script, as its LEI record lists it. A Japanese or Korean
// company's first legal name is in its own script, and the name most people write is recorded beside it.
const LEGAL_NAME_KINDS = new Set(['ALTERNATIVE_LANGUAGE_LEGAL_NAME', 'PREFERRED_ASCII_TRANSLITERATED_LEGAL_NAME', 'AUTO_ASCII_TRANSLITERATED_LEGAL_NAME']);

export function fromGleif(rec, publishDate) {
  const a = rec.attributes, e = a.entity, r = a.registration;
  const listed = [...(e.otherNames || []), ...(e.transliteratedOtherNames || [])].filter((o) => o && o.name);
  const jur = e.jurisdiction || e.legalAddress?.country || null;
  const cc = jur ? jur.slice(0, 2) : null;
  const sub = jur && jur.includes('-') ? jur : null;
  const raId = e.registeredAt?.id || null;
  const st = gleifStatus(e, r);
  const events = [];
  for (const g of e.eventGroups || []) for (const ev of g.events || []) events.push({ type: ev.type, status: ev.status, effective: day(ev.effectiveDate), recorded: day(ev.recordedDate) });
  return {
    register: 'GLEIF',
    registry_name: 'the GLEIF global LEI index',
    lei: a.lei,
    legal_name: e.legalName?.name || null,
    other_names: listed.filter((o) => LEGAL_NAME_KINDS.has(o.type)).map((o) => o.name),
    previous_names: listed.filter((o) => o.type === 'PREVIOUS_LEGAL_NAME').map((o) => o.name),
    category: e.category || null,
    // The registered address as the record gives it in another language, for a company named that way.
    alt_address: address((e.otherAddresses || []).find((o) => o && o.type === 'ALTERNATIVE_LANGUAGE_LEGAL_ADDRESS')) || null,
    registration_id: a.lei,
    national_id: e.registeredAs || null,
    national_register: raId && raId !== 'RA999999' ? (RA_NAMES[raId] || raId) : null,
    registered_at: raId,
    active: st.active,
    gone_why: st.why,
    status_kind: st.kind,
    status_text: `Entity status ${e.status}${r?.status ? `; LEI registration ${r.status}` : ''}${st.kind.startsWith('event') ? `; legal entity event ${st.kind.slice(6)}${st.date ? ` effective ${st.date}` : ''}` : ''}${st.kind === 'name says winding up' ? '; legal name says in liquidation' : ''}`,
    events,
    successor_lei: e.successorEntity?.lei || ((e.successorEntities || [])[0] || {}).lei || null,
    end_date: st.date || (e.expiration?.date ? day(e.expiration.date) : null),
    end_reason: e.expiration?.reason || null,
    lei_last_update: day(r?.lastUpdateDate),
    lei_next_renewal: day(r?.nextRenewalDate),
    jurisdiction: cc ? placeLabel(cc, sub) : null,
    jur_code: jur,
    cc,
    registered_address: address(e.legalAddress),
    city: e.legalAddress?.city || null,
    incorporated: day(e.creationDate),
    legal_form: e.legalForm?.id || null,
    lei_status: r?.status || null,
    as_of: day(publishDate) || null,
    url: GLEIF_PAGE(a.lei),
    api_url: GLEIF_URL(a.lei),
  };
}

export async function byLei(lei) {
  const r = await getJ(GLEIF_URL(lei));
  const j = okOrMiss(r, 'GLEIF');
  const g = j && j.data ? fromGleif(j.data, j.meta?.goldenCopy?.publishDate) : null;
  // A duplicate record points to the real one: read that instead, once.
  if (g && g.status_kind === 'duplicate' && g.successor_lei && g.successor_lei !== lei) {
    const real = await byLei(g.successor_lei);
    if (real && real.status_kind !== 'duplicate') return { ...real, duplicate_of_asked: lei };
  }
  return g;
}

// The index gives a successor by LEI only. Put the successor's registered name in the reason instead of a
// second identifier; if that record cannot be read, the LEI stays.
export async function nameSuccessor(rec) {
  if (!rec || !rec.successor_lei || !rec.gone_why || !rec.gone_why.includes(rec.successor_lei)) return rec;
  try {
    const j = okOrMiss(await getJ(GLEIF_URL(rec.successor_lei)), 'GLEIF');
    const n = j?.data?.attributes?.entity?.legalName?.name;
    if (n) return { ...rec, gone_why: rec.gone_why.replace(rec.successor_lei, n), successor_name: n };
  } catch { /* keep the LEI */ }
  return rec;
}

// Every record with this exact national number. Norway's numbers are stored with and without spaces, so both are asked.
export async function byNationalId(id, { cc = null, ra = null } = {}) {
  const forms = [id];
  if (cc === 'NO' && /^\d{9}$/.test(id)) forms.push(`${id.slice(0, 3)} ${id.slice(3, 6)} ${id.slice(6)}`);
  const lists = await Promise.all(forms.map(async (f) => {
    const p = { 'filter[entity.registeredAs]': f, 'page[size]': 20 };
    if (cc) p['filter[entity.jurisdiction]'] = cc;
    const j = okOrMiss(await getJ(q(p)), 'GLEIF');
    return j ? (j.data || []).map((d) => fromGleif(d, j.meta?.goldenCopy?.publishDate)) : [];
  }));
  const all = lists.flat();
  return ra ? all.filter((x) => x.registered_at === ra) : all;
}

// Records whose legal name contains the words asked, inside a country or a subdivision (US-CA) when one is given.
// With `any`, every name on the record is searched: its legal name in another language, a transliteration, a
// previous legal name. The caller keeps only exact name matches.
export async function byName(name, { jur = null, any = false } = {}) {
  const p = { [any ? 'filter[entity.names]' : 'filter[entity.legalName]']: name, 'page[size]': 100 };
  if (jur) p['filter[entity.jurisdiction]'] = jur;
  const j = okOrMiss(await getJ(q(p)), 'GLEIF');
  return j ? (j.data || []).map((d) => fromGleif(d, j.meta?.goldenCopy?.publishDate)) : [];
}
