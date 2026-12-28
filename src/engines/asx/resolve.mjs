// Turns a ticker or a company name or a plain question into one ASX code. Rule based only.
const SUFFIX = new Set(['limited', 'ltd', 'pty', 'plc', 'nl', 'fpo', 'ordinary', 'fully', 'paid', 'inc', 'corporation', 'corp', 'company', 'co', 'holdings', 'holding', 'group', 'the', 'of', 'and', 'australia', 'australian', 'asx']);
// Everyday names that are not the legal name.
const ALIASES = {
  commbank: 'CBA', 'common wealth bank': 'CBA', 'commonwealth bank': 'CBA', 'commonwealth bank of australia': 'CBA',
  woolies: 'WOW', woolworths: 'WOW', 'bhp billiton': 'BHP', 'national australia bank': 'NAB', 'national bank': 'NAB',
  'westpac bank': 'WBC', westpac: 'WBC', 'anz bank': 'ANZ', 'australia and new zealand banking': 'ANZ', 'csl limited': 'CSL',
  qantas: 'QAN', 'rio tinto': 'RIO', macquarie: 'MQG', 'telstra': 'TLS', 'wesfarmers': 'WES', 'coles': 'COL', 'vanguard australian shares': 'VAS',
  'ishares core s&p asx 200': 'IOZ', 'ishares core asx 200': 'IOZ',
};
const STOP = new Set(['what', 'is', 'the', 'current', 'share', 'price', 'of', 'on', 'asx', 'in', 'australian', 'dollars', 'stock', 'for', 'a', 'at', 'how', 'much', 'does', 'cost', 'quote', 'last', 'trade', 'traded', 'please', 'tell', 'me', 'now', 'today', 'shares']);

export const normWords = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const core = (s) => normWords(s).filter((w) => !SUFFIX.has(w));

// Pull the security text out of a full question. Returns '' when nothing sensible is found.
export function fromQuestion(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  let m = t.match(/(?:price|quote|value)\s+(?:of|for)\s+(.+?)\s+(?:on|at|in|from)\s+(?:the\s+)?(?:asx|australian)/i);
  if (m) return m[1];
  m = t.match(/\b(?:asx|xasx)\s*:\s*([A-Za-z0-9]{1,6})\b/i) || t.match(/\b([A-Za-z0-9]{1,6})\.AX\b/i);
  if (m) return m[1];
  m = t.match(/(?:price|quote|value)\s+(?:of|for)\s+(.+?)[?.!]*$/i);
  if (m) return m[1];
  return '';
}

export function cleanTicker(raw) {
  let s = String(raw || '').trim().replace(/^\$/, '');
  s = s.replace(/^(?:asx|xasx)\s*[:\/ ]\s*/i, '').replace(/\.(?:ax|asx|au)$/i, '').replace(/[:\s]+(?:asx|au)$/i, '').trim();
  return s;
}
const codeShaped = (s) => /^[A-Za-z0-9]{3,6}$/.test(s) && /[A-Za-z]/.test(s);

// rows: official list. -> { code } | { directTry: code, fallbackCode? } | { none: true }
// directTry: the text looks like a code that is not on the company list (funds are not on it),
// so the exchange is asked for that code first. fallbackCode is the best name match, if any.
export function resolveSecurity(raw, rows) {
  const s = cleanTicker(raw);
  if (!s || s.length > 120) return { none: true };
  const codes = new Set(rows.map((r) => r.code));
  const up = s.toUpperCase();
  if (codeShaped(s) && !/\s/.test(s) && codes.has(up) && (s === up || s.length <= 4 || s === s.toLowerCase())) {
    // a word like "qantas" is also a name, so names win when the code is not 3 letters and the case is mixed
    if (up.length === 3 || s === up) return { code: up };
  }
  const typedAsCode = s === up && /^[A-Z0-9]{3,6}$/.test(s) && /[A-Z]/.test(s) && !codes.has(up);
  const q = core(s);
  const alias = ALIASES[normWords(s).join(' ')] || ALIASES[q.join(' ')];
  if (alias) return typedAsCode ? { directTry: up, fallbackCode: alias } : { code: alias };
  if (q.length) {
    let best = null;
    for (const r of rows) {
      const c = core(r.name);
      if (!c.length) continue;
      let score = 0;
      if (c.join(' ') === q.join(' ')) score = 100;
      else {
        const prefix = q.every((w, i) => c[i] === w || (i === q.length - 1 && w.length >= 3 && c[i] && c[i].startsWith(w)));
        if (prefix && q.length <= c.length) score = 80 - (c.length - q.length);
        else if (q.length >= 2 && q.every((w) => c.some((x) => x === w))) score = 40 - (c.length - q.length);
      }
      if (score > 0 && q.join('').length >= 3 && (!best || score > best.score || (score === best.score && c.length < best.len))) best = { score, len: c.length, code: r.code };
    }
    if (best) return typedAsCode ? { directTry: up, fallbackCode: best.code } : { code: best.code };
  }
  if (typedAsCode) return { directTry: up };
  if (codes.has(up) && codeShaped(s)) return { code: up };
  if (/^[A-Za-z0-9]{3,4}$/.test(s) && /[A-Za-z]/.test(s)) return { directTry: up };
  return { none: true };
}

export function resolveRequest(q, rows) {
  const tick = String(q.ticker || '').trim();
  const asked = String(q.question || '').trim().slice(0, 600);
  const tries = [];
  if (tick) tries.push(tick);
  if (asked) { const f = fromQuestion(asked); if (f) tries.push(f); else if (!tick) tries.push(asked.split(/\s+/).filter((w) => !STOP.has(w.toLowerCase())).join(' ')); }
  // The ticker comes first. A later reading only fills in the fallback of an earlier direct try.
  let first = null;
  for (const t of tries) {
    const r = resolveSecurity(t, rows);
    if (r.code) { if (!first) return r; if (!first.fallbackCode && r.code !== first.directTry) first.fallbackCode = r.code; return first; }
    if (r.directTry && !first) first = r;
  }
  return first || { none: true };
}
