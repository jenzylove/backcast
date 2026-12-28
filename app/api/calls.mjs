// The call log, read from the Cascade worker (env CASCADE_URL). ?id= for one call with its checks, outcome, chain and anchor.
import { ok, fail } from '../lib/http.mjs';

export async function fromWorker(p, ms = 8000) {
  const base = process.env.CASCADE_URL;
  if (!base) return null;
  try {
    const r = await fetch(base.replace(/\/+$/, '') + p, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
    const body = await r.json().catch(() => null);
    return body ? { status: r.status, body } : null;
  } catch (e) { return null; }
}

export default async function handler(req, res) {
  const q = req.query || {};
  let p;
  if (q.id) {
    if (!/^[a-z0-9-]{1,60}$/.test(String(q.id))) return fail(res, 400, 'That is not a call id.');
    p = '/calls/' + q.id;
  } else {
    const qs = new URLSearchParams();
    for (const k of ['status', 'type', 'incident', 'limit']) if (q[k]) qs.set(k, String(q[k]).slice(0, 120));
    p = '/calls' + (qs.toString() ? '?' + qs : '');
  }
  const r = await fromWorker(p);
  if (!r) return fail(res, 503, 'The call log is not reachable just now, so please try again in a moment.');
  if (r.status === 404) return fail(res, 404, 'There is no call with that id.');
  if (r.status !== 200) return fail(res, 503, 'The call log is not reachable just now, so please try again in a moment.');
  ok(res, r.body, 'public, s-maxage=30');
}
