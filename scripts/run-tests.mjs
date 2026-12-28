// Runs the test files one after another and stops with an error when any of them fails.
// npm test            the offline tests: no network, a few seconds.
// npm run test:live   every live replay against the real public sources, one at a time (several minutes).
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const OFFLINE = ['test/asx-calendar.mjs', 'test/us-calendar.mjs', 'test/storm-rules.mjs', 'test/weather-claim.mjs', 'app/test/cascade.mjs'];
const live = process.argv.includes('--live');
const files = live
  ? readdirSync('test').filter((f) => f.endsWith('.mjs') && !OFFLINE.includes('test/' + f)).sort().map((f) => 'test/' + f)
  : OFFLINE;

const failed = [];
for (const f of files) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [f], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const lines = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').filter(Boolean);
  const ok = r.status === 0;
  if (!ok) failed.push(f);
  console.log(`${ok ? 'pass' : 'FAIL'}  ${f}  ${((Date.now() - t0) / 1000).toFixed(1)}s  ${(lines.at(-1) || '').slice(0, 120)}`);
}
console.log(`\n${files.length - failed.length} of ${files.length} test files passed${failed.length ? '. Failed: ' + failed.join(', ') : ''}`);
process.exit(failed.length ? 1 : 0);
