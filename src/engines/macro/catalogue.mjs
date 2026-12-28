// Second choice for an indicator the table in series.mjs does not place: the World Bank's own list of percent series
// (wdi-percent.json, written by scripts/build-wdi-list.mjs). Fixed rules, no language model. A series is taken only when
// every word of the request is in its name and one series fits better than every other. A request that leaves out a
// word that changes the meaning (growth, female, youth and so on) never gets a series that has it.
import { readFileSync } from 'node:fs';
import { prep } from './series.mjs';

const STOP = new Set(('a an the of in for to and or by on at as is was were be with from that this its it per pct percent percentage '
  + 'share shares rate rates ratio ratios proportion level levels total overall annual yearly year figure figures number value values '
  + 'indicator indicators measure measured what which how much many give tell me show please national country countries s '
  + 'latest current recent most now today wide did do does has have had there been economy among during about according world bank data '
  + 'reported report recorded record published estimate estimated stood stand modeled ilo '
  + 'penetration access coverage load burden depth intensity openness dependence size amount headcount').split(' '));
const SAME = {
  spending: 'expenditure', spend: 'expenditure', expenditures: 'expenditure', expenses: 'expenditure', expense: 'expenditure', outlay: 'expenditure',
  labour: 'labor', enrolment: 'enrollment', enrolments: 'enrollment', enrollments: 'enrollment', enrolled: 'enrollment',
  jobless: 'unemployment', joblessness: 'unemployment', unemployed: 'unemployment', employed: 'employment',
  defence: 'military', defense: 'military', healthcare: 'health', women: 'female', womens: 'female', men: 'male', mens: 'male', females: 'female', males: 'male',
  kids: 'children', child: 'children', people: 'population', aged: 'age', ages: 'age', schooling: 'school', schools: 'school',
  farming: 'agriculture', agricultural: 'agriculture', industrial: 'industry', taxes: 'tax', electric: 'electricity',
};
// Words that change what a series measures. A series whose name has one is never taken for a request that lacks it.
const KEY = new Set(['growth', 'change', 'female', 'male', 'youth', 'rural', 'urban', 'net', 'real', 'private', 'public', 'external', 'children', 'poorest', 'richest', 'informal', 'military', 'dependency', 'unpaid', 'renewable', 'fossil', 'primary', 'secondary', 'tertiary', 'preprimary', 'adult']);
const stem = (w) => {
  if (SAME[w]) return SAME[w];
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return SAME[w.slice(0, -1)] || w.slice(0, -1);
  return w;
};
const words = (text) => new Set(prep(text).split(' ').filter((w) => w && !STOP.has(w) && !/^\d+$/.test(w)).map(stem).filter((w) => !STOP.has(w)));

let ITEMS = null;
function items() {
  if (ITEMS) return ITEMS;
  const rows = JSON.parse(readFileSync(new URL('./wdi-percent.json', import.meta.url), 'utf8')).rows;
  ITEMS = rows.map(([code, name]) => {
    const base = name.replace(/\([^()]*\)/g, ' ');
    return { code, name, all: words(name), base: words(base), core: name.replace(/\s*\((modeled ILO|national) estimate\)/i, ''), ilo: /modeled ILO estimate/i.test(name) };
  });
  return ITEMS;
}
let NAMES = null;
// The World Bank's own name for a code, when it is a percent series.
export function listedName(code) {
  if (!NAMES) NAMES = new Map(items().map((it) => [it.code, it.name]));
  return NAMES.get(code) || null;
}
// True when the request has a word that neither the matched stretch nor the names of the series account for.
export function leftOver(text, texts, drop = []) {
  const R = words(text);
  for (const d of drop) for (const w of words(d)) R.delete(w);
  const known = new Set();
  for (const t of texts) if (t) for (const w of words(t)) known.add(w);
  for (const w of R) if (!known.has(w)) return true;
  return false;
}

// -> { code, name } or null. drop: words to leave out of the request, such as the name of the country.
export function catalogueMatch(text, drop = []) {
  const R = words(text);
  for (const d of drop) for (const w of words(d)) R.delete(w);
  if (!R.size || R.size > 7) return null;
  let best = null, bestKey = null, tie = false;
  for (const it of items()) {
    let fits = true;
    for (const w of R) if (!it.all.has(w)) { fits = false; break; }
    if (!fits) continue;
    let lost = false;
    for (const w of it.base) if (KEY.has(w) && !R.has(w)) { lost = true; break; }
    if (lost) continue;
    // At least one word of the request must name the series itself, not only its unit.
    let named = 0, extraBase = 0;
    for (const w of R) if (it.base.has(w)) named++;
    if (!named) continue;
    for (const w of it.base) if (!R.has(w)) extraBase++;
    // A name with many more words than the request is about something else. One word alone must be the whole name.
    if (extraBase > (R.size === 1 ? 0 : 2)) continue;
    const key = extraBase * 100 + (it.all.size - R.size);
    if (bestKey == null || key < bestKey) { best = it; bestKey = key; tie = false; }
    // The same series as a national estimate and as a modelled ILO estimate: the modelled one, as in our own table.
    else if (it.core === best.core) { if (it.ilo) { best = it; bestKey = Math.min(key, bestKey); } }
    else if (key === bestKey) tie = true;
  }
  if (!best || tie) return null;
  return { code: best.code, name: best.name };
}
