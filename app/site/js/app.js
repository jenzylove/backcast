import { api, apiOnce, aud, audCounter, countUp, esc, num, day, ago, duration, namedProviders, cleanTitle, groupFelt, feltGroupsHTML, ROLE, minerNames, answeredLine } from './lib.js';
import { createMap } from './geo.js';
import { mountFootprint, titleCase } from './footprint.js';
import { when, pct, lab, stat, loopStrip, chainTiers, chainTotals, chainLevels, wireMore, callRow, sealBox, scoreFigs, typeTable, calibration, byIncident, callHref, incidentCard, incHead, plainOutcome, touchWords } from './cascade.js';

const bar = document.getElementById('bar');
bar.querySelector('.menu-btn').addEventListener('click', (e) => { const o = bar.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', o); });

const views = Object.fromEntries([...document.querySelectorAll('.view')].map((v) => [v.dataset.view, v]));
const tabs = [...document.querySelectorAll('#tabs a')];
const mapP = apiOnce('/api/map');
const started = {};
const TITLES = { call: 'Call', live: 'Live', scoreboard: 'Scoreboard', detonate: 'Detonate', check: 'Check a business', replay: 'Replay' };

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'miners') { location.replace('/proof#miners'); return; }
  if (parts[0] === 'provider') { location.replace('#/detonate' + (parts[1] ? '/' + encodeURIComponent(parts[1]) : '') + (parts[2] ? '/' + parts[2] : '')); return; }
  const name = views[parts[0]] ? parts[0] : 'live';
  for (const [k, v] of Object.entries(views)) v.hidden = k !== name;
  const tabName = name === 'call' ? 'live' : name;
  tabs.forEach((a) => (a.dataset.v === tabName ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  bar.classList.remove('open');
  if (sheet.classList.contains('open')) closeSheet();
  ({ check, detonate, replay, live, call, scoreboard })[name](parts.slice(1));
  document.title = `Backcast · ${TITLES[name]}`;
  if (name === 'call') scrollTo(0, 0);
}
addEventListener('hashchange', () => route());

const wait = (t) => `<div class="fp-wait"><span class="pulse" aria-hidden="true"></span><span>${esc(t)}</span></div>`;
const plain = (m) => `<p class="plain-msg">${esc(m)}</p>`;

// Live calls that name a company, for the company sheet and the Check view.
let callsP = null, callsAt = 0;
function allCalls() {
  if (!callsP || Date.now() - callsAt > 60000) { callsAt = Date.now(); callsP = api('/api/calls?limit=500'); }
  return callsP;
}
async function callsFor(symbol) {
  const r = await allCalls();
  if (!r.ok) return null;
  return r.data.calls.filter((c) => c.company && c.company.symbol === symbol);
}
function callsForHTML(name, list) {
  if (list == null) return '';
  const open = list.filter((c) => c.status === 'open');
  if (!list.length) return `<p class="cf-none">No call Backcast has made names ${esc(name)} so far. When a provider it stands on breaks, its calls show here.</p>`;
  return `<ol class="cf-list">${list.slice(0, 6).map((c) => `<li><a href="${callHref(c.incident.id)}">${stat(c.status)}<span>${esc(c.incident.provider.name)}: ${esc(cleanTitle(c.incident.title))}</span><b>${pct(c.probability)}</b></a></li>`).join('')}</ol>
    <p class="cf-sum">${num(list.length)} ${list.length === 1 ? 'call names' : 'calls name'} ${esc(name)}${open.length ? `, ${num(open.length)} open now` : ''}.</p>`;
}

/* CHECK */
let fp;
function check([domain]) {
  if (!fp) {
    fp = mountFootprint(document.getElementById('fp-app'), {
      appLinks: '/app', showReplays: true,
      onDomain: (d) => { started.check = d; const want = `#/check/${encodeURIComponent(d)}`; if (location.hash !== want) history.replaceState(null, '', want); },
      onResult: async (d, el) => {
        if (!d.company || !el) return;
        const box = document.createElement('div');
        box.className = 'cf';
        box.innerHTML = `<h3 class="sub">Calls Backcast has made about ${esc(titleCase(d.company.name))}</h3>${wait('Reading the call log')}`;
        el.insertBefore(box, el.querySelector('.fp-replays'));
        const list = await callsFor(d.company.symbol);
        box.innerHTML = `<h3 class="sub">Calls Backcast has made about ${esc(titleCase(d.company.name))}</h3>${list == null ? plain('The call log is not reachable just now.') : callsForHTML(titleCase(d.company.name), list)}`;
      },
    });
  }
  if (domain && started.check !== domain) { const inp = document.querySelector('#fp-app input'); if (inp) inp.value = domain; fp.go(domain); }
}

/* A map for a chain: one per host, built once. */
const maps = new WeakMap();
async function chainMap(host, chain, onPick) {
  const m = await mapP;
  if (!m.ok) { host.innerHTML = ''; return null; }
  let map = maps.get(host);
  if (!map) { map = await createMap(host, { companies: m.data.companies, onPick }); maps.set(host, map); }
  const tiers = chainTiers(chain);
  map.strike(Object.keys(tiers), { name: chain.hit.provider.name, tiers });
  return map;
}
const mapKey = (chain) => {
  const t = chainTiers(chain), far = Object.values(t).some((l) => l > 1);
  return `<p class="map-key"><span><i class="k1"></i>Level 1, stands on it directly</span>${far ? '<span><i class="k2"></i>Level 2, stands on it through a vendor or another company</span>' : ''}</p>`;
};
/* COMPANY SHEET: live facts from the miners */
const sheet = document.getElementById('sheet'), scrim = document.getElementById('scrim'), sbody = document.getElementById('sheet-body');
let lastFocus = null, cseq = 0;
function closeSheet() { sheet.classList.remove('open'); sheet.setAttribute('aria-hidden', 'true'); scrim.hidden = true; if (lastFocus) lastFocus.focus(); }
sheet.querySelector('.sheet-x').addEventListener('click', closeSheet);
scrim.addEventListener('click', closeSheet);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet.classList.contains('open')) closeSheet(); });
async function openCompany(symbol) {
  const id = ++cseq;
  lastFocus = document.activeElement;
  sheet.classList.add('open'); sheet.setAttribute('aria-hidden', 'false'); scrim.hidden = false;
  sheet.querySelector('.sheet-x').focus();
  const mm = await mapP;
  const base = mm.ok ? mm.data.companies.find((c) => c.symbol === symbol) : null;
  sbody.innerHTML = `<p class="sh-kick mono">${esc(symbol)}</p><h2 class="sh-h" id="sheet-h">${esc(base ? titleCase(base.name) : symbol)}</h2>${wait('Asking the live miners')}`;
  const [r, cl] = await Promise.all([api(`/api/company?symbol=${encodeURIComponent(symbol)}`, { timeout: 40000 }), callsFor(symbol)]);
  if (id !== cseq) return;
  if (!r.ok) { sbody.querySelector('.fp-wait').outerHTML = `<p class="plain-msg">${esc(r.message)}</p>`; return; }
  const c = r.data;
  const names = await minerNames();
  if (id !== cseq) return;
  const by = (a) => (a && a.answered_by ? `<span class="fb">${answeredLine(a.answered_by, names)}</span>` : '');
  const facts = [];
  if (c.price && c.price.aud != null) facts.push(`<li><span class="fk">Share price</span><span class="fv">AUD ${esc(Number(c.price.aud).toFixed(2))}</span>${by(c.price)}</li>`);
  if (c.market_value && c.market_value.aud != null) facts.push(`<li><span class="fk">Market value</span><span class="fv">${esc(aud(c.market_value.aud))}</span>${by(c.market_value)}</li>`);
  if (c.storm && c.storm.risk_level) facts.push(`<li><span class="fk">Storm risk at the head office, next ${num(c.storm.window_hours)} hours</span><span class="fv">${esc(cap1(c.storm.risk_level))}</span>${by(c.storm)}</li>`);
  if (c.power && c.power.usd_per_mwh != null) facts.push(`<li><span class="fk">Power price in ${esc(c.hq && c.hq.state ? c.hq.state : c.power.zone)} right now</span><span class="fv">${c.power.aud_per_mwh != null ? 'AUD ' + esc(Number(c.power.aud_per_mwh).toFixed(0)) : 'USD ' + esc(Number(c.power.usd_per_mwh).toFixed(0))} a MWh</span>${by(c.power)}</li>`);
  const where = c.hq && c.hq.city ? `Head office in ${esc(c.hq.city)}${c.hq.state ? ', ' + esc(c.hq.state) : ''}` : '';
  sbody.innerHTML = `<p class="sh-kick mono">${esc(c.symbol)}${c.industry ? ' · ' + esc(c.industry) : ''}</p>
    <h2 class="sh-h" id="sheet-h">${esc(titleCase(c.name))}</h2>
    <p class="sh-sub">${[where, c.domain ? esc(c.domain) : ''].filter(Boolean).join(' · ')}</p>
    ${facts.length ? `<h3 class="sub">Live, from the miners</h3><ul class="facts">${facts.join('')}</ul>` : ''}
    <h3 class="sub">What it stands on</h3>
    <ul class="sh-on">${(c.stands_on || []).filter((x) => x.provider).map((x) => `<li><span class="r">${esc(x.role_label)}</span>
      <a href="#/detonate/${encodeURIComponent(x.provider.id)}">${esc(x.provider.name)}</a>
      ${x.also_on ? `<p>${num(x.also_on.companies)} large companies, ${esc(aud(x.also_on.market_cap_aud))}, stand on it for this.</p>` : ''}</li>`).join('')}</ul>
    <h3 class="sub sh-calls">Calls that name it</h3>
    ${callsForHTML(titleCase(c.name), cl) || plain('The call log is not reachable just now.')}
    ${c.domain ? `<p class="end"><a class="tlink" href="#/check/${encodeURIComponent(c.domain)}">Check ${esc(c.domain)} live</a></p>` : ''}`;
  sbody.querySelectorAll('.sh-on a, .end a, .cf-list a').forEach((a) => a.addEventListener('click', closeSheet));
}
function cap1(s) { s = String(s || '').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); }

/* REPLAY */
async function replay() {
  if (started.replay) return; started.replay = true;
  const host = document.getElementById('rp-app');
  host.innerHTML = wait('Opening the replay');
  const r = await apiOnce('/api/replay?case=hwl');
  if (!r.ok) { host.innerHTML = `<p class="plain-msg">${esc(r.message)}</p>`; started.replay = false; return; }
  const d = r.data, c = d.case, sc = d.score;
  const t = (s) => new Date(s).getTime();
  const a = t(c.hacked_on), z = t(c.official_names_on);
  const pos = (s) => (((t(s) - a) / (z - a)) * 100).toFixed(2);
  const months = (s) => Math.round((t(s) - a) / (30.44 * 864e5));
  const found = d.named.filter((x) => x.on_official_list).sort((x, y) => (y.value_aud || 0) - (x.value_aud || 0));
  host.innerHTML = `
    <div class="rp-figs">
      <div><span class="rp-n"><em>${num(sc.found)}</em> of ${num(d.official.count)}</span><span class="rp-t">agencies on the official list, named from records that were public before the hack</span></div>
      <div><span class="rp-n"><em>${num(sc.live_right)}</em> of ${num(sc.marked_live)}</span><span class="rp-t">agencies it marked as live clients on the day were right</span></div>
      <div><span class="rp-n">${num(d.records.contracts)}</span><span class="rp-t">public contracts read, ${esc(day(d.records.from))} to ${esc(day(d.records.to))}</span></div>
    </div>
    <div class="rp-time in">
      <h3 class="sub">How long the list took</h3>
      <div class="rp-scale">
        <div class="rp-gap" style="left:0;width:100%"></div>
        <div class="rp-mark bc" style="left:0%"><span class="mono">${esc(day(c.hacked_on))}</span><b>The hack · public records already name ${num(sc.found)}</b></div>
        <div class="rp-mark" style="left:${pos(c.official_count_on)}%"><span class="mono">${esc(day(c.official_count_on))}</span><b>The count · ${months(c.official_count_on)} months</b></div>
        <div class="rp-mark end"><span class="mono">${esc(day(c.official_names_on))}</span><b>The names · ${months(c.official_names_on)} months</b></div>
      </div>
    </div>
    <div class="rp-list">
      <h3 class="sub">All ${num(found.length)} agencies named from the records and later on the official list</h3>
      <ol class="rows">
        <li class="row row-head"><span>Agency</span><span>Contracts</span><span>Value</span><span>On the day</span></li>
        ${found.map((x) => `<li class="row"><span class="row-main"><b>${esc(x.agency)}</b></span><span class="row-side">${num(x.contracts)} contract${x.contracts === 1 ? '' : 's'}</span><span class="row-side">${esc(aud(x.value_aud))}</span><span class="tick">${x.running_on_day ? 'Contract running' : ''}</span></li>`).join('')}
      </ol>
      <p class="end">The official list is the government's own answer to a Senate question.</p>
    </div>
    ${d.others && d.others.length ? `
    <div class="rp-list others" style="margin-top:72px">
      <h3 class="sub">The same lookup, ready for other suppliers to government</h3>
      <ol class="rows">
        <li class="row row-head"><span>Supplier</span><span>Agencies it serves</span><span>Contract value</span></li>
        ${d.others.map((o) => `<li class="row"><span class="row-main"><b>${esc(o.supplier)}</b></span><span class="row-side">${num(o.agencies)} agencies</span><span class="row-side">${esc(aud(o.value_aud))}</span></li>`).join('')}
      </ol>
      <p class="end">If one of these suppliers were hit tomorrow, Backcast would have the list of agencies the same day.</p>
    </div>` : ''}`;
}


/* LIVE: the incidents Backcast is calling now, and what settled lately */
async function live() {
  const host = document.getElementById('live-app');
  if (started.live && Date.now() - started.live < 60000) return;
  started.live = Date.now();
  host.innerHTML = loopStrip() + wait('Reading the call log and the status pages');
  const [cr, sr, ir] = await Promise.all([api('/api/calls?status=open&limit=500'), api('/api/scoreboard'), api('/api/incidents')]);
  const openGroups = cr.ok ? byIncident(cr.data.calls) : [];
  const sb = sr.ok ? sr.data.live : null;
  const recent = sb ? byIncident(sb.recent) : [];
  const read = ir.ok ? `Backcast last read ${num(ir.data.feeds_read)} providers' status pages ${esc(ago(ir.data.read_at))}. It reads them again every few minutes, all day.` : '';

  // the chain size for each open incident, from its first call
  const chains = await Promise.all(openGroups.slice(0, 8).map(async (g) => {
    const d = await api(`/api/calls?id=${encodeURIComponent(g.calls[g.calls.length - 1].id)}`);
    return d.ok && d.data.call.evidence ? d.data.call.evidence.chain : null;
  }));

  let openHTML;
  if (!cr.ok) openHTML = plain(cr.message);
  else if (!openGroups.length) openHTML = `<div class="quiet"><span class="dot"></span><div><p class="quiet-h">Nothing is breaking right now.</p>
      <p>No provider incident that touches a website front door, name lookups or email is open, so there is no call to make. ${read}</p></div></div>`;
  else openHTML = `<div class="incs">${openGroups.map((g, i) => incidentCard(g, { chain: chains[i], live: true })).join('')}</div>${read ? `<p class="fine">${read}</p>` : ''}`;

  const t = sb && sb.totals;
  const o = sb && sb.score && sb.score.overall;
  host.innerHTML = `${loopStrip()}
    <h2 class="sub lv-h">${openGroups.length ? `Open now: ${num(openGroups.length)} incident${openGroups.length === 1 ? '' : 's'}` : 'Open now'}</h2>
    ${openHTML}
    ${t ? `<div class="board-tot lv-tot">
      <div><b>${num(t.calls)}</b><span>calls made since ${esc(day(sb.since))}</span></div>
      <div><b>${num(t.resolved)}</b><span>settled from the record</span></div>
      ${o && o.calls ? `<div><b>${Number(o.brier).toFixed(3)}</b><span>Brier score, against ${Number(o.baseline_brier).toFixed(3)} for the baseline</span></div>` : ''}
      <div><a class="tlink" href="#/scoreboard">See the scoreboard</a></div>
    </div>` : sr.ok && sr.data.live_words ? plain(sr.data.live_words) : ''}
    <h2 class="sub lv-h">Settled lately</h2>
    ${recent.length ? `<div class="incs">${recent.slice(0, 6).map((g) => incidentCard(g, { live: false })).join('')}</div>` : `<p class="empty">No call has settled yet. The first ones settle within an hour of the next incident.</p>`}
    <div id="lv-feed"></div>`;

  if (ir.ok) {
    const felt = ir.data.felt || [];
    const groups = groupFelt(felt);
    document.getElementById('lv-feed').innerHTML = `<details class="lv-more"><summary>Every incident in the last 30 days that touched a front door, name lookups or email (${num(felt.length)})</summary>
      ${groups.length ? `<div class="igs">${feltGroupsHTML(groups, { appLinks: '' })}</div>` : '<p class="empty">None in the last 30 days.</p>'}
      <p class="end">Read ${esc(ago(ir.data.read_at))} from ${num(ir.data.feeds_read)} providers' own status pages. Calls started with the call log, so older incidents have none.</p></details>`;
  }
}

/* CALL: one incident, the whole loop on one page */
async function call([incId]) {
  const host = document.getElementById('call-app');
  if (!incId) { location.replace('#/live'); return; }
  if (started.call === incId && Date.now() - started.callAt < 60000) return;
  started.call = incId; started.callAt = Date.now();
  host.innerHTML = `<div class="v-head"><p class="v-kick mono">Call</p></div>${wait('Opening the call')}`;
  const lr = await api(`/api/calls?incident=${encodeURIComponent(incId)}&limit=500`);
  if (started.call !== incId) return;
  if (!lr.ok) { host.innerHTML = `<div class="v-head"><p class="v-kick mono">Call</p></div>${plain(lr.message)}`; started.call = null; return; }
  const list = lr.data.calls.slice().reverse(); // oldest first, the order they were written
  if (!list.length) { host.innerHTML = `<div class="v-head"><p class="v-kick mono">Call</p><h1 class="v-h">No calls here.</h1></div>${plain('Backcast has no calls for that incident. It may have started before the call log did.')}<p class="end"><a class="tlink" href="#/live">Back to Live</a></p>`; return; }
  const details = await Promise.all(list.map((c) => api(`/api/calls?id=${encodeURIComponent(c.id)}`)));
  if (started.call !== incId) return;
  const full = details.map((d, i) => (d.ok ? d.data : { call: list[i], outcome: null, checks: [], chain: null, anchor: null, skipped: [] }));
  const lead = full.find((x) => x.chain) || full[0];
  const inc = lead.call.incident;
  const chain = lead.chain;
  const open = list.filter((c) => c.status === 'open').length;
  const restore = full.filter((x) => x.call.type === 'restore');
  const dark = full.filter((x) => x.call.type === 'dark');
  const settled = list.filter((c) => c.status === 'came_true' || c.status === 'did_not');
  const right = settled.filter((c) => c.status === 'came_true').length;
  const made = lead.call.created_at;
  const ageMin = Math.round((Date.parse(made) - Date.parse(inc.started_at)) / 60000);

  host.innerHTML = `
    <div class="v-head">
      <p class="v-kick mono">${open ? '<span class="dot live"></span>Open call' : 'Settled call'} · ${esc(inc.provider.name)}</p>
      <h1 class="v-h">${esc(inc.provider.name)} broke.</h1>
      <p class="goal">${esc(cleanTitle(inc.title))}</p>
    </div>
    ${loopStrip(-1, { links: true })}

    <section class="cz" id="c-hit">
      <h2 class="cz-h"><span class="mono">1</span>Hit</h2>
      <p class="cz-lead">${incHead(inc)}.</p>
      <p class="cz-fine">Read from ${esc(inc.provider.name)}'s own status page${inc.url ? `. <a class="tlink" href="${esc(inc.url)}" target="_blank" rel="noopener">Their report</a>` : '.'}</p>
    </section>

    <section class="cz" id="c-chain">
      <h2 class="cz-h"><span class="mono">2</span>Chain</h2>
      ${chain ? `<p class="cz-lead">Who stands on ${esc(inc.provider.name)} for ${esc(touchWords(inc.touches))}, level by level, as read when the call was made on ${esc(when(chain.built_at))}.</p>
      ${chainTotals(chain)}
      <div class="cz-map"><div class="pv-map" id="cz-map"></div>${mapKey(chain)}</div>
      <div class="cz-levels">${chainLevels(chain)}</div>` : plain('The chain for this call is not in the log.')}
    </section>

    <section class="cz" id="c-call">
      <h2 class="cz-h"><span class="mono">3</span>Call</h2>
      <p class="cz-lead">Written ${esc(when(made))}, ${num(ageMin)} minutes after it started. ${num(list.length)} calls, each with a probability and a deadline. Never edited after.</p>
      <h3 class="sub">Will ${esc(inc.provider.name)} fix it in time?</h3>
      <ol class="calls">${restore.map((x) => callRow(x.call, { outcome: x.outcome })).join('')}</ol>
      ${dark.length ? `<h3 class="sub">Will these websites go dark while it is open?</h3>
      <ol class="calls">${dark.map((x) => callRow(x.call, { outcome: x.outcome, checks: x.checks || [] })).join('')}</ol>` : ''}
      ${(lead.skipped || []).length ? `<details class="skipped"><summary>Not called (${num(lead.skipped.length)})</summary><ul>${lead.skipped.map((s) => `<li><b>${esc(s.symbol)}</b> ${esc(s.reason)}</li>`).join('')}</ul></details>` : ''}
      ${sealBox(lead.anchor, list)}
    </section>

    <section class="cz" id="c-proof">
      <h2 class="cz-h"><span class="mono">4</span>Proof</h2>
      <p class="cz-lead">${dark.length ? `The Uptime Check miner fetches each named website every five minutes while the incident is open, and once after. ` : ''}Restore calls settle from the time ${esc(inc.provider.name)}'s own feed marks it resolved.</p>
      <ol class="proof-l">${full.map((x) => proofRow(x)).join('')}</ol>
    </section>

    <section class="cz" id="c-score">
      <h2 class="cz-h"><span class="mono">5</span>Score</h2>
      <p class="cz-lead">${settled.length ? `${num(settled.length)} of these calls have settled and ${num(right)} came true. Each one is now in the scoreboard with its Brier score.` : 'None of these calls has settled yet. Each one goes to the scoreboard the moment the record settles it.'}${open ? ` ${num(open)} still open.` : ''}</p>
      <p><a class="btn btn-line" href="#/scoreboard">See the scoreboard</a></p>
    </section>`;

  if (chain) chainMap(document.getElementById('cz-map'), chain, (c) => openCompany(c.symbol));
}
function proofRow(x) {
  const c = x.call, o = x.outcome;
  const who = c.type === 'dark' ? titleCase(c.company.name) : `Restore within ${c.horizon_minutes >= 60 ? c.horizon_minutes / 60 + ' h' : c.horizon_minutes + ' minutes'}`;
  let what;
  if (o) what = plainOutcome(o.words);
  else if (c.type === 'dark') what = (x.checks || []).length ? `${num(x.checks.length)} checks so far, last one ${ago(x.checks[x.checks.length - 1].at)}.` : 'Waiting for the first check.';
  else what = `Waiting for the feed to mark it resolved, or for ${when(c.deadline)}.`;
  return `<li>${stat(o ? o.status : 'open')}<b>${esc(who)}</b><span>${esc(what)}</span></li>`;
}

/* DETONATE: a simulation on real records */
let dt = null;
async function detonate([id, roles, impact]) {
  const pick = document.getElementById('pv-pick'), rolesEl = document.getElementById('pv-roles'), impEl = document.getElementById('pv-impact'), out = document.getElementById('dt-out');
  if (!dt) {
    out.innerHTML = wait('Opening the map');
    const m = await mapP;
    if (!m.ok) { out.innerHTML = plain(m.message); return; }
    const provs = namedProviders(m.data, 3).slice(0, 12);
    pick.innerHTML = provs.map((p) => `<a class="chip" href="#/detonate/${encodeURIComponent(p.id)}" data-id="${esc(p.id)}">${esc(p.name)}</a>`).join('');
    dt = { provs, all: m.data };
  }
  if (!id) { location.replace(`#/detonate/${encodeURIComponent(dt.provs[0].id)}`); return; }
  const p = dt.all.providers.find((x) => x.id === id);
  const have = p ? ['front', 'dns', 'mail'].filter((r) => p.roles && p.roles[r]) : [];
  const role = have.includes(roles) ? roles : 'all';
  impact = ['minor', 'major', 'critical'].includes(impact) ? impact : 'major';
  const href = (r, i) => `#/detonate/${encodeURIComponent(id)}/${r}/${i}`;
  pick.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', b.dataset.id === id));
  rolesEl.innerHTML = have.length > 1 ? `<span class="pv-roles-lead">Breaks</span>` + ['all', ...have].map((r) => `<a class="chip" href="${href(r, impact)}" aria-pressed="${r === role}">${r === 'all' ? 'Every job it does' : esc(ROLE[r])}</a>`).join('') : '';
  impEl.innerHTML = `<span class="pv-roles-lead">How bad</span>` + ['minor', 'major', 'critical'].map((i) => `<a class="chip" href="${href(role, i)}" aria-pressed="${i === impact}">${i[0].toUpperCase() + i.slice(1)}</a>`).join('');

  const key = [id, role, impact].join('/');
  if (started.detonate === key) return;
  started.detonate = key;
  out.innerHTML = wait(`Building the chain under ${p ? p.name : id} from real records`);
  const r = await api(`/api/detonate?provider=${encodeURIComponent(id)}${role === 'all' ? '' : '&roles=' + role}&impact=${impact}`, { timeout: 45000 });
  if (started.detonate !== key) return;
  if (!r.ok) { out.innerHTML = plain(r.status === 404 ? 'Backcast has no record of that provider.' : r.message); started.detonate = null; return; }
  const d = r.data, chain = d.chain, sc = d.scenario;
  const restore = d.would_call.filter((c) => c.type === 'restore'), dark = d.would_call.filter((c) => c.type === 'dark');
  out.innerHTML = `
    <div class="sim"><span class="lab lab-simulation">Simulation</span><p>${esc(d.words)} The records under it are real, and each link says how fresh it is.</p></div>
    <section class="cz">
      <h2 class="cz-h"><span class="mono">1</span>Hit</h2>
      <p class="cz-lead">Suppose ${esc(sc.provider.name)} had a ${esc(sc.impact)} outage of ${esc(touchWords(sc.roles))} now.</p>
    </section>
    <section class="cz">
      <h2 class="cz-h"><span class="mono">2</span>Chain</h2>
      ${chainTotals(chain)}
      <div class="cz-map"><div class="pv-map" id="dt-map"></div>${mapKey(chain)}</div>
      <div class="cz-levels">${chainLevels(chain)}</div>
    </section>
    <section class="cz">
      <h2 class="cz-h"><span class="mono">3</span>The calls it would make</h2>
      <p class="cz-lead">Base rates from ${num(d.history.incidents)} past incidents in ${num(d.history.feeds_read)} providers' status feeds. In a real incident these would be sealed, checked live and scored.</p>
      <h3 class="sub">Would ${esc(sc.provider.name)} fix it in time?</h3>
      <ol class="calls">${restore.map((c) => callRow(c)).join('')}</ol>
      ${dark.length ? `<h3 class="sub">Would these websites go dark?</h3><ol class="calls">${dark.map((c) => callRow(c)).join('')}</ol>` : ''}
    </section>
    <p class="end">See real calls on <a class="tlink" href="#/live">Live</a>, and how they scored on the <a class="tlink" href="#/scoreboard">scoreboard</a>.</p>`;
  chainMap(document.getElementById('dt-map'), chain, (c) => openCompany(c.symbol));
}
for (const id of ['dt-out', 'call-app']) {
  const el = document.getElementById(id);
  wireMore(el);
  el.addEventListener('click', (e) => { const b = e.target.closest('.cz-co'); if (b) openCompany(b.dataset.sym); });
}

/* SCOREBOARD */
async function scoreboard() {
  const host = document.getElementById('sb-app');
  if (started.sb && Date.now() - started.sb < 60000) return;
  started.sb = Date.now();
  host.innerHTML = wait('Reading the scoreboard');
  const r = await api('/api/scoreboard');
  if (!r.ok) { host.innerHTML = plain(r.message); started.sb = 0; return; }
  const { live: L, live_words, backtest: B } = r.data;
  let liveHTML;
  if (!L) liveHTML = plain(live_words || 'The live call log is not reachable just now.');
  else {
    const t = L.totals, s = L.score;
    liveHTML = `
      <div class="board-tot">
        <div><b>${num(t.calls)}</b><span>calls made${L.since ? ` since ${esc(day(L.since))}` : ''}</span></div>
        <div><b>${num(t.open)}</b><span>still open</span></div>
        <div><b>${num(t.resolved)}</b><span>settled</span></div>
        <div><b>${num(t.incidents)}</b><span>incidents called</span></div>
      </div>
      <h3 class="sub">The score</h3>
      ${scoreFigs(s)}
      ${typeTable(s.by_type)}
      ${s.calibration && s.calibration.overall && s.calibration.overall.length ? `<h3 class="sub sb-gap">Said versus happened</h3>${calibration(s.calibration.overall)}` : ''}
      ${s.could_not_check ? `<p class="fine">${num(s.could_not_check)} call${s.could_not_check === 1 ? '' : 's'} could not be checked and ${s.could_not_check === 1 ? 'is' : 'are'} left out of the score.</p>` : ''}
      ${s.words ? `<p class="fine">${esc(s.words)}</p>` : ''}
      <p class="log-ok">${L.log.ok ? `<span class="st st-came_true">Log checks out</span> All ${num(L.log.calls)} call lines match their hashes and each points at the one before. ${num(L.anchors)} sealed root${L.anchors === 1 ? '' : 's'}.` : `<span class="st st-did_not">Log does not check out</span> ${num(L.log.broken.length)} call lines were changed or removed.`}</p>
      ${L.open.length ? `<h3 class="sub sb-gap">Open now</h3><ol class="calls sm">${L.open.map((c) => smallCall(c)).join('')}</ol>` : ''}
      ${L.recent.length ? `<h3 class="sub sb-gap">Settled lately</h3><ol class="calls sm">${L.recent.map((c) => smallCall(c)).join('')}</ol>` : ''}`;
  }
  const btHTML = B ? `
    <section class="bt">
      <p class="v-kick mono">Kept apart <span class="lab lab-backtest">Backtest</span></p>
      <h2 class="bt-h">The restore rule, run on the past.</h2>
      <p class="bt-w">${esc(B.words)}</p>
      ${scoreFigs(B.score, { label: 'backtest' })}
      ${typeTable(B.score.by_type)}
      <p class="fine">${num(B.incidents)} incidents from ${num(B.feeds_read)} status feeds, ${esc(day(B.from))} to ${esc(day(B.to))}. Built ${esc(day(B.built_at))}.</p>
    </section>` : '';
  host.innerHTML = `${loopStrip(4)}<section class="sb-live"><p class="v-kick mono">Live calls <span class="lab lab-live">Live</span></p>${liveHTML}</section>${btHTML}`;
}
function smallCall(c) {
  return `<li class="call sm"><a href="${callHref(c.incident.id)}"><span class="call-p"><b>${pct(c.probability)}</b></span>
    <span class="call-b"><span class="call-claim">${esc(c.claim)}</span><span class="call-meta">${stat(c.status)}<span>${esc(c.incident.provider.name)}, ${esc(day(c.created_at))}</span></span></span></a></li>`;
}

route();
