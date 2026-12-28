// Wikidata, read by LEI, for one thing only: an end date (P576, dissolved, abolished or closed) on the item that
// carries this exact LEI (P1278). Keyless, CC0. It is asked only when an LEI record says ACTIVE but has lapsed, so
// the index has not checked that company since its renewal fell due. A lapsed record of a company that has since
// gone (Wirecard AG, insolvent in 2020) still says ACTIVE; Wikidata records its end. A lapsed record of a company
// that still trades (Gazprom) has no end date there, and the record's status stands.
import { getJ } from './net.mjs';

const SPARQL = 'https://query.wikidata.org/sparql';
export const WIKIDATA_PAGE = (qid) => `https://www.wikidata.org/wiki/${qid}`;

// -> { qid, label, end: 'YYYY-MM-DD' } when the item with this LEI has an end date on or before today;
//    null when no item carries the LEI or the item has no end date;
//    undefined when Wikidata did not answer (the caller then keeps the lapsed record's own status).
export async function endByLei(lei, { nowMs = Date.now() } = {}) {
  if (!/^[A-Z0-9]{20}$/.test(lei || '')) return null;
  const q = `SELECT ?item ?itemLabel ?end WHERE { ?item wdt:P1278 "${lei}" . OPTIONAL { ?item wdt:P576 ?end } SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`;
  let r;
  try { r = await getJ(`${SPARQL}?format=json&query=${encodeURIComponent(q)}`, 4000, 2000); } catch { return undefined; }
  if (r.status !== 200 || !r.json?.results) return undefined;
  const rows = r.json.results.bindings || [];
  if (!rows.length) return null;
  // Several items can carry one LEI only by mistake; the end date counts only when every item that has one agrees.
  const ends = [...new Set(rows.map((b) => b.end?.value?.slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '')))];
  const items = [...new Set(rows.map((b) => b.item.value.split('/').pop()))];
  if (ends.length !== 1 || items.length !== 1) return null;
  if (Date.parse(ends[0]) > nowMs) return null;
  return { qid: items[0], label: rows[0].itemLabel?.value || null, end: ends[0] };
}
