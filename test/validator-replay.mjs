// Replays the validator performance engine: question reading offline, then live reads.
// Run: node test/validator-replay.mjs
// Live value checks read the validator again from the second beacon node (ChainSafe Lodestar) and compare
// the effective balance, so the test does not trust the engine's own read.
import { validatorPerf, parseAsk, highestIndex } from '../src/engines/validator/service.mjs';

let pass = 0, fail = 0;
const ok = (cond, label, detail = '') => { if (cond) pass++; else { fail++; console.log('FAIL', label, detail); } };

// ---- reading the question, offline
const P = [
  [{ validator_index: '412903' }, { ids: ['412903'] }],
  [{ validator_index: '12001234,13500017' }, { ids: ['12001234', '13500017'] }],
  [{ question: 'Over the last 30 days, how well has validator index 412903 attested, how much of that time was it online, and has it ever been slashed?' }, { ids: ['412903'] }],
  [{ question: 'Quick check on Ethereum validator `250`: what is its balance, is it still active, and was it ever slashed?' }, { ids: ['250'] }],
  [{ question: 'validators 1, 2 and 3 in epoch 100' }, { ids: ['1', '2', '3'], from: 100, to: 100 }],
  [{ question: 'Attestation rewards of validator #5000 from epoch 498000 to epoch 498005' }, { ids: ['5000'], from: 498000, to: 498005 }],
  [{ question: 'How did validator 7 do over the last 3 epochs?' }, { ids: ['7'], last: 3 }],
  [{ question: 'Solana vote account CcaHc2L43ZWjwCHART3oZoJvHLAe9hzT2DJNUpBzoTN1 performance in epoch 1119' }, { ids: ['CcaHc2L43ZWjwCHART3oZoJvHLAe9hzT2DJNUpBzoTN1'], from: 1119, to: 1119, solana: true }],
  [{ question: 'Is 0xa1d1ad0714035353258038e964ae9675dc0252ee22cea896825c01458e1807bfad2f9969338798548d9858a571f7425c slashed?' }, { ids: ['0xa1d1ad0714035353258038e964ae9675dc0252ee22cea896825c01458e1807bfad2f9969338798548d9858a571f7425c'] }],
  [{ question: 'Effective balance of validators 12001234 and 13500017' }, { ids: ['12001234', '13500017'] }],
  [{ question: 'What is the Lido staking APR?' }, { ids: [], lido: true }],
  [{ question: '12001234,13500017' }, { ids: ['12001234', '13500017'] }],
  // Thousands separators make one number; a list without that shape stays a list.
  [{ question: "Our auditor is pricing staked ETH held by a client. Take validator 1,734,286 as it stood when epoch 452,118 began: what was its effective balance in gwei, and had it been slashed by then?", validator_index: '1,734,286' }, { ids: ['1734286'], from: 452118, to: 452118 }],
  [{ validator_index: '1 734 286' }, { ids: ['1734286'] }],
  [{ validator_index: '1_734_286' }, { ids: ['1734286'] }],
  [{ validator_index: '12001234, 13500017' }, { ids: ['12001234', '13500017'] }],
  // Percentages and rates are never an index.
  [{ question: 'A Solana validator I delegate to now shows `commission: 100%`, up from `8%` one epoch ago, with `skip_rate: 0.7%` and `vote_credits: normal`. What net APY do I earn as a delegator?' }, { ids: [], solana: true }],
  [{ question: 'Validator 100 has a 99.5% uptime and 3% fee' }, { ids: ['100'] }],
  // Slots are slots, even when sent as validator_index.
  [{ question: 'For a block reward ledger: which validator index proposed Ethereum mainnet slot 12001234, and which proposed slot 13500017? A short answer that names both is fine.', validator_index: '12001234,13500017' }, { ids: [], slots: [12001234, 13500017] }],
];
for (const [q, want] of P) {
  const a = parseAsk(q);
  const got = { ids: a.ids };
  if ('from' in want) { got.from = a.from; got.to = a.to; }
  if ('last' in want) got.last = a.last;
  if ('solana' in want) got.solana = a.solana;
  if ('lido' in want) got.lido = a.lido;
  if ('slots' in want) got.slots = a.slots;
  ok(JSON.stringify(got) === JSON.stringify(want), `parse ${JSON.stringify(q).slice(0, 80)}`, JSON.stringify(got));
}

// ---- live, Ethereum
async function lodestar(idx) {
  try { const j = await (await fetch(`https://lodestar-mainnet.chainsafe.io/eth/v1/beacon/states/head/validators/${idx}`)).json(); return j.data ? Number(j.data.validator.effective_balance) : null; } catch { return null; }
}
for (const idx of [1, 1000, 250, 412903, 2000000]) {
  const r = await validatorPerf({ validator_index: String(idx) });
  ok(r.status === 200 && r.body.exists === true, `eth ${idx} answered`, r.status);
  if (r.status !== 200) continue;
  ok(Number.isFinite(r.body.effective_balance) && r.body.effective_balance_unit === 'gwei' && r.body.effective_balance === r.body.effective_balance_gwei && r.body.effective_balance_eth * 1e9 === r.body.effective_balance_gwei, `eth ${idx} effective_balance in gwei`);
  const other = await lodestar(idx);
  if (other != null) ok(other === r.body.effective_balance_gwei, `eth ${idx} matches Lodestar`, `${r.body.effective_balance_gwei} vs ${other}`);
  ok(typeof r.body.slashed === 'boolean' && r.body.status, `eth ${idx} status and slashed`);
  console.log(`  ${idx}: ${r.body.verdict}`);
}
const top = await highestIndex();
ok(top > 2000000 && top < 1e8, 'highest index found', top);
const ghost = await validatorPerf({ question: 'What is the effective balance of validator index 8765432?' });
ok(ghost.status === 200 && ghost.body.exists === false && ghost.body.effective_balance === 0 && ghost.body.answer.includes('highest index'), 'nonexistent index answered normally with the highest index', ghost.status);
ok(new RegExp(top.toLocaleString('en-US')).test(ghost.body.answer), 'nonexistent answer names the same highest index');
const pair = await validatorPerf({ validator_index: '12001234,13500017' });
ok(pair.status === 200 && pair.body.results && pair.body.results.length === 2, 'list of two answered');
const mixed = await validatorPerf({ question: 'Effective balance of validators 1 and 8765432' });
ok(mixed.status === 200 && mixed.body.results.filter((x) => x.exists).length === 1, 'mixed list: one found, one not');
const atEdge = await validatorPerf({ validator_index: String(top) });
ok(atEdge.status === 200 && atEdge.body.exists === true, 'the highest index itself exists');
const after = await validatorPerf({ validator_index: String(top + 1) });
ok(after.status === 200 && after.body.exists === false, 'one past the highest index does not exist');
const old = await validatorPerf({ question: 'Attestation performance of validator 1 in epoch 100' });
ok(old.status === 200 && /no longer hold/.test(old.body.answer) && old.body.confidence === 0.9, 'old epoch named as not held, not guessed');
const fresh = await validatorPerf({ validator_index: '1' });
ok(fresh.status === 200 && fresh.body.attestation_effectiveness != null, 'newest finalized epoch effectiveness read');
const win = await validatorPerf({ question: `validator 1 from epoch ${fresh.body.finalized_epoch - 1} to epoch ${fresh.body.finalized_epoch}` });
ok(win.status === 200 && win.body.epochs_read.length + win.body.epochs_not_held.length === 2, 'exact two epoch window covered', JSON.stringify([win.body.epochs_read, win.body.epochs_not_held]));
const exited = await validatorPerf({ validator_index: '250' });
ok(exited.status === 200 && /no attestation duties/.test(exited.body.answer) && exited.body.attestation_effectiveness === null, 'exited validator not scored on attestations');
const pk = await validatorPerf({ question: 'Is 0xa1d1ad0714035353258038e964ae9675dc0252ee22cea896825c01458e1807bfad2f9969338798548d9858a571f7425c slashed?' });
ok(pk.status === 200 && pk.body.validator_index === 1, 'public key resolves to index 1');

// ---- live, three harder asks
const noDash = (t) => !/[\u2010-\u2015-]/.test(String(t).replace(/0x[0-9a-f]+/gi, ''));
const c1 = await validatorPerf({ question: "Our auditor is pricing staked ETH held by a client. Take validator 1,734,286 as it stood when epoch 452,118 began: what was its effective balance in gwei, and had it been slashed by then?", validator_index: '1,734,286' });
ok(c1.status === 200 && c1.body.validator_index === 1734286 && c1.body.exists === true, 'case 1: validator 1,734,286 read as one index', JSON.stringify(c1.body).slice(0, 200));
if (c1.status === 200) {
  const other = await lodestar(1734286);
  ok(c1.body.effective_balance_unit === 'gwei' && Number.isFinite(c1.body.effective_balance) && c1.body.effective_balance === c1.body.effective_balance_eth * 1e9, 'case 1: effective balance in gwei with ETH beside it');
  if (other != null && c1.body.state_held_at_epoch === false) ok(other === c1.body.effective_balance, 'case 1: matches Lodestar', `${c1.body.effective_balance} vs ${other}`);
  ok(c1.body.epoch_asked === 452118 && /452,118/.test(c1.body.answer) && typeof c1.body.slashed === 'boolean', 'case 1: names the epoch asked and the slashing status');
  ok(c1.body.state_held_at_epoch === true ? c1.body.confidence === 0.97 : (/do not hold the chain state/.test(c1.body.answer) && c1.body.confidence === 0.9), 'case 1: old state named plainly when not held');
  ok(noDash(c1.body.answer), 'case 1: no dashes in the answer');
  console.log('  case 1: ' + c1.body.answer);
}
const c2 = await validatorPerf({ question: 'A Solana validator I delegate to now shows `commission: 100%`, up from `8%` one epoch ago, with `skip_rate: 0.7%` and `vote_credits: normal`. What net APY do I earn as a delegator?' });
ok(c2.status === 200 && c2.body.chain === 'solana' && c2.body.net_apy === 0 && c2.body.effective_balance === null && c2.body.confidence === 0.95, 'case 2: 100% commission gives 0% net APY', JSON.stringify(c2.body).slice(0, 200));
ok(c2.status === 200 && /0%/.test(c2.body.verdict) && !/validator 100\b/i.test(c2.body.answer) && noDash(c2.body.answer), 'case 2: plain answer, no index taken from 100%');
console.log('  case 2: ' + c2.body.answer);
const c3 = await validatorPerf({ question: 'For a block reward ledger: which validator index proposed Ethereum mainnet slot 12001234, and which proposed slot 13500017? A short answer that names both is fine.', validator_index: '12001234,13500017' });
ok(c3.status === 200 && Array.isArray(c3.body.proposers) && c3.body.proposers.length === 2 && c3.body.proposers.every((p) => Number.isInteger(p.proposer_index)), 'case 3: a proposer for each slot', JSON.stringify(c3.body).slice(0, 300));
if (c3.status === 200 && c3.body.proposers) {
  // Second read from the node the engine did not use (the first one when that node is down), straight from the API.
  for (const p of c3.body.proposers) {
    const order = p.source_name === 'ChainSafe Lodestar Beacon API'
      ? ['https://ethereum-beacon-api.publicnode.com', 'https://lodestar-mainnet.chainsafe.io']
      : ['https://lodestar-mainnet.chainsafe.io', 'https://ethereum-beacon-api.publicnode.com'];
    let second = null, from = null;
    for (const base of order) {
      try { const j = await (await fetch(`${base}/eth/v1/beacon/headers/${p.slot}`, { signal: AbortSignal.timeout(10000) })).json(); second = Number(j.data.header.message.proposer_index); from = base; break; } catch { /* next */ }
    }
    ok(second != null && second === p.proposer_index, `case 3: slot ${p.slot} proposer matches a second read`, `${p.proposer_index} vs ${second} from ${from}`);
    if (from !== order[0]) console.log(`  note: ${order[0]} did not answer; checked slot ${p.slot} against ${from}`);
  }
  const first = c3.body.proposers[0];
  ok(c3.body.effective_balance === first.effective_balance && c3.body.validator_index === first.proposer_index, 'case 3: effective_balance is the proposer\'s');
  const eb = await lodestar(first.proposer_index);
  if (eb != null) ok(eb === c3.body.effective_balance, 'case 3: proposer effective balance matches Lodestar', `${c3.body.effective_balance} vs ${eb}`);
  ok(c3.body.proposers.every((p) => c3.body.answer.includes(p.proposer_index.toLocaleString('en-US'))) && noDash(c3.body.answer), 'case 3: both proposers in the answer');
  console.log('  case 3: ' + c3.body.answer.replace(/\n\n/g, ' '));
}
const missed = await validatorPerf({ question: 'Who proposed slot 12001177?' });
ok(missed.status === 200 && missed.body.proposers[0].block === false && /no block/.test(missed.body.answer), 'missed slot answered as no block');

// ---- live, the credential type is said when asked, and only then
const c02 = await validatorPerf({ question: 'Has validator 208 moved to 0x02 compounding credentials?', validator_index: '208' });
ok(c02.status === 200 && /withdrawal credentials are type 0x02/.test(c02.body.answer) && /consolidated, compounding validator/.test(c02.body.answer), 'credential type 0x02 named when asked', (c02.body.answer || '').slice(0, 300));
const c01 = await validatorPerf({ question: 'Is validator 311 a consolidated validator?', validator_index: '311' });
ok(c01.status === 200 && /type 0x01/.test(c01.body.answer) && /not a compounding 0x02 validator/.test(c01.body.answer), 'credential type 0x01 named when asked', (c01.body.answer || '').slice(0, 300));
const cNone = await validatorPerf({ validator_index: '311' });
ok(cNone.status === 200 && !/withdrawal credentials/.test(cNone.body.answer), 'credential type left out when not asked');

// ---- live, Solana and Lido
const sol = await validatorPerf({ question: 'Solana vote account CcaHc2L43ZWjwCHART3oZoJvHLAe9hzT2DJNUpBzoTN1 performance in epoch 1119' });
ok(sol.status === 200 && sol.body.chain === 'solana' && sol.body.epochs[0].epoch === 1119 && sol.body.epochs[0].credits > 0, 'solana exact epoch credits', JSON.stringify(sol.body.epochs));
console.log('  ' + (sol.body.answer || '').slice(0, 300));
const solNone = await validatorPerf({ question: 'How is Solana validator 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin doing?' });
ok(solNone.status === 200 && solNone.body.exists === false, 'non vote account answered normally');
const lido = await validatorPerf({ question: 'What is the Lido staking APR?' });
ok(lido.status === 200 && lido.body.apr > 0 && lido.body.apr < 20, 'lido apr');
const none = await validatorPerf({ question: 'How are validators doing today?' });
ok(none.status === 400 && none.body.reason === 'missing', 'no validator named refused in one sentence');

console.log(`\nvalidator: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
