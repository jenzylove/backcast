// The checker and the score. Pure functions: the worker passes in what it has read, these say how a call ended.
// An outcome is true (came true), false (did not) or null with status could_not_check. A call whose evidence is missing
// is never guessed; it is marked could not be checked and left out of the score.
import { rules } from './calls.mjs';

const MIN = 60000;
const ms = (x) => (x ? Date.parse(x) : NaN);

// obs: what the worker has seen of the incident in its feed.
// { resolved_at, last_seen_open_at, first_seen_gone_at } (any may be null). Returns null while the call is still open.
export function resolveRestore(call, obs, now = new Date().toISOString()) {
  const D = ms(call.deadline), N = ms(now), grace = rules().restore.grace_minutes * MIN;
  const ev = { resolved_at: obs.resolved_at || null, last_seen_open_at: obs.last_seen_open_at || null, first_seen_gone_at: obs.first_seen_gone_at || null, source: call.incident.url };
  if (obs.resolved_at) {
    const t = ms(obs.resolved_at);
    return { status: t <= D ? 'came_true' : 'did_not', outcome: t <= D, evidence: ev, words: `The feed marks it resolved at ${obs.resolved_at}; the deadline was ${call.deadline}.` };
  }
  if (obs.last_seen_open_at && ms(obs.last_seen_open_at) > D) return { status: 'did_not', outcome: false, evidence: ev, words: `The feed still showed it open at ${obs.last_seen_open_at}, after the deadline.` };
  if (obs.first_seen_gone_at) {
    if (ms(obs.first_seen_gone_at) <= D) return { status: 'came_true', outcome: true, evidence: ev, words: `The feed no longer listed it at ${obs.first_seen_gone_at}, before the deadline.` };
    return { status: 'could_not_check', outcome: null, evidence: ev, words: 'The feed dropped the incident without a resolved time, and our readings either side of the deadline cannot say which side it ended on.' };
  }
  if (N > D + grace) return { status: 'could_not_check', outcome: null, evidence: ev, words: 'No reading of the feed after the deadline was made, so the call could not be checked.' };
  return null;
}

// checks: [{ at, up: true | false | null, status_code, error_kind }] for this call; endAt: when the incident ended
// (resolved or dropped by the feed) or null while it is open.
export function resolveDark(call, checks, endAt, now = new Date().toISOString()) {
  const R = rules().dark;
  const start = ms(call.created_at), D = ms(call.deadline), N = ms(now);
  const end = Math.min(D, endAt ? ms(endAt) : D);
  const sorted = [...checks].sort((a, b) => ms(a.at) - ms(b.at));
  const inside = sorted.filter((c) => ms(c.at) >= start && ms(c.at) <= end && typeof c.up === 'boolean');
  const after = sorted.find((c) => ms(c.at) > end && typeof c.up === 'boolean') || null;
  const ev = { window: { from: call.created_at, to: new Date(end).toISOString() }, checks: inside.length, down: inside.filter((c) => !c.up).map((c) => ({ at: c.at, status_code: c.status_code ?? null, error_kind: c.error_kind ?? null })).slice(0, 50), first_at: inside[0] ? inside[0].at : null, last_at: inside.length ? inside[inside.length - 1].at : null, after: after ? { at: after.at, up: after.up, status_code: after.status_code ?? null } : null };
  for (let i = 0; i + R.fails_in_a_row - 1 < inside.length; i++) {
    if (inside.slice(i, i + R.fails_in_a_row).every((c) => c.up === false)) return { status: 'came_true', outcome: true, evidence: { ...ev, came_true_at: inside[i + R.fails_in_a_row - 1].at }, words: `${R.fails_in_a_row} checks in a row failed, the second at ${inside[i + R.fails_in_a_row - 1].at}.` };
  }
  if (N <= end) return null;
  if (!after && N <= end + R.max_gap_minutes * MIN) return null; // wait for the check after
  const points = [start, ...inside.map((c) => ms(c.at)), end];
  const gap = Math.max(...points.slice(1).map((t, i) => t - points[i]));
  if (!inside.length || gap > R.max_gap_minutes * MIN) return { status: 'could_not_check', outcome: null, evidence: { ...ev, longest_gap_minutes: Math.round(gap / MIN) }, words: `The checks left a gap of ${Math.round(gap / MIN)} minutes in the window, so the call could not be checked.` };
  return { status: 'did_not', outcome: false, evidence: { ...ev, longest_gap_minutes: Math.round(gap / MIN) }, words: `${inside.length} checks in the window, never ${R.fails_in_a_row} failures in a row.` };
}

// ---- score
const brier = (p, o) => (p - (o ? 1 : 0)) ** 2;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r4 = (x) => (x === null ? null : Math.round(x * 10000) / 10000);

// pairs: [{ call, outcome }] where outcome = { status, outcome, resolved_at }. Only live calls with a true or false outcome count.
export function scoreboard(pairs) {
  const scored = pairs.filter((x) => x.call.kind === 'live' && x.outcome && typeof x.outcome.outcome === 'boolean');
  // Baseline: for each call, the smoothed share of EARLIER resolved calls of the same type that came true (resolved
  // before this call was made, so it never sees the future).
  for (const x of scored) {
    const earlier = scored.filter((y) => y.call.type === x.call.type && ms(y.outcome.resolved_at) < ms(x.call.created_at));
    x.baseline = (earlier.filter((y) => y.outcome.outcome).length + 1) / (earlier.length + 2);
  }
  const block = (xs) => {
    const b = mean(xs.map((x) => brier(x.call.probability, x.outcome.outcome)));
    const bb = mean(xs.map((x) => brier(x.baseline, x.outcome.outcome)));
    return { calls: xs.length, came_true: xs.filter((x) => x.outcome.outcome).length, brier: r4(b), baseline_brier: r4(bb), skill: b === null || !bb ? null : r4(1 - b / bb) };
  };
  const types = [...new Set(scored.map((x) => x.call.type))].sort();
  const calibration = (xs) => {
    const bins = [];
    for (let i = 0; i < 10; i++) {
      const lo = i / 10, hi = (i + 1) / 10;
      const inBin = xs.filter((x) => x.call.probability >= lo && (i === 9 ? x.call.probability <= hi : x.call.probability < hi));
      if (!inBin.length) continue;
      const mp = mean(inBin.map((x) => x.call.probability)), t = inBin.filter((x) => x.outcome.outcome).length;
      bins.push({ from: lo, to: hi, calls: inBin.length, came_true: t, mean_probability: r4(mp), share_true: r4(t / inBin.length), words: `Calls made at about ${Math.round(mp * 100)} percent came true ${t} of ${inBin.length}.` });
    }
    return bins;
  };
  return {
    overall: block(scored),
    by_type: Object.fromEntries(types.map((t) => [t, block(scored.filter((x) => x.call.type === t))])),
    calibration: { overall: calibration(scored), by_type: Object.fromEntries(types.map((t) => [t, calibration(scored.filter((x) => x.call.type === t))])) },
    could_not_check: pairs.filter((x) => x.call.kind === 'live' && x.outcome && x.outcome.status === 'could_not_check').length,
    words: rules().score.words,
  };
}
