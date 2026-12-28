// Whole World Bank series for every country in one read, kept small in memory and on disk.
// One request returns a series for all countries and all years (about 17,000 rows, 4 MB). We keep only the country key,
// the year and the value, as two typed arrays per country. A copy is fresh for a day. After that it is refreshed in the
// background and the last good copy keeps answering, so a slow or failing World Bank never delays an answer that has a copy.
import { readFileSync, writeFileSync, renameSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE_DIR } from '../../lib/http.mjs';

const UA = 'backcast/0.1 (public data client)';
const DAY = 86400000;
const API = 'https://api.worldbank.org/v2';
// The date range is needed: without it the Bank returns only the last few years for some series.
const RANGE = () => `1960:${new Date().getFullYear() + 1}`;
export const allUrl = (code) => `${API}/country/all/indicator/${code}?format=json&per_page=20000&date=${RANGE()}`;
export const oneUrl = (iso, code) => `${API}/country/${iso}/indicator/${code}?format=json&per_page=200&date=${RANGE()}`;
const metaUrl = (code) => `${API}/indicator/${code}?format=json`;

async function wbGet(url, timeoutMs) {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status >= 500 || res.status === 429 || res.status === 408) throw new Error('http ' + res.status);
  if (!res.ok) { const e = new Error('http ' + res.status); e.final = true; throw e; }
  return res.json();
}

// -> { updated, rows: Map(key -> { y: Int16Array, v: Float64Array }) }. A bad code gives { none: true }.
function pack(pairsByKey, updated) {
  const rows = new Map();
  for (const [k, list] of pairsByKey) {
    list.sort((a, b) => a[0] - b[0]);
    rows.set(k, { y: Int16Array.from(list, (p) => p[0]), v: Float64Array.from(list, (p) => p[1]) });
  }
  return { updated, rows };
}
function addRows(map, arr) {
  for (const r of arr) {
    if (typeof r.value !== 'number' || !/^\d{4}$/.test(r.date)) continue;
    const key = r.countryiso3code || (r.country && r.country.id);
    if (!key) continue;
    let l = map.get(key); if (!l) map.set(key, (l = []));
    l.push([+r.date, r.value]);
  }
}

async function readAll(code, timeoutMs) {
  const j = await wbGet(allUrl(code), timeoutMs);
  const meta = (Array.isArray(j) && j[0]) || {};
  if (meta.message || !Array.isArray(j[1])) return { none: true };
  const map = new Map();
  addRows(map, j[1]);
  const pages = +meta.pages || 1;
  for (let p = 2; p <= pages; p++) {
    const jp = await wbGet(`${allUrl(code)}&page=${p}`, timeoutMs);
    if (Array.isArray(jp[1])) addRows(map, jp[1]);
  }
  return pack(map, meta.lastupdated || null);
}
async function readOne(iso, code, timeoutMs) {
  const j = await wbGet(oneUrl(iso, code), timeoutMs);
  const meta = (Array.isArray(j) && j[0]) || {};
  if (meta.message || !Array.isArray(j[1])) return { none: true };
  const map = new Map();
  addRows(map, j[1]);
  return pack(map, meta.lastupdated || null);
}

// ---------- memory and disk ----------
const mem = new Map();      // code -> { at, updated, rows }
// At most this many whole series stay in memory. The one unused for longest goes first; its copy on disk stays.
const MEM_MAX = 150;
function keep(code, e) { mem.delete(code); mem.set(code, e); while (mem.size > MEM_MAX) mem.delete(mem.keys().next().value); }
const inflight = new Map(); // code -> promise of a full read
const lastTry = new Map();  // code -> ms of the last background refresh try
const file = (code) => join(CACHE_DIR, `macro-${code}.json`);

function fromDisk(code) {
  const f = file(code);
  if (!existsSync(f)) return null;
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'));
    const rows = new Map();
    for (const [k, flat] of Object.entries(j.rows)) {
      const n = flat.length / 2;
      const y = new Int16Array(n), v = new Float64Array(n);
      for (let i = 0; i < n; i++) { y[i] = flat[2 * i]; v[i] = flat[2 * i + 1]; }
      rows.set(k, { y, v });
    }
    return { at: j.at, updated: j.updated, rows };
  } catch { return null; }
}
function toDisk(code, e) {
  try {
    const rows = {};
    for (const [k, r] of e.rows) { const a = []; for (let i = 0; i < r.y.length; i++) a.push(r.y[i], r.v[i]); rows[k] = a; }
    const tmp = file(code) + '.tmp';
    writeFileSync(tmp, JSON.stringify({ at: e.at, updated: e.updated, rows }));
    renameSync(tmp, file(code));
  } catch { /* the disk copy is only a help */ }
}

// One full read per series at a time. Two tries. Keeps the last good copy when both fail.
function loadAll(code, { first = 12000, second = 20000 } = {}) {
  let p = inflight.get(code);
  if (p) return p;
  p = (async () => {
    let lastErr;
    for (const t of [first, second]) {
      try {
        const e = await readAll(code, t);
        if (e.none) return e;
        const entry = { at: Date.now(), updated: e.updated, rows: e.rows };
        keep(code, entry);
        toDisk(code, entry);
        return entry;
      } catch (err) { lastErr = err; if (err.final) break; }
    }
    throw lastErr;
  })().finally(() => { inflight.delete(code); lastTry.set(code, Date.now()); });
  inflight.set(code, p);
  p.catch(() => {});
  return p;
}

function refreshLater(code) {
  if (inflight.has(code)) return;
  if (Date.now() - (lastTry.get(code) || 0) < 5 * 60000) return;
  loadAll(code).catch(() => {});
}

// Returns { updated, row: { y, v } | null, source } for one country key (or several keys, first one found).
// Never waits more than about 4 seconds when a copy exists (it never waits at all then).
export async function readSeries(code, keys) {
  const pick = (e, src) => {
    for (const k of keys) { const r = e.rows.get(k); if (r && r.y.length) return { updated: e.updated, row: r, source: src, key: k }; }
    return { updated: e.updated, row: null, source: src };
  };
  let e = mem.get(code);
  if (!e) { e = fromDisk(code); if (e) keep(code, e); }
  else { mem.delete(code); mem.set(code, e); }
  if (e) {
    if (Date.now() - e.at > DAY) refreshLater(code);
    return pick(e, Date.now() - e.at > DAY ? 'stale copy' : 'copy');
  }
  // No copy at all. Read the whole series in the background (it fills the copy for everyone) and, at the same time,
  // read just this country, which is a much smaller request. The first good answer is used.
  const all = loadAll(code).then((x) => (x.none ? { none: true } : pick(x, 'all countries')));
  const iso = keys.find((k) => /^[A-Z]{3}$/.test(k)) || keys[0];
  const one = (async () => {
    let lastErr;
    for (const t of [4000, 3500]) {
      try { const x = await readOne(iso, code, t); return x.none ? { none: true } : pick({ updated: x.updated, rows: x.rows }, 'one country'); } catch (err) { lastErr = err; if (err.final) break; }
    }
    throw lastErr;
  })();
  one.catch(() => {});
  // The first good result wins. Both reads failing, or nine seconds passing, ends the wait.
  const first = await new Promise((resolve) => {
    let fails = 0;
    const timer = setTimeout(() => resolve(null), 9000);
    const win = (v) => { clearTimeout(timer); resolve(v); };
    const lose = () => { if (++fails === 2) win(null); };
    all.then(win, lose);
    one.then(win, lose);
  });
  if (first) return first;
  throw new Error('World Bank read failed');
}

// ---------- series meta for a code typed in a request ----------
const metaMem = new Map();
export async function seriesMeta(code) {
  if (metaMem.has(code)) return metaMem.get(code);
  let out = null;
  for (const t of [4000, 3500]) {
    try {
      const j = await wbGet(metaUrl(code), t);
      out = (Array.isArray(j) && j[1] && j[1][0]) ? { exists: true, name: j[1][0].name, unit: j[1][0].unit || '' } : { exists: false };
      break;
    } catch (err) { if (err.final) { out = { exists: false }; break; } }
  }
  if (!out) throw new Error('meta unreachable');
  metaMem.set(code, out);
  return out;
}

// ---------- start up ----------
export async function warmSeries(codes, concurrency = 3) {
  const list = [...codes];
  const worker = async () => {
    while (list.length) {
      const c = list.shift();
      let e = mem.get(c) || (() => { const d = fromDisk(c); if (d) mem.set(c, d); return d; })();
      if (e && Date.now() - e.at < DAY) continue;
      try { await loadAll(c); } catch { /* the copy on disk or a later read covers it */ }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}
export function memoryReport() {
  let rows = 0;
  for (const e of mem.values()) for (const r of e.rows.values()) rows += r.y.length;
  return { series: mem.size, values: rows, heapMB: +(process.memoryUsage().heapUsed / 1e6).toFixed(1), rssMB: +(process.memoryUsage().rss / 1e6).toFixed(1) };
}
export function dropMemory() { mem.clear(); }
export function copyAge(code) { const e = mem.get(code); return e ? Date.now() - e.at : null; }
