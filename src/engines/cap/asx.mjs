// Companies listed on the ASX. The exchange feed publishes a market value in Australian dollars
// (field marketCap on the company header). It is converted to US dollars at the European Central Bank
// reference rate. The name matching, the company list, the quote cache and the time of the price
// all come from the ASX share price engine.
import { getList, getQuote, HEADER_URL } from '../asx/feed.mjs';
import { resolveSecurity, normWords, cleanTicker } from '../asx/resolve.mjs';
import { asxPrice } from '../asx/service.mjs';
import { usdRate } from '../grid/fx.mjs';

const SUFFIX = new Set(['limited', 'ltd', 'group', 'holdings', 'the', 'of', 'and', 'corporation', 'company', 'australia', 'australian']);
const core = (s) => normWords(s).filter((w) => !SUFFIX.has(w));

export async function warmAsxList() { await getList(); }

// hinted: the text said ASX (".AX", "ASX:", "on the ASX"). Without a hint only an exact code,
// or a name whose first word matches the listed name, or one of the everyday names, is accepted.
// -> { code } | null
export async function findAsx(text, { hinted = false } = {}) {
  const rows = await getList();
  if (!rows.length) return null;
  const r = resolveSecurity(text, rows);
  if (hinted) return r.code ? { code: r.code } : r.directTry ? { code: r.directTry } : null;
  if (!r.code) return null;
  const up = cleanTicker(text).toUpperCase();
  if (up === r.code) return { code: r.code };
  const row = rows.find((x) => x.code === r.code);
  const tc = core(cleanTicker(text)), rc = row ? core(row.name) : [];
  if (tc.length && rc.length && tc[0] === rc[0]) return { code: r.code };
  if (tc.length && !tc.some((w) => rc.includes(w))) return { code: r.code }; // an everyday name such as CommBank
  return null;
}

// -> { ok: true, ... } | { ok: false, reason, internal }
export async function asxFigure(code, nowMs = Date.now()) {
  const pr = await asxPrice({ ticker: code }, { nowMs });
  if (pr.status !== 200) return { ok: false, reason: pr.status === 503 ? 'unreachable' : pr.status === 404 ? 'no_figure' : 'unknown_asset', internal: `asx price engine said ${pr.body.reason}` };
  const got = await getQuote(pr.body.ticker, nowMs);
  const raw = got && got.ex && got.ex.raw;
  const aud = raw && typeof raw.marketCap === 'number' && raw.marketCap > 0 ? raw.marketCap : null;
  if (!aud) return { ok: false, reason: 'no_figure', name: pr.body.name, internal: `no marketCap on the header for ${pr.body.ticker}` };
  let fx;
  try { fx = await usdRate('AUD', Date.parse(pr.body.as_of)); } catch { return { ok: false, reason: 'unreachable', internal: 'no AUD rate' }; }
  return {
    ok: true, code: pr.body.ticker, name: pr.body.name, aud, rate: fx.rate, rateDate: fx.date, rateSource: fx.source,
    usd: Math.round(aud * fx.rate), priceAud: pr.body.price_aud, asOf: pr.body.as_of, marketState: pr.body.market_state,
    url: HEADER_URL(pr.body.ticker), asxLimits: pr.body.limitations || [],
  };
}
