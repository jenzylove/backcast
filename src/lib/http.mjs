// Small fetch helper: generic User-Agent, 20 second timeout, one retry, disk cache in the temp folder.
// The disk cache has a size cap: past it the files least recently written go first.
import { mkdirSync, existsSync, readFileSync, writeFileSync, statSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
export const CACHE_DIR = process.env.BACKCAST_CACHE || join(tmpdir(), 'backcast-cache');
mkdirSync(CACHE_DIR, { recursive: true });
const UA = 'backcast/0.1 (public data client)';

// ttlMs: how long a cached copy may be reused. Use 0 to always refetch. Past data uses a long ttl.
export async function getBytes(url, { ttlMs = 0, timeoutMs = 20000 } = {}) {
  const key = createHash('sha1').update(url).digest('hex');
  const file = join(CACHE_DIR, key + '.bin');
  if (ttlMs > 0 && existsSync(file)) {
    const age = Date.now() - (await import('node:fs')).statSync(file).mtimeMs;
    if (age < ttlMs) return { bytes: readFileSync(file), cached: true };
  }
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        const e = new Error('http ' + res.status);
        e.status = res.status;
        // A refusal will not change on a second try. Only a time out (408) or a slow down (429) is tried again.
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw Object.assign(e, { final: true });
        throw e;
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      writeFileSync(file, bytes);
      return { bytes, cached: false };
    } catch (e) {
      lastErr = e;
      if (e.final) break;
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  throw lastErr;
}
// True when a fresh copy is already on disk, so no call to the source will be made.
export function cachedFresh(url, ttlMs) {
  const file = join(CACHE_DIR, createHash('sha1').update(url).digest('hex') + '.bin');
  return ttlMs > 0 && existsSync(file) && Date.now() - statSync(file).mtimeMs < ttlMs;
}
export async function getText(url, opts) { const r = await getBytes(url, opts); return { text: r.bytes.toString('utf8'), cached: r.cached }; }
export async function getJson(url, opts) { const r = await getText(url, opts); return { json: JSON.parse(r.text), cached: r.cached }; }

export const DAY = 86400000;

// Keeps the disk cache under a cap. Past data that is asked again is simply read again from its source.
const CACHE_CAP = Number(process.env.BACKCAST_CACHE_MB || 1500) * 1e6;
export function sweepCache(cap = CACHE_CAP) {
  let files;
  try { files = readdirSync(CACHE_DIR).filter((n) => n.endsWith('.bin')); } catch { return { files: 0, bytes: 0, removed: 0 }; }
  const rows = [];
  let total = 0;
  for (const n of files) {
    try { const st = statSync(join(CACHE_DIR, n)); rows.push({ n, size: st.size, at: st.mtimeMs }); total += st.size; } catch { /* gone already */ }
  }
  let removed = 0;
  if (total > cap) {
    rows.sort((a, b) => a.at - b.at);
    for (const r of rows) {
      if (total <= cap * 0.7) break;
      try { unlinkSync(join(CACHE_DIR, r.n)); total -= r.size; removed++; } catch { /* in use, leave it */ }
    }
  }
  return { files: rows.length - removed, bytes: total, removed };
}
const sweeper = setInterval(() => { try { sweepCache(); } catch { /* never stops the service */ } }, 15 * 60000);
sweeper.unref();
// Past data does not change, so cache it for a week. Recent data for 5 minutes.
export function ttlFor(tsMs) { return Date.now() - tsMs > 2 * DAY ? 7 * DAY : 5 * 60000; }
