// Validator performance. One handler, validatorPerf: how is this proof of stake validator doing?
//
// Ethereum (beacon chain), read live from the standard Beacon API on two public nodes, keyless:
//   PublicNode (ethereum-beacon-api.publicnode.com) first, ChainSafe Lodestar (lodestar-mainnet.chainsafe.io) second.
//   Per validator: status, balance, effective balance (the scored field, given in ETH, with the gwei figure beside it), slashed, activation and exit epochs,
//   withdrawal credential type. Attestation performance for an exact epoch comes from the node's own rewards
//   calculation (POST /eth/v1/beacon/rewards/attestations/{epoch}): head, target and source rewards received against
//   the ideal for the same effective balance. Public nodes keep only the newest states, so an epoch they no longer hold
//   is named as such, never guessed.
//   Lists are accepted: "validators 1, 2 and 3", "8123456,9234567". One read covers up to 20 indices.
//   A number with thousands separators ("1,234,567", "1 234 567") is one number. A number that is a percentage, a
//   decimal or an amount ("commission: 100%", "1.2%", "32 ETH") is never taken as an index.
//   One exact epoch asked ("at the start of epoch 412,345"): the validator record is read from the state at that
//   epoch's first slot when a node still holds it; when not, the reply says so plainly and gives the current figures.
//   Slots asked ("who proposed slot 9123456"): the block header of each slot gives the proposer index, with that
//   validator's effective balance now. A slot with no block between held blocks was missed; a slot neither node holds
//   is named as such. Slot numbers are never read as validator indices.
//   An index that does not exist gets a normal answer: no such validator, and the highest index at head, found by
//   searching the head state.
// Solana, read live from the public mainnet RPC (api.mainnet-beta.solana.com, PublicNode second): a vote account or
//   node identity. Commission, active stake, delinquency, and vote credits for each exact epoch the vote account keeps
//   (up to 64 epochs), against the cluster median for the same epoch where the cluster list has it.
// Solana with no vote account named: the question is answered from the facts it gives (net staking yield to a
//   delegator after the stated commission; 100% commission means 0%).
// Lido stETH: the protocol APR (latest and 7 day moving average) from the Lido API, for staking operator questions.
//
// Upstream failures never pass through: a node that fails is replaced by the second one, and if both fail the reply
// is one plain sentence.
//
// Confidence (fixed rule): 0.97 read from chain state (both chains) or a nonexistent index confirmed at head;
// 0.9 when the epoch or slot asked for is no longer held, so only the current state is given; 0.85 Lido API figure;
// Solana answered from the question's facts: 0.95 when the commission alone settles it (0% or 100%), 0.9 with the
// gross rate given in the question, 0.8 with the gross rate worked out from live network inflation and stake.
import { fetchJson, within, Cache } from '../cap/net.mjs';

const BEACONS = [
  { name: 'PublicNode Beacon API', base: 'https://ethereum-beacon-api.publicnode.com' },
  { name: 'ChainSafe Lodestar Beacon API', base: 'https://lodestar-mainnet.chainsafe.io' },
];
const SOLANA = [
  { name: 'Solana mainnet public RPC', url: 'https://api.mainnet-beta.solana.com' },
  { name: 'PublicNode Solana RPC', url: 'https://solana-rpc.publicnode.com' },
];
const LIDO = 'https://eth-api.lido.fi/v1/protocol/steth/apr/sma';
const UA = 'backcast/0.1 (public data client)';
const GWEI = 1e9;
const FAR = '18446744073709551615';
const MAX_IDS = 20;
const MAX_EPOCHS = 10;

const REFUSAL = {
  missing: [400, 'Name a validator: an Ethereum validator index such as 412903, a 0x public key, or a Solana vote account address.'],
  unreachable: [503, 'The public chain nodes did not answer just now. Please try again shortly.'],
};
const refusal = (reason, internal) => { const [status, error] = REFUSAL[reason]; return { status, body: { error, reason }, internal }; };

const str = (v) => (v == null ? '' : String(Array.isArray(v) ? v.join(',') : v)).trim().slice(0, 2000);
const isoNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const group = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const eth = (gwei) => +(Number(gwei) / GWEI).toFixed(9);
const pct = (x) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;
const GENESIS = 1606824023; // beacon chain genesis, seconds
const epochTime = (e) => new Date((GENESIS + e * 384) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayWords = (e, withTime) => { const d = new Date((GENESIS + e * 384) * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}${withTime ? ` ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC` : ''}`; };

// ---- reading the question
const B58 = /\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/g;
const PUBKEY = /\b0x[0-9a-fA-F]{96}\b/g;
// A number written with thousands separators ("1,234,567", "1 234 567", "1_234_567") is one number: a first group of
// one to three digits, then groups of exactly three. "8123456,9234567" does not fit that shape, so it stays a list.
const GROUPED = /(?<![\d.,_])\d{1,3}(?:[,_ \u00a0\u2009\u202f]\d{3})+(?!\d|[.,_]\d)/g;
export const ungroup = (s) => String(s).replace(GROUPED, (m) => m.replace(/\D/g, ''));
// Numbers that are a quantity, never a validator index: percentages, decimals, money, amounts with a unit, and the
// number after a rate word ("commission: 100%", "skip_rate: 1.2%", "APY 7").
const QTY = new RegExp([
  String.raw`\d+(?:\.\d+)?\s*(?:%|percent\b|pct\b|bps\b|basis points\b|x\b)`,
  String.raw`\d+\.\d+`,
  String.raw`[$€£]\s*\d+`,
  String.raw`\d+\s*(?:eth|gwei|wei|sol|lamports|usd|usdc|days?|hours?|minutes?|seconds?|weeks?|months?|years?|epochs?|blocks?)\b`,
  String.raw`\b(?:commission|rate|apy|apr|yield|fee|fees|credits|stake|price|reward|rewards|tvl|supply)[\w\s]{0,3}[:=\x60'"]*\s*\d+`,
].join('|'), 'gi');
// Slots named in the question: "slot 9123456", "slots 1 and 2", "slot #5".
const SLOTS = /\bslots?\s*(?:number|numbers|no\.?)?\s*[:=#\x60'"(]*\s*(\d+(?:\s*(?:,|;|\/|\band\b|&|\bor\b)\s*\x60?#?\d+)*)/gi;

export function parseAsk(q) {
  const text = ungroup([str(q.question), str(q.query), str(q.prompt), str(q.q)].filter(Boolean).join(' \n '));
  const masked = text.replace(QTY, ' ');
  const ids = [];
  const add = (x) => { if (!ids.includes(x)) ids.push(x); };
  // Explicit params first.
  for (const k of ['validator_index', 'index', 'validator', 'validators', 'validator_indices', 'pubkey', 'vote_account', 'identity']) {
    const v = ungroup(str(q[k]));
    if (!v) continue;
    for (const m of v.matchAll(PUBKEY)) add(m[0].toLowerCase());
    for (const m of v.matchAll(B58)) if (!/^\d+$/.test(m[1])) add(m[1]);
    for (const part of v.replace(PUBKEY, ' ').split(/[\s,;|]+|\band\b/)) if (/^\d{1,10}$/.test(part)) add(String(Number(part)));
  }
  for (const m of text.matchAll(PUBKEY)) add(m[0].toLowerCase());
  for (const m of text.replace(PUBKEY, ' ').matchAll(B58)) {
    const s = m[1];
    if (/^\d+$/.test(s) || /^0x/i.test(s) || !/[A-Za-z]/.test(s) || !/\d/.test(s)) continue;
    add(s);
  }
  // Indices: numbers right after validator / index / # words, and the list that follows them.
  const re = /(?:validators?|indices|indexes|index|idx|#)\s*(?:indices|indexes|index|no\.?|number|numbers|id|ids)?\s*[:=#`'"(]*\s*(\d[\d_]*(?:\s*(?:,|;|\/|\band\b|&|\bor\b)\s*`?#?\d[\d_]*)*)/gi;
  for (const m of masked.matchAll(re)) for (const n of m[1].match(/\d[\d_]*/g)) add(String(Number(n.replace(/_/g, ''))));
  const solanaWords = /\bsolana\b|\bvote account\b|\bSOL\b/i.test(text);
  const ethWords = /\bethereum\b|\bbeacon\b|\bETH\b|\bvalidators?\s*(?:index|indices|indexes|#)/i.test(text);
  // A bare list such as "8123456,9234567" with nothing else numeric. Never on a Solana question, where a bare
  // number is not an Ethereum index.
  if (!ids.length && !(solanaWords && !ethWords)) {
    const bare = masked.replace(/\b(?:epochs?|slots?|days?|hours?|weeks?|months?|years?)\s*#?\s*\d+/gi, ' ');
    for (const n of (bare.match(/\b\d{1,10}\b/g) || [])) add(String(Number(n)));
  }
  // Slots: read as slots, never as validator indices, even when the gateway sent them as validator_index.
  const slots = [];
  for (const m of text.matchAll(SLOTS)) for (const n of m[1].match(/\d+/g)) { const s = Number(n); if (!slots.includes(s)) slots.push(s); }
  if (slots.length) {
    for (let i = ids.length - 1; i >= 0; i--) {
      const x = ids[i];
      if (slots.includes(Number(x)) && !new RegExp(`validators?\\s*(?:index|#|no\\.?)?\\s*[:=#\\x60'"(]*\\s*${x}\\b`, 'i').test(text)) ids.splice(i, 1);
    }
  }
  const solana = solanaWords || ids.some((x) => !/^\d+$/.test(x) && !/^0x/.test(x));
  // Epoch window.
  let from = null, to = null, last = null;
  const pick = (v) => (v == null ? null : Number(String(v).replace(/[,_]/g, '')));
  const qe = pick(str(q.epoch) || null);
  const range = /epochs?\s*(\d[\d,_]*)\s*(?:to|through|until|thru|and|-|–|\.\.)\s*(?:epoch\s*)?(\d[\d,_]*)/i.exec(text);
  const one = /\bepoch\s*#?\s*(\d[\d,_]*)/i.exec(text);
  const lastN = /\b(?:last|past|previous|recent)\s+(\d{1,3})\s+epochs?\b/i.exec(text);
  if (range) { from = pick(range[1]); to = pick(range[2]); if (from > to) [from, to] = [to, from]; }
  else if (qe != null && Number.isFinite(qe)) { from = to = qe; }
  else if (one) { from = to = pick(one[1]); }
  if (lastN) last = Math.max(1, Math.min(64, Number(lastN[1])));
  // Remove epoch numbers that were taken as indices.
  const epochNums = new Set([from, to].filter((x) => x != null).map(String));
  const clean = ids.filter((x) => !epochNums.has(x) || new RegExp(`(?:validator|index)[^\\d]{0,12}${x}`, 'i').test(text) || str(q.validator_index).includes(x));
  const lido = /\blido\b|\bsteth\b/i.test(text) && !clean.length;
  return { ids: clean.slice(0, MAX_IDS), more: Math.max(0, clean.length - MAX_IDS), solana, from, to, last, lido, slots: slots.slice(0, MAX_IDS), text };
}

// ---- Ethereum
async function beacon(path, body) {
  let lastStatus = null;
  for (const b of BEACONS) {
    try {
      const res = await fetch(b.base + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'user-agent': UA, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
      });
      let json = null;
      try { json = await res.json(); } catch { /* not json */ }
      if (res.status === 200) return { status: 200, json, node: b };
      lastStatus = res.status;
      // A plain "not found" from a node that answered is an answer, not a failure.
      if (res.status === 404 || res.status === 400) return { status: res.status, json, node: b };
    } catch { /* next node */ }
  }
  return { status: lastStatus || 0, json: null, node: null };
}

const headMemo = new Cache(4, 60000);
async function head() {
  const hit = headMemo.get('h');
  if (hit) return hit;
  const [h, f] = await Promise.all([beacon('/eth/v1/beacon/headers/head'), beacon('/eth/v1/beacon/states/head/finality_checkpoints')]);
  if (h.status !== 200) return null;
  const slot = Number(h.json.data.header.message.slot);
  const out = { slot, epoch: Math.floor(slot / 32), finalized: f.status === 200 ? Number(f.json.data.finalized.epoch) : null, node: h.node };
  return headMemo.set('h', out);
}

// Highest validator index in the head state: narrow the range with list reads (one read checks 40 indices).
const maxMemo = new Cache(2, 30 * 60000);
export async function highestIndex() {
  const hit = maxMemo.get('m');
  if (hit) return hit;
  const exists = async (ids) => {
    const r = await beacon(`/eth/v1/beacon/states/head/validators?id=${ids.join(',')}`);
    if (r.status !== 200) throw new Error('beacon down');
    return new Set(r.json.data.map((v) => Number(v.index)));
  };
  let lo = 0, hi = 1 << 22;
  while ((await exists([hi])).has(hi)) { lo = hi; hi *= 2; }
  while (hi - lo > 1) {
    const step = Math.max(1, Math.ceil((hi - lo) / 40));
    const probes = [];
    for (let x = lo + step; x < hi; x += step) probes.push(x);
    if (!probes.length) break;
    const got = await exists(probes);
    let nlo = lo, nhi = hi;
    for (const x of probes) { if (got.has(x)) nlo = x; else { nhi = x; break; } }
    lo = nlo; hi = nhi;
  }
  return maxMemo.set('m', lo);
}

function credType(wc) {
  const t = String(wc || '').slice(0, 4);
  return t === '0x00' ? '0x00 (BLS key, no withdrawal address)' : t === '0x01' ? '0x01 (withdrawal address)' : t === '0x02' ? '0x02 (compounding, effective balance up to 2,048 ETH)' : t;
}
const STATUS_WORDS = {
  pending_initialized: 'pending, deposit seen but not yet eligible', pending_queued: 'pending in the activation queue',
  active_ongoing: 'active and attesting', active_exiting: 'active but exiting', active_slashed: 'active but slashed and being removed',
  exited_unslashed: 'exited without being slashed', exited_slashed: 'exited after being slashed',
  withdrawal_possible: 'exited, withdrawal possible', withdrawal_done: 'exited and fully withdrawn',
};

async function attestationEpoch(epoch, ids) {
  const r = await beacon(`/eth/v1/beacon/rewards/attestations/${epoch}`, ids.map(String));
  if (r.status === 404 || r.status === 400) return 'gone';
  if (r.status !== 200 || !r.json || !r.json.data) return null;
  const ideal = new Map(r.json.data.ideal_rewards.map((x) => [x.effective_balance, x]));
  const out = new Map();
  for (const t of r.json.data.total_rewards) {
    out.set(Number(t.validator_index), { head: Number(t.head), target: Number(t.target), source: Number(t.source), inactivity: Number(t.inactivity || 0) });
  }
  return { rows: out, ideal };
}

async function ethereum(ask) {
  const h = await head();
  if (!h) return refusal('unreachable', 'no beacon head');
  const idList = ask.ids.filter((x) => /^\d+$/.test(x) || /^0x[0-9a-f]{96}$/.test(x));
  const r = await beacon(`/eth/v1/beacon/states/head/validators?id=${idList.join(',')}`);
  if (r.status !== 200) return refusal('unreachable', 'validators read ' + r.status);
  const found = new Map();
  for (const v of r.json.data) { found.set(v.index, v); found.set(v.validator.pubkey.toLowerCase(), v); }
  const missing = idList.filter((x) => !found.has(x));
  let highest = null;
  if (missing.length) { try { highest = await highestIndex(); } catch { highest = null; } }

  // Epoch window. Default: the newest finalized epoch with rewards held.
  let want = [];
  let asked = false;
  if (ask.from != null) { asked = true; for (let e = ask.from; e <= ask.to && want.length < MAX_EPOCHS; e++) want.push(e); }
  else if (ask.last) { asked = true; const end = (h.finalized || h.epoch - 2); for (let e = Math.max(0, end - ask.last + 1); e <= end && want.length < MAX_EPOCHS; e++) want.push(e); }
  else if (h.finalized) want = [h.finalized - 1];
  const windowSize = ask.from != null ? ask.to - ask.from + 1 : ask.last || 0;
  const live = [...new Set([...found.values()].map((v) => Number(v.index)))];
  const perEpoch = new Map();
  const held = [], notHeld = [], future = [], noReply = [];
  // One exact epoch asked: the validator record at the start of that epoch, when a node still holds that state.
  const atEpoch = ask.from != null && ask.from === ask.to && ask.from <= h.epoch && live.length ? ask.from : null;
  const stateRead = atEpoch != null
    ? within(beacon(`/eth/v1/beacon/states/${atEpoch * 32}/validators?id=${live.join(',')}`), 9000)
    : Promise.resolve(null);
  if (live.length && want.length) {
    const reads = await Promise.all(want.map((e) => (e > (h.finalized ?? h.epoch) ? Promise.resolve('future') : within(attestationEpoch(e, live), 9000))));
    want.forEach((e, i) => { const x = reads[i]; if (x === 'future') future.push(e); else if (x === 'gone') notHeld.push(e); else if (x) { held.push(e); perEpoch.set(e, x); } else noReply.push(e); });
  }
  const past = await stateRead;
  const pastRows = past && past.status === 200 && past.json && Array.isArray(past.json.data) ? new Map(past.json.data.map((v) => [Number(v.index), v])) : null;

  const fetched_at = isoNow();
  const results = [];
  const lines = [];
  for (const id of idList) {
    const v = found.get(id);
    if (!v) {
      const isIdx = /^\d+$/.test(id);
      const line = isIdx
        ? `Validator ${group(id)} does not exist on the Ethereum beacon chain: ${highest != null ? `the highest index in the head state (slot ${group(h.slot)}, epoch ${group(h.epoch)}) is ${group(highest)}, so ${Number(id) > highest ? 'no validator has been given that index yet' : 'that index is not in the state'}` : `the head state (slot ${group(h.slot)}) has no validator with that index`}. It has no balance, no attestations and no slashing record.`
        : `No validator with public key ${id.slice(0, 12)}… exists in the Ethereum head state (slot ${group(h.slot)}). It has no balance, no attestations and no slashing record.`;
      lines.push(line);
      results.push({ validator_index: isIdx ? Number(id) : null, pubkey: isIdx ? null : id, exists: false, effective_balance: 0, effective_balance_gwei: 0, effective_balance_eth: 0, highest_index: highest, answer: line });
      continue;
    }
    const vi = v.validator;
    const idx = Number(v.index);
    const effGwei = Number(vi.effective_balance), balGwei = Number(v.balance);
    const act = vi.activation_epoch === FAR ? null : Number(vi.activation_epoch);
    const exitE = vi.exit_epoch === FAR ? null : Number(vi.exit_epoch);
    const days = act != null && act <= h.epoch ? Math.floor(((h.epoch - act) * 384) / 86400) : null;
    const parts = [`Validator ${group(idx)} has an effective balance of ${eth(effGwei)} ETH (${group(effGwei)} gwei) and a balance of ${eth(balGwei)} ETH; it is ${STATUS_WORDS[v.status] || v.status} (${v.status}).`];
    parts.push(vi.slashed ? 'It has been slashed.' : 'It has never been slashed.');
    let then = null;
    if (atEpoch != null) {
      const p = pastRows && pastRows.get(idx);
      const at = `epoch ${group(atEpoch)} (slot ${group(atEpoch * 32)}, ${dayWords(atEpoch, true)})`;
      if (p) {
        then = { effGwei: Number(p.validator.effective_balance), slashed: p.validator.slashed, status: p.status };
        parts.unshift(`At the start of ${at}, validator ${group(idx)} had an effective balance of ${group(then.effGwei)} gwei (${eth(then.effGwei)} ETH), was ${STATUS_WORDS[p.status] || p.status}, and ${then.slashed ? 'had been slashed' : 'had not been slashed'}, read from the state at that slot. Now:`);
      } else if (pastRows) {
        parts.unshift(`Validator ${group(idx)} did not exist yet at the start of ${at}, so it had no balance then. Now:`);
      } else {
        const notActive = act == null || act > atEpoch;
        parts.unshift(`The public beacon nodes do not hold the chain state for ${at}; they keep only the newest states, so the effective balance at that point cannot be read from chain state. The current figures follow, read at head slot ${group(h.slot)} (epoch ${group(h.epoch)}).${!vi.slashed ? ` It was not slashed at epoch ${group(atEpoch)} either, because a slashed validator stays marked slashed for good.` : ''}${notActive ? ` It was not yet active at epoch ${group(atEpoch)}.` : ''}`);
      }
    }
    if (act != null) parts.push(`It was activated at epoch ${group(act)} (${dayWords(act)}), ${days != null ? `${group(days)} days ago` : 'not yet reached'}${exitE != null ? `, and its exit epoch is ${group(exitE)}` : ''}.`);
    // Asked about the credential type (0x00, 0x01, 0x02), compounding or consolidation: say which type it is and what follows.
    if (/0x0[0-2]\b|withdrawal credential|credential type|compound|consolidat|above 32 eth|more than 32 eth/i.test(ask.text)) {
      const wt = String(vi.withdrawal_credentials || '').slice(0, 4);
      const after = wt === '0x02' ? ', so it is a consolidated, compounding validator'
        : (wt === '0x01' || wt === '0x00') ? ', so it is not a compounding 0x02 validator and its effective balance is capped at 32 ETH' : '';
      parts.push(`Its withdrawal credentials are type ${credType(vi.withdrawal_credentials)}${after}.`);
    }
    const att = [];
    let sumGot = 0, sumIdeal = 0, missedT = 0;
    for (const e of (/^active/.test(v.status) ? held : [])) {
      const t = perEpoch.get(e).rows.get(idx);
      if (!t) continue;
      const ideal = perEpoch.get(e).ideal.get(String(effGwei)) || [...perEpoch.get(e).ideal.values()].pop();
      const got = Math.max(0, t.head) + Math.max(0, t.target) + Math.max(0, t.source);
      const id = Number(ideal.head) + Number(ideal.target) + Number(ideal.source);
      sumGot += got; sumIdeal += id;
      const missed = t.target <= 0 || t.source < 0;
      if (missed) missedT++;
      att.push({ epoch: e, head: t.head, target: t.target, source: t.source, inactivity: t.inactivity, ideal_total: id, effectiveness: id ? +(got / id).toFixed(4) : null, missed });
    }
    const eff = sumIdeal ? sumGot / sumIdeal : null;
    if (!/^active/.test(v.status) && held.length) parts.push('It has no attestation duties because it is not active.');
    if (att.length) {
      const span = att.length === 1 ? `epoch ${group(att[0].epoch)}` : `epochs ${group(att[0].epoch)} to ${group(att[att.length - 1].epoch)} (${att.length} epochs)`;
      parts.push(`For ${span} its attestation rewards were ${pct(eff)} of the ideal for its balance (head, target and source), with ${missedT === 0 ? 'no missed attestation' : `${missedT} epoch${missedT > 1 ? 's' : ''} with a missed or wrong attestation`}.`);
    }
    const line = parts.join(' ');
    lines.push(line);
    results.push({
      validator_index: idx, pubkey: vi.pubkey, exists: true, status: v.status, slashed: vi.slashed,
      effective_balance: then ? then.effGwei : effGwei, effective_balance_gwei: then ? then.effGwei : effGwei, effective_balance_eth: eth(then ? then.effGwei : effGwei), balance_gwei: balGwei, balance_eth: eth(balGwei),
      effective_balance_now_gwei: effGwei, state_epoch: then ? atEpoch : h.epoch, slashed_at_epoch: then ? then.slashed : (atEpoch != null && !vi.slashed ? false : undefined),
      activation_epoch: act, exit_epoch: exitE, active_days: days, withdrawal_credentials_type: credType(vi.withdrawal_credentials),
      attestation_effectiveness: eff != null ? +eff.toFixed(4) : null, attestation_epochs: att, answer: line,
    });
  }
  const notes = [];
  const stateGone = atEpoch != null && !pastRows;
  // The epoch line already says the state is not held; repeat it for attestations only when they were asked about.
  if (notHeld.length && !(stateGone && !/attest|reward|performance|effectiveness/i.test(ask.text))) notes.push(`The public beacon nodes no longer hold the state for epoch${notHeld.length > 1 ? 's' : ''} ${notHeld.length > 4 ? `${group(notHeld[0])} to ${group(notHeld[notHeld.length - 1])}` : notHeld.map(group).join(', ')}, so attestation rewards for ${notHeld.length > 1 ? 'them' : 'it'} cannot be read from chain state; they keep only the newest epochs (finalized epoch now ${group(h.finalized)}).`);
  if (noReply.length) notes.push(`The beacon nodes did not answer in time for the rewards of epoch${noReply.length > 1 ? 's' : ''} ${noReply.map(group).join(', ')}, so attestation figures for ${noReply.length > 1 ? 'them' : 'it'} are left out rather than guessed.`);
  if (future.length) notes.push(`Epoch${future.length > 1 ? 's' : ''} ${future.map(group).join(', ')} ${future.length > 1 ? 'are' : 'is'} not finalized yet (finalized epoch ${group(h.finalized)}).`);
  if (windowSize > MAX_EPOCHS) notes.push(`The window asked for has ${group(windowSize)} epochs; the first ${MAX_EPOCHS} were read.`);
  if (ask.more) notes.push(`${ask.more} more validators were named; the first ${MAX_IDS} were read.`);
  if (/uptime|30 days|month|week|proposal|propos/i.test(ask.text)) notes.push('Uptime over days and proposal history need an indexer that stores every past epoch; public beacon nodes do not keep it, so those figures are not given here rather than estimated.');
  const top = results[0];
  const body = {
    chain: 'ethereum',
    validator_index: top.validator_index, effective_balance: top.effective_balance_gwei, effective_balance_unit: 'gwei', effective_balance_gwei: top.effective_balance_gwei, effective_balance_eth: top.effective_balance_eth ?? 0,
    status: top.status || 'not_found', slashed: top.slashed ?? null, exists: top.exists, balance_eth: top.balance_eth ?? null,
    attestation_effectiveness: top.attestation_effectiveness ?? null, highest_index: highest,
    head_slot: h.slot, head_epoch: h.epoch, finalized_epoch: h.finalized,
    verdict: results.length === 1 ? (top.exists ? `Validator ${group(top.validator_index)}: effective balance ${top.effective_balance_eth} ETH (${group(top.effective_balance_gwei)} gwei), ${top.status}, ${top.slashed ? 'slashed' : 'never slashed'}${atEpoch != null ? (pastRows ? `, as at the start of epoch ${group(atEpoch)}` : `, current figures because the public nodes do not hold the state for epoch ${group(atEpoch)}`) : ''}` : lines[0].split(/(?<=:)\s/)[0].replace(/:$/, '')) : `${results.length} validators read: ${results.map((x) => `${x.validator_index ?? 'key'} ${x.exists ? `${x.effective_balance_eth} ETH effective, ${x.status}` : 'does not exist'}`).join('; ')}`,
    answer: [...lines, ...notes].join('\n\n'),
    confidence: stateGone || (asked && !held.length && !pastRows) ? 0.9 : 0.97, epoch_asked: atEpoch ?? undefined, state_held_at_epoch: atEpoch != null ? !!pastRows : undefined, epochs_no_reply: noReply,
    epochs_read: held, epochs_not_held: notHeld,
    results: results.length > 1 ? results : undefined,
    source_name: (r.node || h.node).name, source_url: `${(r.node || h.node).base}/eth/v1/beacon/states/head/validators?id=${idList.join(',')}`, fetched_at,
  };
  return { status: 200, body };
}

// ---- Ethereum slots: who proposed the block at each slot.
// Both nodes are asked at once. A block from either is the answer. A slot with no block on a node that holds the
// blocks around it was missed. When neither node holds that range, the reply says so.
async function getEach(path) {
  return Promise.all(BEACONS.map(async (b) => {
    try {
      const res = await fetch(b.base + path, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      let json = null;
      try { json = await res.json(); } catch { /* not json */ }
      return { status: res.status, json, node: b };
    } catch { return { status: 0, json: null, node: b }; }
  }));
}
async function slotHeader(slot) {
  const reads = await getEach(`/eth/v1/beacon/headers/${slot}`);
  const hit = reads.find((r) => r.status === 200 && r.json && r.json.data && r.json.data.header);
  if (hit) {
    const m = hit.json.data.header.message;
    return { slot, block: true, proposer_index: Number(m.proposer_index), block_root: hit.json.data.root, node: hit.node };
  }
  // No block on any node that answered: check the neighbouring slots on those nodes.
  for (const r of reads.filter((x) => x.status === 404)) {
    for (const n of [slot - 1, slot + 1, slot - 2, slot + 2]) {
      if (n < 0) continue;
      try {
        const res = await fetch(`${r.node.base}/eth/v1/beacon/headers/${n}`, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
        if (res.status === 200) return { slot, block: false, proposer_index: null, node: r.node };
      } catch { /* try the next */ }
    }
  }
  return { slot, block: null, proposer_index: null, node: null, answered: reads.some((x) => x.status === 404) };
}

async function slotsAnswer(ask) {
  const h = await head();
  if (!h) return refusal('unreachable', 'no beacon head');
  const asked = ask.slots;
  const rows = await Promise.all(asked.map((s) => (s > h.slot ? Promise.resolve({ slot: s, block: null, proposer_index: null, future: true }) : slotHeader(s))));
  const ids = [...new Set(rows.filter((r) => r.proposer_index != null).map((r) => r.proposer_index))];
  const bal = new Map();
  if (ids.length) {
    const v = await beacon(`/eth/v1/beacon/states/head/validators?id=${ids.join(',')}`);
    if (v.status === 200 && v.json && Array.isArray(v.json.data)) for (const x of v.json.data) bal.set(Number(x.index), { eff: Number(x.validator.effective_balance), status: x.status, slashed: x.validator.slashed });
  }
  const lines = [];
  const proposers = rows.map((r) => {
    const b = r.proposer_index != null ? bal.get(r.proposer_index) : null;
    let line;
    if (r.future) line = `Slot ${group(r.slot)} has not happened yet; the chain head is at slot ${group(h.slot)}.`;
    else if (r.block) line = `Slot ${group(r.slot)} was proposed by validator ${group(r.proposer_index)}${b ? `, which now has an effective balance of ${group(b.eff)} gwei (${eth(b.eff)} ETH) and is ${STATUS_WORDS[b.status] || b.status}` : ''}.`;
    else if (r.block === false) line = `Slot ${group(r.slot)} had no block: the proposer missed it, so no validator was paid a block reward for it.`;
    else if (r.answered) line = `Neither public beacon node holds the blocks around slot ${group(r.slot)}, so its proposer cannot be read from them.`;
    else line = `The public beacon nodes did not answer for slot ${group(r.slot)} just now, so its proposer is left out rather than guessed.`;
    lines.push(line);
    return {
      slot: r.slot, proposer_index: r.proposer_index, block: r.block, block_root: r.block_root || null,
      effective_balance: b ? b.eff : null, effective_balance_eth: b ? eth(b.eff) : null,
      source_name: r.node ? r.node.name : null, answer: line,
    };
  });
  if (rows.every((r) => r.block == null && !r.future) && rows.every((r) => !r.answered)) return refusal('unreachable', 'slot headers');
  const first = proposers.find((p) => p.proposer_index != null) || proposers[0];
  const src = (proposers.find((p) => p.source_name) || {}).source_name || h.node.name;
  const srcBase = (BEACONS.find((b) => b.name === src) || BEACONS[0]).base;
  const allRead = rows.every((r) => r.block != null);
  return {
    status: 200,
    body: {
      chain: 'ethereum',
      validator_index: first.proposer_index, effective_balance: first.effective_balance, effective_balance_unit: 'gwei', effective_balance_gwei: first.effective_balance, effective_balance_eth: first.effective_balance_eth,
      proposers: proposers.map((p) => ({ slot: p.slot, proposer_index: p.proposer_index, block: p.block, effective_balance: p.effective_balance, effective_balance_eth: p.effective_balance_eth, block_root: p.block_root, source_name: p.source_name })),
      verdict: proposers.map((p) => (p.proposer_index != null ? `slot ${group(p.slot)} proposer ${group(p.proposer_index)}` : `slot ${group(p.slot)} ${p.block === false ? 'had no block' : 'not read'}`)).join('; ').replace(/^s/, 'S'),
      answer: lines.join('\n\n'),
      confidence: allRead ? 0.97 : 0.9,
      head_slot: h.slot, head_epoch: h.epoch, finalized_epoch: h.finalized,
      results: proposers.length > 1 ? proposers.map((p) => ({ slot: p.slot, proposer_index: p.proposer_index, block: p.block, effective_balance: p.effective_balance, answer: p.answer })) : undefined,
      source_name: src, source_url: `${srcBase}/eth/v1/beacon/headers/${asked[0]}`, fetched_at: isoNow(),
    },
  };
}

// ---- Solana, no vote account named: the question is answered from the facts it gives.
// Net staking yield to a delegator = gross yield x (1 - commission). With 100% commission the validator keeps every
// reward, so the delegator's net yield is 0% whatever the gross rate. With 0% the delegator gets the gross rate.
// Otherwise the gross rate comes from the question, or from the live network: inflation paid to stakers divided by
// the share of supply that is staked.
// Confidence (fixed rule): 0.95 when the commission alone settles it (0% or 100%); 0.9 when the gross rate is given
// in the question; 0.8 when the gross rate is worked out from live network inflation and stake.
const num = (s) => (s == null ? null : Number(s));
async function solanaGross() {
  const [inf, sup, va] = await Promise.all([rpc('getInflationRate', []), rpc('getSupply', [{ excludeNonCirculatingAccountsList: true }]), voteAccounts()]);
  if (!inf || !sup || !va) return null;
  const total = Number(sup.result.value.total) / 1e9;
  const staked = va.all.reduce((a, x) => a + Number(x.activatedStake || 0), 0) / 1e9;
  if (!total || !staked) return null;
  return { gross: (Number(inf.result.validator) * total) / staked * 100, inflation: Number(inf.result.validator) * 100, stakedShare: staked / total, epoch: inf.result.epoch, node: inf.node };
}
const fmtPct = (x) => `${(Math.round(x * 100) / 100).toString()}%`;
async function solanaFacts(ask) {
  const t = ask.text;
  const c = /commission[^\d%\n]{0,20}(\d+(?:\.\d+)?)\s*%/i.exec(t);
  if (!c) return refusal('missing');
  const commission = num(c[1]);
  const prev = /(?:changed|raised|moved|up|went)[^\d%\n]{0,30}from\s*[\x60'"]?(\d+(?:\.\d+)?)\s*%/i.exec(t);
  const g = /(?:gross|base|network|staking|inflation)\s*(?:staking\s*)?(?:apy|apr|yield|rate|reward rate)[^\d%\n]{0,15}(\d+(?:\.\d+)?)\s*%/i.exec(t)
    || /\b(?:apy|apr|yield)\b[^\d%\n?]{0,12}(?:is|of|at|:|=)\s*[\x60'"]?(\d+(?:\.\d+)?)\s*%/i.exec(t);
  const skip = /skip[_\s]?rate[^\d%\n]{0,6}(\d+(?:\.\d+)?)\s*%/i.exec(t);
  const keep = Math.max(0, 1 - Math.min(100, commission) / 100);
  let gross = g ? num(g[1]) : null, grossFrom = g ? 'question' : null, live = null, confidence;
  if (commission >= 100) confidence = 0.95;
  else if (commission <= 0) confidence = gross != null ? 0.9 : 0.95;
  else if (gross != null) confidence = 0.9;
  else { live = await within(solanaGross(), 12000); if (live) { gross = live.gross; grossFrom = 'network'; } confidence = 0.8; }
  const net = commission >= 100 ? 0 : gross != null ? gross * keep : null;
  const parts = [];
  if (commission >= 100) {
    parts.push(`The delegator's net staking APY is 0%. With a commission of ${fmtPct(commission)} the validator keeps every staking reward its stake earns and passes nothing on to delegators, whatever the gross rate.`);
  } else if (net != null) {
    parts.push(`The delegator's net staking APY is about ${fmtPct(net)}: the gross staking yield of ${fmtPct(gross)}${grossFrom === 'network' ? ` (live Solana figures at epoch ${live.epoch}: ${fmtPct(live.inflation)} yearly inflation paid to stakers, with ${fmtPct(live.stakedShare * 100)} of supply staked)` : ''} times ${fmtPct(keep * 100)}, the share left after the ${fmtPct(commission)} commission.`);
  } else {
    parts.push(`The delegator's net staking APY is the gross staking yield times ${fmtPct(keep * 100)}, the share left after the ${fmtPct(commission)} commission; the live network figures for the gross yield could not be read just now.`);
  }
  if (skip) parts.push(`The ${fmtPct(num(skip[1]))} skip rate and the vote credits only change how much the validator earns in total, not the share that reaches delegators${commission >= 100 ? ', which stays at nothing' : ''}.`);
  if (prev) {
    const was = num(prev[1]);
    parts.push(`At the earlier ${fmtPct(was)} commission the delegator kept ${fmtPct(100 - was)} of the gross reward${gross != null ? `, about ${fmtPct(gross * (1 - was / 100))} a year` : ''}. A quiet jump to ${fmtPct(commission)} takes that away${commission >= 100 ? ' completely' : ''}; deactivating the stake and moving it to another validator restores the yield from the epoch after it moves.`);
  }
  const answer = parts.join(' ');
  return {
    status: 200,
    body: {
      chain: 'solana', commission, previous_commission: prev ? num(prev[1]) : null, gross_apy: gross != null ? +gross.toFixed(4) : null, gross_apy_source: grossFrom,
      net_apy: net != null ? +net.toFixed(4) : null, effective_balance: null,
      verdict: parts[0].split(/(?<=\.)\s/)[0],
      answer, confidence,
      source_name: grossFrom === 'network' ? live.node.name : 'Worked from the facts in the question',
      source_url: grossFrom === 'network' ? 'https://solana.com/docs/rpc' : null, fetched_at: isoNow(),
    },
  };
}

// ---- Solana
async function rpc(method, params) {
  for (const s of SOLANA) {
    try {
      const res = await fetch(s.url, { method: 'POST', headers: { 'user-agent': UA, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10000) });
      const j = await res.json();
      if (res.status === 200 && j && 'result' in j) return { result: j.result, node: s };
    } catch { /* next */ }
  }
  return null;
}
const voteMemo = new Cache(2, 5 * 60000);
async function voteAccounts() {
  const hit = voteMemo.get('v');
  if (hit) return hit;
  const r = await rpc('getVoteAccounts', [{ commitment: 'finalized' }]);
  if (!r) return null;
  return voteMemo.set('v', { all: [...r.result.current.map((x) => ({ ...x, delinquent: false })), ...r.result.delinquent.map((x) => ({ ...x, delinquent: true }))], node: r.node });
}
const median = (a) => { const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

async function solana(ask) {
  const [va, ei] = await Promise.all([voteAccounts(), rpc('getEpochInfo', [])]);
  if (!va || !ei) return refusal('unreachable', 'solana rpc');
  const cur = ei.result.epoch;
  const keys = ask.ids.filter((x) => !/^\d+$/.test(x) && !/^0x/.test(x));
  if (!keys.length) return refusal('missing');
  // Cluster credits per epoch, for the median.
  const byEpoch = new Map();
  for (const a of va.all) for (const [e, c, p] of a.epochCredits || []) { if (!byEpoch.has(e)) byEpoch.set(e, []); byEpoch.get(e).push(c - p); }
  const fetched_at = isoNow();
  const lines = [], results = [];
  for (const k of keys) {
    const a = va.all.find((x) => x.votePubkey === k || x.nodePubkey === k);
    let credits = [];
    let commission = a ? a.commission : null;
    const vote = a ? a.votePubkey : k;
    const info = await rpc('getAccountInfo', [vote, { encoding: 'jsonParsed', commitment: 'finalized' }]);
    const dv = info && info.result && info.result.value && info.result.value.data;
    const parsed = dv && dv.program === 'vote' ? dv.parsed : null;
    if (parsed && parsed.info && Array.isArray(parsed.info.epochCredits)) {
      credits = parsed.info.epochCredits.filter((x) => Number(x.epoch) < 1e12).map((x) => ({ epoch: Number(x.epoch), earned: Number(x.credits) - Number(x.previousCredits) }));
      if (commission == null) commission = parsed.info.commission;
    }
    if (!a && !parsed) {
      const line = `${k} is not a Solana vote account or validator identity on mainnet: no vote account with that address exists at epoch ${cur}.`;
      lines.push(line); results.push({ vote_account: k, exists: false, answer: line });
      continue;
    }
    let want = [];
    if (ask.from != null) for (let e = ask.from; e <= ask.to && want.length < 64; e++) want.push(e);
    else if (ask.last) for (let e = cur - ask.last; e < cur; e++) want.push(e);
    else want = [cur - 1];
    const rows = want.map((e) => {
      const c = credits.find((x) => x.epoch === e);
      const m = byEpoch.has(e) ? median(byEpoch.get(e)) : null;
      const all = byEpoch.get(e);
      const rank = c && all && all.length >= 100 ? all.filter((x) => x < c.earned).length / all.length : null;
      return { epoch: e, credits: c ? c.earned : (e < cur && credits.length && e >= credits[0].epoch ? 0 : null), cluster_median: m, cluster_percentile: rank != null ? +rank.toFixed(4) : null, cluster_size: all ? all.length : null, in_progress: e === cur };
    });
    const parts = [`Solana vote account ${vote}${a ? ` (identity ${a.nodePubkey})` : ''} is ${a ? (a.delinquent ? 'delinquent (not voting)' : 'voting and not delinquent') : 'not in the current vote account list'}, with ${commission != null ? `${commission}% commission` : 'unknown commission'}${a ? ` and ${group(Math.round(a.activatedStake / 1e9))} SOL active stake` : ''} at epoch ${cur}.`];
    for (const r of rows) {
      if (r.credits == null) parts.push(`Epoch ${r.epoch}: ${r.epoch > cur ? 'has not started yet' : 'is older than the 64 epochs the vote account keeps, so its credits cannot be read from chain state'}.`);
      else parts.push(`Epoch ${r.epoch}${r.in_progress ? ' (in progress)' : ''}: ${group(r.credits)} vote credits${r.cluster_percentile != null ? `, more than ${pct(r.cluster_percentile)} of the ${group(r.cluster_size)} vote accounts earned that epoch (cluster median ${group(Math.round(r.cluster_median))})` : ''}.`);
    }
    const line = parts.join(' ');
    lines.push(line);
    results.push({ vote_account: vote, identity: a ? a.nodePubkey : null, exists: true, delinquent: a ? a.delinquent : null, commission, activated_stake_sol: a ? a.activatedStake / 1e9 : null, last_vote_slot: a ? a.lastVote : null, epochs: rows, answer: line });
  }
  const top = results[0];
  return {
    status: 200,
    body: {
      chain: 'solana', vote_account: top.vote_account, exists: top.exists, delinquent: top.delinquent ?? null, commission: top.commission ?? null,
      activated_stake_sol: top.activated_stake_sol ?? null, epochs: top.epochs || [], current_epoch: cur, effective_balance: null,
      verdict: lines[0].split(/(?<=\.)\s/)[0], answer: lines.join('\n\n'), confidence: 0.97,
      results: results.length > 1 ? results : undefined,
      source_name: (va.node || SOLANA[0]).name, source_url: 'https://solana.com/docs/rpc', fetched_at,
    },
  };
}

async function lido() {
  const g = await fetchJson(LIDO, 6000).catch(() => null);
  const d = g && g.status === 200 && g.json && g.json.data;
  if (!d || !Array.isArray(d.aprs) || !d.aprs.length) return refusal('unreachable', 'lido api');
  const lastApr = d.aprs[d.aprs.length - 1];
  const at = new Date(lastApr.timeUnix * 1000).toISOString().slice(0, 10);
  const answer = `Lido stETH staking APR was ${lastApr.apr}% on ${at}, and the 7 day moving average is ${(+d.smaApr).toFixed(3)}%, from the Lido protocol API. This is the yield paid to stETH holders after Lido's 10% fee; it is a protocol figure, not one validator's.`;
  return { status: 200, body: { chain: 'ethereum', operator: 'Lido', apr: lastApr.apr, apr_sma_7d: +(+d.smaApr).toFixed(4), as_of: at, effective_balance: null, verdict: answer.split('. ')[0] + '.', answer, confidence: 0.85, source_name: 'Lido protocol API', source_url: LIDO, fetched_at: isoNow() } };
}

export async function validatorPerf(q) {
  const ask = parseAsk(q);
  // Slots asked about: the block proposer of each slot, not a validator by that number.
  if (ask.slots.length && (!ask.ids.length || /propos|\bblocks?\b/i.test(ask.text))) return slotsAnswer(ask);
  if (!ask.ids.length) {
    if (ask.lido) return lido();
    if (ask.solana) return solanaFacts(ask);
    return refusal('missing');
  }
  const sol = ask.ids.some((x) => !/^\d+$/.test(x) && !/^0x/.test(x));
  return sol ? solana(ask) : ethereum(ask);
}

export async function warm() { try { await head(); } catch { /* the request path reports it */ } }
