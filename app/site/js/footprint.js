// "What does this business stand on?" The web address bar, the sample chips and the answer.
// Shared by the landing page (section 03) and the app (Check view).

import { api, apiOnce, aud, esc, cleanDomain, day, duration, num, placeTag, minerNames, answeredLine } from './lib.js';

// What a footprint looks for, in the order the answer lists it.
const LOOKS = [
  ['front', 'The front door of its website'],
  ['dns', 'Where its name is looked up'],
  ['mail', 'Who receives its email'],
  ['certificate', 'Who vouches for its website certificate'],
  ['mail_rules', 'The rules that protect its email name'],
];

export function sampleDomains(map, n = 5) {
  if (!map || !map.companies) return [];
  return map.companies.filter((c) => c.domain).sort((a, b) => (b.market_cap_aud || 0) - (a.market_cap_aud || 0)).slice(0, n).map((c) => c.domain);
}

export function mountFootprint(host, { appLinks = '/app', showReplays = false, onDomain, onResult, autoRun = false, checklist = false } = {}) {
  const namesP = minerNames();
  host.innerHTML = `
    <form class="addr" autocomplete="off" novalidate>
      <label class="addr-label" for="addr-${host.id}">Web address</label>
      <div class="addr-row">
        <span class="addr-pre" aria-hidden="true">https://</span>
        <input id="addr-${host.id}" name="d" inputmode="url" spellcheck="false" placeholder="yourbusiness.com.au" aria-label="Web address" />
        <button class="btn btn-solid" type="submit">Show what it stands on</button>
      </div>
      <div class="chips" aria-label="Try one of these"></div>
    </form>
    <div class="fp-out" aria-live="polite"></div>`;
  const form = host.querySelector('form');
  const input = host.querySelector('input');
  const chips = host.querySelector('.chips');
  const out = host.querySelector('.fp-out');

  let acted = false, firstSample = null;
  input.addEventListener('input', () => { acted = true; });
  const mapRead = apiOnce('/api/map').then((r) => {
    if (!r.ok) return;
    const list = sampleDomains(r.data, 5);
    if (!list.length) return;
    firstSample = list[0];
    chips.innerHTML = `<span class="chips-lead">Try</span>` + list.map((d) => `<button type="button" class="chip" data-d="${esc(d)}">${esc(d)}</button>`).join('');
  });
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]');
    if (!b) return;
    acted = true;
    input.value = b.dataset.d;
    go(b.dataset.d);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    acted = true;
    const d = cleanDomain(input.value);
    if (!d) { out.innerHTML = `<p class="plain-msg">That does not look like a web address. Try one like <b>bhp.com</b>.</p>`; return; }
    input.value = d;
    go(d);
  });

  // Run the first sample by itself the first time the bar scrolls into view, so a real answer is
  // on screen without typing. Once only, and never after the visitor has typed or tapped.
  if (autoRun && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(async ([en]) => {
      if (!en.isIntersecting) return;
      io.disconnect();
      await mapRead;
      if (acted || seq || !firstSample) return;
      input.value = firstSample;
      go(firstSample);
    }, { threshold: 0.4 });
    io.observe(form);
  }

  let seq = 0;
  async function go(domain) {
    chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.d === domain)));
    const id = ++seq;
    onDomain && onDomain(domain);
    const t0 = performance.now();
    out.innerHTML = `<div class="fp-wait"><span class="pulse" aria-hidden="true"></span><span>Asking the live miners about <b>${esc(domain)}</b></span><span class="fp-secs mono">0.0 s</span></div>`
      + (checklist ? `<ol class="ck">${LOOKS.map(([k, t]) => `<li class="ck-row" data-k="${k}"><span class="ck-box" aria-hidden="true"></span><span class="ck-what">${esc(t)}</span><span class="ck-ans">Looking</span><span class="ck-by"></span></li>`).join('')}</ol>` : '');
    const secs = out.querySelector('.fp-secs');
    const tick = setInterval(() => { if (secs) secs.textContent = ((performance.now() - t0) / 1000).toFixed(1) + ' s'; }, 100);
    const r = await api(`/api/footprint?domain=${encodeURIComponent(domain)}`, { timeout: 45000 });
    clearInterval(tick);
    if (id !== seq) return;
    if (!r.ok) {
      const msg = r.status === 404 ? (r.message && r.message !== 'Nothing to show here yet.' ? r.message : 'That web address has no public records.') : r.message;
      out.innerHTML = `<p class="plain-msg">${esc(msg)}</p>`;
      return;
    }
    const names = await namesP;
    if (id !== seq) return;
    if (checklist) checkoff(r.data, (performance.now() - t0) / 1000, names, id);
    else render(r.data, (performance.now() - t0) / 1000, names);
  }

  // Landing: tick one row per answer, then one done line with the measured numbers.
  function checkoff(d, secs, names, id) {
    const rows = d.stands_on || [];
    const byRole = new Map(rows.map((x) => [x.role, x]));
    const wait = out.querySelector('.fp-wait');
    const list = out.querySelector('.ck');
    list.querySelectorAll('.ck-row').forEach((li) => { if (!byRole.has(li.dataset.k)) li.remove(); });
    for (const x of rows) if (!list.querySelector(`[data-k="${x.role}"]`)) list.insertAdjacentHTML('beforeend', `<li class="ck-row" data-k="${esc(x.role)}"><span class="ck-box" aria-hidden="true"></span><span class="ck-what">${esc(x.role_label || x.role)}</span><span class="ck-ans">Looking</span><span class="ck-by"></span></li>`);
    const lis = [...list.querySelectorAll('.ck-row')];
    const miners = new Set(rows.map((x) => x.answered_by && x.answered_by.miner).filter(Boolean));
    const a = d.asks || {};
    const answered = a.answered != null ? a.answered : rows.length;
    const step = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280;
    lis.forEach((li, i) => setTimeout(() => {
      if (id !== seq) return;
      const x = byRole.get(li.dataset.k);
      li.querySelector('.ck-ans').innerHTML = esc(shortAnswer(x));
      li.querySelector('.ck-by').innerHTML = answeredLine(x.answered_by, names);
      li.classList.add('done');
    }, step * (i + 1)));
    setTimeout(() => {
      if (id !== seq) return;
      if (wait) wait.remove();
      list.insertAdjacentHTML('afterend', `<p class="ck-end"><b>Done.</b> ${num(answered)} answer${answered === 1 ? '' : 's'} from ${num(miners.size)} miner${miners.size === 1 ? '' : 's'} in ${secs.toFixed(1)} s.</p>
        <p class="ck-open"><a class="tlink" href="${appLinks}#/check/${encodeURIComponent(d.domain)}">Open the full result for ${esc(d.domain)}</a></p>`);
    }, step * (lis.length + 1));
  }

  function render(d, secs, names) {
    const rows = (d.stands_on || []);
    const named = rows.filter((x) => x.provider);
    const busiest = named.filter((x) => x.also_on).sort((a, b) => (b.also_on.market_cap_aud || 0) - (a.also_on.market_cap_aud || 0))[0];
    const providers = [...new Map(named.map((x) => [x.provider.id, x.provider])).values()];
    const head = d.company
      ? `<p class="fp-who"><b>${esc(d.domain)}</b><span>${esc(titleCase(d.company.name))}${d.company.market_cap_aud ? ` · ${esc(aud(d.company.market_cap_aud))}` : ''}</span></p>`
      : `<p class="fp-who"><b>${esc(d.domain)}</b><span>stands on</span></p>`;
    out.innerHTML = `
      <div class="fp-result">
        ${head}
        <ol class="fp-lines">${rows.map((x, i) => line(x, i, names)).join('')}</ol>
        <p class="fp-end">${esc(endSentence(d, providers, busiest, secs))}</p>
        ${showReplays && d.replays && d.replays.length ? replays(d) : ''}
      </div>`;
    onResult && onResult(d, out.querySelector('.fp-result'));
    requestAnimationFrame(() => out.querySelectorAll('.fp-line').forEach((li, i) => setTimeout(() => li.classList.add('in'), 90 * i)));
  }

  function line(x, i, names) {
    const p = x.provider;
    const also = p && x.also_on && x.also_on.companies
      ? `<a class="fp-also" href="${appLinks}#/detonate/${encodeURIComponent(p.id)}">Also on ${esc(p.name)}: <b>${num(x.also_on.companies)} large companies</b>, ${esc(aud(x.also_on.market_cap_aud))}<span aria-hidden="true"> →</span></a>` : '';
    const by = x.answered_by || {};
    const proof = x.proof ? `
      <details class="fp-proof"><summary>See the record</summary>
        <p class="mono rec"><span>${esc(x.proof.name)}</span><span>${esc(x.proof.record)}</span><span>${esc(x.proof.value)}</span></p>
      </details>` : '';
    const byLine = answeredLine(by, names);
    return `<li class="fp-line" style="--i:${i}">
      <span class="fp-role mono">${esc(x.role_label || x.role)}</span>
      ${p ? `<span class="fp-prov">${esc(p.name)}</span>` : x.role === 'certificate' && x.proof ? `<span class="fp-prov">${esc(shortIssuer(x.proof.value))}</span>` : ''}
      <span class="fp-detail">${esc(x.detail || '')}</span>
      ${byLine ? `<span class="fp-by">${byLine}</span>` : ''}
      ${also}${proof}
    </li>`;
  }

  function endSentence(d, providers, busiest, secs) {
    const a = d.asks || {};
    let s = providers.length
      ? `${d.domain} stands on ${providers.length} outside provider${providers.length === 1 ? '' : 's'}.`
      : `${d.domain} runs these on its own.`;
    if (busiest) s += ` ${busiest.provider.name} also carries ${num(busiest.also_on.companies)} large companies worth ${aud(busiest.also_on.market_cap_aud)}.`;
    if (a.answered != null && a.total) s += ` ${a.answered} of ${a.total} answers from live miners in ${(secs || (a.ms || 0) / 1000).toFixed(1)} s.`;
    return s;
  }

  function replays(d) {
    return `<div class="fp-replays">
      <h3 class="sub">When these providers broke before</h3>
      <ol class="rows">${d.replays.map((r) => `
        <li class="row">
          <span class="row-date mono">${esc(day(r.started_at))}</span>
          <span class="row-main"><b>${esc(r.provider.name)}</b> ${esc(r.title)}</span>
          <span class="row-side">${r.minutes != null ? 'Lasted ' + esc(duration(r.minutes)) : ''}${placeTag(r) ? ` · ${placeTag(r)}` : ''}</span>
          ${r.url ? `<a class="row-link" href="${esc(r.url)}" target="_blank" rel="noopener">Their report</a>` : ''}
        </li>`).join('')}</ol>
      <p class="fp-end">${esc(d.domain)} stands on each of these providers today.</p>
    </div>`;
  }

  return { go };
}

// The answer to one look, in a few words.
function shortAnswer(x) {
  if (!x) return '';
  if (x.provider) return x.provider.name;
  if (x.role === 'certificate' && x.proof) return shortIssuer(x.proof.value);
  if (x.role === 'mail_rules' && x.proof) {
    const v = String(x.proof.value || '');
    if (/p=reject/i.test(v)) return 'Fake mail is refused';
    if (/p=quarantine/i.test(v)) return 'Fake mail is set aside';
    return 'Rules are published';
  }
  return String(x.detail || 'Found').replace(/\.$/, '');
}

// "Sectigo Limited (Sectigo Public Server Authentication CA EV R36)" -> "Sectigo"
export function shortIssuer(s) {
  let t = String(s || '').replace(/\s*\([^)]*\)/g, '').trim();
  t = t.replace(/[,.]?\s+(Limited|Ltd|Inc|LLC|L\.L\.C|Corporation|Corp|GmbH|S\.A|plc)\.?$/i, '').trim();
  return t || String(s || '');
}

export function titleCase(s) {
  return String(s || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(Ltd|Limited|Group|Corp)\b/g, (m) => m)
    .replace(/\bOf\b/g, 'of').replace(/\bAnd\b/g, 'and').replace(/\bThe\b(?!^)/g, (m, o) => (o ? 'the' : m))
    .replace(/\b(Bhp|Csl|Anz|Nab|Rea|Asx|Iag|Qbe|Ampol|Wtc|Jb|Hi|Tpg|Nib|Gpt|Abc)\b/g, (m) => m.toUpperCase());
}
