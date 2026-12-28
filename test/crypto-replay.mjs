// Replays the crypto price engine against the live public feeds.
// Each answer is checked against the Coinbase spot price fetched again inside this test, not through the engine.
// Run: node test/crypto-replay.mjs   (exits 0 only when every case behaves as expected)
import { cryptoPrice } from '../src/engines/crypto/service.mjs';

const UA = { 'user-agent': 'backcast/0.1 (public data client)', accept: 'application/json' };
async function rawCoinbase(sym) {
  const r = await fetch(`https://api.coinbase.com/v2/prices/${sym}-USD/spot`, { headers: UA, signal: AbortSignal.timeout(8000) });
  if (!r.ok) return null;
  const j = await r.json();
  return Number(j.data.amount);
}

let n = 0, good = 0;
const bad = [];
function report(group, label, ok, detail) {
  n++; if (ok) good++; else bad.push(`${group} | ${label}`);
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${group.padEnd(8)} | ${label.slice(0, 58).padEnd(58)} | ${detail}`);
}
// No dash or hyphen between words in a sentence, no error codes, answer first.
function house(b) {
  const issues = [];
  const text = b.answer || b.error || '';
  if (/[A-Za-z][-\u2010-\u2015][A-Za-z]|\s[-\u2013\u2014]\s/.test(text)) issues.push('dash in sentence');
  if (/\b(?:HTTP|ERR|null|undefined|NaN)\b|(?<![\d,.])[45]\d\d(?![\d,.])/.test(text)) issues.push('code in sentence');
  if (b.answer && Object.keys(b)[0] !== 'answer') issues.push('answer not first');
  if (b.answer && !(b.confidence > 0 && b.confidence <= 1)) issues.push('confidence');
  if (b.answer && (!Array.isArray(b.limitations) || !b.source_url || !b.as_of || !b.fetched_at)) issues.push('fields');
  return issues;
}

// [params, expected symbol]
const CASES = [
  [{ asset: 'BTC' }, 'BTC'],
  [{ asset: 'Bitcoin' }, 'BTC'],
  [{ asset: 'bitcoin', question: 'What does one Bitcoin sell for in USD today?' }, 'BTC'],
  [{ question: 'Give me the going rate for Ethereum (ETH) in USD.' }, 'ETH'],
  [{ asset: 'Ether' }, 'ETH'],
  [{ asset: '$ETH' }, 'ETH'],
  [{ asset: 'ETH-USD' }, 'ETH'],
  [{ asset: 'eth/usd' }, 'ETH'],
  [{ question: 'How much is one Solana worth right now?' }, 'SOL'],
  [{ asset: 'SOL' }, 'SOL'],
  [{ question: 'How many dollars does a single XRP fetch?' }, 'XRP'],
  [{ asset: 'Ripple' }, 'XRP'],
  [{ question: 'Dogecoin price now in USD' }, 'DOGE'],
  [{ asset: 'DOGE' }, 'DOGE'],
  [{ question: "What's the live price of Cardano (ADA)?" }, 'ADA'],
  [{ asset: 'cardano' }, 'ADA'],
  [{ asset: 'Tether' }, 'USDT'],
  [{ asset: 'USDC' }, 'USDC'],
  [{ question: 'What is the price of USD Coin in dollars?' }, 'USDC'],
  [{ asset: 'Wrapped Bitcoin' }, 'WBTC'],
  [{ asset: 'Litecoin' }, 'LTC'],
  [{ asset: 'Chainlink (LINK)' }, 'LINK'],
  [{ question: 'Avalanche AVAX spot quote in USD?' }, 'AVAX'],
  [{ asset: 'Polygon' }, 'POL'],
  [{ asset: 'Shiba Inu' }, 'SHIB'],
  [{ question: 'Where is Pepe (PEPE) trading against the dollar?' }, 'PEPE'],
  [{ asset: 'Uniswap' }, 'UNI'],
  [{ question: 'How much does 1 Polkadot cost right now?' }, 'DOT'],
  [{ asset: 'Bitcoin Cash' }, 'BCH'],
  [{ asset: 'Stellar' }, 'XLM'],
  [{ asset: 'Ethereum (ETH)', question: 'Quote Ethereum (ETH) for me in USD, please.' }, 'ETH'],
  [{ asset: 'BTCUSD' }, 'BTC'],
  [{ asset: 'PYUSD' }, 'PYUSD'],
  [{ asset: 'USDT' }, 'USDT'],
];

const REFUSE = [
  [{}, 'missing'],
  [{ question: 'What is the price right now?' }, 'missing'],
  [{ asset: 'Euro' }, 'fiat'],
  [{ asset: 'USD' }, 'fiat'],
  [{ asset: 'gold' }, 'fiat'],
  [{ asset: 'qwzzxxv' }, 'unknown'],
];

for (const [q, sym] of CASES) {
  const label = q.question || q.asset;
  let r;
  try { r = await cryptoPrice(q); } catch (e) { report('answer', label, false, `threw ${e.message}`); continue; }
  const b = r.body;
  if (r.status !== 200) { report('answer', label, false, `status ${r.status} ${b.error}`); continue; }
  const issues = house(b);
  if (b.asset !== sym) issues.push(`asset ${b.asset} not ${sym}`);
  let ref = null;
  if (b.source_name && /Coinbase/.test(b.source_name)) {
    ref = await rawCoinbase(sym).catch(() => null);
    if (ref == null) issues.push('raw Coinbase read failed');
    else { const gap = Math.abs(b.price_usd - ref) / ref * 100; if (gap > 0.5) issues.push(`gap to raw Coinbase ${gap.toFixed(3)} percent`); }
  } else issues.push(`not from Coinbase: ${b.source_name}`);
  if (!b.answer.includes(`(${sym})`) || !/US dollars, as of \d\d:\d\d UTC/.test(b.answer)) issues.push('answer shape');
  report('answer', label, !issues.length, issues.length ? issues.join('; ') : `${b.price_usd} vs raw ${ref} | ${b.answer}`);
}
for (const [q, reason] of REFUSE) {
  const label = q.question || q.asset || '(nothing)';
  const r = await cryptoPrice(q);
  const issues = house(r.body);
  if (r.status === 200) issues.push(`answered: ${r.body.answer}`);
  else if (r.body.reason !== reason) issues.push(`reason ${r.body.reason} not ${reason}`);
  if (r.status !== 200 && r.body.error.split(/(?<=\.)\s/).length !== 1) issues.push('more than one sentence');
  report('refuse', label, !issues.length, issues.length ? issues.join('; ') : `${r.status} ${r.body.error}`);
}

console.log(bad.length ? `\nFailed:\n  ${bad.join('\n  ')}` : '');
console.log(`${good} of ${n} behaved as expected`);
process.exit(good === n ? 0 : 1);
