// The append only log. One JSONL file per kind under one folder. Lines are only ever added, never changed or removed.
//   calls.jsonl     one sealed call per line; each carries the hash of the call before it (prev), so a changed or
//                   removed line breaks the chain and shows
//   checks.jsonl    every uptime check made for a dark call
//   outcomes.jsonl  how a call ended, written once
//   seen.jsonl      what the worker saw of an incident in its feed (first open, resolved, dropped)
//   chains.jsonl    the chain each call set rests on, as built at the time
//   anchors.jsonl   the root of each batch of new calls, and where it was published
import fs from 'node:fs';
import path from 'node:path';
import { sealCall, hashCall } from './calls.mjs';

const KINDS = ['calls', 'checks', 'outcomes', 'seen', 'chains', 'anchors'];

export function openStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (k) => path.join(dir, k + '.jsonl');
  const cache = new Map(); // kind -> { size, rows }
  function read(kind) {
    if (!KINDS.includes(kind)) throw new Error('unknown kind');
    const f = file(kind);
    if (!fs.existsSync(f)) return [];
    const size = fs.statSync(f).size;
    const c = cache.get(kind);
    if (c && c.size === size) return c.rows;
    const rows = [];
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) { if (!line.trim()) continue; try { rows.push(JSON.parse(line)); } catch (e) { rows.push({ unreadable: true }); } }
    cache.set(kind, { size, rows });
    return rows;
  }
  function append(kind, rec) {
    if (!KINDS.includes(kind)) throw new Error('unknown kind');
    fs.appendFileSync(file(kind), JSON.stringify(rec) + '\n');
    return rec;
  }
  // Seals and appends a batch of new calls. Ids are c-<yyyymmddhhmmss>-<n>, unique within the log.
  function appendCalls(calls, { anchor_id = null } = {}) {
    const all = read('calls');
    let prev = all.length ? all[all.length - 1].hash : null;
    let n = all.length;
    const out = [];
    for (const c of calls) {
      const id = 'c-' + c.created_at.replace(/[-:TZ.]/g, '').slice(0, 14) + '-' + (++n);
      const sealed = sealCall({ id, ...c, anchor_id, prev });
      append('calls', sealed);
      prev = sealed.hash;
      out.push(sealed);
    }
    return out;
  }
  return { dir, read, append, appendCalls };
}

// Checks every call line: its own hash, and that it points at the line before. Returns { ok, calls, broken: [ids] }.
export function verifyCalls(calls) {
  const broken = [];
  let prev = null;
  for (const c of calls) {
    if (c.unreadable || hashCall(c) !== c.hash || c.prev !== prev) broken.push(c.id || '(unreadable line)');
    prev = c.hash;
  }
  return { ok: broken.length === 0, calls: calls.length, broken };
}
