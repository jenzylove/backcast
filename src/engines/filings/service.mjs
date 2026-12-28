// Regulatory filing count for a company, product or concern over a period.
// A company (name, ticker or CIK) is counted from SEC EDGAR: every filing listed under that filer whose
// filing date falls in the window, or only the forms asked for (amendments only when asked).
// Anything that is not an SEC filer (a product, a topic, a concern) is counted from the US Federal Register:
// documents whose text matches the words, by publication date. The two sources are never mixed, and a
// request that names an SEC form or a CIK never moves to the Federal Register.
import { parsePeriod, findPeriodIn, isLatestWord } from './period.mjs';
import { findFiler, knownAs, listedNamesake, submissions, filingsIn, newestRow, formWords, INDEX_URL, SUB_URL, BROWSE_URL, MAX_HISTORY_FILES } from './sec.mjs';
import { ftsGet, ftsUrl, pageUrl as ftsPage, exactTotal, formTotal, listHits, itemFilings, itemFilingsExact, FTS_START } from './fts.mjs';
import { frSearch, pageUrl as frPage, FR_CEILING, FR_LIST } from './fedreg.mjs';

const LIST_CAP = 100;
// Confidence, fixed by the kind of source and match (never by feel):
//   SEC filing list read in full, filer given by CIK, ticker or exact name  0.95
//   SEC filing list read in full, filer found by the start of its name      0.9
//   Federal Register word search (a match is not proof of the subject)     0.85
//   SEC full text search, a form total, or every Form 8-K in the window read 0.9
//   SEC full text search, item list found through the item number           0.85
//   SEC full text search, item list found through the phrase "Item X"       0.8
//   SEC full text search, documents that contain a phrase                    0.7
// Taken off when a default was used (never by feel):
//   no usable period was given, so the last 12 months were taken            minus 0.1
//   several filers fit the name and the best one was taken                  minus 0.15
const CONF = { sec: 0.95, secLoose: 0.9, fr: 0.85, fts: 0.9, ftsNumber: 0.85, ftsPhrase: 0.8, ftsDocs: 0.7 };
const MINUS = { defaultPeriod: 0.1, severalFilers: 0.15 };
const fin = (c) => Math.max(0.1, Math.round(c * 100) / 100);

const REFUSAL = {
  missing_entity: [400, 'Name a company, ticker, CIK, product or concern to search, for example Apple, TSLA 8-K or lithium batteries.'],
  missing_period: [400, 'Say which period to search, for example last 12 months or 2024.'],
  bad_period: [400, 'Give the period as a year, a quarter, a date range or a rolling window, for example 2024, 2024-Q3, 2024-01-01 to 2024-03-31 or last 12 months.'],
  too_early: [404, 'Electronic filing records start in 1994, so ask for a period from 1994 to today.'],
  future_period: [404, 'That period has not started yet, so there are no filings to count. Ask for a period that has begun.'],
  unknown_filer: [404, 'No SEC filer matches that name. Give the exact company name, its ticker or its SEC CIK number.'],
  unknown_cik: [404, 'SEC has no filer with that CIK number. Check the number and ask again.'],
  ambiguous_entity: [404, 'That name matches more than one SEC filer. Give the full company name, its ticker or its CIK.'],
  too_many_files: [404, 'That period reaches further back into this company\'s filing history than one answer reads. Ask for a shorter period.'],
  too_many_matches: [404, 'The Federal Register search found 10,000 or more matching documents, which is more than it counts. Use more specific words or a shorter period.'],
  unreachable: [503, 'The filing source did not respond. Please try again shortly.'],
};
const refuse = (reason, internal, sentence) => { const [status, error] = REFUSAL[reason]; return { status, body: { error: sentence || error, reason }, internal }; };

const group = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const isoZ = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
// SEC files many names in capitals. Short words stay in capitals as initials (IBM, AT&T, US) unless they are
// plain words; a few spellings people know are restored (JPMorgan, McDonalds, McKesson).
const PLAIN_SHORT = /^(ONE|NEW|AIR|OIL|GAS|SUN|SEA|BAY|BIG|RED|TOP|ALL|CAR|BOX|FOX|KEY|NET|PAY|SKY|TWO|WAY|WEB|OLD|TEN|SIX|ART|ICE|INN|PET|TOY|VAN|ZOO)$/;
const niceSec = (n) => {
  const s = String(n || '').replace(/\s*\/[A-Z]{1,4}\/?\s*$/, '').replace(/\/+$/, '').replace(/\s+/g, ' ').trim();
  if (s !== s.toUpperCase()) return s;
  return s.split(' ').map((w, i) => {
    const bare = w.replace(/[.,]/g, '');
    if (i > 0 && /^(OF|AND|THE|DE|FOR)$/.test(bare)) return w.toLowerCase();
    if (bare === 'JPMORGAN') return w.replace('JPMORGAN', 'JPMorgan');
    if (/^MC[A-Z]{3,}$/.test(bare)) return 'Mc' + w[2] + w.slice(3).toLowerCase();
    return /^(CORP|INC|CO|COM|LTD|PLC|LLC|LP)$/.test(bare) || PLAIN_SHORT.test(bare) || w.replace(/[^A-Z]/g, '').length > 3 ? w[0] + w.slice(1).toLowerCase() : w;
  }).join(' ');
};

// ---------- reading the entity ----------
// Legal form words: a text that carries one names a company, so it is never searched as a concern.
const COMPANY_WORD = /\b(?:inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|l\.l\.c|lp|l\.p|n\.v|s\.a|bancorp)\b\.?/i;
const FR_PREFIX = /^\s*(?:the\s+)?(?:u\.?s\.?\s+)?federal register\s*(?:search\s*)?[:\-\u2013\u2014]?\s*/i;
const FR_ANY = /\bfederal register\b/i;
const SEC_ANY = /\b(?:SEC|EDGAR)\b/;
// Known form codes, longest first. A trailing /A asks for the amendment form itself.
const FORM_CODE = /(?<![A-Za-z0-9-])(10-K405|10-KT|10-K|10-QT|10-Q|8-K|20-F|40-F|6-K|11-K|S-11|S-1|S-3|S-4|S-8|F-1|F-3|F-4|N-CSR|N-PORT|424B[1-8]|13F-HR|13F-NT|13F|DEF\s?14A|DEFA14A|PRE\s?14A|SC\s?13D|SC\s?13G|SCHEDULE\s+13D|SCHEDULE\s+13G|FWP|CORRESP|8-A12B)(\/A)?(?![A-Za-z0-9-])/gi;
const FORM_WORD = /\bforms?\s+(3|4|5|144|D|[0-9]{1,3}-[A-Z0-9]{1,4}|[A-Z]{1,3}-[0-9]{1,2})(\/A)?s?(?![A-Za-z0-9-])/gi;
const KIND_WORDS = [
  [/\bannual reports?\b/i, ['10-K', '20-F', '40-F'], 'annual reports'],
  [/\bquarterly reports?\b/i, ['10-Q'], 'quarterly reports'],
  [/\bcurrent reports?\b/i, ['8-K', '6-K'], 'current reports'],
  [/\bproxy(?:\s+statements?)?\b/i, ['DEF 14A'], 'proxy statements'],
  [/\binsider\s+(?:trades?|trading|transactions?)(?:\s+(?:reports?|filings?|forms?))?\b/i, ['4'], 'insider trade reports'],
];
function canonForm(f) {
  let x = f.toUpperCase().replace(/\s+/g, ' ').trim();
  x = x.replace(/^DEF ?14A/, 'DEF 14A').replace(/^PRE ?14A/, 'PRE 14A').replace(/^SC ?13([DG])/, 'SC 13$1').replace(/^SCHEDULE 13([DG])/, 'SC 13$1');
  if (x === '13F') x = '13F-HR';
  return x;
}
// Names SEC used before and after its 2025 renaming of the ownership schedules count as the same form.
function formSet(forms, withAmend) {
  const s = new Set();
  for (const f of forms) {
    const alts = /^SC 13[DG]/.test(f) ? [f, f.replace(/^SC /, 'SCHEDULE ')] : [f];
    for (const a of alts) { s.add(a); if (withAmend && !/\/A$/.test(a)) s.add(a + '/A'); }
  }
  return s;
}

export function parseEntity(raw, extraText = '') {
  let s = String(raw || '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim();
  const out = { source: null, cik: null, item: null, assumedForm: false, forms: [], kindLabel: null, withAmend: false, tickerHint: null, companyWord: false, text: '', term: '' };
  if (FR_PREFIX.test(s) && /federal register/i.test(s)) { out.source = 'fr'; s = s.replace(FR_PREFIX, ''); }
  else if (FR_ANY.test(s + ' ' + extraText) && !SEC_ANY.test(s)) out.source = 'fr';
  // Identifiers people append: LEI codes are dropped, a CIK is used as given.
  s = s.replace(/\bLEI\s*[:#]?\s*[A-Z0-9]{20}\b/gi, ' ').replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{18}\d{2}\b/g, ' ');
  const cikM = /\bCIK\s*(?:no\.?|number|#)?\s*[:#]?\s*(\d{1,10})\b/i.exec(s);
  if (cikM) { out.cik = +cikM[1]; s = s.replace(cikM[0], ' '); }
  // Brackets that held only identifiers are tidied: "(AAPL, )" becomes "(AAPL)", "(, )" goes.
  s = s.replace(/\(\s*[,;:]*\s*/g, '(').replace(/\s*[,;:]*\s*\)/g, ')').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').trim();
  // SEC conformed name markers: "CORP /NEW", "BANK OF AMERICA CORP /DE/", "WELLS FARGO & COMPANY/MN".
  if (out.source !== 'fr') s = s.replace(/(?<=[A-Za-z.])\s*\/[A-Z]{2,4}\/?(?=\s|$|\()/g, ' ').replace(/\s+/g, ' ').trim();
  if (out.source === 'fr') {
    out.term = s.replace(/\s+/g, ' ').trim();
    // An SEC form code here is noted so the request can be refused, never searched as words.
    out.forms = [...out.term.matchAll(FORM_CODE)].map((m) => canonForm(m[1] + (m[2] || '')));
    return out;
  }
  out.term = s.replace(/\s+(?:filings?|documents?)$/i, '').trim();
  // Forms
  const forms = [];
  let both = `${s} ${extraText}`;
  both = both.replace(/\b(10|8|20|40|6|11)\s?(K|Q|F)\b/gi, '$1-$2');
  s = s.replace(/\b(10|8|20|40|6|11)\s?(K|Q|F)\b/gi, '$1-$2');
  if (/\b(?:including|with|and|plus|incl\.?)\s+(?:their\s+|its\s+|any\s+)?amendments\b|\bamendments\s+included\b/i.test(both)) out.withAmend = true;
  for (const m of both.matchAll(FORM_WORD)) forms.push(canonForm(m[1] + (m[2] || '')));
  for (const m of both.replace(FORM_WORD, ' ').matchAll(FORM_CODE)) forms.push(canonForm(m[1] + (m[2] || '')));
  if (/\bamended\s+(?=\S)/i.test(both)) { for (let i = 0; i < forms.length; i++) if (!/\/A$/.test(forms[i])) forms[i] += '/A'; }
  if (!forms.length) for (const [rx, list, label] of KIND_WORDS) if (rx.test(both)) { forms.push(...list); out.kindLabel = label; break; }
  out.forms = [...new Set(forms)];
  const itemM = /\bitems?\s+(\d{1,2}\.\d{2})\b/i.exec(both);
  if (itemM) { out.item = itemM[1]; if (!out.forms.length) { out.forms = ['8-K']; out.assumedForm = true; } }
  s = s.replace(/\bitems?\s+\d{1,2}\.\d{2}\b/gi, ' ');
  s = s.replace(FORM_WORD, ' ').replace(FORM_CODE, ' ');
  for (const [rx] of KIND_WORDS) s = s.replace(rx, ' ');
  s = s.replace(/\b(?:including|with|and|plus|incl\.?)\s+(?:their\s+|its\s+|any\s+)?amendments\b|\bamendments\s+included\b|\bamended\b/gi, ' ');
  // Ticker hints: "(AAPL)", "NASDAQ: AAPL", "$AAPL"
  const th = /\((?:[A-Za-z]+\s*:\s*)?([A-Z]{1,5}(?:[.-][A-Z]{1,2})?)\)/.exec(s) || /\b(?:NASDAQ|NYSE|NYSE American|AMEX|ticker|symbol)\s*:?\s*\$?([A-Z]{1,5}(?:[.-][A-Z]{1,2})?)\b/i.exec(s) || /(?:^|\s)\$([A-Z]{1,5})\b/.exec(s);
  if (th) { out.tickerHint = th[1].toUpperCase(); s = s.replace(th[0], ' '); }
  // "Apple's 10-K filings" names Apple, so an apostrophe s is dropped. A name that carries its own (McDonald's,
  // Macy's) is also kept as written in out.alt, and the lookup tries both.
  const tidy = (x, asWritten) => {
    let v = (asWritten ? x : x.replace(/['\u2019]s\b/g, '')).replace(/\b(?:SEC|EDGAR|U\.?S\.?)\b/g, ' ')
      .replace(/\b(?:filings?|filed|reports?|documents?|submissions?|regulatory|statutory|disclosures?|forms?|all|any|every|the company|company's|companies|filers|issuers|registrants|public)\b/gi, ' ')
      .replace(/^\W+|[\s,;:\-]+$/g, '').replace(/\s+/g, ' ').trim();
    v = v.replace(/^(?:(?:by|from|for|of|the|in|on|at)\s+)+/i, '').replace(/\s+(?:of|in|for|by|from|on)$/i, '').trim();
    return /^(?:of|in|for|by|from|on|the|a|an|and)?$/i.test(v) ? '' : v;
  };
  const written = /['\u2019]s\b/.test(s) ? tidy(s, true) : '';
  s = tidy(s, false);
  if (written && written !== s && s) out.alt = written;
  if (!out.cik && /^\d{1,10}$/.test(s)) { out.cik = +s; s = ''; }
  if (!s && out.tickerHint) s = out.tickerHint;
  out.companyWord = COMPANY_WORD.test(s);
  out.text = s;
  return out;
}

// ---------- reading a whole question ----------
const STOP = '(?=\\s+(?:in|during|over|for|with|since|between|from|within|this|last|past|so far|year|were|was|did|has|have|on|to|according|between)\\b|[?.!,]|$)';
const Q_RX = [
  /\b(?:did|has|have|does|do)\s+(.+?)\s+(?:make|file|submit|filed|made|submitted|publish|published|have|had|put out)\b/i,
  new RegExp(`\\b(?:filings?|documents?|reports?|notices?|rules?|disclosures?|forms?|entries)\\s+(?:were\\s+|was\\s+)?(?:made\\s+|filed\\s+|submitted\\s+|published\\s+|listed\\s+)?(?:by|from|for|of|about|on|mentioning|that mention|related to|regarding|concerning|under)\\s+(.+?)${STOP}`, 'i'),
  new RegExp(`\\bmention(?:ing|s|ed)?\\s+(.+?)${STOP}`, 'i'),
  /^(?:how many\s+|count\s+(?:the\s+)?|number of\s+)?(.+?)\s+(?:sec\s+|edgar\s+)?filings?\b/i,
];
function fromQuestion(qq) {
  let t = String(qq || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:please\s+)?(?:tell me|show me|list|count|find|give me)\s+/i, '');
  // A phrase in quotes is the thing searched for.
  const quoted = /["\u201C]([^"\u201D]{2,120})["\u201D]/.exec(t);
  if (quoted) return quoted[1].trim();
  for (const rx of Q_RX) {
    const m = rx.exec(t);
    if (m && m[1] && m[1].trim().length >= 1) {
      let e = m[1].replace(/^(?:how many|the number of|number of)\s+/i, '').replace(/\b(?:sec|edgar)\b/gi, ' ').replace(/\s+/g, ' ').trim();
      e = e.replace(/^(?:the\s+)?(?:company|issuer|filer|firm)\s+/i, '');
      // The source itself is not the thing searched for.
      if (/^(?:the\s+)?(?:u\.?s\.?\s+)?(?:federal register|sec|edgar|securities and exchange commission)$/i.test(e)) continue;
      if (e && !/^(?:it|they|them|there)$/i.test(e)) return e;
    }
  }
  return null;
}

// Removes a period written inside the entity text, such as "Apple 10-K filings in 2024".
// A bare year is cut only when no period was given separately or a period word stands before it,
// so a year inside a name ("Target 2030 Fund") is kept.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function splitEntityPeriod(entity, nowMs, periodGiven) {
  const f = findPeriodIn(entity, nowMs);
  if (!f) return { entity, found: null };
  const lead = '(?:\\b(?:in|during|for|over|within|since|from|between)\\s+)?';
  const body = f.text.split(' ').map((w) => (w === 'to' ? '(?:to|and|through|thru|until|till|-|\\.\\.)' : esc(w))).join('\\s*');
  const m = new RegExp(lead + body, 'i').exec(entity);
  if (!m) return { entity, found: f };
  const bareYear = /^\d{4}$/.test(f.text);
  if (bareYear && periodGiven && !/^\s*\w+\s/.test(m[0])) return { entity, found: f };
  const cut = (entity.slice(0, m.index) + ' ' + entity.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim();
  return { entity: cut || entity, found: f };
}

// ---------- answers ----------
const plural = (n, one, many) => (n === 1 ? one : many);
const cap1 = (t) => t[0].toUpperCase() + t.slice(1);
const formLabel = (forms) => (forms.length ? forms.join(forms.length === 2 ? ' and ' : ', ') : '');
const byNewest = (x, y) => (x.date === y.date ? (x.adsh < y.adsh ? 1 : -1) : (x.date < y.date ? 1 : -1));
const dedupe = (hits) => { const seen = new Set(); return hits.filter((h) => (seen.has(h.adsh) ? false : seen.add(h.adsh))); };
const hitTitle = (h) => `${h.name ? niceSec(h.name) : 'A filer'}, ${h.form}, filed ${h.date}${h.form.startsWith('8-K') && h.items.length ? ` (items ${h.items.join(', ')})` : ''}`;
const hitUrl = (h) => (h.cik && h.adsh ? INDEX_URL(h.cik, h.adsh) : 'https://www.sec.gov/edgar/search/');

async function answerSec(found, sub, ent, per, nowMs, how, ctx) {
  const r = await filingsIn(sub, per.start, per.end);
  if (!r.ok) {
    // Too many history files for one answer: the full text search gives the same count by CIK.
    if (ent.item) return refuse('too_many_files', `needs ${r.needed} history files, cap ${MAX_HISTORY_FILES}`);
    return answerSecByFts(found, sub, ent, per, nowMs, how, ctx, r.needed);
  }
  const name = niceSec(sub.name);
  const want = ent.forms.length ? formSet(ent.forms, ent.withAmend) : null;
  let matched = want ? r.rows.filter((x) => want.has(String(x.form).toUpperCase())) : r.rows;
  if (ent.item) matched = matched.filter((x) => String(x.form).startsWith('8-K') && String(x.items || '').split(',').map((t) => t.trim()).includes(ent.item));
  const n = matched.length;
  const forms = {};
  for (const x of r.rows) forms[x.form] = (forms[x.form] || 0) + 1;
  const shown = matched.slice(0, LIST_CAP);
  const filings = shown.map((x) => {
    const w = formWords(x.form);
    const items = x.form.startsWith('8-K') && x.items ? `items ${String(x.items).split(',').join(', ')}` : '';
    const extra = [w, items].filter(Boolean).join(', ');
    return `${x.form}, filed ${x.filingDate}${extra ? ` (${extra})` : ''}`;
  });
  const urls = shown.map((x) => INDEX_URL(sub.cik, x.accessionNumber));
  const formNames = ent.forms.length ? (ent.kindLabel || ent.forms.join(ent.forms.length === 2 ? ' and ' : ', ')) : null;
  let what = !ent.forms.length ? `SEC ${plural(n, 'filing', 'filings')}`
    : ent.kindLabel ? `${ent.kindLabel} filed with the SEC (forms ${ent.forms.join(', ')})`
      : `SEC ${plural(n, 'filing', 'filings')} of form${ent.forms.length > 1 ? 's' : ''} ${formNames}`;
  if (ent.item) what = `SEC ${plural(n, 'filing', 'filings')} of form 8-K that ${plural(n, 'reports', 'report')} Item ${ent.item}`;
  const amend = ent.forms.length && ent.withAmend ? ', amendments included' : '';
  const count = `${name} had ${group(n)} ${what}${amend} from ${per.start} to ${per.end}, counted by filing date.`;
  const newest = ctx.latest ? (matched[0] || newestRow(sub, want)) : null;
  let verdict = count, answer = count;
  if (newest) {
    verdict = `The newest ${want ? 'matching ' : ''}filing of ${name} is a Form ${newest.form}, filed ${newest.filingDate}.`;
    answer = `${verdict} ${count}`;
  }
  const limitations = [...per.notes, ...ctx.notes];
  if (!ent.forms.length) limitations.push('The count covers every form EDGAR lists under this company, including reports others file about it, such as insider trade reports.');
  else if (!ent.withAmend && !ent.forms.every((f) => /\/A$/.test(f))) limitations.push('Amendments (forms ending in /A) are not counted. Ask for them by name, such as 10-K/A, or add including amendments.');
  if (ent.kindLabel) limitations.push(`"${cap1(ent.kindLabel)}" was read as forms ${ent.forms.join(', ')}.`);
  if (ent.assumedForm) limitations.push('An item number belongs to Form 8-K, so the count is of Form 8-K filings.');
  if (ent.item) limitations.push('Filings are counted when the filing lists that item number.');
  if (how === 'name start') limitations.push(`The name was matched to ${name}, the listed company whose name starts with those words.`);
  const others = (found && found.others) || [];
  if (others.length) limitations.push(`The name fits several SEC filers. The one with a listed ticker and the most lookups was taken. Others that fit: ${others.map((o) => niceSec(o).replace(/-/g, ' ')).join(', ')}. Give a CIK or ticker to choose another.`);
  if (per.end === per.today) limitations.push('Filings SEC accepts later today are not in this count yet.');
  if (n > LIST_CAP) limitations.push(`The list shows the newest ${LIST_CAP} of the ${group(n)} filings.`);
  const conf = fin((how === 'name start' ? CONF.secLoose : CONF.sec) - (ctx.defaulted ? MINUS.defaultPeriod : 0) - (others.length ? MINUS.severalFilers : 0));
  const body = {
    answer, verdict, confidence: conf,
    entity: name, filing_count: n, filings, urls,
    cik: String(sub.cik).padStart(10, '0'), company_name: name, tickers: sub.tickers,
    form_filter: ent.forms.length ? [...formSet(ent.forms, ent.withAmend)] : null,
    forms, all_forms_count: r.rows.length,
    period_start: per.start, period_end: per.end, period_label: per.label, date_basis: 'filing date',
    returned_count: shown.length, list_truncated: n > LIST_CAP, coverage_complete: true,
    as_of: per.end, source_name: 'SEC EDGAR submissions', source_url: SUB_URL(sub.cik), page_url: BROWSE_URL(sub.cik),
    history_files_read: r.filesRead.length,
    fetched_at: isoZ(nowMs), limitations,
  };
  if (newest) body.latest_filing = { form: newest.form, filing_date: newest.filingDate, url: INDEX_URL(sub.cik, newest.accessionNumber) };
  if (ctx.defaulted || ctx.latest) body.period_is_default = true;
  return { status: 200, body, internal: `sec cik ${sub.cik} by ${how} forms ${ent.forms.join('|') || 'all'} ${per.start}..${per.end} files ${r.filesRead.length}` };
}

// A filer whose window is too deep for the filing list files: the count comes from the full text search by CIK.
async function answerSecByFts(found, sub, ent, per, nowMs, how, ctx, needed) {
  const name = niceSec(sub.name);
  const start = per.start < FTS_START ? FTS_START : per.start;
  const budget = { left: 40 };
  const cikBase = { ciks: sub.cik };
  const codes = ent.forms.length ? ent.forms.flatMap((f) => [...formSet([f], false)]) : [null];
  const parts = await Promise.all(codes.map((f) => (f ? formTotal(f, start, per.end, ent.withAmend, budget, cikBase) : exactTotal(cikBase, start, per.end, budget).then((t) => ({ n: t, withAmend: false })))));
  const n = parts.reduce((t, p) => t + p.n, 0);
  const amendIn = parts.some((p) => p.withAmend) && !ent.withAmend;
  const keepFn = !ent.forms.length || ent.withAmend || amendIn || ent.forms.some((f) => /\/A$/.test(f)) ? null : (h) => !/\/A$/.test(h.form);
  const lists = await Promise.all(codes.map((f) => listHits(f ? { ...cikBase, forms: f } : cikBase, start, per.end, LIST_CAP, budget, keepFn)));
  const keepAmend = !ent.forms.length || ent.withAmend || amendIn || ent.forms.some((f) => /\/A$/.test(f));
  const shown = dedupe(lists.flatMap((l) => l.hits).filter((h) => keepAmend || !/\/A$/.test(h.form))).sort(byNewest).slice(0, LIST_CAP);
  const what = ent.forms.length ? `SEC ${plural(n, 'filing', 'filings')} of form${ent.forms.length > 1 ? 's' : ''} ${ent.kindLabel || formLabel(ent.forms)}` : `SEC ${plural(n, 'filing', 'filings')}`;
  const count = `${name} had ${group(n)} ${what} from ${start} to ${per.end}, counted by filing date.`;
  const newest = ctx.latest && shown[0] ? shown[0] : null;
  const verdict = newest ? `The newest filing of ${name} is a Form ${newest.form}, filed ${newest.date}.` : count;
  const limitations = [...per.notes, ...ctx.notes, 'This window reaches further back than one answer reads from the filing list files, so the count comes from the SEC full text search by CIK. On checks it differed from the filing list by about 2 in 100,000.'];
  if (start !== per.start) limitations.push('The SEC full text search starts in 2001, so the count starts there.');
  if (ent.forms.length && amendIn) limitations.push('Amendments could not be left out for this count, so they are included.');
  else if (ent.forms.length && !ent.withAmend && !ent.forms.every((f) => /\/A$/.test(f))) limitations.push('Amendments (forms ending in /A) are not counted. Ask for them by name, such as 10-K/A, or add including amendments.');
  if (ent.kindLabel) limitations.push(`"${cap1(ent.kindLabel)}" was read as forms ${ent.forms.join(', ')}.`);
  if (how === 'name start') limitations.push(`The name was matched to ${name}, the listed company whose name starts with those words.`);
  const others = (found && found.others) || [];
  if (others.length) limitations.push(`The name fits several SEC filers. The one with a listed ticker and the most lookups was taken. Others that fit: ${others.map((o) => niceSec(o).replace(/-/g, ' ')).join(', ')}. Give a CIK or ticker to choose another.`);
  if (per.end === per.today) limitations.push('Filings SEC accepts later today are not in this count yet.');
  if (n > shown.length) limitations.push(`The list shows the newest ${shown.length} of the ${group(n)} filings.`);
  return {
    status: 200,
    body: {
      answer: newest ? `${verdict} ${count}` : count, verdict, confidence: fin(CONF.fts - (ctx.defaulted ? MINUS.defaultPeriod : 0) - (others.length ? MINUS.severalFilers : 0)),
      entity: name, filing_count: n, filings: shown.map(hitTitle), urls: shown.map(hitUrl),
      cik: String(sub.cik).padStart(10, '0'), company_name: name, tickers: sub.tickers,
      form_filter: ent.forms.length ? ent.forms : null,
      period_start: start, period_end: per.end, period_label: per.label, date_basis: 'filing date',
      returned_count: shown.length, list_truncated: n > shown.length, coverage_complete: true,
      as_of: per.end, source_name: 'SEC EDGAR full text search', source_url: ftsUrl({ ciks: sub.cik, forms: ent.forms[0], start, end: per.end }), page_url: BROWSE_URL(sub.cik),
      fetched_at: isoZ(nowMs), limitations,
    },
    internal: `fts by cik ${sub.cik} (${needed} history files) ${start}..${per.end}`,
  };
}

// All filers: a bare form, an item of Form 8-K, or a topic phrase named with the SEC.
async function answerFtsMarket(ent, per, nowMs, ctx, mode) {
  const start = per.start < FTS_START ? FTS_START : per.start;
  const end = per.end;
  const budget = { left: 44 };
  const notes = [...per.notes, ...ctx.notes];
  if (start !== per.start) notes.push('The SEC full text search starts in 2001, so the count starts there.');
  let n, list, label, what, documents = false, amendCount = null, q0, phraseUsed = false, numberUsed = false;
  const only8k = ent.forms.length > 0 && ent.forms.every((f) => /^8-K(\/A)?$/.test(f));
  if (mode === 'item' && only8k) {
    q0 = `"${ent.item}"`;
    const phrase = `"Item ${ent.item}"`;
    const form = ent.withAmend || ent.forms.every((f) => /\/A$/.test(f)) ? ent.forms[0] : '8-K';
    label = `Item ${ent.item} of SEC Form 8-K`;
    // A window with few enough Form 8-K filings is read in full, which is exact. A wider one is found through the number.
    let r = await itemFilingsExact(ent.item, form, start, end, budget);
    const readAll = !!r;
    if (!r) r = await itemFilings(ent.item, form, start, end, budget);
    let viaPhrase = false;
    if (!r.complete) { budget.left = 24; const r2 = await itemFilings(ent.item, form, start, end, budget, true); if (r2.complete) { r = r2; viaPhrase = true; } }
    if (r.complete) {
      const arr = [...r.filings.values()];
      amendCount = arr.filter((h) => /\/A$/.test(h.form)).length;
      n = arr.length;
      list = arr.sort(byNewest);
      what = `Form 8-K ${plural(n, 'filing', 'filings')} that ${plural(n, 'reports', 'report')} Item ${ent.item}`;
      if (readAll) notes.push('Each filing lists the item numbers it reports. Every Form 8-K filing in the window was read, and the count is of those that list this item.');
      else if (viaPhrase) notes.push('Each filing lists the item numbers it reports. The count is of filings that list this item.');
      else { numberUsed = true; notes.push('Each filing lists the item numbers it reports. The count is of filings that list this item, found through the item number in the SEC full text search and checked against the item list of each filing. A filing whose text does not show the number can be missed, about 1 in 100 on checks.'); }
      if (viaPhrase) { phraseUsed = true; notes.push(`The window is wide, so filings were found through the exact words "Item ${ent.item}" and checked against each filing's item list. A filing that writes the number another way can be missed, about 1 in 100.`); }
      notes.push(`Amendments (8-K/A) that list the item are counted. ${group(amendCount)} of the ${group(n)} ${plural(amendCount, 'is an amendment', 'are amendments')}.`);
    } else {
      documents = true;
      budget.left = 8;
      n = await exactTotal({ q: phrase, forms: '8-K' }, start, end, budget);
      list = dedupe((await listHits({ q: phrase, forms: '8-K' }, start, end, LIST_CAP, budget)).hits);
      what = `Form 8-K ${plural(n, 'document', 'documents')} that contain the phrase "Item ${ent.item}"`;
      notes.push('This window holds too many hits to check the item list of each filing, so the count is of documents that contain the phrase. Some may only refer to the item.');
    }
    if (ent.assumedForm) notes.push('An item number belongs to Form 8-K, so the count is of Form 8-K filings.');
  } else if (mode === 'form') {
    const codes = ent.forms.flatMap((f) => [...formSet([f], false)]);
    label = `Form ${ent.kindLabel ? ent.forms.join(' or ') : formLabel(ent.forms)}`;
    const parts = await Promise.all(codes.map((f) => formTotal(f, start, end, ent.withAmend, budget)));
    n = parts.reduce((t, p) => t + p.n, 0);
    const amendIn = parts.some((p) => p.withAmend) && !ent.withAmend;
    const keepAmend0 = ent.withAmend || amendIn || ent.forms.some((f) => /\/A$/.test(f));
    const lists = await Promise.all(codes.map((f) => listHits({ forms: f }, start, end, LIST_CAP, budget, (h) => keepAmend0 || !/\/A$/.test(h.form))));
    const keepAmend = ent.withAmend || amendIn || ent.forms.some((f) => /\/A$/.test(f));
    list = dedupe(lists.flatMap((l) => l.hits).filter((h) => keepAmend || !/\/A$/.test(h.form))).sort(byNewest);
    what = `${label} ${plural(n, 'filing', 'filings')}`;
    if (ent.kindLabel) notes.push(`"${cap1(ent.kindLabel)}" was read as forms ${ent.forms.join(', ')}.`);
    if (amendIn) notes.push('Amendments could not be left out for this count, so they are included.');
    else if (ent.withAmend) notes.push('Amendments are included.');
    else if (!keepAmend) notes.push('Amendments (forms ending in /A) are not counted. Add including amendments to count them.');
    notes.push('The count is of filings by every filer, counted by filing date in the SEC full text search.');
  } else {
    const term = ent.text;
    q0 = `"${term.replace(/"/g, '')}"`;
    const form = ent.forms[0] || undefined;
    label = term;
    const base = { q: q0, forms: form };
    const first = await ftsGet({ ...base, start, end });
    if (first.exact && first.total <= 500) {
      list = dedupe((await listHits(base, start, end, 500, budget)).hits);
      n = list.length;
      what = `SEC ${plural(n, 'filing', 'filings')} that contain the exact phrase "${term}"`;
    } else {
      documents = true;
      n = await exactTotal(base, start, end, budget);
      list = dedupe((await listHits(base, start, end, LIST_CAP, budget)).hits);
      what = `SEC ${plural(n, 'document', 'documents')} that contain the exact phrase "${term}"`;
      notes.push('So many documents match that they are counted, not listed one by one. A filing with exhibits can match in more than one document.');
    }
    if (form) notes.push(`Only form ${form} was searched.`);
    notes.push('A match means the phrase appears in the document. It does not mean the document is about that subject.');
  }
  const shown = list.slice(0, LIST_CAP);
  const count = `${group(n)} ${what} ${n === 1 ? 'was' : 'were'} filed from ${start} to ${end}, counted by filing date in the SEC full text search.`;
  const newest = ctx.latest && shown[0] ? shown[0] : null;
  const verdict = newest ? `The newest matching filing is by ${newest.name ? niceSec(newest.name) : 'a filer'}, form ${newest.form}, filed ${newest.date}.` : count;
  if (n > shown.length) notes.push(`The list shows the newest ${shown.length} of the ${group(n)}.`);
  if (end === per.today) notes.push('Filings SEC accepts later today are not in this count yet.');
  return {
    status: 200,
    body: {
      answer: newest ? `${verdict} ${count}` : count, verdict, confidence: fin((documents ? CONF.ftsDocs : phraseUsed ? CONF.ftsPhrase : numberUsed ? CONF.ftsNumber : CONF.fts) - (ctx.defaulted ? MINUS.defaultPeriod : 0)),
      entity: label, filing_count: n, filings: shown.map(hitTitle), urls: shown.map(hitUrl),
      form_filter: ent.forms.length ? ent.forms : null, item: ent.item || null, counted: documents ? 'documents' : 'filings',
      amendments_counted: amendCount,
      period_start: start, period_end: end, period_label: per.label, date_basis: 'filing date',
      returned_count: shown.length, list_truncated: n > shown.length, coverage_complete: true,
      as_of: end, source_name: 'SEC EDGAR full text search', source_url: ftsUrl({ q: q0, forms: ent.forms[0], start, end }), page_url: ftsPage({ q: q0, forms: ent.forms[0], start, end }),
      fetched_at: isoZ(nowMs), limitations: notes,
    },
    internal: `fts ${mode} ${ent.forms.join('|')} ${ent.item || ent.text || ''} ${start}..${end} count ${n}`,
  };
}

async function answerFr(term, per, nowMs, ctx = { notes: [], defaulted: false, latest: false }) {
  const r = await frSearch(term, per.start, per.end);
  if (!r.ok) return refuse('unreachable', `federal register ${r.status || 'down'}`, 'The Federal Register search did not respond. Please try again shortly.');
  if (r.count >= FR_CEILING) return refuse('too_many_matches', `fr count at ceiling for ${per.start}..${per.end}`);
  const n = r.count;
  const verdict = `The Federal Register published ${group(n)} document${n === 1 ? '' : 's'} matching "${term}" from ${per.start} to ${per.end}, counted by publication date.`;
  const docs = r.docs.slice(0, FR_LIST);
  const limitations = [...per.notes, ...ctx.notes, 'A match means the search words appear in the document. It does not mean the document is about that subject.'];
  if (n > docs.length) limitations.push(`The list shows the newest ${docs.length} of the ${group(n)} documents.`);
  return {
    status: 200,
    body: {
      answer: verdict, verdict, confidence: fin(CONF.fr - (ctx.defaulted ? MINUS.defaultPeriod : 0)),
      entity: term, filing_count: n,
      filings: docs.map((d) => `${d.title} (${d.type || 'Document'}, published ${d.date}${d.agencies.length ? `, ${d.agencies.slice(0, 2).join(' and ')}` : ''})`),
      urls: docs.map((d) => d.url),
      pdf_urls: docs.map((d) => d.pdf),
      period_start: per.start, period_end: per.end, period_label: per.label, date_basis: 'publication date',
      returned_count: docs.length, list_truncated: n > docs.length, coverage_complete: true,
      as_of: per.end, source_name: 'US Federal Register', source_url: r.url, page_url: frPage(term, per.start, per.end),
      fetched_at: isoZ(nowMs), limitations,
    },
    internal: `fr ${per.start}..${per.end} count ${n}`,
  };
}

const SEC_NAMED = /\b(?:SEC|EDGAR|Securities and Exchange Commission)\b/;

// Chooses the window by a fixed rule and says what was assumed.
//  1. a period that reads: used as given;
//  2. "latest" style words: the newest filing leads the answer, and the count is for the last 12 months;
//  3. nothing given, or a period that cannot be read: the last 12 months.
// A default (2 or 3) lowers confidence by a fixed amount.
function choosePeriod(periodRaw, sp, qq, nowMs) {
  const ctx = { latest: false, defaulted: false, notes: [] };
  const def = () => parsePeriod('last 12 months', nowMs);
  const latestNote = 'No fixed period was given, so the newest filing leads the answer and the count covers the last 12 months.';
  let per = null;
  if (periodRaw && isLatestWord(periodRaw)) {
    ctx.latest = true; ctx.defaulted = true; ctx.notes.push(latestNote);
    per = def();
  } else if (periodRaw) {
    per = parsePeriod(periodRaw, nowMs);
    if (!per.ok && per.reason === 'bad_period') {
      const f = findPeriodIn(periodRaw, nowMs);
      if (f && f.parsed.ok) per = f.parsed;
      else { ctx.defaulted = true; ctx.notes.push('The period could not be read, so the count covers the last 12 months.'); per = def(); }
    }
  } else if (sp.found && sp.found.parsed.ok) per = sp.found.parsed;
  else {
    const f = qq ? findPeriodIn(qq, nowMs) : null;
    if (f && f.parsed.ok) per = f.parsed;
    else if (qq && /\b(?:latest|most recent|newest|current)\b/i.test(qq)) { ctx.latest = true; ctx.defaulted = true; ctx.notes.push(latestNote); per = def(); }
    else { ctx.defaulted = true; ctx.notes.push('No period was given, so the count covers the last 12 months.'); per = def(); }
  }
  return { per, ctx };
}

async function run(q, nowMs) {
  const qq = typeof q.question === 'string' ? q.question.trim() : '';
  let entityRaw = String(q.entity ?? q.company ?? q.query ?? '').trim();
  const periodRaw = String(q.period ?? '').trim();
  if (!entityRaw && qq) entityRaw = fromQuestion(qq) || '';
  if (!entityRaw) return refuse('missing_entity', 'no entity');
  if (entityRaw.length > 256) return refuse('missing_entity', 'entity over 256 characters', 'Keep the company, product or concern under 256 characters.');
  // A period written into the entity is used when no period was given, and is removed from the name.
  const sp = splitEntityPeriod(entityRaw, nowMs, !!periodRaw);
  const { per, ctx } = choosePeriod(periodRaw, sp, qq, nowMs);
  if (!per.ok) return refuse(per.reason, `period refused: ${per.reason}`, per.sentence);
  const ent = parseEntity(sp.entity, qq);

  if (ent.source === 'fr') {
    if (ent.forms.length || ent.cik) return refuse('unknown_filer', 'federal register asked with an SEC form or CIK', 'An SEC form or CIK can only be counted on SEC EDGAR, not in the Federal Register. Ask for one source at a time.');
    if (!ent.term) return refuse('missing_entity', 'empty federal register term');
    return answerFr(ent.term, per, nowMs, ctx);
  }
  try {
    // A window that reaches today or yesterday is counted from a filing list read in the last 10 minutes.
    const freshOnly = per.end >= new Date(Date.parse(per.today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    if (ent.cik) {
      const sub = await submissions(ent.cik, { freshOnly });
      if (!sub) return refuse('unknown_cik', `no cik ${ent.cik}`);
      return await answerSec(null, sub, ent, per, nowMs, 'cik', ctx);
    }
    // No company named: a form or an item of Form 8-K across all filers.
    if (!ent.text && (ent.item || ent.forms.length)) {
      const only8k = ent.forms.every((f) => /^8-K(\/A)?$/.test(f));
      if (ent.item && !only8k) { ent.text = `Item ${ent.item}`; return await answerFtsMarket(ent, per, nowMs, ctx, 'topic'); }
      return await answerFtsMarket(ent, per, nowMs, ctx, ent.item ? 'item' : 'form');
    }
    if (!ent.text) return refuse('missing_entity', 'nothing left after removing form words');
    const secNamed = SEC_NAMED.test(entityRaw) || SEC_NAMED.test(qq);
    const secOnly = !!(ent.forms.length || ent.tickerHint || SEC_ANY.test(entityRaw));
    const look = { companyWord: ent.companyWord, tickerHint: ent.tickerHint, secOnly };
    // A name written with its own apostrophe s is tried as written first, in the search box only; then the name
    // without it; then, when neither is a filer, as written once more with every check.
    let f = ent.alt ? await findFiler(ent.alt, { ...look, quick: true }).catch(() => ({ status: 'none' })) : { status: 'none' };
    if (f.status !== 'found') f = await findFiler(ent.text, look);
    if (f.status !== 'found' && ent.alt) f = await findFiler(ent.alt, look);
    if (f.status === 'found') {
      const sub = await submissions(f.cik, { freshOnly });
      if (!sub) return refuse('unknown_filer', `efts cik ${f.cik} has no submissions file`);
      const first = await answerSec(f, sub, ent, per, nowMs, f.how, ctx);
      // An old registrant with no listed shares that filed nothing asked for in the window, under a name people
      // now use for another registrant (Google for Alphabet): the count is for that one, and the notes say so.
      // The same holds for an old registrant whose name, with words such as Holdings set aside, is the name of
      // the filer of the annual reports (Lehman Brothers Inc and Lehman Brothers Holdings Inc).
      // The second filer is used only when it did file something asked for in the window.
      if (!sub.tickers.length && first.status === 200 && first.body.filing_count === 0 && f.how !== 'ticker') {
        const later = knownAs(ent.text);
        let g = null, tail = 'the company that reports under that name today';
        if (later) g = await findFiler(later, { secOnly: true }).catch(() => null);
        else {
          const a = await listedNamesake(ent.text, { sameName: true }).catch(() => null);
          if (a) { g = { status: 'found', cik: a.cik, name: a.entity, how: 'name' }; tail = 'the filer of the annual reports under that name'; }
        }
        const sub2 = g && g.status === 'found' && g.cik !== f.cik ? await submissions(g.cik, { freshOnly }).catch(() => null) : null;
        if (sub2) {
          const note = `${niceSec(sub.name)} filed nothing of that kind in the period, so the count is for ${niceSec(sub2.name)}, ${tail}.`;
          const second = await answerSec(g, sub2, ent, per, nowMs, g.how, { ...ctx, notes: [...ctx.notes, note] }).catch(() => null);
          if (second && second.status === 200 && second.body.filing_count > 0) return { ...second, internal: `${second.internal}; second filer, first cik ${f.cik} had none` };
        }
      }
      return first;
    }
    // A topic phrase with the SEC named is searched across all SEC filings.
    if (secNamed && !ent.companyWord && !ent.forms.length && !ent.item) return await answerFtsMarket(ent, per, nowMs, ctx, 'topic');
    if (secOnly || ent.companyWord) return refuse('unknown_filer', 'no filer and the request is SEC only');
    return answerFr(ent.term, per, nowMs, ctx);
  } catch (e) {
    if (e && e.tooMany) return refuse('too_many_matches', 'full text search window too big', 'That window holds too many matching filings to count in one answer. Ask for a shorter period.');
    if (e && e.unreachable) return refuse('unreachable', `sec: ${e.message}`, 'SEC EDGAR did not respond, so no filing count can be given. Please try again shortly.');
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError' || e instanceof TypeError)) return refuse('unreachable', `net: ${e.message}`, 'SEC EDGAR did not respond, so no filing count can be given. Please try again shortly.');
    throw e;
  }
}

// q: plain object of query params: entity, period, and question (the full request in plain words).
export async function filingCount(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  let r;
  try { r = await run(q, nowMs); } catch (e) { r = refuse('unreachable', `threw: ${e && e.message}`); }
  // The entity gave no answer, but a fuller question is present: try once more on that alone.
  const qq = typeof q.question === 'string' ? q.question.trim() : '';
  const emptyTopic = r.status === 200 && r.body.filing_count === 0 && /^fts topic/.test(r.internal || '');
  if ((emptyTopic || (r.status !== 200 && r.status !== 503)) && qq && (q.entity || q.period)) {
    let r2 = null;
    try { r2 = await run({ question: qq }, nowMs); } catch { r2 = null; }
    if (r2 && r2.status === 200 && !(emptyTopic && r2.body.filing_count === 0)) return { ...r2, internal: `${r2.internal}; params refused (${r.internal}), answered from question` };
  }
  return r;
}

// Run once at start up: reads the filing lists of the filers asked for most, so the first answer is quick.
// Cost: 14 downloads (one every 125 ms, so about 2 to 4 seconds in the background) and some tens of MB of memory.
// A failed read is skipped; the first request for that filer then reads it as before. The lists are read again
// every 9 minutes so a question about the newest filings of these filers is answered from a fresh list at once.
const WARM_CIKS = [19617, 70858, 831001, 72971, 886982, 895421, 320193, 789019, 1318605, 1018724, 1045810, 1652044, 1326801, 1067983];
let keepFresh = null;
export async function warm() {
  for (const cik of WARM_CIKS) { try { await submissions(cik); } catch { /* skipped */ } }
  if (!keepFresh && !process.env.BACKCAST_NO_FILER_REFRESH) {
    keepFresh = setInterval(async () => { for (const cik of WARM_CIKS) { try { await submissions(cik, { force: true }); } catch { /* keeps the last copy */ } } }, 9 * 60000);
    keepFresh.unref();
  }
}
