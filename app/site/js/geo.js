// Australia as a structure: the outline from Natural Earth, companies as towers at their head office,
// and a provider as the mast every struck company hangs from. Used in SVG on the app and as the
// still picture when WebGL is missing or motion is turned off.

import { esc, aud, reduced } from './lib.js';

let ringsP = null;
export function loadRings() {
  if (!ringsP) ringsP = fetch('/data/australia.json').then((r) => r.json()).then((j) => j.rings).catch(() => []);
  return ringsP;
}

const LON0 = 133.5, LAT0 = -27, KX = Math.cos((27 * Math.PI) / 180);
// Plane units: x east, y south. Roughly -19..19 by -17..17.
export function plane(lon, lat) { return [(lon - LON0) * KX, -(lat - LAT0)]; }

// Companies that share a head office city are spread in a small sunflower so each tower stands alone.
// Every slot must stand on land (with a margin from the coast) and clear of towers already placed,
// so dense cities like Sydney grow inland instead of out over the sea.
let landMask = null, landSrc = null;
// The coast is drawn once into a fine grid by scanlines, so testing a slot is a lookup, not a polygon walk.
function buildMask(rings) {
  const pr = rings.map((r) => r.map(([lo, la]) => plane(lo, la)));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of pr) for (const [x, y] of r) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const cell = 0.04, w = Math.ceil((x1 - x0) / cell) + 1, h = Math.ceil((y1 - y0) / cell) + 1;
  const bits = new Uint8Array(w * h);
  // Each edge drops its crossing into only the rows it spans, then every row fills between pairs.
  const rows = Array.from({ length: h }, () => []);
  for (const r of pr) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
    if (yi === yj) continue;
    const lo = Math.min(yi, yj), hi = Math.max(yi, yj);
    const r0 = Math.max(0, Math.ceil((lo - y0) / cell - 0.5)), r1 = Math.min(h - 1, Math.ceil((hi - y0) / cell - 0.5) - 1);
    for (let row = r0; row <= r1; row++) {
      const y = y0 + (row + 0.5) * cell;
      rows[row].push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
    }
  }
  for (let row = 0; row < h; row++) {
    const xs = rows[row];
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const ca = Math.max(0, Math.ceil((xs[k] - x0) / cell - 0.5)), cb = Math.min(w - 1, Math.floor((xs[k + 1] - x0) / cell - 0.5));
      bits.fill(1, row * w + ca, row * w + cb + 1);
    }
  }
  return { x0, y0, cell, w, h, bits };
}
function landAt(m, x, y) {
  const c = Math.floor((x - m.x0) / m.cell), r = Math.floor((y - m.y0) / m.cell);
  return c >= 0 && r >= 0 && c < m.w && r < m.h && m.bits[r * m.w + c] === 1;
}
function onLand(x, y, d, m) {
  return landAt(m, x, y) && landAt(m, x + d, y) && landAt(m, x - d, y) && landAt(m, x, y + d) && landAt(m, x, y - d);
}
export function layoutTowers(companies, spacing = 0.55, rings = null) {
  if (rings && rings.length && landSrc !== rings) { landMask = buildMask(rings); landSrc = rings; }
  const land = rings && rings.length ? landMask : null;
  const groups = new Map();
  for (const c of companies) {
    if (!c.hq || typeof c.hq.lat !== 'number' || typeof c.hq.lon !== 'number') continue;
    const key = `${c.hq.lat.toFixed(1)},${c.hq.lon.toFixed(1)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const out = [];
  const placed = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const clear = spacing * 0.8, clear2 = clear * clear;
  const free = (x, y) => placed.every(([px, py]) => (px - x) * (px - x) + (py - y) * (py - y) >= clear2);
  const lists = [...groups.values()].sort((a, b) => b.length - a.length);
  for (const list of lists) {
    list.sort((a, b) => (b.market_cap_aud || 0) - (a.market_cap_aud || 0));
    const [cx, cy] = plane(list[0].hq.lon, list[0].hq.lat);
    let slot = 0;
    for (const c of list) {
      let x = cx, y = cy, ok = false;
      for (let tries = 0; tries < 6000; tries++, slot++) {
        const r = spacing * Math.sqrt(slot);
        const a = slot * golden;
        x = cx + r * Math.cos(a); y = cy + r * Math.sin(a);
        if (free(x, y) && (!land || onLand(x, y, spacing * 0.55, land))) { ok = true; slot++; break; }
      }
      if (!ok) continue; // never stand a tower in the sea
      placed.push([x, y]);
      out.push({ c, x, y });
    }
  }
  return out;
}

export function ringPath(rings, sx, sy) {
  return rings.map((r) => 'M' + r.map(([lo, la]) => { const [x, y] = plane(lo, la); return `${(x * sx).toFixed(1)},${(y * sy).toFixed(1)}`; }).join('L') + 'Z').join('');
}

// An SVG map: the country, towers, and cables from the provider mast to every struck tower.
// The view is drawn in a slight oblique so towers read as standing, not as dots.
export async function createMap(host, { companies, onPick, label = true } = {}) {
  const rings = await loadRings();
  const S = 24, SQ = 0.62; // scale, and squash of the north south axis for the oblique look
  const W = 1000, H = 760, OX = 500, OY = 420;
  const maxCap = Math.max(1, ...companies.map((c) => c.market_cap_aud || 0));
  const towers = layoutTowers(companies, 0.62, rings).map((t) => ({
    ...t, px: OX + t.x * S, py: OY + t.y * S * SQ,
    h: 10 + 150 * Math.sqrt((t.c.market_cap_aud || 0) / maxCap),
  }));
  towers.sort((a, b) => a.py - b.py); // draw back to front
  const land = ringPath(rings, S, S * SQ);
  const mast = { x: OX + 40, y: 40 };

  host.innerHTML = `
  <svg class="map-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Map of Australia with each large listed company standing at its head office">
    <defs>
      <linearGradient id="slabSide" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8f8e88"/><stop offset="1" stop-color="#5d5c58"/></linearGradient>
    </defs>
    <g transform="translate(${OX},${OY})">
      <path d="${land}" transform="translate(0,14)" fill="url(#slabSide)"/>
      <path d="${land}" fill="#bdbcb5" stroke="#d7d6cf" stroke-width="1"/>
    </g>
    <g class="cables"></g>
    <g class="towers">${towers.map((t, i) => `
      <g class="tw" data-i="${i}" data-sym="${esc(t.c.symbol)}" transform="translate(${t.px.toFixed(1)},${t.py.toFixed(1)})" tabindex="${onPick ? 0 : -1}" role="${onPick ? 'button' : 'presentation'}" aria-label="${esc(t.c.name)}">
        <rect class="tw-body" x="-2.6" y="${-t.h}" width="5.2" height="${t.h}" />
        <rect class="tw-top" x="-2.6" y="${-t.h - 1.6}" width="5.2" height="2.2" />
      </g>`).join('')}
    </g>
    <g class="mast" style="opacity:0">
      <line x1="${mast.x}" y1="${mast.y}" x2="${mast.x}" y2="${mast.y + 70}" />
      <circle cx="${mast.x}" cy="${mast.y}" r="7" />
      ${label ? `<text class="mast-label" x="${mast.x + 16}" y="${mast.y + 5}"></text>` : ''}
    </g>
  </svg>`;
  const svg = host.querySelector('svg');
  const gC = svg.querySelector('.cables');
  const mastG = svg.querySelector('.mast');
  const twEls = [...svg.querySelectorAll('.tw')];
  if (onPick) {
    twEls.forEach((g) => {
      const go = () => onPick(towers[+g.dataset.i].c);
      g.addEventListener('click', go);
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
  }
  let runId = 0;

  function strike(symbols, { name = '', animate = !reduced(), onLand, tiers = null } = {}) {
    const id = ++runId;
    const set = new Set(symbols);
    gC.innerHTML = '';
    twEls.forEach((g) => g.classList.remove('hit', 'dim', 'far'));
    mastG.style.opacity = set.size ? 1 : 0;
    const lab = mastG.querySelector('.mast-label');
    if (lab) lab.textContent = name;
    if (!set.size) return;
    twEls.forEach((g) => g.classList.add(set.has(g.dataset.sym) ? 'pending' : 'dim'));
    const hit = towers.map((t, i) => ({ t, i })).filter(({ t }) => set.has(t.c.symbol))
      .sort((a, b) => (b.t.c.market_cap_aud || 0) - (a.t.c.market_cap_aud || 0));
    const frag = [];
    hit.forEach(({ t }, k) => {
      const x2 = t.px, y2 = t.py - t.h - 1;
      const len = Math.hypot(x2 - mast.x, y2 - mast.y);
      const far = tiers && tiers[t.c.symbol] > 1;
      frag.push(`<line${far ? ' class="far"' : ''} x1="${mast.x}" y1="${mast.y}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" style="--len:${len.toFixed(0)};--d:${animate ? k * 28 : 0}ms" />`);
    });
    gC.innerHTML = frag.join('');
    gC.classList.toggle('anim', animate);
    hit.forEach(({ t, i }, k) => {
      const g = twEls[i];
      const land = () => { if (id !== runId) return; g.classList.remove('pending'); g.classList.add('hit'); if (tiers && tiers[t.c.symbol] > 1) g.classList.add('far'); onLand && onLand(t.c, k); };
      if (animate) setTimeout(land, k * 28 + 520); else land();
    });
  }
  return { strike, svg, towers };
}

export function mapLegend(count, cap) {
  return `${count} companies, ${aud(cap)}`;
}
