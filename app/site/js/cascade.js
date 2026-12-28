// The Cascade loop on screen: hit, chain, call, proof, score. Shared pieces for the Live, Call, Detonate and
// Scoreboard views. Every number comes from the API; nothing here is made up or rounded into a claim.

import { esc, num, aud, ago, cleanTitle, ROLE } from './lib.js';
import { titleCase } from './footprint.js';

const TZ = 'Australia/Sydney';
export function when(iso) {
  const d = new Date(iso);
  if (!iso || isNaN(d)) return '';
  return d.toLocaleString('en-AU', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' Sydney time';
}
export const pct = (p) => (p == null ? '' : `${Math.round(p * 100)}%`);
const f4 = (x) => (x == null ? '' : Number(x).toFixed(3));
const short = (h) => (h ? String(h).slice(0, 12) : '');

const LABEL = { confirmed: 'Confirmed', estimate: 'Estimate', projection: 'Projection', simulation: 'Simulation', unknown: 'Unknown', backtest: 'Backtest', live: 'Live' };
export const lab = (l) => (l ? `<span class="lab lab-${esc(l)}">${esc(LABEL[l] || l)}</span>` : '');

export const STATUS = { open: 'Open', came_true: 'Came true', did_not: 'Did not happen', could_not_check: 'Could not be checked', simulation: 'Simulation' };
export const stat = (s) => `<span class="st st-${esc(s)}">${esc(STATUS[s] || s)}</span>`;
const IMPACT = { none: 'no stated', minor: 'minor', major: 'major', critical: 'critical' };
const TOUCH = { front: 'website front doors', dns: 'name lookups', mail: 'email' };
export const touchWords = (t) => { const w = (t || []).map((r) => TOUCH[r] || r); return w.length > 1 ? w.slice(0, -1).join(', ') + ' and ' + w[w.length - 1] : w[0] || ''; };

// Who read a record or made a check, in words, with the Telegraph receipt when there is one.
export function byLine(s) {
  if (!s) return '';
  if (s.method === 'dataset') return `From ${esc(s.dataset)}, read by the ${esc(s.name || 'DNS Records')} miner on ${esc(dayOnly(s.read_at))}`;
  const n = s.name || s.miner || 'Backcast';
  const ms = s.ms != null ? ` in ${num(s.ms)} ms` : '';
  if (s.via === 'telegraph') {
    const cost = typeof s.cost_usd === 'number' ? `, paid ${s.cost_usd < 0.01 ? s.cost_usd.toFixed(3) : s.cost_usd.toFixed(2)} test USDC` : '';
    return `Asked through Telegraph, answered by the ${esc(n)} miner${ms}${cost}${s.receipt ? `. Receipt <span class="mono">${esc(short(s.receipt))}</span>` : ''}`;
  }
  return `Read by the ${esc(n)} miner${ms}`;
}
function dayOnly(iso) { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-AU', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }); }

// The five beats, as a small path that marks where this page sits.
export function loopStrip(at = -1, { links = false } = {}) {
  const beats = [['hit', 'Hit', 'A provider breaks'], ['chain', 'Chain', 'Who stands on it'], ['call', 'Call', 'Dated, sealed odds'], ['proof', 'Proof', 'Live checks, then the record'], ['score', 'Score', 'Every call, scored']];
  return `<ol class="loop">${beats.map(([id, h, p], i) => `<li class="${i === at ? 'on' : ''}">${links ? `<a href="#c-${id}">` : ''}<span class="mono">${i + 1}</span><b>${h}</b><span>${p}</span>${links ? '</a>' : ''}</li>`).join('')}</ol>`;
}

/* CHAIN */
export function nodeIndex(chain) {
  const m = new Map();
  for (const l of chain.levels || []) for (const n of l.nodes || []) {
    const k = n.kind === 'company' ? 'company:' + n.symbol : n.kind + ':' + n.id;
    if (!m.has(k)) m.set(k, n);
  }
  return m;
}
export const nodeName = (n, k) => (!n ? String(k || '').split(':').slice(1).join(':') : n.kind === 'company' ? titleCase(n.name) : n.name);

// Symbols on the map, by level, so the map can light near and far links apart.
export function chainTiers(chain) {
  const tiers = {};
  for (const l of chain.levels || []) for (const n of l.nodes || []) if (n.kind === 'company' && !(n.symbol in tiers)) tiers[n.symbol] = l.level;
  return tiers;
}

export function chainTotals(chain) {
  const t = chain.totals || {};
  return `<div class="cz-tot">
    <div><b>${num(t.companies)}</b><span>listed companies stand on it</span></div>
    ${t.vendors ? `<div><b>${num(t.vendors)}</b><span>vendors in between</span></div>` : ''}
    <div class="cz-money"><b>${esc(aud(t.market_value_aud))}</b><span>${esc(t.market_value_label || 'Market value at stake, not a loss.')}</span></div>
    <div><b>${num(t.confirmed_links)} of ${num(t.links)}</b><span>links confirmed by a record read now</span></div>
  </div>`;
}

export function chainLevels(chain, { per = 8 } = {}) {
  const idx = nodeIndex(chain);
  const lv = (chain.levels || []).filter((l) => l.level >= 1 && (l.links || []).length);
  const html = lv.map((l) => {
    const links = l.links.slice().sort((a, b) => mv(idx.get(b.from)) - mv(idx.get(a.from)));
    return `<div class="cz-lv">
      <h3 class="cz-lh"><span class="mono">Level ${l.level}</span>${num(l.companies)} compan${l.companies === 1 ? 'y' : 'ies'}${l.vendors ? `, ${num(l.vendors)} vendor${l.vendors === 1 ? '' : 's'}` : ''}${l.market_value_aud ? ` · ${esc(aud(l.market_value_aud))} market value` : ''}</h3>
      <p class="cz-ld">${l.level === 1 ? 'Stand on the provider directly.' : `Stand on something at level ${l.level - 1}.`}</p>
      <ol class="cz-links">${links.map((k, i) => linkRow(k, idx, i >= per)).join('')}</ol>
      ${links.length > per ? `<button type="button" class="cz-more">Show all ${num(links.length)} links</button>` : ''}
    </div>`;
  }).join('');
  return `${html}
    ${chain.stopped ? `<p class="cz-stop">${esc(chain.stopped)}</p>` : ''}
    ${(chain.notes || []).length ? `<ul class="cz-notes">${chain.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`;
}
const mv = (n) => (n && n.market_value && n.market_value.aud) || 0;

function linkRow(k, idx, hidden) {
  const a = idx.get(k.from), b = idx.get(k.to);
  const r = k.record || {};
  const sym = a && a.kind === 'company' ? a.symbol : null;
  return `<li class="cz-link"${hidden ? ' hidden' : ''}>
    <div class="cz-who">${sym ? `<button type="button" class="cz-co" data-sym="${esc(sym)}">${esc(nodeName(a, k.from))}</button>` : `<b>${esc(nodeName(a, k.from))}</b>`}
      <span class="cz-use">${esc(k.use || '')} on</span> <b>${esc(nodeName(b, k.to))}</b>${a && a.market_value && a.market_value.aud ? `<span class="cz-mv">${esc(aud(a.market_value.aud))}</span>` : ''}</div>
    <p class="cz-rec mono"><span>${esc(r.name || k.for_host || '')}</span><span>${esc(r.record || '')}</span><span>${esc(r.value || '')}</span></p>
    <p class="cz-by">${lab(k.label)} ${byLine(k.source)}${k.note ? ` · ${esc(plainDates(k.note))}` : ''}${k.region_match === 'unknown' ? ' · Region not shown in the record' : ''}</p>
  </li>`;
}
export function wireMore(host) {
  host.addEventListener('click', (e) => {
    const b = e.target.closest('.cz-more'); if (!b) return;
    b.previousElementSibling.querySelectorAll('li[hidden]').forEach((li) => (li.hidden = false));
    b.remove();
  });
}

/* CALLS */
export function callRow(c, { checks = null, outcome = null } = {}) {
  const status = c.kind === 'simulation' ? 'simulation' : (outcome ? outcome.status : c.status || 'open');
  const basis = typeof c.basis === 'string' ? c.basis : c.basis && c.basis.words;
  const words = outcome ? outcome.words : c.outcome_words;
  return `<li class="call call-${esc(c.type)}" id="${c.id ? 'k-' + esc(c.id) : ''}">
    <span class="call-p"><b>${pct(c.probability)}</b><i style="--p:${Math.max(0, Math.min(1, c.probability || 0))}"></i></span>
    <div class="call-b">
      <p class="call-claim">${esc(c.claim)}</p>
      <p class="call-basis">${esc(String(basis || '').replace(/\baustralia\b/g, 'Australia'))}</p>
      <p class="call-meta">${stat(status)}<span>Due by ${esc(when(c.deadline))}</span>${c.hash ? `<span class="mono" title="${esc(c.hash)}">Sealed ${esc(short(c.hash))}</span>` : ''}</p>
      ${checks ? checkStrip(checks) : ''}
      ${words && status !== 'open' ? `<p class="call-out">${esc(plainOutcome(words))}</p>` : ''}
    </div>
  </li>`;
}
// The outcome words carry ISO times; show them as local times.
export function plainDates(w) { return String(w || '').replace(/\b(\d{4})-(\d{2})-(\d{2})\b(?!T)/g, (m, y, mo, d) => `${+d} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+mo - 1]} ${y}`); }
export function plainOutcome(w) { return String(w || '').replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (m) => when(m)); }

export function checkStrip(checks) {
  if (!checks.length) return `<p class="ck-strip none">No live check yet. The first one runs within five minutes.</p>`;
  const last = checks[checks.length - 1];
  const downs = checks.filter((x) => x.up === false).length;
  const lastWords = last.up === true ? `Up, status ${last.status_code}` : last.up === false ? `Down${last.status_code ? ', status ' + last.status_code : ''}` : 'The miner did not answer';
  return `<div class="ck-strip"><span class="ck-dots" aria-hidden="true">${checks.slice(-48).map((x) => `<i class="${x.up === true ? 'up' : x.up === false ? 'down' : 'na'}" title="${esc(when(x.at))}"></i>`).join('')}</span>
    <span class="ck-t">${num(checks.length)} live check${checks.length === 1 ? '' : 's'}, ${downs ? `${num(downs)} down` : 'none down'}. Last ${esc(ago(last.at))}: ${esc(lastWords)}. ${byLine(last.answered_by)}.</span></div>`;
}

export function sealBox(anchor, calls) {
  if (!anchor) return '';
  const p = anchor.publish || {};
  const pub = p.published
    ? `Published on ${esc(p.chain)} in block ${num(p.block_number)}. <a class="tlink" href="${esc(p.explorer)}" target="_blank" rel="noopener">See the transaction</a>`
    : 'Kept in the log. Publishing on chain is switched off for now.';
  return `<div class="seal">
    <p class="seal-h"><span class="mono">Sealed ${esc(when(anchor.at))}</span>${anchor.verified ? '<span class="st st-came_true">Checks out</span>' : '<span class="st st-did_not">Does not check out</span>'}</p>
    <p>Each call above was written once, hashed, and joined into one root. Change a single word and the root no longer matches.</p>
    <p class="mono seal-root">Root ${esc(anchor.root)}</p>
    <p class="seal-m">${num((anchor.calls || calls || []).length)} calls in this root. ${pub}</p>
  </div>`;
}

/* SCORE */
export function scoreFigs(s, { label = 'live' } = {}) {
  const o = s && s.overall;
  if (!o || !o.calls) return `<p class="empty">No ${label === 'backtest' ? 'backtest' : 'live'} call has settled yet, so there is nothing to score.</p>`;
  const beat = o.skill != null ? (o.skill > 0 ? 'Beats the baseline' : 'Does not beat the baseline yet') : '';
  return `<div class="sc-figs">
    <div><b>${num(o.calls)}</b><span>calls scored, ${num(o.came_true)} came true</span></div>
    <div><b>${f4(o.brier)}</b><span>Brier score. Lower is better.</span></div>
    <div><b>${f4(o.baseline_brier)}</b><span>Baseline Brier, from the share of earlier calls that came true</span></div>
    ${o.skill != null ? `<div><b class="${o.skill > 0 ? 'good' : ''}">${o.skill > 0 ? '+' : ''}${Math.round(o.skill * 100)}%</b><span>${beat}</span></div>` : ''}
  </div>`;
}
const TYPE = { restore: 'Restore calls', dark: 'Dark calls', restore_60: 'Restore within 1 h', restore_240: 'Restore within 4 h', restore_1440: 'Restore within 24 h' };
export function typeTable(by) {
  const rows = Object.entries(by || {});
  if (!rows.length) return '';
  return `<ol class="rows sc-table">
    <li class="row row-head"><span>Kind</span><span>Calls</span><span>Came true</span><span>Brier</span><span>Baseline</span></li>
    ${rows.map(([k, v]) => `<li class="row"><span class="row-main"><b>${esc(TYPE[k] || k)}</b></span><span>${num(v.calls)}</span><span>${num(v.came_true)}</span><span>${v.brier == null ? 'None yet' : f4(v.brier)}</span><span>${v.baseline_brier == null ? 'None yet' : f4(v.baseline_brier)}</span></li>`).join('')}
  </ol>`;
}
export function calibration(rows) {
  if (!rows || !rows.length) return '';
  return `<ol class="cal">${rows.map((r) => `<li>
    <span class="cal-r mono">${Math.round(r.from * 100)} to ${Math.round(r.to * 100)}%</span>
    <span class="cal-bar" aria-hidden="true"><i class="said" style="--w:${r.mean_probability}"></i><i class="was" style="--w:${r.share_true}"></i></span>
    <span class="cal-w">${esc(r.words)}</span></li>`).join('')}</ol>
    <p class="cal-key"><span><i class="said"></i>What Backcast said</span><span><i class="was"></i>How often it came true</span></p>`;
}

// Group call summaries by incident, newest first.
export function byIncident(calls) {
  const m = new Map();
  for (const c of calls || []) {
    let g = m.get(c.incident.id);
    if (!g) { g = { incident: c.incident, calls: [], first: c.created_at }; m.set(c.incident.id, g); }
    g.calls.push(c);
    if (c.created_at < g.first) g.first = c.created_at;
  }
  return [...m.values()].sort((a, b) => (a.first < b.first ? 1 : -1));
}
export const callHref = (incId) => `#/call/${encodeURIComponent(incId)}`;

export function incidentCard(g, { chain = null, live = true } = {}) {
  const inc = g.incident;
  const open = g.calls.filter((c) => c.status === 'open').length;
  const settled = g.calls.length - open;
  const right = g.calls.filter((c) => c.status === 'came_true').length;
  return `<a class="inc" href="${callHref(inc.id)}">
    <span class="inc-k mono">${live ? '<span class="dot live"></span>Open now' : 'Settled'} · ${esc(inc.provider.name)}${inc.impact ? ` · ${esc(IMPACT[inc.impact] || inc.impact)} impact` : ''}</span>
    <span class="inc-t">${esc(cleanTitle(inc.title))}</span>
    <span class="inc-n">${num(g.calls.length)} calls made ${esc(ago(g.first))}${open ? `, ${num(open)} still open` : ''}${settled ? `, ${num(settled)} settled, ${num(right)} came true` : ''}</span>
    ${chain ? `<span class="inc-c">${num(chain.companies)} listed companies stand on it, ${esc(aud(chain.market_value_aud))} market value at stake</span>` : ''}
    <i aria-hidden="true">→</i>
  </a>`;
}

export function incHead(inc) {
  const bits = [];
  if (inc.started_at) bits.push(`Started ${esc(when(inc.started_at))}`);
  if (inc.impact) bits.push(`${esc((IMPACT[inc.impact] || inc.impact).replace(/^./, (x) => x.toUpperCase()))} impact on its status page`);
  if (inc.touches && inc.touches.length) bits.push(`Touches ${esc(touchWords(inc.touches))}`);
  if (inc.touches_australia === true) bits.push('Reached Australia');
  return bits.join(' · ');
}
export { ROLE };
