// Small helpers shared by every route: client name, JSON answers, plain errors, a timed fetch.
export const UA = 'backcast/0.1 (public data client)';

export function ok(res, body, cache) {
  if (cache) res.setHeader('Cache-Control', cache);
  return res.status(200).json(body);
}
// Every error is one plain sentence, no code, no stack.
export function fail(res, status, sentence) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error: sentence });
}

export async function getJson(url, ms = 5000, headers = {}) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json', ...headers }, signal: AbortSignal.timeout(ms) });
  if (r.status === 401 || r.status === 403) throw new Error('blocked'); // a block is recorded and dropped, never worked around
  if (!r.ok) throw new Error('status ' + r.status);
  return r.json();
}
