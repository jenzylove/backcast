// Replays the market value engine against live sources.
// Run: node test/cap-replay.mjs
// Sanity ranges live here only, never in the engine. They are wide on purpose: they catch unit mistakes, not drift.
import { writeFileSync } from 'node:fs';
process.env.BACKCAST_NO_COMPANY_WARM = '1';
import { marketCap, warm } from '../src/engines/cap/service.mjs';
import { loadBook, bookInfo } from '../src/engines/cap/book.mjs';
import { adsRatio, isDepositaryTitle } from '../src/engines/cap/us.mjs';

const B = 1e9, T = 1e12, M = 1e6;
// [group, label, query, expect, extra]
// expect: { kind, lo, hi, has } for an answer, or { refuse: reason | true } for a refusal.
const A = (kind, lo, hi, has) => ({ kind, lo, hi, has });
const R = (reason = true) => ({ refuse: reason });
const CASES = [
  ['markets', 'Mauritius, local listings', { asset: 'local companies on the Mauritius stock market' }, { ...A('market', 1 * B, 100 * B, 'Mauritius'), exact: 8890480000, year: 2025 }],
  ['markets', 'Nigeria', { asset: 'Nigeria stock market' }, A('market', 10 * B, 1 * T, 'Nigeria')],
  ['markets', 'Kenya', { asset: 'Kenya' }, A('market', 1 * B, 200 * B, 'Kenya')],
  ['markets', 'South Africa', { asset: 'South African stock market' }, A('market', 100 * B, 5 * T, 'South Africa')],
  ['markets', 'Japan', { asset: 'Japan stock market' }, A('market', 1 * T, 20 * T, 'Japan')],
  ['markets', 'United States', { asset: 'United States listed domestic companies' }, A('market', 10 * T, 200 * T, 'United States')],
  ['markets', 'India', { asset: 'stock market of India' }, A('market', 500 * B, 20 * T, 'India')],
  ['markets', 'the Nigerian stock market', { asset: 'the Nigerian stock market' }, A('market', 10 * B, 1 * T, 'Nigeria')],
  ['markets', 'world stock market', { asset: 'world stock market' }, A('market', 30 * T, 500 * T, 'World')],
  ['markets', 'named year 2022', { asset: 'Nigerian stock market in 2022' }, { ...A('market', 10 * B, 1 * T, 'Nigeria'), year: 2022 }],
  ['markets', 'Bank group', { asset: 'Sub-Saharan Africa stock market' }, A('market', 100 * B, 10 * T, 'Sub-Saharan')],
  ['markets', 'ISO code with market words', { asset: 'GHA stock market' }, A('market', 100 * M, 100 * B, 'Ghana')],
  ['markets', 'exchange named with country', { asset: 'Nigerian Exchange' }, A('market', 10 * B, 1 * T, 'Nigeria')],
  ['markets', 'total crypto market', { asset: 'total cryptocurrency market cap' }, A('market', 300 * B, 20 * T, 'cryptocurrencies')],
  ['markets', 'the crypto market', { asset: 'the crypto market' }, A('market', 300 * B, 20 * T, 'cryptocurrencies')],
  ['tokens', 'Bitcoin', { asset: 'Bitcoin' }, A('token', 100 * B, 10 * T, 'Bitcoin')],
  ['tokens', 'BTC', { asset: 'BTC' }, A('token', 100 * B, 10 * T, 'Bitcoin')],
  ['tokens', 'Ethereum', { asset: 'Ethereum' }, A('token', 50 * B, 3 * T, 'Ethereum')],
  ['tokens', 'ETH', { asset: 'ETH' }, A('token', 50 * B, 3 * T, 'Ethereum')],
  ['tokens', 'Solana', { asset: 'Solana' }, A('token', 3 * B, 1 * T, 'Solana')],
  ['tokens', 'SOL', { asset: 'SOL' }, A('token', 3 * B, 1 * T, 'Solana')],
  ['tokens', 'USDT', { asset: 'USDT' }, A('token', 50 * B, 1 * T, 'Tether')],
  ['tokens', 'Tether', { asset: 'Tether' }, A('token', 50 * B, 1 * T, 'Tether')],
  ['tokens', 'Dogecoin', { asset: 'Dogecoin' }, A('token', 1 * B, 500 * B, 'Dogecoin')],
  ['tokens', 'XRP', { asset: 'XRP' }, A('token', 5 * B, 1 * T, 'XRP')],
  ['tokens', 'LINK (collides with a US ticker)', { asset: 'LINK' }, A('token', 500 * M, 200 * B, 'Chainlink')],
  ['tokens', 'Cardano coin', { asset: 'Cardano coin' }, A('token', 1 * B, 500 * B, 'Cardano')],
  ['us', 'Apple', { asset: 'Apple' }, A('company', 1 * T, 10 * T, 'Apple')],
  ['us', 'AAPL', { asset: 'AAPL' }, A('company', 1 * T, 10 * T, 'Apple')],
  ['us', 'Microsoft', { asset: 'Microsoft' }, A('company', 1 * T, 10 * T, 'Microsoft')],
  ['us', 'MSFT', { asset: 'MSFT' }, A('company', 1 * T, 10 * T, 'Microsoft')],
  ['us', 'Nvidia', { asset: 'Nvidia' }, A('company', 1 * T, 15 * T, 'NVIDIA')],
  ['us', 'Amazon', { asset: 'Amazon' }, A('company', 500 * B, 10 * T, 'Amazon')],
  ['us', 'Tesla', { asset: 'Tesla' }, A('company', 100 * B, 5 * T, 'Tesla')],
  ['us', 'JPMorgan Chase', { asset: 'JPMorgan Chase' }, A('company', 200 * B, 3 * T, 'JPMorgan')],
  ['us', 'Walmart', { asset: 'Walmart' }, A('company', 200 * B, 3 * T, 'Walmart')],
  ['us', 'Exxon Mobil', { asset: 'Exxon Mobil' }, A('company', 200 * B, 2 * T, 'Exxon')],
  ['us', 'NASDAQ:NVDA', { asset: 'NASDAQ:NVDA' }, A('company', 1 * T, 15 * T, 'NVIDIA')],
  ['us', 'Berkshire Hathaway (two listed classes)', { asset: 'Berkshire Hathaway' }, A('company', 500 * B, 3 * T, 'Berkshire')],
  ['us', 'Alphabet (class B does not trade)', { asset: 'Alphabet' }, { ...A('company', 1 * T, 8 * T, 'Alphabet'), limit: 'does not trade on an exchange' }],
  ['us', 'Meta (class B does not trade)', { asset: 'Meta' }, { ...A('company', 500 * B, 5 * T, 'Meta'), limit: 'does not trade on an exchange' }],
  ['us', 'Visa (classes B and C do not trade)', { asset: 'Visa' }, { ...A('company', 200 * B, 3 * T, 'Visa'), limit: 'does not trade on an exchange' }],
  ['asx', 'BHP', { asset: 'BHP' }, A('company', 50 * B, 1 * T, 'BHP')],
  ['asx', 'Commonwealth Bank of Australia', { asset: 'Commonwealth Bank of Australia' }, A('company', 50 * B, 1 * T, 'Commonwealth')],
  ['asx', 'CSL.AX', { asset: 'CSL.AX' }, A('company', 20 * B, 500 * B, 'CSL')],
  ['asx', 'ASX:WBC', { asset: 'ASX:WBC' }, A('company', 20 * B, 500 * B, 'Westpac')],
  ['asx', 'RIO (collides with a London listing)', { asset: 'RIO' }, A('company', 20 * B, 500 * B, 'Rio Tinto')],
  ['question only', 'market cap of Apple', { question: 'What is the market capitalisation of Apple in US dollars?' }, A('company', 1 * T, 10 * T, 'Apple')],
  ['question only', 'market cap of Bitcoin', { question: 'What is the market cap of Bitcoin?' }, A('token', 100 * B, 10 * T, 'Bitcoin')],
  ['question only', 'how much Mauritius is worth', { question: 'How much is the Mauritian stock market worth in total?' }, { ...A('market', 1 * B, 100 * B, 'Mauritius'), exact: 8890480000 }],
  ['question only', 'bad asset, good question', { asset: 'blorp', question: 'What is the market cap of Ethereum?' }, A('token', 50 * B, 3 * T, 'Ethereum')],
  ['must refuse', '(empty)', { asset: '' }, R('missing_asset')],
  ['must refuse', '(nothing)', {}, R('missing_asset')],
  ['must refuse', 'nonsense text', { asset: 'blorp zan quiffle' }, R('unknown_asset')],
  ['must refuse', 'SpaceX (private)', { asset: 'SpaceX' }, R()],
  ['must refuse', 'Afghanistan (no value at the Bank)', { asset: 'Afghanistan stock market' }, R('no_value')],
  ['must refuse', 'Tesco (London only)', { asset: 'Tesco' }, R()],
  ['must refuse', 'Toyota (files as a foreign company)', { asset: 'Toyota' }, R('foreign_listing')],
  ['must refuse', 'NYSE as a market', { asset: 'NYSE stock market' }, R('exchange_not_country')],
  ['must refuse', 'exchange with no country', { asset: 'Dar es Salaam Stock Exchange' }, R('exchange_not_country')],
  ['must refuse', 'market words, no country', { asset: 'the stock market' }, R('no_country')],
];

// ---- name shapes: legal endings, brackets, capitals, tokens in brackets ----
const CO = (has, lo = 0.2 * B, hi = 3 * T) => A('company', lo, hi, has);
const MID = ['Hormel Foods Corporation|Hormel', 'Eastman Chemical Company|Eastman', 'Cummins Inc.|Cummins', 'Ball Corporation|Ball', 'Whirlpool Corporation|Whirlpool', 'Hasbro, Inc.|Hasbro', 'Mattel|Mattel', 'Tapestry, Inc.|Tapestry', 'Dover Corporation|Dover', 'Xylem Inc.|Xylem', 'Darden Restaurants|Darden', 'The Clorox Company|Clorox', 'Lennar Corporation|Lennar', 'Avery Dennison Corporation|Avery', 'Snap-on Incorporated|Snap', 'Genuine Parts Company|Genuine', 'Quest Diagnostics|Quest', 'Fortinet, Inc.|Fortinet', 'Ulta Beauty|Ulta', 'Dollar General Corporation|Dollar General', 'Expeditors International of Washington|Expeditors', 'Regions Financial Corporation|Regions', 'CF Industries Holdings, Inc.|CF Industries', 'Nucor Corporation|Nucor', 'Johnson & Johnson|Johnson', 'AT&T Inc.|AT&T', 'Eli Lilly and Company|Lilly', 'Bank of America Corporation|Bank of America'];
for (const m of MID) { const [n, h] = m.split('|'); CASES.push(['name', n, { asset: n }, CO(h)]); }
for (const [n, h] of [['Dover Corporation (NYSE: DOV)', 'Dover'], ['Cummins Inc. (NYSE:CMI)', 'Cummins'], ['Fortinet, Inc. (NASDAQ: FTNT)', 'Fortinet'], ['Ulta Beauty (ULTA)', 'Ulta'], ['Nucor (NYSE: NUE)', 'Nucor'], ['Regions Financial Corp (RF)', 'Regions'], ['NYSE: XYL', 'Xylem'], ['nasdaq: expd', 'Expeditors'], ['Mattel (NASDAQ: MAT) market cap', 'Mattel'], ['Dover Corporation (CIK 0000029905)', 'Dover'], ['Dover Corp (LEI: 549300ABCDEFGHIJKL12)', 'Dover'], ['Pfizer Inc. (NYSE: PFE)', 'Pfizer'], ['Whirlpool Corporation (NYSE: WHR)', 'Whirlpool']]) CASES.push(['bracket', n, { asset: n }, CO(h)]);
for (const n of ['DOVER CORP', 'BALL CORP', 'NUCOR CORPORATION', 'HASBRO INC', 'CUMMINS INC', 'XYLEM INC.']) CASES.push(['capitals', n, { asset: n }, CO(n.split(' ')[0].charAt(0) + n.split(' ')[0].slice(1).toLowerCase())]);
CASES.push(['mismatch', 'ticker of another company, name wins', { asset: 'Hasbro (MAT)' }, { ...CO('Hasbro'), limit: 'different company' }]);
CASES.push(['mismatch', 'spelling differs, ticker agrees', { asset: 'Snap on Inc (SNA)' }, CO('Snap')]);
CASES.push(['mismatch', 'whole question in question', { asset: 'Dover Corporation (NYSE: DOV)', question: 'What is the market cap of Dover Corporation (NYSE: DOV)?' }, CO('Dover')]);
CASES.push(['asx bracket', 'BHP Group (ASX: BHP)', { asset: 'BHP Group (ASX: BHP)' }, A('company', 50 * B, 1 * T, 'BHP')]);
for (const [n, h] of [['Chainlink (LINK)', 'Chainlink'], ['Dogecoin (DOGE)', 'Dogecoin'], ['Cardano (ADA)', 'Cardano'], ['Polkadot (DOT)', 'Polkadot'], ['Avalanche (AVAX)', 'Avalanche'], ['Litecoin (LTC)', 'Litecoin'], ['Uniswap (UNI)', 'Uniswap'], ['Pepe (PEPE)', 'Pepe'], ['Tron (TRX)', 'TRON'], ['Stellar (XLM)', 'Stellar'], ['Bitcoin (BTC)', 'Bitcoin'], ['Dogecoin Token (DOGE)', 'Dogecoin'], ['SHIB', 'Shiba'], ['Bitcoin-Cash', 'Bitcoin Cash']]) CASES.push(['token bracket', n, { asset: n }, A('token', 20 * M, 10 * T, h)]);
CASES.push(['must refuse', 'bracket ticker, unknown name', { asset: 'Zorblax Quillfeather (ZQXF)' }, R('unknown_asset')]);
CASES.push(['must refuse', 'private company with legal ending', { asset: 'Quiffle Zan Holdings Ltd' }, R()]);
CASES.push(['must refuse', 'foreign filer with receipts', { asset: 'Toyota Motor Corp (NYSE: TM)' }, R('foreign_listing')]);

// ---- depositary shares: foreign filers whose US line stands for a stated number of the company's own shares ----
// ratio: what the company's own cover title says one depositary share stands for (the title is printed beside it).
const ADR = [['PDD Holdings', 'PDD', 4, 20 * B, 1 * T], ['NetEase', 'NetEase', 5, 10 * B, 500 * B], ['Sanofi', 'Sanofi', 0.5, 30 * B, 1 * T], ['Shell plc', 'Shell', 2, 50 * B, 2 * T], ['NIO', 'NIO', 1, 0.5 * B, 200 * B], ['HSBC Holdings', 'HSBC', 5, 50 * B, 2 * T], ['HDFC Bank', 'HDFC', 3, 20 * B, 1 * T], ['Banco Santander Chile', 'Santander', 400, 2 * B, 200 * B], ['Infosys', 'Infosys', 1, 10 * B, 500 * B]];
for (const [n, h, ratio, lo, hi] of ADR) CASES.push(['depositary', n, { asset: n }, { ...A('company', lo, hi, h), ratio, limit: 'depositary shares' }]);
CASES.push(['depositary', 'Spotify (own share listed directly)', { asset: 'Spotify Technology' }, { ...A('company', 20 * B, 1 * T, 'Spotify'), limit: 'directly listed', noDepositary: true }]);
CASES.push(['depositary', 'Canadian National Railway (40-F)', { asset: 'Canadian National Railway' }, { ...A('company', 20 * B, 500 * B, 'Canadian National'), noDepositary: true }]);
CASES.push(['depositary', 'Bradesco (two depositary lines)', { asset: 'Bank Bradesco' }, R()]);

// ---- several assets in one text ----
// list: { n, k }: parts named, parts with a figure. The sum must equal the items with a figure.
const L = (kind, n, k, has = [], more = {}) => ({ kind, lo: 1, hi: 100 * T, list: { n, k, has }, ...more });
CASES.push(['list', 'two companies, semicolon', { asset: 'Dover Corporation; Nucor' }, L('company', 2, 2, ['Dover', 'Nucor'])]);
CASES.push(['list', 'three companies, new lines', { asset: 'Hormel Foods Corporation\nWhirlpool Corporation\nXylem Inc.' }, L('company', 3, 3, ['Hormel', 'Whirlpool', 'Xylem'])]);
CASES.push(['list', 'four companies, bars', { asset: 'Cummins Inc. | Ball Corporation | Hasbro, Inc. | Mattel' }, L('company', 4, 4, ['Cummins', 'Ball', 'Hasbro', 'Mattel'])]);
CASES.push(['list', 'four companies, semicolons', { asset: 'Eastman Chemical Company; Avery Dennison Corporation; Genuine Parts Company; Snap-on Incorporated' }, L('company', 4, 4, ['Eastman', 'Avery', 'Genuine', 'Snap'])]);
CASES.push(['list', 'commas inside names', { asset: 'Hasbro, Inc.; Tapestry, Inc.; Fortinet, Inc.' }, L('company', 3, 3, ['Hasbro', 'Tapestry', 'Fortinet'])]);
CASES.push(['list', 'one name does not exist', { asset: 'Dover Corporation; Zorblax Quillfeather Holdings; Nucor' }, L('company', 3, 2, ['Dover', 'Nucor'], { limit: 'No figure for Zorblax Quillfeather Holdings' })]);
CASES.push(['list', 'one company no longer listed', { asset: 'Juniper Networks; Regions Financial Corporation' }, L('company', 2, 1, ['Regions'], { limit: 'No figure for Juniper Networks' })]);
CASES.push(['list', 'company and a coin', { asset: 'Nucor; Bitcoin' }, L('mixed', 2, 2, ['Nucor', 'Bitcoin'])]);
CASES.push(['list', 'depositary share in a list', { asset: 'Sanofi; Whirlpool Corporation' }, L('company', 2, 2, ['Sanofi', 'Whirlpool'])]);
CASES.push(['list', 'list read from "and" and commas', { asset: 'Hasbro, Mattel and Nucor' }, L('company', 3, 3, ['Hasbro', 'Mattel', 'Nucor'])]);
CASES.push(['list', 'Johnson & Johnson stays one company', { asset: 'Johnson & Johnson' }, { ...CO('Johnson'), single: true }]);
CASES.push(['list', 'Procter and Gamble stays one company', { asset: 'Procter and Gamble' }, { ...CO('Procter'), single: true }]);
CASES.push(['must refuse', 'list where nothing resolves', { asset: 'blorp zan; quiffle zorb; zorblax quill' }, R('unknown_asset')]);

await warm();
// The SEC's bulk share counts are loaded before the first question, so the fast path is the one under test.
await loadBook();
console.log('Bulk share counts held for ' + bookInfo().companies + ' companies');
const rows = [];
let pass = 0;
for (const [group, label, q, exp] of CASES) {
  const t0 = Date.now();
  const r = await marketCap(q);
  const secs = (Date.now() - t0) / 1000;
  const b = r.body;
  const why = [];
  if (exp.refuse) {
    if (r.status === 200) why.push('answered but should refuse');
    else if (exp.refuse !== true && b.reason !== exp.refuse) why.push(`reason ${b.reason}, wanted ${exp.refuse}`);
    if (r.status !== 200 && (!b.error || /\b(error|exception|undefined|null)\b/i.test(b.error))) why.push('refusal sentence is not plain');
  } else if (r.status !== 200) why.push(`refused: ${b.error}`);
  else {
    const keys = ['answer', 'verdict', 'confidence', 'asset', 'kind', 'market_cap_usd', 'volume_24h_usd', 'metrics', 'as_of', 'basis', 'inputs', 'source', 'sources', 'limitations'];
    for (const k of keys) if (!(k in b)) why.push(`missing ${k}`);
    if (b.kind !== exp.kind) why.push(`kind ${b.kind}`);
    if (!(b.market_cap_usd >= exp.lo && b.market_cap_usd <= exp.hi)) why.push(`value ${b.market_cap_usd} outside ${exp.lo} to ${exp.hi}`);
    if (exp.has && !b.asset.toLowerCase().includes(exp.has.toLowerCase())) why.push(`asset "${b.asset}" does not name ${exp.has}`);
    if (exp.exact && b.as_of === '2025-12-31' && b.market_cap_usd !== exp.exact) why.push(`not the published ${exp.exact}`);
    if (exp.year && b.as_of.slice(0, 4) !== String(exp.year)) why.push(`year ${b.as_of}`);
    if (exp.limit && !b.limitations.join(' ').includes(exp.limit) && !b.answer.includes(exp.limit)) why.push(`no note saying "${exp.limit}"`);
    if (Object.keys(b)[0] !== 'answer') why.push('answer is not the first key');
    if (b.answer.split(/\s+/).length > 60 && b.kind !== 'company' && !b.items) why.push('answer too long');
    if (exp.ratio != null) {
      const d = b.inputs && b.inputs.depositary;
      if (!d) why.push('no depositary inputs');
      else if (d.underlying_per_depositary !== exp.ratio) why.push(`ratio ${d.underlying_per_depositary}, the cover title says ${exp.ratio}`);
      if (!/adr ratio/.test(r.internal || '')) why.push('internal does not say adr ratio');
      if (!(b.confidence === 0.6 || b.confidence === 0.5)) why.push(`confidence ${b.confidence}`);
    }
    if (exp.noDepositary && b.inputs && b.inputs.depositary) why.push('read as a depositary share');
    if (exp.single && b.items) why.push('read as a list');
    if (exp.list) {
      const its = b.items || [];
      if (its.length !== exp.list.n) why.push(`items ${its.length}, wanted ${exp.list.n}`);
      const okItems = its.filter((x) => x.reason === null);
      if (okItems.length !== exp.list.k) why.push(`answered ${okItems.length}, wanted ${exp.list.k}`);
      if (Math.abs(okItems.reduce((a, x) => a + x.market_cap_usd, 0) - b.market_cap_usd) > 1) why.push('sum is not the items');
      for (const h of exp.list.has) if (!okItems.some((x) => x.asset.toLowerCase().includes(h.toLowerCase()))) why.push(`no item for ${h}`);
      if (!/^list \d+ parts, \d+ answered \| /.test(r.internal || '')) why.push('internal is not the list form');
      if (b.limitations.length > 10) why.push('more than 10 limitations');
    }
    if (!b.answer.startsWith(b.verdict)) why.push('verdict is not the first sentence');
    if (!(b.confidence > 0 && b.confidence <= 1)) why.push('confidence out of range');
    if (b.basis === 'computed' && !b.inputs) why.push('computed without inputs');
    // Owner copy rule: no dashes inside visible sentences (names of places and coins excepted).
    const visible = [b.answer, ...b.limitations].join(' ').replace(/Sub-Saharan|Guinea-Bissau|Timor-Leste/g, '');
    if (/\s[-\u2013\u2014]\s|\d-\d{2}-\d{2}/.test(visible)) why.push('dash in a sentence');
  }
  const ok = why.length === 0;
  if (ok) pass++;
  rows.push({ group, label, q, ok, status: r.status, value: b.market_cap_usd ?? null, asset: b.asset || '', as_of: b.as_of || '', confidence: b.confidence ?? null, reason: b.reason || '', secs, why, internal: r.internal || '', body: b });
  const shown = r.status === 200 ? `${String(b.asset).slice(0, 38).padEnd(38)} ${String(b.market_cap_usd).padStart(16)} ${String(b.confidence).padEnd(4)}` : `${(b.reason || '').padEnd(38)} ${''.padStart(16)} ${''.padEnd(4)}`;
  console.log(`${group.padEnd(13)} | ${label.slice(0, 36).padEnd(36)} | ${ok ? 'pass' : 'FAIL'} ${r.status} | ${shown} | ${secs.toFixed(2)}s`);
  if (!ok) console.log('      ' + why.join('; '));
}

// ---- second route: the raw public records, read again here and compared ----
const UA = { headers: { 'user-agent': 'backcast/0.1 (public data client)' } };
const jget = async (u) => (await fetch(u, UA)).json();
let secondOk = 0, secondAll = 0;
async function second(label, ours, raw, tol, note) {
  secondAll++;
  const gap = Math.abs(ours - raw) / raw;
  const ok = gap <= tol;
  if (ok) secondOk++;
  console.log(`second route | ${label.padEnd(26)} | ${ok ? 'pass' : 'FAIL'} | ours ${ours} raw ${raw} gap ${(gap * 100).toFixed(2)}% | ${note}`);
}
const rowOf = (lbl) => rows.find((r) => r.label === lbl);
for (const [lbl, cik, sym] of [['Pfizer Inc. (NYSE: PFE)', 78003, 'PFE'], ['Whirlpool Corporation (NYSE: WHR)', 106640, 'WHR'], ['Dover Corporation (NYSE: DOV)', 29905, 'DOV'], ['Cummins Inc. (NYSE:CMI)', 26172, 'CMI'], ['Nucor Corporation', 73309, 'NUE'], ['Xylem Inc.', 1524472, 'XYL']]) {
  const r = rowOf(lbl);
  try {
    const c = await jget(`https://data.sec.gov/api/xbrl/companyconcept/CIK${String(cik).padStart(10, '0')}/dei/EntityCommonStockSharesOutstanding.json`);
    const newest = c.units.shares.filter((x) => !x.frame || true).sort((a, b) => (a.end < b.end ? 1 : -1))[0];
    const p = (await jget(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1d&interval=1d`)).chart.result[0].meta.regularMarketPrice;
    await second(lbl, r.value, newest.val * p, 0.01, `SEC company facts ${newest.val} on ${newest.end} times feed price ${p}`);
  } catch (e) { secondAll++; console.log(`second route | ${lbl} | FAIL | ${e.message}`); }
}
for (const [lbl, id] of [['Chainlink (LINK)', 'link-chainlink'], ['Dogecoin (DOGE)', 'doge-dogecoin'], ['Cardano (ADA)', 'ada-cardano']]) {
  const r = rowOf(lbl);
  try { const t = await jget(`https://api.coinpaprika.com/v1/tickers/${id}`); await second(lbl, r.value, t.quotes.USD.market_cap, 0.03, 'CoinPaprika ticker'); } catch (e) { secondAll++; console.log(`second route | ${lbl} | FAIL | ${e.message}`); }
}
{
  const r = rowOf('Mauritius, local listings');
  const w = await jget('https://api.worldbank.org/v2/country/MUS/indicator/CM.MKT.LCAP.CD?format=json&date=2025');
  await second('Mauritius 2025', r.value, w[1][0].value, 0, 'World Bank raw value for 2025');
  const w2 = await jget('https://api.worldbank.org/v2/country/MAR/indicator/CM.MKT.LCAP.CD?format=json&mrnev=1');
  const eg = await marketCap({ asset: 'the stock market of Morocco' });
  await second('Morocco latest year', eg.body.market_cap_usd, w2[1][0].value, 0, `World Bank year ${w2[1][0].date}, answer as_of ${eg.body.as_of}`);
  if (eg.body.as_of.slice(0, 4) !== w2[1][0].date) { secondAll++; console.log('second route | Morocco year | FAIL'); }
}
// ---- depositary shares: our figure beside Nasdaq's own market value, read raw here ----
let notRun = 0;
for (const [n] of ADR) {
  const r = rowOf(n);
  if (!r || r.status !== 200) { secondAll++; console.log(`cross check  | ${n.padEnd(26)} | FAIL | no answer of ours`); continue; }
  const d = r.body.inputs.depositary;
  await new Promise((s) => setTimeout(s, 400));
  let ck = null;
  try {
    const j = await (await fetch(`https://api.nasdaq.com/api/quote/${d.symbol}/summary?assetclass=stocks`, { headers: { ...UA.headers, accept: 'application/json' }, signal: AbortSignal.timeout(8000) })).json();
    ck = Number(String(j.data.summaryData.MarketCap.value).replace(/[$,]/g, '')) || null;
  } catch { ck = null; }
  if (!ck) { notRun++; console.log(`cross check  | ${n.padEnd(26)} | not run, Nasdaq did not answer | ours ${r.value} | ratio ${d.underlying_per_depositary} from "${d.title}"`); continue; }
  await second(n, r.value, ck, 0.25, `Nasdaq summary ${ck}; ratio ${d.underlying_per_depositary} from "${d.title}"`);
}

// ---- the depositary count reader, title by title ----
const RATIO_TABLE = [
  ['American depositary shares, each representing two Class A ordinary shares', 2],
  ['American Depositary Shares, each representing one ordinary share', 1],
  ['each ADS represents 1/3 of a share', 1 / 3],
  ['American Depositary Shares, each representing one-half of one ordinary share', 0.5],
  ['American Depositary Shares, each representing 0.5 ordinary shares', 0.5],
  ['American Depositary Shares (each representing 8 Ordinary Shares)', 8],
  ['ten ADSs representing one Class A ordinary share', 0.1],
  ['American Depositary Shares, each representing one quarter of an ordinary share', 0.25],
  ['American Depositary Shares, each representing one fifth of a share', 0.2],
  ['American Depositary Shares, each representing one tenth of a common share', 0.1],
  ['American Depositary Shares, each representing one third of an ordinary share', 1 / 3],
  ['American Depositary Shares, each representing twenty-five ordinary shares', 25],
  ['American Depositary Shares, each representing one hundred ordinary shares', 100],
  ['ADSs, each representing two (2) ordinary shares', 2],
  ['American Depositary Shares, each representing 1,000 ordinary shares', 1000],
  ['American Depositary Shares each representedby one Equity Share, par value &#x20b9;5/- per share', 1],
  ['American Depositary Shares (one Americandepositary share representing four Class&#160;Aordinary shares, par value US$0.000005 per share)', 4],
  ['American Depositary Shares representing two ordinary shareswith a nominal value of &#x20ac;0.07 each', 2],
  ['American Depositary Shares (&#x201c;ADS&#x201d;), each representing the right to receive 400 Shares of Common Stock without par value', 400],
  ['American Depositary Shares', null],
  ['American Depositary Shares, each representing a number of ordinary shares', null],
  ['ADSs, each representing two (3) ordinary shares', null],
  ['American Depositary Shares, each representing two or three ordinary shares', null],
  ['American Depositary Shares, each representing ten ordinary shares and one preferred share', null],
  ['American Depositary Shares, each representing one and one-half ordinary shares', null],
  ['American depositary shares, each representing an interest in one ordinary share', null],
  ['ADS representing 2 shares; GDS representing 3 shares', null],
  ['American Depositary Shares, each representing 0 ordinary shares', null],
  ['Ordinary shares, par value $0.0001 per share', null],
];
let ratioOk = 0;
for (const [title, want] of RATIO_TABLE) {
  const got = adsRatio(title);
  const ok = want === null ? got === null : got !== null && Math.abs(got - want) < 1e-9;
  if (ok) ratioOk++;
  console.log(`ratio        | ${ok ? 'pass' : 'FAIL'} | got ${String(got).padEnd(14)} want ${String(want).padEnd(14)} | ${title.slice(0, 90)}`);
}
// A share line that only mentions depositary shares is not a depositary line.
{
  const t = 'Class A ordinary shares, par value US$0.0001 per share, not for trading but only in connection with the listing of American depositary shares';
  const ok = !isDepositaryTitle(t) && isDepositaryTitle('American Depositary Shares, each representing one ordinary share');
  if (ok) ratioOk++;
  console.log(`ratio        | ${ok ? 'pass' : 'FAIL'} | ordinary share line naming depositary shares is not a depositary line`);
}
const ratioAll = RATIO_TABLE.length + 1;

const answered = rows.filter((r) => r.status === 200);
// A list of four, asked again now the sources are warm.
const l0 = Date.now(); const lw = await marketCap({ asset: 'Eastman Chemical Company; Avery Dennison Corporation; Genuine Parts Company; Snap-on Incorporated' }); const warmList = Date.now() - l0;
console.log(`List of four, warm: ${warmList} ms, status ${lw.status}`);
const w0 = Date.now(); await marketCap({ asset: 'Apple' }); const warmApple = Date.now() - w0;
const w1 = Date.now(); await marketCap({ asset: 'local companies on the Mauritius stock market' }); const warmMu = Date.now() - w1;
console.log(`\nSlowest ${Math.max(...rows.map((r) => r.secs)).toFixed(2)}s, average ${(rows.reduce((a, r) => a + r.secs, 0) / rows.length).toFixed(2)}s; repeat requests: Apple ${warmApple} ms, Mauritius ${warmMu} ms`);
console.log(`Answered ${answered.length}, refused ${rows.length - answered.length}`);
console.log(`Second route checks: ${secondOk} of ${secondAll}${notRun ? `, ${notRun} cross checks not run (Nasdaq did not answer)` : ''}`);
console.log(`Depositary count reader: ${ratioOk} of ${ratioAll}`);
console.log(`${pass} of ${rows.length} behaved as expected`);
writeFileSync(new URL('./cap-last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
process.exitCode = pass === rows.length && secondOk === secondAll && ratioOk === ratioAll ? 0 : 1;
