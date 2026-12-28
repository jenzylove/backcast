// United States: the SEC EDGAR filer record. This is the SEC's record of a company that files with it, not a state
// company register, so it cannot say on its own whether a company is in good standing with its state.
// Rule used for "active" from this record alone: a periodic or current report (10-K, 10-Q, 8-K, 20-F, 40-F, 6-K) filed
// in the last 400 days, and no Form 15 (the notice that ends SEC reporting) filed after it. With no such report the
// record says nothing either way, and no status is given from it.
import { getJ, okOrMiss } from './net.mjs';
import { placeLabel, subName } from './places.mjs';

export const SEC_URL = (cik) => `https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`;
export const SEC_PAGE = (cik) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${String(cik).padStart(10, '0')}`;
const REPORTS = /^(10-K|10-Q|8-K|20-F|40-F|6-K|10-KT|10-QT)(\/A)?$/;
const DEREG = /^15-(12B|12G|15D)$|^15F-/;
const DAY = 86400000;

export async function secByCik(cik, nowMs = Date.now()) {
  const j = okOrMiss(await getJ(SEC_URL(cik), 5000, 2000), 'the SEC');
  if (!j || !j.name) return null;
  const r = (j.filings && j.filings.recent) || { form: [], filingDate: [] };
  let lastReport = null, lastDereg = null;
  for (let i = 0; i < r.form.length; i++) {
    if (!lastReport && REPORTS.test(r.form[i])) lastReport = { form: r.form[i], date: r.filingDate[i] };
    if (!lastDereg && DEREG.test(r.form[i])) lastDereg = { form: r.form[i], date: r.filingDate[i] };
    if (lastReport && lastDereg) break;
  }
  const lastAny = r.filingDate[0] || null;
  const recent = lastReport && nowMs - Date.parse(lastReport.date + 'T00:00:00Z') <= 400 * DAY;
  const deregAfter = lastDereg && (!lastReport || lastDereg.date >= lastReport.date);
  const st = j.stateOfIncorporation && subName('US-' + j.stateOfIncorporation) ? j.stateOfIncorporation : null;
  const a = (j.addresses && (j.addresses.business || j.addresses.mailing)) || null;
  const addr = a ? [a.street1, a.street2, [a.city, a.stateOrCountry, a.zipCode].filter(Boolean).join(' ')].filter(Boolean).join(', ') : null;
  const cikStr = String(j.cik).padStart(10, '0');
  return {
    register: 'SEC',
    registry_name: 'the SEC EDGAR filer record',
    legal_name: j.name,
    registration_id: `CIK ${cikStr}`,
    cik: cikStr,
    active: recent && !deregAfter ? true : null,
    status_text: recent && !deregAfter
      ? `Files reports with the SEC; latest ${lastReport.form} filed ${lastReport.date}`
      : deregAfter ? `Filed ${lastDereg.form} on ${lastDereg.date}, ending its SEC reporting`
        : `No periodic report filed with the SEC in the last 400 days${lastReport ? `; latest ${lastReport.form} filed ${lastReport.date}` : ''}`,
    end_date: null,
    state_of_incorporation: st,
    jurisdiction: st ? placeLabel('US', `US-${st}`) : (j.stateOfIncorporationDescription || 'United States'),
    jur_code: st ? `US-${st}` : null,
    cc: st || !j.stateOfIncorporationDescription ? 'US' : null,
    registered_address: addr,
    address_kind: 'business address filed with the SEC',
    city: a ? a.city : null,
    incorporated: null,
    last_report: lastReport,
    tickers: j.tickers || [],
    ein: j.ein || null,
    lei: j.lei || null,
    last_filing: lastAny,
    as_of: lastAny,
    url: SEC_PAGE(cikStr),
    api_url: SEC_URL(cikStr),
  };
}
