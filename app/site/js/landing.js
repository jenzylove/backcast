import { apiOnce, aud, audParts, audCounter, countUp, esc, num, day, reveals, reduced, namedProviders, cleanTitle, touchedLine, placeTag, groupFelt, minerShort, minerRecordText } from './lib.js';
import { loadRings } from './geo.js';
import { mountFootprint, sampleDomains, shortIssuer } from './footprint.js';

/* Chapters below the first screen are laid out as the visitor nears them. A jump by link needs their real heights,
   so the first such click lays them all out, and the browser then lands on the right spot. */
const layAll = () => document.documentElement.classList.add('laid');
addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a[href*="#"]')) layAll(); }, true);
addEventListener('hashchange', layAll);

/* Header */
const bar = document.getElementById('bar');
// read the scroll position once a frame, never inside the scroll event, so it cannot force a layout there
let barTick = false;
const onScroll = () => { barTick = false; bar.classList.toggle('solid', scrollY > 40); };
addEventListener('scroll', () => { if (!barTick) { barTick = true; requestAnimationFrame(onScroll); } }, { passive: true });
requestAnimationFrame(onScroll);
bar.querySelector('.menu-btn').addEventListener('click', (e) => {
  const open = bar.classList.toggle('open');
  e.currentTarget.setAttribute('aria-expanded', open);
});
bar.querySelectorAll('nav a').forEach((a) => a.addEventListener('click', () => bar.classList.remove('open')));

reveals();

const mapP = apiOnce('/api/map');
const boardP = apiOnce('/api/board');
const replayP = apiOnce('/api/replay?case=hwl');
const incP = apiOnce('/api/incidents');
const scoreP = apiOnce('/api/scoreboard');
const SVGNS = 'http://www.w3.org/2000/svg';

function onProvider(map, id) {
  return map.companies.filter((c) => c.on && Object.values(c.on).some((arr) => Array.isArray(arr) && arr.includes(id)));
}
function activeMiners(b) { return (b.miners || []).filter((m) => m.status === 'active'); }

/* Build a chapter's picture only when the visitor gets near it, so load stays light. */
function near(el) {
  return new Promise((res) => {
    if (!('IntersectionObserver' in window)) return res();
    const io = new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting)) { io.disconnect(); res(); } }, { rootMargin: '120% 0px 120% 0px' });
    io.observe(el);
  });
}

/* One pinned picture, its beats lit as they cross the middle of the screen. */
function beats(list, set) {
  const items = [...list.querySelectorAll('.beat')];
  let cur = -1;
  const go = (k) => { if (k === cur) return; cur = k; items.forEach((el, i) => el.classList.toggle('on', i === k)); set(k); };
  go(0);
  const io = new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) go(+en.target.dataset.b); }), { rootMargin: matchMedia('(max-width: 1100px)').matches ? '-66% 0px -30% 0px' : '-45% 0px -45% 0px' });
  items.forEach((el) => io.observe(el));
}

/* RAIL: where you are in the story */
(function rail() {
  const el = document.getElementById('rail');
  if (!el) return;
  const links = [...el.querySelectorAll('a')];
  const chaps = links.map((a) => document.getElementById(a.dataset.c));
  const hero = document.getElementById('top');
  const faq = document.getElementById('faq');
  let ticking = false;
  const upd = () => {
    ticking = false;
    const mid = innerHeight * 0.4;
    let k = -1;
    chaps.forEach((c, i) => { if (c.getBoundingClientRect().top < mid) k = i; });
    const show = hero.getBoundingClientRect().bottom < innerHeight * 0.5 && faq.getBoundingClientRect().top > innerHeight * 0.5;
    el.classList.toggle('on', show && k >= 0);
    links.forEach((a, i) => { a.classList.toggle('cur', i === k); a.classList.toggle('past', i < k); if (i === k) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current'); });
    el.style.setProperty('--k', Math.max(0, k));
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(upd); } }, { passive: true });
  addEventListener('resize', upd);
  requestAnimationFrame(upd); // measured in the next frame, so loading the script never forces a layout
})();

/* HERO */
(async function hero() {
  const stage = document.getElementById('hero-stage');
  const tag = document.getElementById('mast-tag');
  const read = document.getElementById('hero-read');
  const [r, rings] = await Promise.all([mapP, loadRings()]);
  const map = r.ok ? r.data : null;
  const companies = map ? map.companies : [];
  const { mountHero } = await import('./hero3d.js');
  const hero = await mountHero(stage, {
    companies, rings,
    onLabel: (x, y) => { tag.style.transform = `translate(${(x + 18).toFixed(1)}px, ${(y - 10).toFixed(1)}px)`; },
    reserve: () => { const rr = read.getBoundingClientRect(), h = stage.getBoundingClientRect(); return rr.height ? h.bottom - rr.top + 28 : 260; },
  });
  if (!map) return;
  const provs = namedProviders(map, 5).slice(0, 6);
  if (!provs.length) return;

  read.hidden = false;
  if (hero.refit) requestAnimationFrame(hero.refit);
  const pick = document.getElementById('hr-pick');
  pick.innerHTML = provs.map((p) => `<button type="button" class="chip" data-id="${esc(p.id)}">${esc(p.name)}</button>`).join('');
  const nEl = document.getElementById('hr-n'), capEl = document.getElementById('hr-cap'), shareEl = document.getElementById('hr-share'), nameEl = document.getElementById('hr-name');
  const total = map.totals && map.totals.market_cap_aud;

  let k = 0, timer = 0, holdUntil = 0;
  function strike(p) {
    const list = onProvider(map, p.id);
    const count = p.companies || list.length;
    const cap = p.market_cap_aud || list.reduce((s, c) => s + (c.market_cap_aud || 0), 0);
    hero.strike(list.map((c) => c.symbol));
    nameEl.textContent = p.name;
    tag.textContent = p.name;
    tag.classList.toggle('on', hero.mode === '3d');
    pick.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', b.dataset.id === p.id));
    countUp(nEl, count, { dur: 1500 });
    countUp(capEl, cap, { dur: 1700, fmt: audCounter(cap) });
    shareEl.textContent = total ? `${Math.round((cap / total) * 100)}% of the market value on the map stands on it.` : '';
  }
  function next() {
    clearTimeout(timer);
    if (Date.now() >= holdUntil) { strike(provs[k % provs.length]); k++; }
    timer = setTimeout(next, reduced() ? 9000 : 6400);
  }
  pick.addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    const i = provs.findIndex((p) => p.id === b.dataset.id);
    strike(provs[i]); k = i + 1; holdUntil = Date.now() + 12000;
    clearTimeout(timer); timer = setTimeout(next, 12500);
  });
  next();
})();

/* STRIP: the size of the map, and the network behind it */
(async function strip() {
  const [m, b] = await Promise.all([mapP, boardP]);
  const items = [];
  if (m.ok && m.data.totals) {
    items.push(`<span class="s-n">${num(m.data.totals.companies)}</span><span class="s-t">large listed companies mapped to what they stand on</span>`);
    const ap = audParts(m.data.totals.market_cap_aud);
    items.push(`<span class="s-n"><small>AUD</small>${esc(ap.num)}<small>${esc(ap.unit)}</small></span><span class="s-t">of market value on the map</span>`);
    const provs = namedProviders(m.data, 1).length;
    if (provs) items.push(`<span class="s-n">${num(provs)}</span><span class="s-t">outside providers they stand on, from front doors to email</span>`);
  }
  const sc = await scoreP;
  if (sc.ok && sc.data.live && sc.data.live.totals && sc.data.live.totals.calls) items.push(`<span class="s-n">${num(sc.data.live.totals.calls)}</span><span class="s-t">dated calls made on live incidents, each one scored</span>`);
  if (b.ok && b.data.totals) items.push(`<span class="s-n">${num(b.data.totals.active)}</span><span class="s-t">live Backcast miners on Telegraph answering every question</span>`);
  if (!items.length) return;
  const s = document.getElementById('strip');
  s.querySelector('ul').innerHTML = items.map((x) => `<li>${x}</li>`).join('');
  s.querySelector('ul').style.setProperty('--n', items.length);
  s.hidden = false;
})();

/* 01 the list, pieced together as the dates pass */
(async function pieced() {
  const r = await replayP;
  if (!r.ok) return;
  const total = r.data.official.count, pub = r.data.score.found;
  const side = document.getElementById('tl-side');
  const grid = document.getElementById('ts-grid');
  grid.innerHTML = Array.from({ length: total }, (_, i) => `<i class="${i < pub ? 'pub' : ''}" style="--i:${i}"></i>`).join('');
  const nEl = document.getElementById('ts-n'), lab = document.getElementById('ts-label'), key = document.getElementById('ts-key');
  const states = [
    [0, '0', 'agencies known to be hit, the day the hack came to light'],
    [1, '0', 'agencies named. The count came with no names.'],
    [2, String(total), `agencies named at last. ${pub} were in public contracts all along.`],
  ];
  function set(k) { const st = states[Math.min(k, 2)]; side.dataset.s = st[0]; nEl.textContent = st[1]; lab.textContent = st[2]; key.hidden = st[0] !== 2; }
  side.hidden = false; set(0);
  const io = new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) set(+en.target.dataset.k); }), { rootMargin: '-45% 0px -45% 0px' });
  document.querySelectorAll('.tl-item').forEach((li) => io.observe(li));
})();

(function timeline() {
  const tl = document.getElementById('timeline');
  if (reduced()) { tl.style.setProperty('--p', 1); return; }
  let ticking = false;
  const upd = () => {
    ticking = false;
    const r = tl.getBoundingClientRect();
    tl.style.setProperty('--p', Math.max(0, Math.min(1, (innerHeight * 0.62 - r.top) / r.height)).toFixed(3));
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(upd); } }, { passive: true });
  requestAnimationFrame(upd);
})();

/* 02 WHAT IT DOES: the loop as one picture. A provider breaks, the chain lights, the calls are sealed, the checks
   come in, the score is kept. Every figure is read from the live call log, or from the feeds when it is empty. */
(async function what() {
  const svg = document.getElementById('what-svg');
  const stage = svg.parentElement;
  await near(document.getElementById('what'));
  const [m, sr, ir] = await Promise.all([mapP, scoreP, incP]);
  if (!m.ok) return;
  const map = m.data;
  const live = sr.ok ? sr.data.live : null;
  const bt = sr.ok ? sr.data.backtest : null;

  // the call set to show: the newest open one, else the newest settled one
  const pickFrom = live ? [...(live.open || []), ...(live.recent || [])] : [];
  const lead = pickFrom[0] || null;
  let set = [], chainSum = null;
  if (lead) {
    const cr = await apiOnce(`/api/calls?incident=${encodeURIComponent(lead.incident.id)}&limit=500`);
    if (cr.ok) set = cr.data.calls.slice().reverse();
    const one = await apiOnce(`/api/calls?id=${encodeURIComponent((set[0] || lead).id)}`);
    if (one.ok && one.data.call.evidence) chainSum = one.data.call.evidence.chain;
  }
  // only outages that reached Australia or named no place; one that names only somewhere else is not shown beside the map
  const felt = ir.ok ? (ir.data.felt || []).filter((i) => i.touches_australia !== false).sort((a, b) => (b.touches_australia === true) - (a.touches_australia === true)) : [];
  const groups = groupFelt(felt);
  const provId = lead ? lead.incident.provider.id : groups[0] ? groups[0].provider.id : (namedProviders(map, 5)[0] || {}).id;
  if (!provId) return;
  const provName = lead ? lead.incident.provider.name : ((map.providers || []).find((p) => p.id === provId) || {}).name || provId;
  const pr = await apiOnce(`/api/provider?id=${encodeURIComponent(provId)}`);
  const list = (pr.ok ? pr.data.companies : onProvider(map, provId)).slice().sort((a, b) => (b.market_cap_aud || 0) - (a.market_cap_aud || 0));
  const count = chainSum ? chainSum.companies : pr.ok ? pr.data.totals.companies : list.length;
  const cap = chainSum ? chainSum.market_value_aud : pr.ok ? pr.data.totals.market_cap_aud : list.reduce((s, c) => s + (c.market_cap_aud || 0), 0);

  // the picture: the provider as a mast, everyone on it as towers, checks above the towers the calls name
  const G = 500, MX = 92, MY = 120;
  const dark = new Set(set.filter((c) => c.type === 'dark' && c.company).map((c) => c.company.symbol));
  const show = list.slice(0, 28);
  const maxC = Math.max(1, ...show.map((c) => c.market_cap_aud || 0));
  const x0 = 170, x1 = 616;
  const tw = show.map((c, i) => ({ c, x: show.length > 1 ? x0 + (i * (x1 - x0)) / (show.length - 1) : x0, h: 16 + 210 * Math.sqrt((c.market_cap_aud || 0) / maxC) }));
  const checked = tw.filter((t) => dark.has(t.c.symbol));
  const marks = (checked.length ? checked : tw.slice(0, 5));
  svg.innerHTML = `<line class="w-ground" x1="20" y1="${G}" x2="630" y2="${G}" />
    <g class="w5">
      <line class="w-mast" x1="${MX}" y1="${MY}" x2="${MX}" y2="${G}" />
      <circle class="w-pulse" cx="${MX}" cy="${MY}" r="10" />
      <circle class="w-node" cx="${MX}" cy="${MY}" r="8" />
      <text class="w-name" x="${MX}" y="${MY - 26}" text-anchor="middle">${esc(provName)}</text>
      ${tw.map((t, i) => `<line class="w-cable" x1="${MX}" y1="${MY}" x2="${t.x}" y2="${G - t.h}" style="--d:${i * 22}ms" />`).join('')}
      ${tw.map((t) => `<rect class="w5-tower" x="${t.x - 4}" y="${G - t.h}" width="8" height="${t.h}" />`).join('')}
      ${marks.map((t, i) => `<g class="w5-ck" style="--d:${i * 90}ms">${[0, 1, 2].map((k) => `<rect x="${t.x - 4}" y="${G - t.h - 14 - k * 12}" width="8" height="8" />`).join('')}</g>`).join('')}
    </g>`;

  const card = document.createElement('div');
  card.className = 'pin-card';
  stage.appendChild(card);
  const inc = lead ? lead.incident : groups[0] ? groups[0].rows[0] : null;
  const restore = set.filter((c) => c.type === 'restore');
  const settled = set.filter((c) => c.status === 'came_true' || c.status === 'did_not');
  const H = (min) => (min >= 60 ? `${min / 60} h` : `${min} min`);
  const pc = (p) => `${Math.round(p * 100)}%`;
  const STAT = { open: 'open', came_true: 'came true', did_not: 'did not', could_not_check: 'could not be checked' };
  const cards = [
    inc ? `<p class="pc-tag mono">${lead ? (lead.status === 'open' ? 'Open now' : esc(day(lead.created_at))) : esc(day(inc.started_at))}</p><p class="pc-title">${esc(provName)}: ${esc(cleanTitle(inc.title))}</p><p class="pc-mid">Read from its own status page.</p>` : '',
    `<p class="pc-big" id="w-cap">${esc(aud(0))}</p><p class="pc-mid"><b>${num(count)}</b> listed companies stand on ${esc(provName)}. Market value at stake, not a loss.</p>`,
    restore.length ? `<p class="pc-tag mono">Sealed ${esc(day(restore[0].created_at))}</p><ul class="pc-lines">${restore.map((c) => `<li><span>Fixed within ${esc(H(c.horizon_minutes || hzn(c.claim)))}</span><b>${pc(c.probability)}</b></li>`).join('')}${dark.size ? `<li><span>Websites that go dark</span><b>${num(dark.size)} calls</b></li>` : ''}</ul><p class="pc-foot">Each call hashed the moment it is made.</p>` : '',
    set.length ? `<ul class="pc-lines">${restore.map((c) => `<li><span>Fixed within ${esc(H(hzn(c.claim)))}</span><b>${esc(STAT[c.status] || c.status)}</b></li>`).join('')}</ul><p class="pc-foot">${dark.size ? 'Websites checked live every five minutes. ' : ''}Settled from the provider's own record.</p>` : '',
    live && live.score && live.score.overall && live.score.overall.calls
      ? `<p class="pc-big">${Number(live.score.overall.brier).toFixed(3)}</p><p class="pc-mid">Brier score over <b>${num(live.score.overall.calls)}</b> settled calls, against <b>${Number(live.score.overall.baseline_brier).toFixed(3)}</b> for a simple baseline. Lower is better.</p>`
      : bt && bt.score && bt.score.overall ? `<p class="pc-tag mono">Backtest</p><p class="pc-big">${Number(bt.score.overall.brier).toFixed(3)}</p><p class="pc-mid">Brier score over <b>${num(bt.score.overall.calls)}</b> past calls, against <b>${Number(bt.score.overall.baseline_brier).toFixed(3)}</b> for a simple baseline.</p>` : '',
  ];
  if (settled.length) document.getElementById('wb3').textContent = `While it is open, the Uptime Check miner fetches the named websites every five minutes. Then the provider's own record settles every call. ${num(settled.length)} of the ${num(set.length)} calls above have settled.`;
  if (live && live.totals && live.totals.calls) document.getElementById('wb4').textContent = `${num(live.totals.calls)} calls so far, each with a Brier score beside a simple baseline. A call that cannot be checked is left out, never guessed.`;

  let counted = false;
  beats(document.getElementById('what-beats'), (k) => {
    svg.dataset.s = k;
    svg.classList.toggle('broke', k === 0);
    if (!cards[k]) { card.classList.remove('show'); return; }
    card.innerHTML = cards[k];
    card.classList.add('show');
    const capEl = card.querySelector('#w-cap');
    if (capEl) { if (!counted) { counted = true; countUp(capEl, cap, { dur: 1600, fmt: audCounter(cap) }); } else capEl.textContent = aud(cap); }
  });
})();
function hzn(claim) { const m = /within (\d+) h/.exec(claim || ''); return m ? Number(m[1]) * 60 : 60; }

/* 03 HOW IT WORKS: a question, the Telegraph network, three miners, one picture */
(async function how() {
  const svg = document.getElementById('how-svg');
  await near(document.getElementById('how'));
  const [m, br] = await Promise.all([mapP, boardP]);
  if (!br.ok) return;
  const board = br.data;
  const active = activeMiners(board);
  const sample = m.ok ? sampleDomains(m.data, 1)[0] : null;
  const fr = sample ? await apiOnce(`/api/footprint?domain=${encodeURIComponent(sample)}`, { timeout: 45000 }) : { ok: false };
  const lines = fr.ok ? fr.data.stands_on || [] : [];

  // the three miners that answer a footprint, slowest answer per miner
  const per = new Map();
  for (const x of lines) {
    const by = x.answered_by; if (!by || !by.miner) continue;
    per.set(by.miner, Math.max(per.get(by.miner) || 0, by.ms || 0));
  }
  let slugs = [...per.keys()];
  if (!slugs.length) slugs = ['backcast-dns', 'backcast-mail', 'backcast-cert'].filter((s) => active.some((x) => x.slug === s));
  const ms = slugs.map((s) => board.miners.find((x) => x.slug === s)).filter(Boolean).slice(0, 3);
  if (!ms.length) return;

  // the ring: the network, with the Backcast miners lit
  const CX = 320, CY = 280, R = 132, N = 36;
  const lit = Math.min(active.length, N);
  const spots = Array.from({ length: N }, (_, i) => { const t = (i / N) * Math.PI * 2 - Math.PI / 2; return [CX + R * Math.cos(t), CY + R * Math.sin(t)]; });
  // Backcast miners sit together on the right of the ring; the three that answer are among them
  const start = Math.round(N * 0.25) - Math.floor(lit / 2);
  const litIdx = Array.from({ length: lit }, (_, i) => (start + i + N) % N);
  const pickIdx = [litIdx[Math.floor(lit * 0.2)], litIdx[Math.floor(lit * 0.5)], litIdx[Math.floor(lit * 0.8)]].slice(0, ms.length);
  const LX = 466, LY = [170, 280, 390];
  const recs = ms.map((x) => minerRecordText(x));
  svg.innerHTML = `
    <g class="h-q" data-l="q">
      <rect x="6" y="${CY - 26}" width="150" height="52" rx="3" />
      <text x="20" y="${CY + 7}" class="h-addr">${esc(sample || 'your web address')}</text>
    </g>
    <line class="h-in" x1="156" y1="${CY}" x2="${CX - R - 12}" y2="${CY}" />
    <g class="h-move"><g class="h-ring">
      <circle class="h-orbit" cx="${CX}" cy="${CY}" r="${R}" />
      ${spots.map(([x, y], i) => `<circle class="h-m${litIdx.includes(i) ? ' bc' : ''}${pickIdx.includes(i) ? ' ask' : ''}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${pickIdx.includes(i) ? 9 : 6}" />`).join('')}
      <text class="h-tg" x="${CX}" y="${CY - 4}" text-anchor="middle">Telegraph</text>
      <text class="h-tg2" x="${CX}" y="${CY + 22}" text-anchor="middle">network</text>
    </g>
    ${ms.map((x, i) => { const [sx, sy] = spots[pickIdx[i]]; return `
    <g class="h-ans" data-i="${i}">
      <line class="h-ask" x1="${(CX + (sx - CX) * 0.5).toFixed(1)}" y1="${(CY + (sy - CY) * 0.5).toFixed(1)}" x2="${sx.toFixed(1)}" y2="${sy.toFixed(1)}" />
      <line class="h-out" x1="${sx.toFixed(1)}" y1="${sy.toFixed(1)}" x2="${LX - 10}" y2="${LY[i] - 6}" />
      <text class="h-name" x="${LX}" y="${LY[i]}">${esc(minerShort(x))}</text>
      <text class="h-ms" x="${LX}" y="${LY[i] + 26}">${per.has(x.slug) ? `answered in ${num(per.get(x.slug))} ms` : 'answers on demand'}</text>
      <text class="h-rec" x="${LX}" y="${LY[i] + 50}">${esc(recs[i])}</text>
    </g>`; }).join('')}</g>`;

  // the joined picture, drawn where the miner names stood
  const named = lines.filter((x) => x.provider || x.role === 'certificate');
  const SHORT = { front: 'Front door', dns: 'Name lookups', mail: 'Email', certificate: 'Certificate' };
  if (named.length) {
    const JX = 300, JR = 636, JY = 190;
    svg.insertAdjacentHTML('beforeend', `<g class="h-join">
      <line class="h-jbar" x1="${JX - 22}" y1="${JY - 40}" x2="${JX - 22}" y2="${JY + named.length * 54 + 20}" />
      <text class="h-jtag" x="${JX}" y="${JY - 18}">${esc(sample)}</text>
      ${named.map((x, i) => `
        <text class="h-jrole" x="${JX}" y="${JY + 26 + i * 54}">${esc(SHORT[x.role] || x.role_label)}</text>
        <text class="h-jval" x="${JR}" y="${JY + 26 + i * 54}" text-anchor="end">${esc(x.provider ? x.provider.name : shortIssuer(x.proof && x.proof.value))}</text>
        <line class="h-jsep" x1="${JX}" y1="${JY + 44 + i * 54}" x2="${JR}" y2="${JY + 44 + i * 54}" />`).join('')}
      <text class="h-jfoot" x="${JX}" y="${JY + 30 + named.length * 54}">Every line with its record</text>
    </g>`);
  }

  const names = ms.map((x) => minerShort(x));
  const and = (a) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a[0] || '');
  if (sample) document.getElementById('hb0').textContent = `A provider broke: who stands on it? Or one address, such as ${sample}: what does it stand on?`;
  document.getElementById('hb1').textContent = `The ${and(names)} miners take the questions.`;
  if (per.size) {
    const slow = Math.max(...per.values());
    const h3 = document.querySelector('#how-beats [data-b="2"] h3');
    h3.textContent = slow < 1000 ? 'Each miner reads the public record and answers in under a second.' : 'Each miner reads the public record and answers in seconds.';
    document.getElementById('hb2').textContent = ms.map((x) => `${minerShort(x)} in ${num(per.get(x.slug))} ms`).join(', ') + '.';
  }
  document.getElementById('hb3').textContent = ms.map((x, i) => `${minerShort(x)}: ${recs[i]}.`).join(' ') ;
  const provs = [...new Set(lines.filter((x) => x.provider).map((x) => x.provider.name))];
  const tl = document.getElementById('tg-line');
  tl.firstChild.textContent = `Telegraph is a network where independent miners answer questions and are tested and ranked on every answer. Backcast runs ${num(active.length)} of them. `;

  beats(document.getElementById('how-beats'), (k) => { svg.dataset.s = k; });
})();

/* 04 TRY IT: the job, a live checklist, one done line */
mountFootprint(document.getElementById('fp'), { appLinks: '/app', autoRun: true, checklist: true });

/* 05 PROOF: the scoreboard, with the backtest labelled */
(async function proof() {
  const [sr, br] = await Promise.all([scoreP, boardP]);
  const head = document.getElementById('pf-head');
  const figs = document.getElementById('pf-figs');
  const items = [];
  const L = sr.ok ? sr.data.live : null, B = sr.ok ? sr.data.backtest : null;
  const o = L && L.score && L.score.overall;
  if (o && o.calls) {
    head.innerHTML = `Every call is scored in public. <em>${num(o.calls)} settled</em>, Brier ${Number(o.brier).toFixed(3)} against ${Number(o.baseline_brier).toFixed(3)} for the baseline.`;
    items.push([num(L.totals.calls), 'live calls made']);
    items.push([Number(o.brier).toFixed(3), `live Brier score, baseline ${Number(o.baseline_brier).toFixed(3)}`]);
  } else if (L && L.totals) {
    head.innerHTML = `Every call is scored in public. <em>${num(L.totals.calls)} live calls</em> made so far.`;
  } else head.textContent = 'Every call is scored in public.';
  if (B && B.score && B.score.overall) {
    items.push([Number(B.score.overall.brier).toFixed(3), `backtest Brier over ${num(B.score.overall.calls)} past restore calls, baseline ${Number(B.score.overall.baseline_brier).toFixed(3)}. Backtest, kept apart.`]);
  }
  if (br.ok) items.push([num(br.data.totals.rounds_scored), 'rounds our miners were scored on Telegraph']);
  figs.innerHTML = items.map(([n, t]) => `<li><b>${esc(n)}</b><span>${esc(t)}</span></li>`).join('');
  figs.hidden = !items.length;
})();
