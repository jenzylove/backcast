// The scoreboard: every resolved live call scored with Brier beside a base rate baseline, the calibration table and
// the calls still open, from the Cascade worker (env CASCADE_URL). The restore rule's backtest on the feeds' own history
// rides along, labelled backtest and kept apart from the live score.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ok, fail } from '../lib/http.mjs';
import { fromWorker } from './calls.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let backtest;
function readBacktest() {
  if (backtest === undefined) { try { backtest = JSON.parse(fs.readFileSync(path.join(here, '..', 'data', 'cascade-backtest.json'), 'utf8')); } catch (e) { backtest = null; } }
  return backtest;
}

export default async function handler(req, res) {
  const r = await fromWorker('/scoreboard');
  const live = r && r.status === 200 ? r.body : null;
  const bt = readBacktest();
  if (!live && !bt) return fail(res, 503, 'The scoreboard is not reachable just now, so please try again in a moment.');
  ok(res, { live, live_words: live ? null : 'The live call log is not reachable just now.', backtest: bt }, 'public, s-maxage=60');
}
