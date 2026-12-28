import { MINERS } from '../lib/miners.mjs';
import { getJson, ok, fail } from '../lib/http.mjs';

let cache = null;
const TTL = 10 * 60 * 1000;

async function one(m) {
  const slug = 'backcast-' + m.name;
  const [scores, reg] = await Promise.all([
    getJson(`https://anjoman.ai/api/explorer/scores?miner=${slug}&limit=500`, 8000).catch(() => null),
    getJson(`https://devnode.telegraphprotocol.com/api/miners/${m.id}`, 8000).catch(() => null),
  ]);
  const act = reg && reg.miner && reg.miner.activation_status;
  const status = act ? (String(act).toLowerCase() === 'active' ? 'active' : 'in line') : null;
  const rows = scores ? (scores.scores || scores.rows || scores.data || []).filter((x) => x.miner_slug === slug) : null;
  const row = { slug, name: m.display, short_name: m.display.replace(/^Backcast\s+/, ''), network_url: 'https://anjoman.ai/dashboard/explore/miners/' + slug, topic: m.topic, registration_id: m.id, status, rounds: null, average: null, full_marks: null, half_or_better: null, firsts: null, best: null, last_round: null, last_score: null, answers: m.answers };
  if (rows) {
    const n = rows.map((x) => ({ epoch: Number(x.epoch_id), score: Number(x.score), rank: Number(x.rank) }));
    row.rounds = n.length;
    row.average = n.length ? Math.round((n.reduce((a, x) => a + x.score, 0) / n.length) * 1000) / 1000 : null;
    row.full_marks = n.filter((x) => x.score >= 0.99).length;
    row.half_or_better = n.filter((x) => x.score >= 0.5).length;
    row.firsts = n.filter((x) => x.rank === 1 && x.score > 0).length;
    row.best = n.length ? Math.max(...n.map((x) => x.score)) : null;
    const last = n.length ? n.reduce((a, x) => (x.epoch > a.epoch ? x : a)) : null;
    row.last_round = last ? last.epoch : null;
    row.last_score = last ? last.score : null;
  }
  return row;
}

export default async function handler(req, res) {
  if (!cache || Date.now() - cache.at > TTL) {
    const miners = await Promise.all(MINERS.map(one));
    // If no source answered at all, say so rather than show an empty board.
    if (miners.every((m) => m.rounds === null && m.status === null)) {
      if (cache) return ok(res, cache.value, 'public, s-maxage=600');
      return fail(res, 503, 'The public score board did not answer just now, so please try again in a moment.');
    }
    const sum = (k) => miners.reduce((a, m) => a + (m[k] || 0), 0);
    cache = { at: Date.now(), value: { read_at: new Date().toISOString(), totals: { active: miners.filter((m) => m.status === 'active').length, registered: miners.length, rounds_scored: sum('rounds'), answers_right: sum('full_marks') }, miners } };
  }
  ok(res, cache.value, 'public, s-maxage=600');
}
