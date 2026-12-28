// United Kingdom: the Companies House company record, read by company number through the URI data service
// (one company per call, no key). Dates in the record are DD/MM/YYYY. A number the register never held answers 404,
// a dissolved company still answers with its record and a dissolution date.
import { getJ, okOrMiss } from './net.mjs';

export const UK_REGISTRY = 'the UK Companies House register';
const BASE = 'https://data.companieshouse.gov.uk/doc/company';
export const UK_URL = (n) => `${BASE}/${n}.json`;
export const UK_PAGE = (n) => `https://find-and-update.company-information.service.gov.uk/company/${n}`;

// A company number as the register writes it: 8 characters, digits padded with zeros, prefixes in capitals.
export function ukNumber(s) {
  const t = String(s || '').replace(/[\s.\-]/g, '').toUpperCase();
  if (/^\d{1,8}$/.test(t)) return t.padStart(8, '0');
  return /^[A-Z0-9]{8}$/.test(t) ? t : null;
}

const isoDay = (s) => { const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const join = (...p) => p.filter((x) => x != null && String(x).trim() !== '').join(', ');
const lower = (s) => String(s).toLowerCase();

// What each CompanyStatus the register uses means for "is it active".
//   active true  : on the register and carrying on (a note is said where the register adds a warning)
//   active false : dissolved, closed, or in a process that ends the company or takes it out of its owners' hands
//   active null  : a status these records do not explain; the register's own words are given and no verdict
// conf is the confidence for the answer; the rule is written in docs/spikes/registry-sources.md.
export function readStatus(raw, dissolvedOn) {
  const s = String(raw || '').trim();
  const k = lower(s).replace(/\s+/g, ' ');
  const d = dissolvedOn;
  if (k === 'active') return { active: true, why: null, note: null, conf: 0.95 };
  if (/^active\s*-\s*proposal to strike off/.test(k)) return { active: true, why: null, note: 'with a proposal to strike it off the register', conf: 0.85 };
  if (k === 'dissolved') return { active: false, why: `dissolved${d ? ` on ${d}` : ''}`, conf: 0.95 };
  if (/^(converted|closed|converted \/ closed|removed)/.test(k)) return { active: false, why: `closed (the register shows ${lower(s)})`, conf: 0.9 };
  if (/liquidation|wind(ing)? up/.test(k)) return { active: false, why: 'in liquidation', conf: 0.9 };
  if (/administrat(?!ive receiver)/.test(k)) return { active: false, why: 'in administration', conf: 0.8, lim: 'In administration an administrator runs the company, and it can still trade while it is sold or rescued. It is not counted as active here.' };
  if (/receiver/.test(k) && !/^live but/.test(k)) return { active: false, why: 'in receivership', conf: 0.8, lim: 'A receiver has been appointed over the company\'s assets. It is not counted as active here.' };
  if (/^live but receiver/.test(k)) return { active: true, why: null, note: 'with a receiver manager on at least one charge', conf: 0.8 };
  if (/voluntary arrangement/.test(k)) return { active: true, why: null, note: 'under a voluntary arrangement with its creditors', conf: 0.8, lim: 'A voluntary arrangement is an agreement with creditors under which the company carries on. It is counted as active here.' };
  if (/insolvency/.test(k)) return { active: false, why: 'in insolvency proceedings', conf: 0.8 };
  if (k === 'registered' || k === 'open') return { active: true, why: null, note: null, conf: 0.9 };
  return { active: null, why: null, conf: 0.5 };
}

export function fromUk(t, fetchedDay) {
  const num = t.CompanyNumber;
  const a = t.RegAddress || {};
  const ended = isoDay(t.DissolutionDate);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dayText = ended ? (([y, m, d]) => `${+d} ${MON[+m - 1]} ${y}`)(ended.split('-')) : null;
  const st = readStatus(t.CompanyStatus, dayText);
  const status_text = t.CompanyStatus ? `${t.CompanyStatus}${ended && st.active === false ? ` (dissolved on ${ended})` : ''}` : 'Status not given';
  return {
    register: 'GB',
    registry_name: UK_REGISTRY,
    legal_name: t.CompanyName || null,
    registration_id: num,
    active: st.active,
    status_text,
    register_status: t.CompanyStatus || null,
    why: st.why || null,
    active_note: st.note || null,
    status_lim: st.lim || null,
    status_conf: st.conf,
    end_date: ended,
    jurisdiction: 'United Kingdom',
    cc: 'GB',
    registered_address: join(a.CareOf ? `c/o ${a.CareOf}` : '', a.POBox ? `PO Box ${a.POBox}` : '', a.AddressLine1, a.AddressLine2, a.PostTown, a.County, a.Postcode, a.Country) || null,
    city: a.PostTown || null,
    incorporated: isoDay(t.IncorporationDate),
    incorporated_basis: 'date of incorporation',
    legal_form: t.CompanyCategory || null,
    as_of: fetchedDay,
    url: UK_PAGE(num),
    api_url: UK_URL(num),
  };
}

// -> the record, or null when the register holds no company with that number. Throws Down when it did not answer.
export async function ukById(number, fetchedDay) {
  const n = ukNumber(number);
  if (!n) return null;
  const j = okOrMiss(await getJ(UK_URL(n), 4500, 2500), 'the UK company register');
  return j && j.primaryTopic && j.primaryTopic.CompanyNumber ? fromUk(j.primaryTopic, fetchedDay) : null;
}
