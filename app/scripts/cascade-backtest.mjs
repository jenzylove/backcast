// Backtest of the restore rule on the feeds' own history. For every past incident that touched a role companies lean
// on, it makes the restore calls Backcast would have made 5 minutes after the incident started, using ONLY incidents
// that were already resolved at that moment as history (no look ahead), then scores them against the feed's own
// resolved time. Dark calls cannot be backtested: nobody checked those websites at the time.
// Writes app/data/cascade-backtest.json. Usage: node scripts/cascade-backtest.mjs [--age 5]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getIncidents } from '../lib/incidents.mjs';
import { restoreRate, rules } from '../lib/cascade/calls.mjs';
import { scoreboard } from '../lib/cascade/check.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const AGE = Number(args.includes('--age') ? args[args.indexOf('--age') + 1] : 5);
const g = await getIncidents();
const MIN = 60000;
const past = g.all.filter((i) => i.touches.length && i.started_at && i.resolved_at && typeof i.minutes === 'number' && i.minutes > AGE)
  .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
const pairs = [];
for (const inc of past) {
  const at = Date.parse(inc.started_at) + AGE * MIN;
  const known = g.all.filter((i) => i.resolved_at && Date.parse(i.resolved_at) < at);
  for (const h of rules().restore.horizons_minutes) {
    const b = restoreRate(known, { provider: inc.provider.id, role: inc.touches[0], impact: inc.impact, age: AGE, horizon: h });
    const deadline = at + h * MIN;
    const came = Date.parse(inc.resolved_at) <= deadline;
    pairs.push({
      call: { type: 'restore_' + h, kind: 'live', created_at: new Date(at).toISOString(), probability: b.probability, incident: inc.id, provider: inc.provider.id, sample: b.sample, tier: b.tier },
      outcome: { status: came ? 'came_true' : 'did_not', outcome: came, resolved_at: new Date(Math.max(deadline, Date.parse(inc.resolved_at))).toISOString() },
    });
  }
}
const score = scoreboard(pairs);
const out = {
  label: 'backtest',
  words: `Restore calls the rule would have made ${AGE} minutes into each of ${past.length} past incidents in the feeds, each using only incidents already resolved at that moment, scored against the feed's own resolved time. This is a backtest, kept apart from the live score.`,
  built_at: new Date().toISOString(),
  feeds_read: g.feeds_read,
  incidents: past.length,
  from: past[0] ? past[0].started_at : null,
  to: past.length ? past[past.length - 1].started_at : null,
  score,
};
fs.writeFileSync(path.join(root, 'data', 'cascade-backtest.json'), JSON.stringify(out, null, 1));
console.log(out.words);
console.log(JSON.stringify(score.overall), JSON.stringify(score.by_type));
