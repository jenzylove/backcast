// US Federal Register document search (keyless public API, no account).
//   https://www.federalregister.gov/api/v1/documents.json?conditions[term]=TERM&conditions[publication_date][gte]=YYYY-MM-DD
//     &conditions[publication_date][lte]=YYYY-MM-DD&per_page=100&order=newest
// The reply's `count` is the number of documents whose text matches the search words, by publication date.
// The search stops counting at 10,000; a count at that ceiling is refused rather than reported.
import { fetchJson, Cache } from '../cap/net.mjs';

export const FR_CEILING = 10000;
export const FR_LIST = 100;
export function apiUrl(term, start, end, perPage = FR_LIST) {
  const p = new URLSearchParams();
  p.set('conditions[term]', term);
  p.set('conditions[publication_date][gte]', start);
  p.set('conditions[publication_date][lte]', end);
  p.set('per_page', String(perPage));
  p.set('order', 'newest');
  for (const f of ['title', 'type', 'publication_date', 'html_url', 'pdf_url', 'document_number', 'agencies']) p.append('fields[]', f);
  return `https://www.federalregister.gov/api/v1/documents.json?${p}`;
}
const usDate = (s) => `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(0, 4)}`;
export function pageUrl(term, start, end) {
  const p = new URLSearchParams();
  p.set('conditions[term]', term);
  p.set('conditions[publication_date][gte]', usDate(start));
  p.set('conditions[publication_date][lte]', usDate(end));
  p.set('order', 'newest');
  return `https://www.federalregister.gov/documents/search?${p}`;
}

const memo = new Cache(300, 10 * 60000);
// -> { ok: true, count, docs, url } | { ok: false, reason: 'unreachable' }
export async function frSearch(term, start, end) {
  const url = apiUrl(term, start, end);
  const hit = memo.get(url);
  if (hit) return hit;
  let r;
  try { r = await fetchJson(url, 6000); } catch { return { ok: false, reason: 'unreachable' }; }
  if (r.status !== 200 || !r.json || typeof r.json.count !== 'number') return { ok: false, reason: 'unreachable', status: r.status };
  const docs = (r.json.results || []).map((d) => ({
    title: String(d.title || '').replace(/\s+/g, ' ').trim(),
    type: d.type || '', date: d.publication_date || '', url: d.html_url || '', pdf: d.pdf_url || '', number: d.document_number || '',
    agencies: (d.agencies || []).map((a) => a.name || a.raw_name).filter(Boolean),
  }));
  return memo.set(url, { ok: true, count: r.json.count, docs, url });
}
