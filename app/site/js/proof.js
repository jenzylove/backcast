// The proof page: a calm dashboard, every figure read live.
import { api, apiOnce, aud, esc, num, day, ago, copyText, minerSort, minerShort, minerRecord, minerNames } from './lib.js';
import { sampleDomains, shortIssuer } from './footprint.js';

const bar = document.getElementById('bar');
bar.querySelector('.menu-btn').addEventListener('click', (e) => { const o = bar.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', o); });

const boardP = apiOnce('/api/board');
const fail = (host, msg) => { host.innerHTML = `<p class="plain-msg">${esc(msg)}</p>`; };

/* THE MINERS */
(async function miners() {
  const host = document.getElementById('pr-miners');
  const r = await boardP;
  if (!r.ok) return fail(host, r.message);
  const b = r.data;
  const act = b.miners.filter((m) => m.status === 'active').sort(minerSort);
  const firsts = act.reduce((s, m) => s + (m.firsts || 0), 0);
  const full = act.reduce((s, m) => s + (m.full_marks || 0), 0);
  host.innerHTML = `
    <div class="board-tot">
      <div><b>${num(b.totals.active)}</b><span>miners active</span></div>
      <div><b>${num(b.totals.rounds_scored)}</b><span>rounds scored</span></div>
      ${full ? `<div><b>${num(full)}</b><span>full marks</span></div>` : ''}
      ${firsts ? `<div><b>${num(firsts)}</b><span>first places</span></div>` : ''}
    </div>
    <ol class="rows pr-miners">
      <li class="row row-head"><span>Miner</span><span>What it answers</span><span>Its record on Telegraph</span><span></span></li>
      ${act.map((m) => `<li class="row">
        <span class="m-name"><b>${esc(minerShort(m))}</b><button type="button" class="m-slug" data-copy="${esc(m.slug)}" title="Copy the name to ask it">${esc(m.slug)}</button></span>
        <span class="row-main">${esc(m.answers || '')}</span>
        <span class="m-rec">${minerRecord(m)}</span>
        <span class="m-link">${m.network_url ? `<a class="tlink" href="${esc(m.network_url)}" target="_blank" rel="noopener">On the network</a>` : ''}</span>
      </li>`).join('')}
    </ol>
    <p class="end">Any team on Telegraph can ask one of these miners by name. Tap a name to copy it. Read ${esc(ago(b.read_at))}.</p>`;
  host.addEventListener('click', (e) => { const btn = e.target.closest('[data-copy]'); if (btn) copyText(btn.dataset.copy, btn); });
})();

/* A LIVE RUN */
const ASK = {
  front: 'Who runs the front door of its website?',
  dns: 'Where is its name looked up?',
  mail: 'Who receives its email?',
  certificate: 'Who vouches for its website certificate?',
  mail_rules: 'What rules protect its email name?',
};
(async function run() {
  const chips = document.getElementById('pr-chips');
  const host = document.getElementById('pr-run');
  const m = await apiOnce('/api/map');
  const list = m.ok ? sampleDomains(m.data, 5) : [];
  if (!list.length) return fail(host, m.ok ? 'The samples are being prepared.' : m.message);
  chips.innerHTML = `<span class="chips-lead">Sample</span>` + list.map((d) => `<button type="button" class="chip" data-d="${esc(d)}">${esc(d)}</button>`).join('');
  let seq = 0, ran = false;
  async function go(d) {
    ran = true;
    const id = ++seq;
    chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', c.dataset.d === d));
    const t0 = performance.now();
    host.innerHTML = `<div class="fp-wait"><span class="pulse" aria-hidden="true"></span><span>Asking the live miners about <b>${esc(d)}</b></span></div>`;
    const [r, names] = await Promise.all([api(`/api/footprint?domain=${encodeURIComponent(d)}`, { timeout: 45000 }), minerNames()]);
    if (id !== seq) return;
    if (!r.ok) return fail(host, r.message);
    const secs = (performance.now() - t0) / 1000;
    const rows = r.data.stands_on || [];
    const miners = new Set(rows.map((x) => x.answered_by && x.answered_by.miner).filter(Boolean));
    host.innerHTML = `
      <ol class="rows pr-run">
        <li class="row row-head"><span>Asked</span><span>Answered by</span><span>Time</span><span>Record</span></li>
        ${rows.map((x) => { const by = x.answered_by || {}; const p = x.proof; const nm = by.name || names.get(by.miner) || by.miner || '';
          return `<li class="row">
          <span class="row-main">${esc(ASK[x.role] || x.role_label || x.role)}</span>
          <span>${nm ? `${esc(nm)}<small>${by.via === 'telegraph' ? 'asked through Telegraph' : 'on Telegraph'}${by.via === 'telegraph' && typeof by.cost_usd === 'number' ? ` · paid ${by.cost_usd.toFixed(by.cost_usd < 0.01 ? 3 : 2)} test USDC` : ''}${by.via === 'telegraph' && by.receipt ? ` · receipt <span class="mono" title="${esc(by.receipt)}">${esc(by.receipt.slice(0, 6) + '…' + by.receipt.slice(-4))}</span>` : ''}</small>` : ''}</span>
          <span class="num">${by.ms != null ? `${num(by.ms)} ms` : ''}</span>
          <span class="pr-rec">${p ? `<details><summary><b>${esc(p.record)}</b> ${esc(shorten(p.record === 'CERT' ? shortIssuer(p.value) : p.value))}</summary><p class="mono rec"><span>${esc(p.name)}</span><span>${esc(p.record)}</span><span>${esc(p.value)}</span></p></details>` : ''}</span>
        </li>`; }).join('')}
      </ol>
      <p class="end"><b>${num(rows.length)} answers from ${num(miners.size)} miners in ${secs.toFixed(1)} s</b> for ${esc(r.data.domain)}, read ${esc(day(r.data.read_at))}.</p>`;
  }
  chips.addEventListener('click', (e) => { const b = e.target.closest('[data-d]'); if (b) go(b.dataset.d); });
  const io = new IntersectionObserver(([en]) => { if (en.isIntersecting) { io.disconnect(); if (!ran) go(list[0]); } }, { threshold: 0.2 });
  io.observe(document.getElementById('run'));
})();
function shorten(s, n = 46) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

/* THE REPLAY */
(async function replay() {
  const host = document.getElementById('pr-replay');
  const r = await apiOnce('/api/replay?case=hwl');
  if (!r.ok) return fail(host, r.message);
  const d = r.data, sc = d.score, c = d.case;
  const months = Math.round((new Date(c.official_names_on) - new Date(c.hacked_on)) / (30.44 * 864e5));
  host.innerHTML = `
    <div class="rp-figs">
      <div><span class="rp-n"><em>${num(sc.found)}</em> of ${num(d.official.count || sc.official)}</span><span class="rp-t">agencies on the official list, named from records that were public before the hack</span></div>
      <div><span class="rp-n"><em>${num(sc.live_right)}</em> of ${num(sc.marked_live)}</span><span class="rp-t">agencies it marked as live clients on the day were right</span></div>
      <div><span class="rp-n">${num(d.records.contracts)}</span><span class="rp-t">public contracts read</span></div>
    </div>
    <ol class="pr-steps">
      <li><span class="mono">1</span><p>Read only the government contracts published before the hack: ${num(d.records.contracts)} of them, ${esc(day(d.records.from))} to ${esc(day(d.records.to))}.</p></li>
      <li><span class="mono">2</span><p>Name every agency those records show as a client of the law firm.</p></li>
      <li><span class="mono">3</span><p>Lay those names beside the list the government published ${num(months)} months later, on ${esc(day(c.official_names_on))}.</p></li>
    </ol>
    <p class="end"><a class="tlink" href="/app#/replay">See the full replay, agency by agency</a></p>`;
})();

/* THE WATCH */
(async function watch() {
  const host = document.getElementById('pr-watch');
  const r = await apiOnce('/api/incidents');
  if (!r.ok) return fail(host, r.message);
  const d = r.data;
  const felt = d.felt || [];
  const provs = new Set(felt.map((x) => x.provider && x.provider.id).filter(Boolean));
  const au = felt.filter((x) => x.touches_australia === true).length;
  host.innerHTML = `
    <div class="board-tot">
      <div><b>${num(d.feeds_read)}</b><span>provider status pages read</span></div>
      <div><b>${num(felt.length)}</b><span>incidents in 30 days that touched a front door, name lookups or email</span></div>
      ${provs.size ? `<div><b>${num(provs.size)}</b><span>providers behind them</span></div>` : ''}
      ${au ? `<div><b>${num(au)}</b><span>reached Australia</span></div>` : ''}
    </div>
    <p class="end">Read ${esc(ago(d.read_at))}. <a class="tlink" href="/app#/live">Open the live view</a></p>`;
})();
