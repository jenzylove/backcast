// Reads for the company register engine: every read has a time limit, a repeated read within ten minutes is served
// from memory, and two callers asking for the same record at once share one request.
import { fetchJsonFast, Cache } from '../cap/net.mjs';

const UA = 'backcast/0.1 (public data client)';
const memo = new Cache(2000, 10 * 60000);
const inflight = new Map();

async function once(key, fn) {
  const hit = memo.get(key);
  if (hit) return hit;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const r = await fn();
    // Keep answers and plain misses; never keep a server error.
    if (r.status < 500 && r.status !== 429) memo.set(key, r);
    return r;
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}

// -> { status, json }. Throws only when the source gave no reply at all.
export const getJ = (url, timeoutMs = 4500, hedgeMs = 1500) => once('G ' + url, () => fetchJsonFast(url, timeoutMs, hedgeMs));

export const postJ = (url, body, timeoutMs = 4500) => once('P ' + url + ' ' + JSON.stringify(body), async () => {
  const res = await fetch(url, { method: 'POST', headers: { 'user-agent': UA, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { status: res.status, json };
});

export class Down extends Error { constructor(src) { super(`${src} did not answer`); this.src = src; } }
// A reply that is neither a record nor a plain miss means the source is down for this question.
export function okOrMiss(r, src) {
  if (r.status === 200 && r.json) return r.json;
  if (r.status === 404 || r.status === 410 || r.status === 400) return null;
  throw new Down(src);
}
