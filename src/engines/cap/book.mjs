// The SEC's bulk files of cover page share counts, held in memory.
// One file per calendar quarter lists, for every filer whose cover page states a single count with no class split,
// the shares outstanding it reported, with the date of the count and the filing it came from. It is the same fact
// the cover page of the report carries, so a company found here needs no read of its own filing.
// A company that splits its count by class of stock is not in these files and is still read from its filing.
// Source: https://data.sec.gov/api/xbrl/frames/dei/EntityCommonStockSharesOutstanding/shares/CY<year>Q<quarter>I.json
const UA = 'backcast/0.1 (public data client)';
export const FRAME_URL = (f) => `https://data.sec.gov/api/xbrl/frames/dei/EntityCommonStockSharesOutstanding/shares/${f}.json`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const book = new Map(); // cik -> { shares, asOf, accn, name, frame }
let info = { loadedAt: 0, frames: [], companies: 0 };

// The quarter now running and the ones before it, newest first.
export function frameNames(nowMs = Date.now(), n = 6) {
  const d = new Date(nowMs);
  let y = d.getUTCFullYear(), q = Math.floor(d.getUTCMonth() / 3) + 1;
  const out = [];
  for (let i = 0; i < n; i++) { out.push(`CY${y}Q${q}I`); if (--q === 0) { q = 4; y--; } }
  return out;
}

async function readFrame(name) {
  const res = await fetch(FRAME_URL(name), { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (res.status === 404) { try { await res.body?.cancel(); } catch { /* ignore */ } return []; } // a quarter with no file yet
  if (!res.ok) { try { await res.body?.cancel(); } catch { /* ignore */ } throw new Error('frame ' + res.status); }
  const j = await res.json();
  return Array.isArray(j.data) ? j.data : [];
}

// Reads the files one at a time, gently. A file that cannot be read leaves the counts already held in place.
export async function loadBook(nowMs = Date.now()) {
  const got = [];
  for (const f of frameNames(nowMs)) {
    let rows = null;
    for (let i = 0; i < 2 && !rows; i++) { try { rows = await readFrame(f); } catch { await sleep(900); } }
    if (rows) {
      got.push(f);
      for (const r of rows) {
        if (!(r.val > 0) || !r.end || !r.cik || !r.accn) continue;
        const old = book.get(r.cik);
        if (!old || r.end > old.asOf) book.set(r.cik, { shares: r.val, asOf: r.end, accn: r.accn, name: r.entityName || null, frame: f });
      }
    }
    await sleep(250);
  }
  if (got.length) info = { loadedAt: Date.now(), frames: got, companies: book.size };
  return info;
}
export const bookCount = (cik) => book.get(+cik) || null;
export const bookInfo = () => info;
// Start up read, repeated every six hours so a newly filed report is picked up.
export function warmBook() {
  const p = loadBook().catch(() => info);
  setInterval(() => loadBook().catch(() => {}), 6 * 3600000 + 90000).unref();
  return p;
}
