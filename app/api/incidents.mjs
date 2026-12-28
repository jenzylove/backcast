import { getIncidents, exposureOf, touchedBy } from '../lib/incidents.mjs';
import { ok, fail } from '../lib/http.mjs';

const DAY = 24 * 3600 * 1000;
const RECENT_DAYS = 30;

export default async function handler(req, res) {
  const g = await getIncidents();
  if (g.feeds_read === 0) return fail(res, 503, 'The status pages of the providers did not answer just now, so please try again in a moment.');
  const now = Date.now();
  const shape = (i, extra) => ({ id: i.id, provider: i.provider, title: i.title, status: i.status, started_at: i.started_at, updated_at: i.updated_at, url: i.url, components: i.components, touches_australia: i.touches_australia, touches: i.touches, touched: touchedBy(i.provider.id, i.touches), exposure: exposureOf(i.provider.id), ...extra });
  const byStart = (a, b) => Date.parse(b.started_at) - Date.parse(a.started_at);
  // An incident still open counts only if its feed touched it in the last 30 days; older ones are stale entries.
  const open = g.all.filter((i) => !i.resolved_at && i.updated_at && now - Date.parse(i.updated_at) <= RECENT_DAYS * DAY).sort(byStart).map((i) => shape(i));
  const recent = g.all.filter((i) => i.resolved_at && now - Date.parse(i.resolved_at) <= RECENT_DAYS * DAY).sort(byStart).slice(0, 30).map((i) => shape(i, { resolved_at: i.resolved_at, minutes: i.minutes }));
  // felt: everything from the last 30 days, open or over, that touched a front door, name lookups or email. Newest first.
  const felt = g.all.filter((i) => i.touches.length && i.started_at && now - Date.parse(i.resolved_at || i.updated_at || i.started_at) <= RECENT_DAYS * DAY).sort(byStart).slice(0, 40).map((i) => shape(i, { resolved_at: i.resolved_at, minutes: i.minutes }));
  ok(res, { read_at: g.read_at, feeds_read: g.feeds_read, feeds_total: g.feeds_total, open, recent, felt }, 'public, s-maxage=300');
}
