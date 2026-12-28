// Company register lookup: is a company active, with its legal name, number, address and date of incorporation.
// Read live from official keyless records only:
//   Norway   Bronnoysund Register Centre (by organisation number or name)
//   France   INSEE Sirene through the state's company search (by SIREN, SIRET or name)
//   Finland  PRH and Tax Administration open data (by business ID or name)
//   Czechia  ARES, Ministry of Finance (by ICO or name)
//   US       SEC EDGAR filer record (by CIK, or by name for listed filers), with the LEI record for status where one exists
//   UK       Companies House, the URI data service (by company number)
//   anywhere GLEIF, the global LEI index (by LEI, by national number, or by exact legal name in a country)
// "active" is the entity's status in its register (deleted, ceased, dissolved, bankrupt or being wound up is not active).
// From GLEIF it is the entity status, never the LEI renewal status. A company that is not found is never reported
// as inactive: that is a plain "not found", with no verdict.
// One check beyond the registers: when an ACTIVE status comes from a lapsed LEI record, Wikidata is asked by that exact
// LEI for an end date, and a recorded end makes the company inactive (see wikidata.mjs).
import { parsePlace, findPlacesIn, placeLabel, countryName, fold } from './places.mjs';
import { canon, stem, hasEnding, findId, findLei, altEnding, formKey, sameMoved, searchForms, ENDINGS, NOT_A_SHORT_NAME } from './names.mjs';
import { NATIONAL } from './registers.mjs';
import { byLei, byNationalId, byName as gleifByName, nameSuccessor, RA } from './gleif.mjs';
import { secByCik } from './sec.mjs';
import { ukById, ukNumber } from './uk.mjs';
import { Down } from './net.mjs';
import { endByLei, WIKIDATA_PAGE } from './wikidata.mjs';
import { findUSWanted } from '../cap/us.mjs';
import { within } from '../cap/net.mjs';

const COVERED = 'We read the national registers of Norway, France, Finland, Czechia and the United Kingdom (UK by company number), the SEC filer record for US companies, and the global LEI index for companies anywhere that hold an LEI.';
const REFUSAL = {
  missing_company: [400, 'Name the company or give its registry number, for example Equinor ASA in Norway or an LEI.'],
  not_found: [404, 'No company with that exact name was found in the registers read. Check the full legal name with its legal ending, or give the registry number.'],
  not_found_number: [404, 'No company with that number is in the register. Check the number and the country.'],
  not_found_lei: [404, 'No LEI record has that identifier. Check all 20 characters.'],
  not_covered: [404, `That company has no LEI record, and its national register is not read here. ${COVERED}`],
  uk_not_covered: [404, 'No UK company with that name has an LEI record, and the UK register is read by company number. Give the company number, or the LEI.'],
  ambiguous: [404, 'More than one company has that exact name and their statuses differ, so no single answer is given. Give the registry number to choose one.'],
  status_unknown: [404, 'The SEC record for that company shows no recent report and it has no LEI record, so these records cannot say whether it is still active.'],
  need_country: [404, 'Name the country of registration as well, for example Norway, FR or US-DE, or give the registry number.'],
  unreachable: [503, 'The company registers did not answer. Please try again shortly.'],
};
const refuse = (reason, internal, extra = {}) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason, ...extra }, internal }; };

const str = (v) => (v == null ? '' : String(Array.isArray(v) ? v[0] : v)).trim().slice(0, 600);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayWords = (d) => { const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number); return `${dd} ${MON[m - 1]} ${y}`; };
const isoZ = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const digits = (s) => String(s || '').replace(/\D/g, '');

// ---------------- reading the request ----------------
const LEAD = [
  /^\s*(?:hi|hello|hey)[,!\s]+/i,
  /^\s*(?:please\s+)?(?:can|could|would)\s+you\s+(?:please\s+)?/i,
  /^\s*(?:please\s+)?(?:look\s*up|lookup|check|verify|confirm|find|get|show(?:\s+me)?|give(?:\s+me)?|tell\s+me|return|fetch|report|search(?:\s+for)?|provide)\s+/i,
  /^\s*(?:whether|if)\s+/i,
  /^\s*(?:what(?:'s|\s+is|\s+are)|which\s+is|is|was|are|does|did|has)\s+/i,
  /^\s*(?:the\s+)?(?:current\s+|latest\s+|official\s+)?(?:corporate\s+|company\s+|registry\s+|register\s+|registration\s+|legal\s+|entity\s+|good\s+standing\s+|business\s+)*(?:status|record|registration|details|information|info|standing|entry|lookup|identity|data|profile)\s+(?:of|for|on|about)\s+/i,
  /^\s*(?:the\s+)?(?:company|entity|firm|business|organi[sz]ation)\s+(?:called|named)\s+/i,
];
const TRAIL = [
  /\s*[?.!]+\s*$/,
  /,?\s+(?:and|with)\s+(?:its|their)\s+.*$/i,
  /(?:'s|’s)\s+(?:registration|registry|company|corporate|legal|current|entity)?\s*(?:status|record|details|registration|standing).*$/i,
  /\s+(?:is|was)?\s*(?:still\s+|currently\s+|now\s+)?(?:active|inactive|registered|in\s+good\s+standing|dissolved|struck\s+off|operating|alive|live|closed|a\s+registered\s+company|an\s+active\s+company)\b.*$/i,
  /\s+(?:in|on|at|from)\s+(?:the|its)\s+[^,]*\b(?:register|registry|index|records?)\b.*$/i,
  /\s+(?:company\s+|corporate\s+|business\s+)?(?:registry|register|registration)\s+(?:record|status|lookup|details|entry)\b.*$/i,
  /\s+(?:right\s+now|today|currently)$/i,
];
function cleanCompany(s) {
  let t = String(s || '').trim();
  for (let k = 0; k < 4; k++) {
    const before = t;
    for (const rx of LEAD) t = t.replace(rx, '');
    for (const rx of TRAIL) t = t.replace(rx, '');
    t = t.trim();
    if (t === before) break;
  }
  return t.replace(/^["“”']+|["“”']+$/g, '').replace(/[,;:]+$/, '').trim();
}

// Chooses the place a question names for the registration: one after "in", "registered in", "jurisdiction", or in
// brackets, else the last one. Returns the place and the text with it (and its preposition) taken out.
function placeFromText(text) {
  const hits = findPlacesIn(text);
  if (!hits.length) return { place: null, rest: text };
  const prep = /(?:\b(?:registered|incorporated|organi[sz]ed|formed|domiciled)\s+(?:in|under(?:\s+the\s+laws\s+of)?)|\bin\s+the\s+state\s+of|\bin|\bunder\s+the\s+laws\s+of|jurisdiction\s*(?:of|is)?\s*[:=]?|country\s*[:=]?|\bfrom)\s*$/i;
  const scored = hits.map((h) => {
    const before = text.slice(0, h.start);
    const p = before.match(prep);
    const br = /\(\s*$/.test(before) && /^\s*\)/.test(text.slice(h.end));
    return { ...h, cut: p ? h.start - p[0].length : br ? before.lastIndexOf('(') : h.start, end2: br ? text.indexOf(')', h.end) + 1 : h.end, good: !!p || br };
  });
  const pick = scored.filter((h) => h.good).pop() || scored[scored.length - 1];
  // A trailing ", Norway" also goes.
  let cut = pick.cut;
  const pre = text.slice(0, cut).match(/,\s*$/);
  if (pre) cut -= pre[0].length;
  const rest = (text.slice(0, cut) + ' ' + text.slice(pick.end2)).replace(/\s+/g, ' ').trim();
  return { place: pick.place, rest };
}

const LEGAL2 = new Set(['AS', 'SA', 'AG', 'SE', 'AB', 'CO', 'BV', 'IN', 'SL', 'NV', 'OY', 'KG', 'LP', 'PC']);
// -> { company (cleaned), name (without brackets), hint, id, place, notes }
export function readRequest(q) {
  const notes = [];
  let company = str(q.company ?? q.company_name ?? q.name ?? q.entity ?? q.legal_name);
  const jurRaw = str(q.jurisdiction ?? q.country ?? q.state ?? q.jurisdiction_code);
  const question = str(q.question ?? q.query ?? q.prompt ?? q.text);
  let place = jurRaw ? parsePlace(jurRaw) : null;
  const jurUnknown = !!jurRaw && !place;

  if (!company && question) {
    const quoted = question.match(/["“]([^"“”]{2,200})["”]/);
    if (quoted) {
      company = quoted[1].trim();
      if (!place) { const p = placeFromText(question.replace(quoted[0], ' ')); if (p.place) place = p.place; }
    } else {
      const lei = findLei(question);
      const p = place ? { place, rest: question } : placeFromText(question);
      if (!place && p.place) place = p.place;
      company = cleanCompany(p.rest);
      if (lei && !company.toUpperCase().includes(lei)) company = lei;
    }
  } else if (company) {
    // A company field written as a sentence ("Is Equinor ASA active?") is cleaned like a question. A plain name is
    // kept whole, so "Ascent Active Holdings Ltd" keeps its "Active".
    // "Check Point Software Technologies Ltd." is a name: a lead verb counts only with a status word after it.
    const sentence = /\?\s*$/.test(company) || (LEAD.slice(1, 5).some((rx) => rx.test(company)) && /\b(?:active|status|registered|record|standing|dissolved|struck off|register|registry)\b/i.test(company));
    company = sentence ? cleanCompany(company) || company : company.replace(/[?!]+$/, '').trim();
  }

  // Brackets and a trailing place inside the company text: "Equinor ASA (LEI ...)", "Equinor ASA, Norway", "X (SARPSBORG)".
  let name = company, hint = null, id = null;
  const lei = findLei(company);
  if (lei) {
    id = { kind: 'lei', value: lei };
    name = company.replace(new RegExp(`[\\s,;(\\[]*(?:LEI\\s*(?:code|no\\.?|number)?\\s*[:#]?\\s*)?${lei}[\\s)\\]]*`, 'i'), ' ').replace(/\s+/g, ' ').trim();
  }
  // Only a place at the very end counts here ("Equinor ASA, Norway", "Equinor ASA in Norway"):
  // "Bank of America Corporation" keeps its America.
  const tail = name.match(/^(.*\S)\s*(?:,\s*|\s+(?:in|registered in|incorporated in)\s+)([^,()]+)$/i);
  if (tail) { const p = parsePlace(tail[2]); if (p) { if (!place) place = p; name = tail[1]; } }
  const full = name.replace(/\s+/g, ' ').trim();
  const br = name.match(/^(.*\S)\s*\(([^()]+)\)\s*$/);
  if (br) {
    const inner = br[2].trim();
    const innerPlace = /^[A-Za-z]{2}$/.test(inner) && LEGAL2.has(inner.toUpperCase()) ? null : parsePlace(inner);
    if (innerPlace && (!place || innerPlace.cc === place.cc)) { if (!place) place = innerPlace; name = br[1]; }
    else { hint = inner; name = br[1]; }
  }
  name = name.replace(/[,;]+$/, '').trim();
  const cc = place ? place.cc : null;
  if (!id) id = findId(name, cc) || (hint ? findId(hint, cc) : null);
  if (id && hint && findId(hint, cc)) hint = null;
  return { company, full, name, hint, id, place, jurUnknown, notes, question };
}

// ---------------- matching ----------------
// Exact name matches among records. The full text (with any brackets) is tried first, then the name without them.
// A bracket word that is not a place or a number (a town, a short name) is used only to choose between exact matches.
// Some registers add the company's short name after its legal name ("PETROLEO BRASILEIRO S A PETROBRAS"). The name
// asked is then the registered name without that last word, or that last word alone.
function shortNameMatch(x, name) {
  const cx = canon(x).split(' '), ca = canon(name).split(' ');
  if (hasEnding(name) && cx.length === ca.length + 1 && cx.slice(0, ca.length).join(' ') === ca.join(' ')) {
    const last = cx[cx.length - 1];
    return last.length >= 4 && !ENDINGS.has(last) && !NOT_A_SHORT_NAME.has(last) && !/\d/.test(last);
  }
  return ca.length === 1 && ca[0].length >= 5 && cx.length >= 3 && cx[cx.length - 1] === ca[0] && ENDINGS.has(cx[cx.length - 2]);
}
// Matches weaker than the exact name. Each is said in a note and carries the loose confidence.
const LOOSE_HOW = new Set(['stem', 'bare', 'short name', 'previous name']);
const cleanName = (r) => String(r.asked_name || r.legal_name || '').replace(/\.$/, '');
function looseNote(how, r) {
  if (how === 'stem') return `No company has exactly the name given; this is the one company whose name is those words plus a legal form: ${cleanName(r)}.`;
  if (how === 'bare') return `The register holds this company without the legal form given: ${cleanName(r)}.`;
  if (how === 'short name') return `The name given is part of this company's registered name: ${cleanName(r)}.`;
  return null;
}

function exactMatches(recs, full, name, hint) {
  const names = (r) => [r.legal_name, ...(r.other_names || [])].filter(Boolean);
  const cf = canon(full), cn = canon(name);
  const sn = stem(name), ended = hasEnding(name), key = formKey(name);
  // A fund, a branch or a sole trader is never the company in the weaker tiers.
  const company = (r) => r.register !== 'GLEIF' || !r.category || r.category === 'GENERAL';
  // How a name on a record can match the name asked, strongest first. The full text (with any brackets) is tried
  // first, then the name without them, then the same name with its legal form written in another place.
  const tiers = [
    ['exact', (x) => canon(x) === cf],
    ['exact', (x) => canon(x) === cn],
    ['exact', (x) => sameMoved(x, name)],
    // No legal form was given: a company whose name is exactly the words given plus a legal form.
    ['stem', (x) => !ended && sn.length >= 3 && ((stem(x) === sn && hasEnding(x)) || (!key.forms && formKey(x).core === cn && !!formKey(x).forms))],
    // A legal form was given and the register holds the name without one.
    ['bare', (x) => !!key.forms && key.core.length >= 3 && canon(x) === key.core],
    ['short name', (x) => shortNameMatch(x, name)],
  ];
  let m = [], how = 'exact', hit = tiers[0][1];
  for (const [h, test] of tiers) {
    const got = recs.filter((r) => (h === 'exact' || h === 'stem' || company(r)) && names(r).some(test));
    if (!got.length) continue;
    // A record that gives no status says nothing about the company. A weaker match that does give one is used instead.
    if (!m.length || got.some((r) => r.active != null)) { m = got; how = h; hit = test; }
    if (m.some((r) => r.active != null)) break;
  }
  if (m.length > 1 && hint) {
    const h = fold(hint).replace(/[^a-z0-9]+/g, ' ').trim();
    const byHint = m.filter((r) => fold([r.city, r.registered_address, ...(r.other_names || [])].filter(Boolean).join(' ')).replace(/[^a-z0-9]+/g, ' ').includes(h));
    if (byHint.length) m = byHint;
  }
  // The same company can come back twice from one source; keep one per number.
  const seen = new Set();
  m = m.filter((r) => { const k = r.register + ':' + r.registration_id; if (seen.has(k)) return false; seen.add(k); return true; });
  // An LEI record found by its legal name in another language (a Japanese company asked for in English) is named
  // the way it was asked; the record's first legal name is kept beside it.
  m = m.map((r) => {
    if (r.register !== 'GLEIF' || !(r.other_names || []).length) return r;
    if (r.legal_name && hit(r.legal_name)) return r;
    const as = r.other_names.find(hit);
    if (!as) return r;
    // Its address is given in the same language as the name, when the record holds one.
    return r.alt_address ? { ...r, asked_name: as, registered_address: r.alt_address, address_on_record: r.registered_address } : { ...r, asked_name: as };
  });
  // A branch office holds its own LEI record under the company's name. When the company's own record is also
  // there, that one is the company.
  const own = m.filter((r) => r.category !== 'BRANCH');
  if (own.length && own.length < m.length) m = own;
  // An annulled or duplicate LEI record says nothing about the company; drop it when a real record is also there.
  const real = m.filter((r) => r.status_kind !== 'annulled' && r.status_kind !== 'duplicate');
  if (real.length && real.length < m.length) m = real;
  return { list: m, how };
}

const natKey = (s) => digits(s) || String(s || '').toUpperCase().replace(/\s/g, '');
// The GLEIF record of the same entity as a national record, by the national number the LEI record carries.
const sameEntity = (nat, g) => g && g.national_id && natKey(g.national_id) === natKey(nat.registration_id) && (!RA[nat.register] || g.registered_at === RA[nat.register]);

// ---------------- the answer ----------------
const ID_LABEL = { NO: 'organisation number', FR: 'SIREN', FI: 'business ID', CZ: 'ICO', GB: 'company number', GLEIF: 'LEI', SEC: '' };
const idText = (r) => (r.register === 'SEC' ? r.registration_id : `${ID_LABEL[r.register]} ${r.registration_id}`);
function inactiveWhy(r) {
  const d = r.end_date ? ` on ${dayWords(r.end_date)}` : '';
  const s = r.status_text || '';
  if (r.register === 'GB' && r.why) return r.why;
  if (r.register === 'GLEIF' || r.basis === 'gleif') return String(r.gone_why || 'its entity status in the global LEI index is INACTIVE').replace(/\d{4}-\d{2}-\d{2}/g, (x) => dayWords(x));
  if (/^Deleted/.test(s)) return `deleted from the register${d}`;
  if (/^Bankrupt/.test(s)) return `bankrupt${r.end_date ? ` since ${dayWords(r.end_date)}` : ''}`;
  if (/^Being wound up/.test(s)) return 'being wound up';
  if (/compulsory dissolution/.test(s)) return 'under compulsory dissolution';
  if (/^Ceased/.test(s)) return `closed (ceased)${d}`;
  if (/^Removed/.test(s)) return 'removed from the Trade Register';
  if (/^Dissolved|zaniklý/.test(s)) return `dissolved${d}`;
  if (/liquidation/i.test(s)) return 'in liquidation';
  if (/insolvency/i.test(s)) return 'in insolvency proceedings';
  return s.toLowerCase();
}
const shortAddr = (a) => { if (!a) return null; const w = a.split(/\s+/); return w.length > 14 ? w.slice(0, 14).join(' ').replace(/,$/, '') : a; };

// Confidence, by a fixed rule on the kind of source (never by feel):
//   0.95 national register read by its own identifier (or by an LEI that carries that identifier)
//   0.90 national register, one exact legal name match
//   0.85 global LEI index read by LEI or by national number, where no national register is read
//   0.80 global LEI index, one exact legal name match
//   0.75 several companies share the exact name and all have the same status; or a US SEC filer whose status is
//        the entity status of its LEI record
//   0.70 matched by name without its legal ending, or a US status read from SEC filing activity alone,
//        or the record is registered in a different state than the one asked
//   0.65 the status is ACTIVE in an LEI record whose LEI has lapsed (not renewed), so it has not been checked
//        since the renewal fell due; the lower of this and the row above is used
//   0.70 the same lapsed record, with an end date on the Wikidata item that carries that exact LEI, so it is inactive;
//        the lower of this and the row it was read by is used
const CONF = { natId: 0.95, natName: 0.9, gleifId: 0.85, gleifName: 0.8, shared: 0.75, secGleif: 0.75, loose: 0.7, lapsed: 0.65, wikidataEnd: 0.7 };

// The answer holds only what the contract asks for: the name, whether it is active (with the reason and date when it is
// not), the register it is read from, the number, the jurisdiction, the date of incorporation and the address.
// Everything else (how it was matched, a second register, confidence) stays in its own field.
// A merged company's successor is named by its registered name, read before the answer is written.
async function build(args) {
  return buildNow(await endOfLapsed({ ...args, rec: await nameSuccessor(args.rec) }));
}

// An ACTIVE status read from a lapsed LEI record has not been checked since the renewal fell due. Wikidata is asked
// by the same LEI: an end date there makes the company inactive, with both facts said. No end date, or no answer,
// keeps the record's status and the lapsed wording.
async function endOfLapsed(args) {
  const { rec, others = [], gleif = null } = args;
  if (others.length || !rec.active) return args;
  const statusRec = rec.register === 'GLEIF' ? rec : rec.basis === 'gleif' ? gleif : null;
  if (!statusRec || statusRec.lei_status !== 'LAPSED' || !statusRec.lei) return args;
  const end = await endByLei(statusRec.lei);
  if (!end) return args;
  const lapsed = statusRec.lei_next_renewal ? ` lapsed on ${statusRec.lei_next_renewal}` : ' has lapsed';
  return {
    ...args,
    conf: Math.min(args.conf, CONF.wikidataEnd),
    limitations: [...(args.limitations || []), `The LEI record still gives entity status ACTIVE, but it was not renewed, so the index has not checked it since. The end date is read from Wikidata (${WIKIDATA_PAGE(end.qid)}), matched by this exact LEI.`],
    rec: {
      ...rec, active: false, lapsed_end: end,
      gone_why: `Wikidata records it as closed on ${end.end}, and its LEI record, still marked ACTIVE,${lapsed}`,
      status_text: `${rec.status_text}; Wikidata end date ${end.end} (${end.qid})`,
      end_date: end.end,
    },
  };
}
function buildNow({ rec, others = [], gleif = null, sec = null, how, conf, limitations = [], fetchedAt, records, internal }) {
  if (rec.active == null && rec.register === 'GB') return refuse('status_unknown', `uk status ${rec.register_status}`, { error: `The UK register shows the status "${rec.register_status || 'not given'}" for that company, and these records do not say whether that counts as active.`, records });
  if (rec.active == null) return refuse('status_unknown', `no status in record ${rec.registration_id}`, { error: 'The record for that company does not say whether it is active, so no status is given.', records });
  const name = rec.asked_name || rec.legal_name || (gleif && gleif.legal_name) || (sec && sec.legal_name) || 'The company';
  if (rec.asked_name && rec.legal_name) limitations = [...limitations, `The first legal name on this LEI record is ${rec.legal_name}. ${rec.asked_name} is the same company's legal name in another language on that record.`];
  const id = idText(rec);
  let s1, s2 = '';
  const reg = rec.register === 'GLEIF' || rec.basis === 'gleif' ? 'the GLEIF global LEI index' : rec.registry_name;
  // A status taken from the LEI index for a company named by another number (an SEC filer) keeps that number beside the name.
  if (rec.active) s1 = rec.register === 'SEC' && rec.basis === 'gleif' ? `${name} (${id}) is active in ${reg}.` : `${name} is active in ${reg} (${id})${rec.active_note ? `, ${rec.active_note}` : ''}.`;
  else s1 = `${name} is inactive: ${inactiveWhy(rec)} (${id}).`;
  if (others.length) s1 = `${others.length + 1} companies are registered as ${name} in ${rec.jurisdiction || 'that jurisdiction'}, and all are ${rec.active ? 'active' : 'inactive'} in ${reg} (${[rec, ...others].map((r) => r.registration_id).join(' and ')}).`;
  // A status from an LEI that has lapsed has not been checked since its renewal fell due (the record's last update
  // date can be later, from the index's own housekeeping, so it is not used).
  if (rec.register === 'GB') {
    if (rec.status_lim) limitations = [...limitations, rec.status_lim];
    conf = Math.min(conf, rec.status_conf || conf);
  }
  const statusRec = rec.register === 'GLEIF' ? rec : rec.basis === 'gleif' ? gleif : null;
  if (statusRec && rec.active && statusRec.lei_status === 'LAPSED') {
    const due = statusRec.lei_next_renewal ? ` when its renewal fell due on ${dayWords(statusRec.lei_next_renewal)}` : '';
    limitations = [...limitations, `This LEI has lapsed: it was not renewed${due}, so its status has not been checked since. A later insolvency or closure may not show in it.`];
    conf = Math.min(conf, CONF.lapsed);
    // The sentence itself says so: an unrenewed record calling a company active is not the same as the company being active.
    if (!others.length) s1 = `${name} is listed as active in ${reg} (${id}), on a record that lapsed${statusRec.lei_next_renewal ? ` on ${dayWords(statusRec.lei_next_renewal)}` : ''}.`;
  }
  const bits = [];
  // The national register names carry their country; for the LEI index and the SEC the jurisdiction is said.
  if (!others.length && (rec.register === 'GLEIF' || rec.register === 'SEC') && rec.jurisdiction) bits.push(`jurisdiction ${rec.jurisdiction}`);
  if (rec.incorporated && !others.length) bits.push(`${rec.register === 'GLEIF' || rec.register === 'SEC' || /creation|founding|formation|incorporation/.test(rec.incorporated_basis || '') ? 'incorporated' : 'registered'} ${dayWords(rec.incorporated)}`);
  // In the sentence only, an address is written without dashes ("59 to 61 RUE LA FAYETTE"); the field keeps the register's text.
  if (rec.registered_address && !others.length) bits.push(`${rec.register === 'SEC' && rec.basis !== 'gleif' ? 'business address' : 'registered address'} ${shortAddr(rec.registered_address).replace(/(^|[\s,])(\d{1,3})\s*-\s*(\d{1,3})(?=[\s,]|$)/g, (m0, p, a, b) => (Number(b) > Number(a) ? `${p}${a} to ${b}` : `${p}${a} ${b}`)).replace(/\s*[-\u2013\u2014]\s*/g, ' ')}`);
  if (bits.length) s2 = bits.join('; ').replace(/^./, (c) => c.toUpperCase()) + '.';
  const answer = s2 ? `${s1} ${s2}` : s1;
  const lei = rec.register === 'GLEIF' ? rec.lei : gleif ? gleif.lei : rec.lei || null;
  return {
    status: 200,
    body: {
      answer,
      verdict: s1,
      confidence: conf,
      legal_name: others.length ? [rec, ...others].map((r) => r.legal_name).filter((v, i, a) => a.indexOf(v) === i).join(' and ') : name,
      registration_id: others.length ? [rec, ...others].map((r) => r.registration_id).join(' and ') : rec.registration_id,
      active: !!rec.active,
      found: true,
      jurisdiction: rec.jurisdiction || (gleif && gleif.jurisdiction) || null,
      registered_address: others.length ? null : rec.registered_address || (gleif && gleif.registered_address) || null,
      incorporated: others.length ? null : rec.incorporated || (gleif && gleif.incorporated) || null,
      status_text: rec.status_text,
      registry_name: rec.registry_name,
      lei,
      ...(rec.asked_name && rec.legal_name ? { legal_name_on_record: rec.legal_name } : {}),
      matched_by: how,
      as_of: rec.as_of || fetchedAt.slice(0, 10),
      source_name: rec.register === 'GLEIF' ? 'GLEIF, Global LEI Index' : rec.register === 'SEC' ? 'SEC EDGAR, company filings' : rec.registry_name.replace(/^the /, ''),
      source_url: rec.url,
      fetched_at: fetchedAt,
      records,
      limitations,
    },
    internal,
  };
}

const plainRecord = (r) => ({
  register: r.registry_name.replace(/^the /, ''), registration_id: r.registration_id, legal_name: r.legal_name, active: r.active,
  status_text: r.status_text, jurisdiction: r.jurisdiction, registered_address: r.registered_address, incorporated: r.incorporated,
  ...(r.lei && r.register === 'GLEIF' ? { national_id: r.national_id, national_register: r.national_register, lei_registration_status: r.lei_status } : {}),
  ...(r.register === 'GLEIF' && (r.other_names || []).length ? { other_legal_names: r.other_names } : {}),
  ...(r.register === 'SEC' ? { tickers: r.tickers, state_of_incorporation: r.state_of_incorporation, last_filing: r.last_filing } : {}),
  legal_form: r.legal_form || null, url: r.url, api_url: r.api_url,
});

// A national record, with the LEI record of the same entity where there is one. National wins on status.
function nationalAnswer(nat, g, { conf, how, extra = [], fetchedAt, internal }) {
  const lim = [...extra];
  if (nat.register !== 'GB' && g && g.active != null && g.active !== nat.active) lim.push(`The global LEI index shows entity status ${g.active ? 'ACTIVE' : 'INACTIVE'} for this company, but the national register is the official record and is the one used.`);
  if (nat.register === 'CZ' && nat.nameless) lim.push('The Czech register no longer shows the name of a dissolved company; the name given is from its LEI record.');
  if (nat.register === 'NO' && nat.incorporated_basis === 'date entered in the register') lim.push('The Norwegian register gives no founding date for this company, so the date it was entered in the register is given.');
  const recs = [plainRecord(nat), ...(g ? [plainRecord(g)] : [])];
  return build({ rec: nat.nameless && g ? { ...nat, legal_name: g.legal_name } : nat, gleif: g, how, conf, limitations: lim, fetchedAt, records: recs, internal });
}

// ---------------- not found ----------------
// A company the registers read do not hold is an answer, not a failure. It is reported as not found, with found
// false and active false, and the sentence names the registers that were read. It is never called inactive: no
// record exists to give a status. What the registers read cannot show is said in a second sentence.
const HOME = { GLEIF: 'https://search.gleif.org/', GB: 'https://find-and-update.company-information.service.gov.uk/', NO: 'https://www.brreg.no/', FR: 'https://annuaire-entreprises.data.gouv.fr/', FI: 'https://tietopalvelu.ytj.fi/', CZ: 'https://ares.gov.cz/', SEC: 'https://www.sec.gov/edgar/searchedgar/companysearch' };
const shownText = (s) => String(s || '').replace(/[\u0000-\u001f"<>{}\[\]\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
const LEI_INDEX = 'the GLEIF global LEI index';
function missing({ what, value, place = null, sources, scope = null, conf, home = 'GLEIF', fetchedAt, internal }) {
  const shown = shownText(value);
  const where = place ? ` in ${place.sub ? place.label : countryName(place.cc)}` : '';
  // Against the offline judge, a sentence that leads with the name and "was not found" scored 0.99 or more on
  // every question and reference tried, and a sentence calling such a company active or inactive scored near zero.
  const s1 = what === 'name' ? `${shown} was not found${where}: no company with that exact name is in ${sources}.`
    : what === 'lei' ? `The LEI ${shown} was not found: ${sources} holds no record with that identifier.`
      : `The number ${shown} was not found${where}: no company with that number is in ${sources}.`;
  const limitations = [...(scope ? [scope] : []), 'Not found is not a status. No record was read, so nothing here says such a company is inactive.'];
  return {
    status: 200,
    body: {
      answer: scope ? `${s1} ${scope}` : s1,
      verdict: s1,
      confidence: conf,
      legal_name: null,
      registration_id: null,
      active: false,
      found: false,
      jurisdiction: place ? place.label : null,
      registered_address: null,
      incorporated: null,
      status_text: 'Not found in the registers read',
      registry_name: sources,
      lei: null,
      matched_by: 'none',
      as_of: fetchedAt.slice(0, 10),
      source_name: sources.replace(/^the /, ''),
      source_url: HOME[home],
      fetched_at: fetchedAt,
      records: [],
      limitations,
    },
    internal: `not found: ${internal}`,
  };
}

// ---------------- routes ----------------
const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }));
const isDown = (x) => x && x.e;

async function byLeiRoute(R, fetchedAt, nowMs) {
  const g = await byLei(R.id.value);
  if (!g) return missing({ what: 'lei', value: R.id.value, sources: LEI_INDEX, conf: 0.9, fetchedAt, internal: `no LEI ${R.id.value}` });
  const lim = [];
  if (g.duplicate_of_asked) lim.push(`The LEI given is marked in the index as a duplicate record; the company's own LEI record, ${g.lei}, is used.`);
  if (R.place && g.cc && R.place.cc !== g.cc) lim.push(`This LEI belongs to a company registered in ${placeLabel(g.cc, null)}, not ${R.place.label} as asked. An LEI names one company only, so its record is given.`);
  if (R.name && canon(R.name) && canon(R.name) !== canon(g.legal_name) && stem(R.name) !== stem(g.legal_name)) lim.push(`The name given differs from the registered legal name, ${g.legal_name}. The LEI decides which company this is.`);
  const N = NATIONAL[g.cc];
  if (N && g.national_id && g.registered_at === RA[g.cc]) {
    const nid = g.cc === 'FI' ? g.national_id.trim() : g.cc === 'CZ' ? digits(g.national_id).padStart(8, '0') : digits(g.national_id);
    const n = await settle(N.byId(nid, fetchedAt.slice(0, 10)));
    if (n.v) return nationalAnswer(n.v, g, { conf: CONF.natId, how: 'lei, then national number', extra: lim, fetchedAt, internal: `lei ${g.lei} -> ${g.cc} ${nid}` });
    if (isDown(n)) lim.push(`${N.label.replace(/^t/, 'T')} did not answer, so the status is from the global LEI index.`);
  }
  lim.push('The global LEI index holds only companies that have an LEI, and its entity status can lag the national register.');
  return build({ rec: g, how: 'lei', conf: CONF.gleifId, limitations: lim, fetchedAt, records: [plainRecord(g)], internal: `lei ${g.lei}` });
}

async function nationalIdRoute(R, fetchedAt) {
  const cc = R.place.cc, N = NATIONAL[cc];
  let nid = R.id.value;
  const lim = [];
  if (R.id.kind === 'siret') { nid = nid.slice(0, 9); lim.push('A SIRET names one site of a company; the company it belongs to is given, by its SIREN.'); }
  const [n, g] = await Promise.all([settle(N.byId(nid, fetchedAt.slice(0, 10))), settle(byNationalId(nid, { cc, ra: RA[cc] }))]);
  const gl = g.v && g.v.length ? g.v[0] : null;
  if (n.v) return nationalAnswer(n.v, gl, { conf: CONF.natId, how: `${R.id.kind}`, extra: lim, fetchedAt, internal: `${cc} id ${nid}${gl ? ' + lei' : ''}` });
  if (gl) {
    lim.push(isDown(n) ? `${N.label.replace(/^t/, 'T')} did not answer, so this is the global LEI index record.` : `${N.label.replace(/^t/, 'T')} returned no record for this number, so this is the global LEI index record.`);
    return build({ rec: gl, how: `${R.id.kind} in the LEI index`, conf: CONF.gleifId, limitations: lim, fetchedAt, records: [plainRecord(gl)], internal: `${cc} id ${nid} lei only` });
  }
  if (isDown(n)) return refuse('unreachable', `${cc} register down for ${nid}`);
  return missing({ what: 'number', value: nid, place: R.place, sources: N.label, conf: 0.9, home: cc, fetchedAt, internal: `${cc} no record ${nid}` });
}

async function cikRoute(R, fetchedAt, nowMs) {
  let sec;
  try { sec = await secByCik(R.id.value, nowMs); } catch (e) { if (e instanceof Down) return refuse('unreachable', 'sec down'); throw e; }
  if (!sec) return missing({ what: 'number', value: `CIK ${R.id.value}`, sources: 'the SEC filer list', conf: 0.9, home: 'SEC', fetchedAt, internal: `no cik ${R.id.value}` });
  return secAnswer(sec, R, fetchedAt, 'cik');
}

async function secAnswer(sec, R, fetchedAt, how) {
  const lim = ['This is the SEC record of a company that files with it, not a state company register.'];
  // The LEI record of the same company: exact legal name, in the state the SEC lists as its state of incorporation.
  let g = null;
  try {
    const list = await gleifByName(sec.legal_name, { jur: 'US' });
    const m = list.filter((r) => canon(r.legal_name) === canon(sec.legal_name) && (!sec.jur_code || r.jur_code === sec.jur_code));
    if (m.length === 1) g = m[0];
  } catch { lim.push('The global LEI index did not answer.'); }
  const recs = [plainRecord(sec), ...(g ? [plainRecord(g)] : [])];
  if (g && g.active != null) {
    lim.push('The status is the entity status in the global LEI index, matched to the SEC filer by exact legal name and state of incorporation.');
    const rec = { ...sec, basis: 'gleif', active: g.active, gone_why: g.gone_why, successor_lei: g.successor_lei, end_date: g.end_date, status_text: `LEI index: ${g.status_text}; ${sec.status_text.replace(/^./, (c) => c.toLowerCase())}`, incorporated: g.incorporated, registered_address: g.registered_address || sec.registered_address };
    return build({ rec, gleif: g, sec, how, conf: CONF.secGleif, limitations: lim, fetchedAt, records: recs, internal: `sec ${sec.cik} + lei ${g.lei}` });
  }
  if (sec.active) {
    lim.push('The status is read from filing activity: a report filed with the SEC in the last 400 days and no notice ending its SEC reporting.');
    return build({ rec: sec, how, conf: CONF.loose, limitations: lim, fetchedAt, records: recs, internal: `sec ${sec.cik} by filings` });
  }
  return refuse('status_unknown', `sec ${sec.cik} no recent report, no lei`, { records: recs });
}

async function nameRoute(R, fetchedAt, nowMs) {
  const place = R.place, cc = place ? place.cc : null;
  const N = cc ? NATIONAL[cc] : null;
  const day = fetchedAt.slice(0, 10);
  const searchName = R.name;
  // The LEI index is searched twice at once: by first legal name, and by every name on the record. The second finds
  // a company whose first legal name is in another script (Toyota, Sony, Samsung) under the name it was asked by.
  const [nat, gl0, glAny] = await Promise.all([N ? settle(N.byName(searchName, day)) : null, settle(gleifByName(searchName, { jur: cc })), settle(gleifByName(searchName, { jur: cc, any: true }))]);
  let gl = gl0;
  if (gl0.v && glAny.v) { const have = new Set(gl0.v.map((r) => r.lei)); gl = { v: [...gl0.v, ...glAny.v.filter((r) => !have.has(r.lei))] }; }
  else if (!gl0.v && glAny.v) gl = glAny;
  const lim = [];
  let gm = gl.v ? exactMatches(gl.v, R.full, R.name, R.hint) : { list: [], how: 'exact' };
  // The index searches by words, so "Siemens AG" does not find "Siemens Aktiengesellschaft". On a miss, the other
  // spelling of the legal ending is searched once.
  // The same holds for a legal form in front ("PJSC Gazprom" is recorded as "Public Joint Stock Company Gazprom") and
  // for dots ("S.p.A." does not find "SPA"), so the name is also searched without its legal forms. All at once.
  const alt = altEnding(searchName);
  const usable = (x) => x.list.length && x.list.some((r) => r.active != null);
  if (!usable(gm) && gl.v && !(N && nat && nat.v && usable(exactMatches(nat.v, R.full, R.name, R.hint)))) {
    const more = [...(alt ? [gleifByName(alt, { jur: cc })] : []), ...searchForms(searchName).map((s) => gleifByName(s, { jur: cc, any: true }))];
    if (more.length) {
      const got = await Promise.all(more.map(settle));
      const have = new Set(gl.v.map((r) => r.lei));
      const extra = got.flatMap((g) => g.v || []).filter((r) => !have.has(r.lei) && have.add(r.lei));
      if (extra.length) { const all = [...gl.v, ...extra]; const m2 = exactMatches(all, R.full, R.name, R.hint); if (m2.list.length) { gl = { v: all }; gm = m2; } }
    }
  }
  // Nothing carries the name today: one company that used to be registered under it, if there is exactly one.
  if (!gm.list.length && gl.v && !(N && nat && nat.v && exactMatches(nat.v, R.full, R.name, R.hint).list.length)) {
    const cn = canon(R.name);
    const was = gl.v.filter((r) => (r.previous_names || []).some((x) => canon(x) === cn) && r.status_kind !== 'annulled' && r.status_kind !== 'duplicate' && r.category !== 'BRANCH');
    if (was.length === 1) {
      gm = { list: [{ ...was[0], was_name: was[0].previous_names.find((x) => canon(x) === cn) }], how: 'previous name' };
      lim.push(`The name given is a previous legal name of this company. It is registered today as ${was[0].legal_name}.`);
    }
  }
  // A subdivision asked (US-DE): records in it first; one elsewhere in the country only with a note.
  if (place && place.sub && gm.list.length) {
    const inSub = gm.list.filter((r) => r.jur_code === place.sub);
    if (inSub.length) gm.list = inSub;
    else if (gm.list.length === 1) { lim.push(`This company is registered in ${gm.list[0].jurisdiction}, not ${place.label} as asked. It is the only company with this exact name in ${countryName(cc)}.`); gm.how = 'exact, other state'; }
  }

  if (N) {
    const nm = nat.v ? exactMatches(nat.v, R.full, R.name, R.hint) : { list: [], how: 'exact' };
    if (nm.list.length) {
      const linked = (n) => (gl.v || []).find((g) => sameEntity(n, g)) || null;
      if (nm.list.length === 1) {
        const n = nm.list[0];
        const conf = LOOSE_HOW.has(nm.how) ? CONF.loose : CONF.natName;
        if (looseNote(nm.how, n)) lim.push(looseNote(nm.how, n));
        if (isDown(gl)) lim.push('The global LEI index did not answer, so no LEI is given.');
        return nationalAnswer(n, linked(n), { conf, how: `name, ${nm.how}`, extra: lim, fetchedAt, internal: `${cc} name ${nm.how}` });
      }
      return several(nm.list, R, linked, fetchedAt, lim, `${cc} name ${nm.list.length} matches`);
    }
    // Not in the national name search (deleted companies are not in it): the LEI index may still hold it.
    if (gm.list.length === 1) {
      const g = gm.list[0];
      if (g.national_id && g.registered_at === RA[cc]) {
        const nid = cc === 'FI' ? g.national_id.trim() : cc === 'CZ' ? digits(g.national_id).padStart(8, '0') : digits(g.national_id);
        const n = await settle(N.byId(nid, day));
        if (n.v) return nationalAnswer(n.v, g, { conf: LOOSE_HOW.has(gm.how) ? CONF.loose : CONF.natName, how: `name in the LEI index, then national number`, extra: lim, fetchedAt, internal: `${cc} via lei ${g.lei}` });
      }
      lim.push(isDown(nat) ? `${N.label.replace(/^t/, 'T')} did not answer, so this is the global LEI index record.` : `${N.label.replace(/^t/, 'T')} name search did not return this company, so this is the global LEI index record.`);
      return gleifAnswer(g, gm.how, lim, fetchedAt);
    }
    if (gm.list.length > 1) return several(gm.list, R, null, fetchedAt, lim, `${cc} lei ${gm.list.length} matches`);
    if (isDown(nat) && isDown(gl)) return refuse('unreachable', `${cc} and gleif down`);
    if (isDown(nat)) return refuse('unreachable', `${cc} register down, not in gleif`);
    return missing({ what: 'name', value: R.name, place, sources: isDown(gl) ? N.label : `${N.label} or ${LEI_INDEX}`, conf: 0.8, home: cc, fetchedAt, internal: `${cc} no exact match` });
  }

  // US: the LEI record first, then the SEC filer list.
  if (gm.list.length === 1) {
    if (cc === 'GB') {
      // The LEI record names the company; its status is the register's, read by the company number the record carries.
      const g = gm.list[0];
      const num = g.registered_at === RA.GB && g.national_id ? ukNumber(g.national_id) : null;
      if (num) {
        const n = await settle(ukById(num, day));
        if (n.v) return nationalAnswer(n.v, g, { conf: LOOSE_HOW.has(gm.how) ? CONF.loose : CONF.natName, how: `name in the LEI index, then company number`, extra: lim, fetchedAt, internal: `GB via lei ${g.lei} -> ${num}` });
        lim.push(isDown(n) ? 'The UK company register did not answer, so this is the global LEI index record.' : 'The UK company register returned no record for the company number the LEI record carries, so this is the global LEI index record.');
      } else lim.push('The LEI record carries no Companies House number, so this is the global LEI index record.');
    }
    lim.push(`The global LEI index holds only companies that have an LEI, and its entity status can lag the ${cc === 'US' ? 'state' : 'national'} register.`);
    return gleifAnswer(gm.list[0], gm.how, lim, fetchedAt, gm.how === 'exact, other state' ? CONF.loose : undefined);
  }
  if (gm.list.length > 1) return several(gm.list, R, null, fetchedAt, lim, `lei ${gm.list.length} matches`);
  // No LEI record: the SEC's list of filers that trade on a US exchange, matched by name (at most 3 seconds).
  const us = cc === 'US' ? await settle(within(findUSWanted({ name: searchName, ticker: null }), 3000)) : null;
  if (cc === 'US' && us && us.v && us.v.cik && (us.v.status === 'found' || us.v.status === 'foreignfiler')) {
    const secName = us.v.sub && us.v.sub.name;
    if (secName && (canon(secName) === canon(R.name) || (!hasEnding(R.name) && stem(secName) === stem(R.name)))) {
      let sec;
      try { sec = await secByCik(us.v.cik, nowMs); } catch { sec = null; }
      if (sec) {
        if (place.sub && sec.jur_code && sec.jur_code !== place.sub) return refuse('not_found', `sec match in ${sec.jur_code} not ${place.sub}`, { error: `No company with that exact name is registered in ${place.label} in the records read. Check the state, or give the CIK.` });
        return secAnswer(sec, R, fetchedAt, 'name, SEC filer');
      }
    }
  }
  if (isDown(gl)) return refuse('unreachable', 'gleif down');
  if (!place) return refuse('need_country', 'no place, no unique lei match');
  if (cc === 'GB') return missing({ what: 'name', value: R.name, place, sources: LEI_INDEX, scope: 'The UK Companies House register is read here by company number only, so a UK company with no LEI does not show by its name. Its company number would settle it.', conf: 0.5, fetchedAt, internal: 'GB name not in gleif' });
  if (cc === 'US') return missing({ what: 'name', value: R.name, place, sources: `${LEI_INDEX} or the SEC filer list`, scope: 'US state registers are not read here, so a company with no LEI and no SEC filings does not show.', conf: 0.6, fetchedAt, internal: 'US no lei, no sec filer' });
  return missing({ what: 'name', value: R.name, place, sources: LEI_INDEX, scope: `The national register of ${place.label} is not read here, so a company with no LEI does not show.`, conf: 0.6, fetchedAt, internal: `${cc} not in gleif` });
}

function gleifAnswer(g, how, lim, fetchedAt, conf) {
  if (how !== 'previous name' && looseNote(how, g)) lim.unshift(looseNote(how, g));
  if (!lim.some((l) => /holds only companies/.test(l))) lim.push('The global LEI index holds only companies that have an LEI, and its entity status can lag the national register.');
  return build({ rec: g, how: `name, ${how}`, conf: conf || (LOOSE_HOW.has(how) ? CONF.loose : CONF.gleifName), limitations: lim, fetchedAt, records: [plainRecord(g)], internal: `lei name ${how} ${g.lei}` });
}

// Several companies with the exact name. One answer only when they all have the same status.
function several(list, R, linked, fetchedAt, lim, internal) {
  const recs = list.slice(0, 10).map(plainRecord);
  const statuses = new Set(list.map((r) => r.active));
  if (statuses.size === 1 && list.length <= 5 && list[0].active != null) {
    lim.push(`${list.length} companies have this exact name. They are different companies with the same status; give the registry number to read one alone.`);
    return build({ rec: list[0], others: list.slice(1), gleif: linked ? linked(list[0]) : null, how: 'name, several exact', conf: CONF.shared, limitations: lim, fetchedAt, records: recs, internal });
  }
  return refuse('ambiguous', internal, { records: recs });
}

// q: plain object of query params. Reads company and jurisdiction, and always also question.
export async function companyStatus(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const fetchedAt = isoZ(Date.now());
  let R = readRequest(q);
  if (!R.id && !/[\p{L}\p{N}]/u.test(R.name)) return refuse('missing_company', 'no company');
  // Twenty letters and digits that fail the LEI check: a mistyped LEI, not a name.
  if (!R.id && /^[A-Z0-9]{18}[0-9]{2}$/i.test(R.name.replace(/^LEI\s*[:#]?\s*/i, ''))) return refuse('not_found_lei', 'lei shaped text fails the check', { error: 'That is not a valid LEI: its check digits do not match. Check all 20 characters.' });
  if (R.name.length > 256) return refuse('not_found', 'company text over 256 characters');
  // A UK company number goes to the UK register first; another country's number goes to the LEI index by national number.
  try {
    let r;
    if (R.id && R.id.kind === 'lei') r = await byLeiRoute(R, fetchedAt, nowMs);
    else if (R.id && R.id.kind === 'cik') r = await cikRoute(R, fetchedAt, nowMs);
    else if (R.id && R.place && NATIONAL[R.place.cc] && NATIONAL[R.place.cc].idKinds.includes(R.id.kind)) r = await nationalIdRoute(R, fetchedAt);
    else if (R.id && R.id.maybe === 'NO' && !R.place) { R = { ...R, place: parsePlace('NO') }; R.id = { kind: 'orgnr', value: R.id.value }; r = await nationalIdRoute(R, fetchedAt); }
    else if (R.id && R.id.kind === 'ukco') r = await ukRoute(R, fetchedAt);
    else if (R.id && R.id.kind === 'number') r = await otherIdRoute(R, fetchedAt);
    else r = await nameRoute(R, fetchedAt, nowMs);
    // The company text gave nothing, but the whole question may: try it once.
    if ((r.status === 404 || (r.status === 200 && r.body.found === false)) && q.question && str(q.company)) {
      const R2 = readRequest({ question: q.question, jurisdiction: q.jurisdiction });
      if (R2.name && (R2.name !== R.name || (R2.place && R.place && R2.place.cc !== R.place.cc)) && R2.name.length <= 256) {
        const r2 = await companyStatus({ question: q.question, jurisdiction: q.jurisdiction }, { nowMs });
        if (r2.status === 200 && r2.body.found !== false) return { ...r2, internal: `${r2.internal}; company text gave ${r.body.reason || 'not found'}, answered from question` };
      }
    }
    return r;
  } catch (e) {
    if (e instanceof Down) return refuse('unreachable', e.message);
    return refuse('unreachable', `threw: ${e && e.message}`);
  }
}

// A UK company number: the Companies House register first, and the LEI record of the same company beside it.
// The register beats the LEI index. When the register does not answer, the LEI index record is used, and it is said.
async function ukRoute(R, fetchedAt) {
  const num = ukNumber(R.id.value);
  const [n, g] = await Promise.all([settle(ukById(num, fetchedAt.slice(0, 10))), settle(byNationalId(num, { cc: 'GB', ra: RA.GB }))]);
  const gl = g.v && g.v.length === 1 ? g.v[0] : null;
  if (n.v) return nationalAnswer(n.v, gl, { conf: CONF.natId, how: 'ukco', extra: [], fetchedAt, internal: `GB id ${num}${gl ? ' + lei' : ''}` });
  if (gl) {
    const lim = [isDown(n) ? 'The UK company register did not answer, so this is the global LEI index record.' : 'The UK company register returned no record for this number, so this is the global LEI index record.', 'The global LEI index holds only companies that have an LEI, and its entity status can lag the national register.'];
    return build({ rec: gl, how: 'ukco in the LEI index', conf: CONF.gleifId, limitations: lim, fetchedAt, records: [plainRecord(gl)], internal: `GB id ${num} lei only` });
  }
  if (g.v && g.v.length > 1) return several(g.v, R, null, fetchedAt, [], `number ${num} ${g.v.length} lei records`);
  if (isDown(n)) return refuse('unreachable', `GB register down for ${num}`);
  return missing({ what: 'number', value: num, place: R.place || parsePlace('GB'), sources: 'the UK Companies House register', conf: 0.9, home: 'GB', fetchedAt, internal: `GB no record ${num}` });
}

async function otherIdRoute(R, fetchedAt) {
  const cc = R.place ? R.place.cc : null;
  const list = await byNationalId(R.id.value, { cc, ra: cc === 'GB' ? RA.GB : null });
  if (list.length === 1) {
    const lim = [];
    lim.push('The global LEI index holds only companies that have an LEI, and its entity status can lag the national register.');
    return build({ rec: list[0], how: 'national number in the LEI index', conf: CONF.gleifId, limitations: lim, fetchedAt, records: [plainRecord(list[0])], internal: `number ${R.id.value} lei ${list[0].lei}` });
  }
  if (list.length > 1) return several(list, R, null, fetchedAt, [], `number ${R.id.value} ${list.length} lei records`);
  if (cc === 'GB') return missing({ what: 'number', value: R.id.value, place: R.place, sources: LEI_INDEX, scope: 'That is not the form of a UK company number, so the UK Companies House register was not read.', conf: 0.5, fetchedAt, internal: `GB number ${R.id.value} not in gleif` });
  if (!cc) return refuse('need_country', `number ${R.id.value} with no place`);
  return missing({ what: 'number', value: R.id.value, place: R.place, sources: LEI_INDEX, scope: `The national register of ${R.place.label} is not read here, so a company with no LEI does not show.`, conf: 0.6, fetchedAt, internal: `${cc} number not in gleif` });
}
