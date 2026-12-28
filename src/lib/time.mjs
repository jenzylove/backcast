// Time helpers. Everything internal is UTC milliseconds.
const dtfCache = new Map();
function dtf(tz) {
  if (!dtfCache.has(tz)) dtfCache.set(tz, new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  return dtfCache.get(tz);
}
export function localParts(tz, ms) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second };
}
export function tzOffsetMs(tz, ms) {
  const p = localParts(tz, ms);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}
// Local wall clock to UTC. For a repeated hour (clocks going back) this returns the first one.
// For a skipped hour (clocks going forward) it returns null.
export function localToUtc(tz, y, mo, d, h = 0, mi = 0) {
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  const offs = new Set([tzOffsetMs(tz, naive - 43200000), tzOffsetMs(tz, naive + 43200000)]);
  const ok = [];
  for (const o of offs) {
    const c = naive - o, p = localParts(tz, c);
    if (p.y === y && p.mo === mo && p.d === d && p.h === h && p.mi === mi) ok.push(c);
  }
  return ok.length ? Math.min(...ok) : null;
}
export function localDateStr(tz, ms) {
  const p = localParts(tz, ms);
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
export function compactDate(tz, ms) { return localDateStr(tz, ms).replaceAll('-', ''); }
export function floorTo(ms, stepMs) { return Math.floor(ms / stepMs) * stepMs; }
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
export function fmtUtcRange(a, b) {
  const x = new Date(a), y = new Date(b);
  const sameDay = x.toISOString().slice(0, 10) === y.toISOString().slice(0, 10);
  const f = (t) => `${t.getUTCDate()} ${MON[t.getUTCMonth()]} ${t.getUTCFullYear()} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
  return sameDay ? `${f(x)} to ${pad(y.getUTCHours())}:${pad(y.getUTCMinutes())} UTC` : `${f(x)} to ${f(y)} UTC`;
}
export function fmtLocalRange(tz, label, a, b) {
  const p = localParts(tz, a), q = localParts(tz, b);
  return `${pad(p.h)}:${pad(p.mi)} to ${pad(q.h)}:${pad(q.mi)} ${label}`;
}
export function isoZ(ms) { return new Date(ms).toISOString().replace('.000Z', 'Z'); }
