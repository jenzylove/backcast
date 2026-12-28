// Rule based question resolver: no language model. Finds the zone by alias, the market by keyword
// and the date and hour as written (see when.mjs). No date or time means "latest".
import { ZONES, GROUPS, byZone, caisoNodeIn } from './registry.mjs';
import { readWhen } from './when.mjs';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');
const CAND = [];
for (const zn of ZONES) for (const a of zn.aliases) CAND.push({ alias: norm(a), zones: [zn.zone], note: null });
for (const g of GROUPS) for (const a of g.aliases) CAND.push({ alias: norm(a), zones: g.zones, note: g.note, group: g.name });
CAND.sort((a, b) => b.alias.length - a.alias.length);

// Two letter codes such as AT, BE or DE are also plain English words. They count only when they are the
// whole text, or stand alone in capitals inside a sentence that is not all capitals.
function shortCodeOk(alias, raw) {
  const text = raw.trim();
  if (text.toLowerCase() === alias) return true;
  if (!/[a-z]/.test(text)) return false;
  return new RegExp(`(^|[^A-Za-z0-9._\\-])${esc(alias.toUpperCase())}($|[^A-Za-z0-9_\\-])`).test(text);
}

// opts.startMs: undefined = read the time from the text, null = latest, number = that UTC time.
// opts.timeText: the text to read the time from, when it is not the question itself. opts.nowMs: the clock.
export function resolve(question, opts = {}) {
  const q = norm(question);
  let hit = null;
  // A written out CAISO node id is the most exact thing a request can carry, so it is read first.
  const node = caisoNodeIn(question);
  if (node) hit = CAND.find((c) => c.alias === node.toLowerCase()) || { alias: node.toLowerCase(), zones: [node], note: null };
  if (!hit) for (const c of CAND) {
    if (c.alias.length <= 2 && !shortCodeOk(c.alias, String(question))) continue;
    const re = new RegExp(`(^|[^a-z0-9._\\-])${esc(c.alias)}($|[^a-z0-9_\\-]|\\.(?=\\s|$))`);
    if (re.test(q)) { hit = c; break; }
  }
  if (!hit) return { ok: false, reason: 'unknown_zone', message: 'That place or grid zone is not in the list this service knows.' };
  const notes = [];
  if (hit.note) notes.push(hit.note);
  const first = byZone(hit.zones[0]);
  if (hit.alias === 'germany' || hit.alias === 'de' || hit.alias === 'deutschland') notes.push('Germany shares one price zone with Luxembourg, called DE-LU.');
  if (hit.alias === 'italy' || hit.alias === 'italia' || hit.alias === 'gme') notes.push('Italy has several price zones. This is the North zone, the largest one. The national single price is not carried.');
  if (/^(50 ?hertz|50hz|amprion|transnetbw|tennet (germany|de))$/.test(hit.alias)) notes.push('The four German control areas share one price zone, DE-LU.');
  let market = first.market;
  // A real time price is given where the grid has a real time source of its own. Elsewhere only the day ahead price is covered.
  const hasRt = hit.zones.every((c) => (byZone(c).rt || []).length > 0);
  const asksRt = /real[ -]?time|\brt\b/.test(q);
  let rt = false;
  if (first.operator !== 'Elexon' && first.operator !== 'AEMO') {
    if (hasRt && (asksRt || /five[ -]minute|\b5[ -]?min(?:ute)?s?\b/.test(q)) && !/intraday|balancing/.test(q)) rt = true;
    else if (asksRt || /intraday|balancing/.test(q)) return { ok: false, reason: 'market_not_covered', message: 'Only day ahead prices are covered for that grid, not real time prices.' };
  }
  const w = opts.startMs === undefined ? readWhen(opts.timeText ?? question, first, opts.nowMs ?? Date.now()) : null;
  let interval_start = null, dateOnly = false;
  if (typeof opts.startMs === 'number') interval_start = new Date(opts.startMs).toISOString().replace('.000Z', 'Z');
  if (w) {
    if (w.error || Number.isNaN(w.ms)) return { ok: false, reason: 'bad_time', message: 'The time in the question could not be read.' };
    interval_start = new Date(w.ms).toISOString().replace('.000Z', 'Z');
    notes.push(...w.notes);
    if (w.dateOnly) { dateOnly = true; notes.push('Only a date was given, so 00:00 UTC of that date was used.'); }
  }
  const grainMin = { 'Elexon': 30, AEMO: 5, MISO: 60, NYISO: 60, ERCOT: 60, CAISO: 60 }[first.operator] ?? 15;
  return { ok: true, operator: first.operator, zones: hit.zones, market: rt ? 'real time' : market, rt, interval_start, dateOnly, grain: rt ? 5 : grainMin, notes, group: hit.zones.length > 1, groupName: hit.group || null };
}
