// Company names and identifiers.
// Two names are the same company name only when they are equal after folding case, accents and punctuation and
// writing the usual legal endings one way (Limited and Ltd, Corporation and Corp, Aktiengesellschaft and AG, S.A. and SA).
// A legal form written in front of the name or after it is the same legal form ("PJSC Gazprom" and "Gazprom PJSC",
// "AB Volvo" and "Aktiebolaget Volvo"). Nothing looser is ever treated as the same name.
import { fold } from './places.mjs';

const ENDING_PHRASES = [
  ['public joint stock company', 'pjsc'], ['open joint stock company', 'ojsc'], ['closed joint stock company', 'cjsc'], ['joint stock company', 'jsc'],
  ['spolka z ograniczona odpowiedzialnoscia', 'sp zoo'], ['spolka akcyjna', 'sa'], ['anonim sirketi', 'as'], ['societa per azioni', 'spa'],
  ['societa a responsabilita limitata', 'srl'], ['sociedade anonima', 'sa'], ['sociedad limitada', 'sl'], ['societas europaea', 'se'],
  ['kommanditgesellschaft auf aktien', 'kgaa'], ['aktiebolaget', 'ab'], ['aktiebolag', 'ab'], ['aktieselskab', 'as'], ['kabushiki kaisha', 'kk'],
  ['nyilvanosan mukodo reszvenytarsasag', 'nyrt'], ['zartkoruen mukodo reszvenytarsasag', 'zrt'], ['korlatolt felelossegu tarsasag', 'kft'],
  ['public company limited', 'pcl'], ['berhad', 'bhd'], ['sendirian', 'sdn'], ['proprietary', 'pty'], ['private', 'pvt'], ['pte', 'pvt'],
  ['pao', 'pjsc'], ['oao', 'ojsc'], ['zao', 'cjsc'], ['ooo', 'llc'],
  ['public limited company', 'plc'], ['limited liability company', 'llc'], ['limited liability partnership', 'llp'], ['limited partnership', 'lp'],
  ['societe anonyme', 'sa'], ['sociedad anonima', 'sa'], ['societe par actions simplifiee', 'sas'], ['societe a responsabilite limitee', 'sarl'],
  ['aktiengesellschaft', 'ag'], ['gesellschaft mit beschrankter haftung', 'gmbh'], ['allmennaksjeselskap', 'asa'], ['aksjeselskap', 'as'],
  ['akciova spolecnost', 'as'], ['spolecnost s rucenim omezenym', 'sro'], ['julkinen osakeyhtio', 'oyj'], ['osakeyhtio', 'oy'],
  ['naamloze vennootschap', 'nv'], ['besloten vennootschap', 'bv'], ['incorporated', 'inc'], ['corporation', 'corp'], ['limited', 'ltd'], ['company', 'co'],
];
export const ENDINGS = new Set(['plc', 'llc', 'llp', 'lp', 'sa', 'sas', 'sarl', 'ag', 'gmbh', 'asa', 'as', 'sro', 'oy', 'oyj', 'abp', 'nv', 'bv', 'inc', 'corp', 'ltd', 'co', 'ab', 'se', 'spa', 'srl', 'kg', 'aps', 'ks', 'ans', 'da', 'nuf', 'sl', 'pte', 'pty', 'bhd', 'sdn', 'kk', 'cv', 'ltda', 'sca', 'scs', 'snc', 'eurl', 'sasu', 'pc', 'pllc',
  'pjsc', 'ojsc', 'cjsc', 'jsc', 'uab', 'sia', 'tbk', 'nyrt', 'zrt', 'kft', 'kgaa', 'pcl', 'pvt', 'sab', 'sp', 'zoo', 'publ']);
// Legal forms that some countries write in front of the name (Russia, Sweden, the Baltics, Indonesia).
const FRONT_FORMS = new Set(['pjsc', 'ojsc', 'cjsc', 'jsc', 'llc', 'ab', 'uab', 'sia', 'as', 'pt', 'sa', 'nv', 'kk']);

// Folded words, single letters run together ("S.A." and "SA", "P.L.C." and "PLC"), endings written one way.
export function canon(name) {
  let s = fold(name).replace(/&/g, ' and ').replace(/['\u2019`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  // Runs of single letters become one word: "s a" -> "sa", "a s" -> "as". A lone initial before a long word stays.
  const out = [];
  let run = '';
  for (const w of s.split(' ').filter(Boolean)) {
    if (w.length === 1 && /[a-z]/.test(w)) { run += w; continue; }
    if (run) { out.push(run); run = ''; }
    out.push(w);
  }
  if (run) out.push(run);
  s = ' ' + out.join(' ') + ' ';
  for (const [a, b] of ENDING_PHRASES) s = s.replace(new RegExp(` ${a} `, 'g'), ` ${b} `);
  s = s.trim().replace(/^the /, '');
  return s;
}
// The name without its trailing legal endings: "apple inc" -> "apple".
export function stem(name) {
  const w = canon(name).split(' ');
  while (w.length > 1 && ENDINGS.has(w[w.length - 1])) w.pop();
  return w.join(' ');
}
// The name without any legal form, in front or after, and the forms it carried: "PJSC Gazprom" and "Gazprom PJSC"
// both give core "gazprom" with forms "pjsc".
export function formKey(name) {
  const w = canon(name).split(' ').filter(Boolean);
  const forms = [];
  while (w.length > 1 && FRONT_FORMS.has(w[0])) forms.push(w.shift());
  while (w.length > 1 && ENDINGS.has(w[w.length - 1])) forms.push(w.pop());
  return { core: w.join(' '), forms: forms.sort().join(' ') };
}
// The same name with the same legal form, written in another place.
export function sameMoved(a, b) {
  const x = formKey(a), y = formKey(b);
  return !!x.core && x.core === y.core && !!x.forms && x.forms === y.forms;
}
// Words a short name can never be: a record that ends in one of these is another body, not the company.
export const NOT_A_SHORT_NAME = new Set(['trust', 'fund', 'funds', 'pension', 'scheme', 'plan', 'branch', 'foundation', 'estate', 'superannuation', 'holdings', 'holding', 'group', 'international', 'services', 'finance', 'capital', 'bank', 'insurance']);
export const hasEnding = (name) => { const w = canon(name).split(' '); return w.length > 1 && ENDINGS.has(w[w.length - 1]); };
export const sameName = (a, b) => !!a && !!b && canon(a) === canon(b);

// The same name with its legal ending written the other way ("Siemens AG" -> "Siemens Aktiengesellschaft"), or null.
const ALT = { ag: 'Aktiengesellschaft', aktiengesellschaft: 'AG', ltd: 'Limited', limited: 'Ltd', corp: 'Corporation', corporation: 'Corp', inc: 'Incorporated', incorporated: 'Inc', co: 'Company', company: 'Co', plc: 'Public Limited Company', llc: 'Limited Liability Company', sa: 'Société Anonyme', gmbh: 'Gesellschaft mit beschränkter Haftung', asa: 'Allmennaksjeselskap', as: 'Aksjeselskap', oyj: 'Julkinen osakeyhtiö', oy: 'Osakeyhtiö' };
// A legal form that is searched spelled out when it was given short and in front or at the end ("PJSC Gazprom").
const SPELL_FRONT = { pjsc: 'Public Joint Stock Company', ojsc: 'Open Joint Stock Company', cjsc: 'Closed Joint Stock Company', jsc: 'Joint Stock Company', ab: 'Aktiebolaget' };
// Other ways to search the same name: without its legal forms, and with the form spelled out in front.
export function searchForms(name) {
  const k = formKey(name), out = [];
  if (k.core && k.core !== canon(name)) out.push(k.core);
  for (const f of k.forms.split(' ')) if (SPELL_FRONT[f]) out.push(`${SPELL_FRONT[f]} ${k.core}`);
  return out;
}
export function altEnding(name) {
  const m = String(name || '').trim().match(/^(.*\S)[\s,]+([A-Za-z.]+)$/);
  if (!m) return null;
  const last = m[2].toLowerCase().replace(/\./g, '');
  return ALT[last] ? `${m[1]} ${ALT[last]}` : null;
}

// ---- identifiers ----
// LEI: 20 characters, ISO 17442, checked with ISO 7064 mod 97.
export function leiValid(s) {
  if (!/^[A-Z0-9]{18}[0-9]{2}$/.test(s)) return false;
  let r = 0;
  for (const ch of s) {
    const v = /[0-9]/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of v) r = (r * 10 + Number(d)) % 97;
  }
  return r === 1;
}
export function findLei(text) {
  for (const m of String(text || '').toUpperCase().matchAll(/(?<![A-Z0-9])([A-Z0-9]{18}[0-9]{2})(?![A-Z0-9])/g)) if (leiValid(m[1])) return m[1];
  return null;
}
// Norwegian organisation number: 9 digits, mod 11 with weights 3 2 7 6 5 4 3 2.
export function orgnrValid(d) {
  if (!/^\d{9}$/.test(d)) return false;
  const w = [3, 2, 7, 6, 5, 4, 3, 2];
  const s = w.reduce((a, x, i) => a + x * +d[i], 0);
  const c = 11 - (s % 11);
  return (c === 11 ? 0 : c) === +d[8] && c !== 10;
}
// French SIREN (9 digits) and SIRET (14 digits): Luhn. La Poste SIRETs are an exception and are let through.
export function luhn(d) {
  let s = 0;
  for (let i = 0; i < d.length; i++) { let x = +d[d.length - 1 - i]; if (i % 2) { x *= 2; if (x > 9) x -= 9; } s += x; }
  return s % 10 === 0;
}
// Finnish business ID: 7 digits, a dash, a check digit (mod 11 with weights 7 9 10 5 8 4 2).
export function ytunnusValid(s) {
  const m = String(s).match(/^(\d{6,7})-(\d)$/);
  if (!m) return false;
  const d = m[1].padStart(7, '0');
  const w = [7, 9, 10, 5, 8, 4, 2];
  const r = w.reduce((a, x, i) => a + x * +d[i], 0) % 11;
  if (r === 1) return false;
  return (r === 0 ? 0 : 11 - r) === +m[2];
}
// Czech company number (ICO): 8 digits, mod 11 with weights 8 down to 2.
export function icoValid(d) {
  if (!/^\d{8}$/.test(d)) return false;
  const s = [8, 7, 6, 5, 4, 3, 2].reduce((a, x, i) => a + x * +d[i], 0);
  const c = (11 - (s % 11)) % 10;
  return c === +d[7];
}

// The identifier in a company text, read for the given country. -> { kind, value } or null.
// kind: lei, cik, orgnr (NO), siren, siret (FR), ytunnus (FI), ico (CZ), ukco (GB company number), number (other).
export function findId(text, cc) {
  const t = String(text || '').trim();
  const lei = findLei(t);
  if (lei) return { kind: 'lei', value: lei };
  const cikM = t.match(/\bCIK\s*(?:no\.?|number|#)?\s*[:#]?\s*(\d{1,10})\b/i);
  if (cikM) return { kind: 'cik', value: cikM[1].padStart(10, '0') };
  const fi = t.match(/(?<!\d)(\d{7}-\d)(?!\d)/);
  if (fi && ytunnusValid(fi[1]) && (!cc || cc === 'FI')) return { kind: 'ytunnus', value: fi[1] };
  // The whole text is a number (spaces, dots and dashes allowed inside), or a number follows a word such as "number".
  const bare = t.replace(/^(?:(?:company|registration|organi[sz]ation|org|business|reg|registry|register|file|siren|siret|ico|i[cč]o|cik|y-tunnus|crn)\.?\s*)+(?:no\.?|nr\.?|number|id|#)?\s*[:#]?\s*/i, '');
  const compact = bare.replace(/[\s.\-]/g, '');
  const whole = /^[A-Za-z]{0,2}\d{5,14}$/.test(compact) && compact.length <= 14 ? compact : null;
  const inside = (t.match(/(?:number|no\.?|nr\.?|org\.?\s*nr|siren|siret|i[cč]o|reg(?:istration)?\s*(?:no|number)?)\s*[:#]?\s*([A-Za-z]{0,2}[\d\s.]{5,20}\d)/i) || [])[1];
  const n = whole || (inside ? inside.replace(/[\s.]/g, '') : null);
  if (!n) return null;
  if (cc === 'US' && /^\d{1,10}$/.test(n)) return { kind: 'cik', value: n.padStart(10, '0') };
  if (cc === 'NO' && orgnrValid(n)) return { kind: 'orgnr', value: n };
  if (cc === 'FR' && /^\d{9}$/.test(n)) return { kind: 'siren', value: n };
  if (cc === 'FR' && /^\d{14}$/.test(n)) return { kind: 'siret', value: n };
  if (cc === 'CZ' && /^\d{1,8}$/.test(n) && n.length >= 6) return { kind: 'ico', value: n.padStart(8, '0') };
  if (cc === 'GB' && /^(?:[A-Z]{1,2}\d{6,7}|\d{6,8})$/i.test(n) && (n.length === 8 || /^\d+$/.test(n))) return { kind: 'ukco', value: /^\d+$/.test(n) ? n.padStart(8, '0') : n.toUpperCase() };
  // A prefix only the UK register uses (Scotland, Northern Ireland, LLPs) says where the number is from.
  if (!cc && /^(?:SC|NI|OC|SO|NC|SL|SE|RC|NP|NZ)\d{6}$/i.test(n)) return { kind: 'ukco', value: n.toUpperCase() };
  if (!cc) {
    if (orgnrValid(n)) return { kind: 'number', value: n, maybe: 'NO' };
    return { kind: 'number', value: n };
  }
  return { kind: 'number', value: n };
}
