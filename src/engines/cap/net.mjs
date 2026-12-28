// Small helpers for the market value engine: capped fetches, small bounded caches, and number and date words.
// Every upstream call has its own time limit of 6 seconds or less. Big lists loaded at start up may take longer.
const UA = 'backcast/0.1 (public data client)';
export const DAY = 86400000;

async function fetchOnce(url, timeoutMs) {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(Math.min(timeoutMs, 6000)), redirect: 'follow' });
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { status: res.status, json };
}
// -> { status, json } ; json is null when the reply is not JSON. Throws only on a network failure or a timeout.
// One second try, and only when the first failed fast with a server error or a dropped connection.
// A refusal (any 4xx) is final and is never tried again.
export async function fetchJson(url, timeoutMs = 6000) {
  const t0 = Date.now();
  let got = null, err = null;
  try { got = await fetchOnce(url, timeoutMs); } catch (e) { err = e; }
  if ((err || got.status >= 500) && Date.now() - t0 < 2500) {
    await new Promise((r) => setTimeout(r, 300));
    try { got = await fetchOnce(url, timeoutMs); err = null; } catch (e) { if (!got) err = e; }
  }
  if (!got) throw err;
  return got;
}

// A read that does not sit out a stalled connection. If no reply has come after hedgeMs, the same read is started
// once more and the first usable reply wins. A read that fails outright is tried once more at once. At most two
// requests are ever made, so a slow moment at the source costs one extra request, not several seconds.
// url may be a list of two addresses for the same record; the second try then goes to the second address.
// -> { status, json }. Throws only when both tries fail without a reply.
export function fetchJsonFast(url, timeoutMs = 6000, hedgeMs = 1200) {
  const urls = Array.isArray(url) ? url : [url, url];
  return new Promise((resolve, reject) => {
    let started = 0, settled = false, weak = null, err = null, timer = null;
    const end = () => { if (settled || started < 2) return; settled = true; if (weak) resolve(weak); else reject(err || new Error('no reply')); };
    let open = 0;
    const start = () => {
      if (settled || started >= 2) return;
      const u = urls[started++];
      open++;
      fetchOnce(u, timeoutMs).then((g) => {
        open--;
        if (settled) return;
        if (g.status < 500 && g.status !== 429) { settled = true; clearTimeout(timer); resolve(g); return; }
        weak = g;
        if (started < 2) { clearTimeout(timer); start(); } else if (open === 0) end();
      }, (e) => {
        open--;
        if (settled) return;
        err = e;
        if (started < 2) { clearTimeout(timer); start(); } else if (open === 0) end();
      });
    };
    start();
    timer = setTimeout(start, hedgeMs);
  });
}

// Reads a text reply as a stream and stops early when `enough(text)` says so. Never reads past maxBytes.
export async function fetchTextUntil(url, enough, { timeoutMs = 6000, maxBytes = 16e6 } = {}) {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(Math.min(timeoutMs, 6000)) });
  if (!res.ok || !res.body) { try { await res.body?.cancel(); } catch { /* ignore */ } return { status: res.status, text: '' }; }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let text = '', bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    text += dec.decode(value, { stream: true });
    if (bytes > maxBytes || enough(text)) { try { await reader.cancel(); } catch { /* ignore */ } break; }
  }
  return { status: res.status, text };
}

// A Map with a size cap and a time to live. Oldest entries go first.
export class Cache {
  constructor(max, ttlMs) { this.max = max; this.ttl = ttlMs; this.m = new Map(); }
  get(k) {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (Date.now() - e.t > this.ttl) { this.m.delete(k); return undefined; }
    return e.v;
  }
  set(k, v) {
    this.m.delete(k);
    this.m.set(k, { t: Date.now(), v });
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value);
    return v;
  }
  delete(k) { this.m.delete(k); }
}

// A second source that is never required: after three misses in a row it is left alone for five minutes.
export function sideSource() {
  let misses = 0, offUntil = 0;
  return {
    async run(fn) {
      if (Date.now() < offUntil) return null;
      let got = null;
      try { got = await fn(); } catch { got = null; }
      if (got) misses = 0;
      else if (++misses >= 3) { offUntil = Date.now() + 5 * 60000; misses = 0; }
      return got;
    },
  };
}
// Waits for a promise, but no longer than ms after this call. Resolves null on time out.
export const within = (p, ms) => Promise.race([p.catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]);

// Numbers in words the owner's copy rules allow: separators plus a short form.
const group = (n) => {
  const [i, d] = String(n).split('.');
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : '');
};
export function shortForm(v) {
  const a = Math.abs(v);
  if (a >= 1e12) return `${+(v / 1e12).toFixed(2)} trillion`;
  if (a >= 1e9) return `${+(v / 1e9).toFixed(2)} billion`;
  if (a >= 1e6) return `${+(v / 1e6).toFixed(2)} million`;
  return null;
}
export function usdWords(v) {
  const s = shortForm(v);
  return `${group(Math.round(v))} US dollars${s ? ` (about ${s})` : ''}`;
}
export function moneyWords(v, unit) {
  const s = shortForm(v);
  return `${group(Math.round(v))} ${unit}${s ? ` (about ${s})` : ''}`;
}
export const whole = (v) => group(Math.round(v));
export function price(v) {
  if (v >= 1) return group(v.toFixed(2));
  return String(+v.toPrecision(4));
}
export const plain = (v) => group(v);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
// "24 Dec 2026" from a date string or ms. No dashes in sentences.
export function dayWords(x) {
  const d = typeof x === 'number' ? new Date(x) : new Date(String(x).length === 10 ? x + 'T00:00:00Z' : x);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function timeWords(ms) {
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC on ${dayWords(ms)}`;
}
export const isoZ = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
