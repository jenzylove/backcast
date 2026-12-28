// Shared helpers for the landing page and the app. No framework.

const PLAIN = {
  400: 'That does not look like a web address.',
  404: 'Nothing to show here yet.',
  500: 'Backcast could not answer just now. Please try again.',
};

// GET a route. Resolves { ok, status, data, message }. Never throws, never shows a raw error.
export async function api(path, { timeout = 30000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(path, { signal: ctl.signal, headers: { accept: 'application/json' } });
    let data = null;
    try { data = await r.json(); } catch { /* not json */ }
    if (r.ok && data && !data.error) return { ok: true, status: r.status, data };
    const msg = data && typeof data.error === 'string' && data.error.length < 160 && !/[{}<>]|stack|errno|ECONN/i.test(data.error)
      ? data.error : (PLAIN[r.status] || PLAIN[500]);
    return { ok: false, status: r.status, data, message: msg };
  } catch {
    return { ok: false, status: 0, data: null, message: 'Backcast took too long to answer. Please try again.' };
  } finally { clearTimeout(t); }
}

// Cache of in flight reads, so two sections asking for the same route share one request.
const cache = new Map();
export function apiOnce(path, opts) {
  if (!cache.has(path)) cache.set(path, api(path, opts));
  return cache.get(path);
}

export function audParts(n) {
  if (n == null || !isFinite(n)) return { num: '', unit: '' };
  const a = Math.abs(n);
  if (a >= 1e12) return { num: (n / 1e12).toFixed(2), unit: 'trillion' };
  if (a >= 1e9) return { num: sig3(n / 1e9), unit: 'billion' };
  if (a >= 1e6) return { num: sig3(n / 1e6), unit: 'million' };
  if (a >= 1e3) return { num: Math.round(n).toLocaleString('en-AU'), unit: '' };
  return { num: String(Math.round(n)), unit: '' };
}
function sig3(x) { return x >= 100 ? Math.round(x).toString() : x >= 10 ? x.toFixed(1).replace(/\.0$/, '') : x.toFixed(2).replace(/0$/, '').replace(/\.$/, ''); }
export function aud(n) { const p = audParts(n); return p.num ? `AUD ${p.num}${p.unit ? ' ' + p.unit : ''}` : ''; }
export function num(n) { return n == null ? '' : Number(n).toLocaleString('en-AU'); }

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function day(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function ago(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`;
  if (s < 129600) return `${Math.round(s / 3600)} hours ago`;
  const days = Math.round(s / 86400);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}
export function duration(min) {
  if (min == null) return '';
  if (min < 90) return `${Math.round(min)} minutes`;
  if (min < 2880) return `${Math.round(min / 60)} hours`;
  return `${Math.round(min / 1440)} days`;
}

// Count a number up inside an element. Respects reduced motion.
export function countUp(elNode, to, { dur = 1400, fmt = (v) => num(Math.round(v)), from = 0 } = {}) {
  if (!elNode) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { elNode.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    elNode.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Money that counts: renders "AUD 1.01 trillion" while counting, keeping the unit of the final value.
export function audCounter(to) {
  const unit = Math.abs(to) >= 1e12 ? 1e12 : Math.abs(to) >= 1e9 ? 1e9 : 1e6;
  const word = unit === 1e12 ? 'trillion' : unit === 1e9 ? 'billion' : 'million';
  const dp = unit === 1e12 ? 2 : (to / unit >= 100 ? 0 : to / unit >= 10 ? 1 : 2);
  return (v) => `AUD ${(v / unit).toFixed(dp)} ${word}`;
}

// A domain from whatever a person typed: "https://www.bhp.com/about" -> "bhp.com".
export function cleanDomain(s) {
  let t = String(s || '').trim().toLowerCase();
  t = t.replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[\/?#\s]/)[0].replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(t) ? t : null;
}

export function copyText(text, btn) {
  const done = () => { if (btn) { const o = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => (btn.textContent = o), 1400); } };
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, done); else done();
}

export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Reveal on scroll for anything with [data-reveal].
export function reveals(root = document) {
  const els = root.querySelectorAll('[data-reveal]:not(.in)');
  if (reduced() || !('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('in')); return; }
  const io = new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }), { rootMargin: '0px 0px -12% 0px' });
  els.forEach((e) => io.observe(e));
}

// Role words a visitor understands.
export const ROLE = { front: 'Front door of the website', dns: 'Address book (DNS)', mail: 'Email', certificate: 'Security certificate', mail_rules: 'Email sending rules', any: 'Any role' };
export const ROLE_SHORT = { front: 'Website', dns: 'DNS', mail: 'Email', any: 'Any' };

// Providers worth showing first: real named providers with the most companies.
export function namedProviders(map, min = 3) {
  return (map.providers || []).filter((p) => p && p.id && p.name && !/own|other|unknown/i.test(p.id + ' ' + p.name) && p.companies >= min);
}

// Provider status titles, cleaned for a visitor: no ticket numbers, no advisory codes.
export function cleanTitle(t) {
  let s = String(t || '');
  s = s.replace(/^\s*\[[^\]]*\]\s*/, '');
  s = s.replace(/\s*\((?=[^)]*\b(CVE|INC|CHG)-)[^)]*\)/gi, '');
  s = s.replace(/:\s*(CVE-\d{4}-\d+[\s,and]*)+$/i, '');
  s = s.replace(/\bCVE-\d{4}-\d+\b/gi, '').replace(/\s{2,}/g, ' ').replace(/\s+([,.:])/g, '$1').trim();
  return s.replace(/[\s:,-]+$/, '');
}

// A miner's record, strengths first, in words.
// A miner's record on Telegraph, as its strongest true facts. The round count is given beside full marks only where
// the record is perfect or close to it; otherwise the line says what the miner has won, and nothing is made up.
export function minerRecord(m) {
  const s = (n, w) => `<b>${n}</b> ${w}${n === 1 ? '' : 's'}`;
  const r = m.rounds || 0, full = m.full_marks || 0, first = m.firsts || 0, half = m.half_or_better || 0;
  if (!r) return 'Active';
  const rounds = `${r} round${r === 1 ? '' : 's'}`;
  if (full / r >= 0.8) return (first ? s(first, 'first place') + ' · ' : '') + `${s(full, 'full mark')} in ${rounds}`;
  const parts = [];
  if (first) parts.push(s(first, 'first place'));
  if (full >= 2) parts.push(s(full, 'full mark'));
  if (parts.length) return parts.join(' · ');
  if (typeof m.average === 'number' && m.average >= 0.85 && r >= 3) return `<b>${m.average.toFixed(2)}</b> average score over ${rounds}`;
  if (half === r && r >= 3) return `<b>${r}</b> of ${rounds} at half marks or better`;
  return `Tested in <b>${r}</b> round${r === 1 ? '' : 's'}`;
}
export function minerSort(a, b) {
  return (b.firsts || 0) - (a.firsts || 0) || (b.full_marks || 0) - (a.full_marks || 0) || (b.rounds || 0) - (a.rounds || 0);
}

// One true sentence for what an incident touched: "77 companies, AUD 1.36 trillion, have their front door on Cloudflare."
const TOUCH = { front: 'their front door', dns: 'their name lookups', mail: 'their email' };
export function touchedLine(x) {
  if (!x.touched || !x.touched.companies || !x.touches || !x.touches.length) return '';
  const w = x.touches.map((r) => TOUCH[r]).filter(Boolean);
  const words = w.length > 1 ? w.slice(0, -1).join(', ') + ' or ' + w[w.length - 1] : w[0];
  return `<b>${Number(x.touched.companies).toLocaleString('en-AU')} companies</b>, ${aud(x.touched.market_cap_aud)}, have ${words} on ${esc(x.provider.name)}`;
}
export function placeTag(x) {
  return x.touches_australia === true ? 'Reached Australia' : x.touches_australia === false ? 'Not in Australia' : '';
}

// Incidents grouped by provider: the provider and its one true sentence once, then its incidents.
// Groups are ordered by the money that stands on the provider in the touched roles.
export function groupFelt(felt) {
  const m = new Map();
  for (const x of felt || []) {
    if (!x.provider) continue;
    let g = m.get(x.provider.id);
    if (!g) { g = { provider: x.provider, lead: x, rows: [] }; m.set(x.provider.id, g); }
    g.rows.push(x);
    if (x.touched && (!g.lead.touched || (x.touched.market_cap_aud || 0) > (g.lead.touched.market_cap_aud || 0))) g.lead = x;
  }
  return [...m.values()].sort((a, b) => ((b.lead.touched && b.lead.touched.market_cap_aud) || 0) - ((a.lead.touched && a.lead.touched.market_cap_aud) || 0));
}
export function feltGroupsHTML(groups, { maxGroups = Infinity, maxRows = Infinity, appLinks = '/app' } = {}) {
  return groups.slice(0, maxGroups).map((g) => {
    const rows = g.rows.slice(0, maxRows);
    return `<div class="ig">
      <a class="ig-head" href="${appLinks}#/provider/${encodeURIComponent(g.provider.id)}"><b>${esc(g.provider.name)}</b><span>${touchedLine(g.lead) || ''}</span><i aria-hidden="true">→</i></a>
      <ol class="rows ig-rows">${rows.map((x) => { const place = placeTag(x); const open = !x.resolved_at; return `<li class="row">
        <span class="row-date mono">${open ? '<span class="dot live"></span>Now' : esc(day(x.started_at))}</span>
        <span class="row-main">${esc(cleanTitle(x.title))}</span>
        <span class="row-side">${x.minutes != null ? 'Lasted ' + esc(duration(x.minutes)) : open ? 'Open' : ''}${place ? ` · ${place}` : ''}</span>
      </li>`; }).join('')}</ol>
      ${g.rows.length > rows.length ? `<p class="ig-more">and ${g.rows.length - rows.length} more</p>` : ''}
    </div>`;
  }).join('');
}

// A miner's plain name: "DNS Records", never the slug.
export function minerShort(m) {
  if (!m) return '';
  return m.short_name || String(m.name || m.slug || '').replace(/^Backcast\s+/i, '');
}
// Plain names by slug, from the board.
export async function minerNames() {
  const r = await apiOnce('/api/board');
  const out = new Map();
  if (r.ok) for (const m of r.data.miners || []) out.set(m.slug, minerShort(m));
  return out;
}
// Who answered a line, in words that are true either way it was asked.
export function answeredLine(by, names) {
  if (!by || !by.miner) return '';
  const n = by.name || (names && names.get(by.miner)) || by.miner;
  const ms = by.ms != null ? ` in ${Number(by.ms).toLocaleString('en-AU')} ms` : '';
  if (by.via === 'telegraph') {
    const cost = typeof by.cost_usd === 'number' ? ` · paid ${by.cost_usd < 0.01 ? by.cost_usd.toFixed(3) : by.cost_usd.toFixed(2)} test USDC` : '';
    return `Asked through Telegraph, answered by the ${esc(n)} miner${ms}${cost}`;
  }
  return `Answered by the ${esc(n)} miner on Telegraph${ms}`;
}
// A miner's record on Telegraph in plain words, no markup.
export function minerRecordText(m) {
  return minerRecord(m).replace(/<[^>]+>/g, '');
}
