// The anchor: a hash in our own log does not prove when a call was made, because we hold the log. Each run that writes
// new calls puts the sha256 of every new call into one Merkle root and publishes that root somewhere we do not control.
// Each call names its anchor (anchor_id, inside the call's own hash), and the anchor line lists the call hashes, so
// anyone can rebuild the root from the log and find it on chain with a time the chain set.
//
// Publishing is off unless CASCADE_ANCHOR=sepolia. Then it sends one transaction on the Sepolia test network: zero
// value, to the sender's own address, with "backcast:" and the root as its data. The key is read from the environment
// (TELEGRAPH_PAYER_KEY, passed with node --env-file), never from a file here, and never printed.
import crypto from 'node:crypto';

const SEPOLIA = 11155111n;
const TAG = Buffer.from('backcast:').toString('hex');

// Binary Merkle tree over sha256 hex leaves, in log order. A level with an odd count carries its last node up by pairing
// it with itself. One leaf: the root is that leaf hashed once more, so a root never equals a call hash.
export function merkleRoot(hexes) {
  if (!hexes.length) return null;
  let level = hexes.map((h) => Buffer.from(h, 'hex'));
  if (level.length === 1) return crypto.createHash('sha256').update(Buffer.concat([level[0], level[0]])).digest('hex');
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(crypto.createHash('sha256').update(Buffer.concat([level[i], level[i + 1] || level[i]])).digest());
    level = next;
  }
  return level[0].toString('hex');
}

export const anchorData = (root) => '0x' + TAG + root;

export function anchorRecord(anchor_id, calls, prevRoot = null) {
  return { anchor_id, at: new Date().toISOString(), calls: calls.map((c) => c.id), call_hashes: calls.map((c) => c.hash), root: merkleRoot(calls.map((c) => c.hash)), prev_root: prevRoot, method: 'sha256 Merkle tree over the call hashes in log order; an odd node is paired with itself.' };
}

// Publishes one root. Returns { published: true, chain, chain_id, tx_hash, from, block_number } or
// { published: false, reason } with a plain reason. Nothing is sent unless CASCADE_ANCHOR=sepolia.
export async function publishAnchor(root, env = process.env) {
  if (env.CASCADE_ANCHOR !== 'sepolia') return { published: false, reason: 'Publishing is switched off.' };
  if (!/^[0-9a-f]{64}$/.test(String(root || ''))) return { published: false, reason: 'There is no root to publish.' };
  const key = env.CASCADE_ANCHOR_KEY || env.TELEGRAPH_PAYER_KEY;
  if (!key) return { published: false, reason: 'No signing key was given to the worker.' };
  let ethers;
  try { ethers = await import('ethers'); } catch (e) { return { published: false, reason: 'The library that sends the transaction is not installed.' }; }
  try {
    const provider = new ethers.JsonRpcProvider(env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com');
    const net = await provider.getNetwork();
    if (net.chainId !== SEPOLIA) return { published: false, reason: 'The network address given is not the Sepolia test network, so nothing was sent.' };
    const wallet = new ethers.Wallet(key, provider);
    const tx = await wallet.sendTransaction({ to: wallet.address, value: 0n, data: anchorData(root) });
    const rc = await Promise.race([tx.wait(1), new Promise((r) => setTimeout(() => r(null), 120000))]);
    return { published: true, chain: 'sepolia', chain_id: Number(SEPOLIA), tx_hash: tx.hash, from: wallet.address, block_number: rc ? rc.blockNumber : null, explorer: 'https://sepolia.etherscan.io/tx/' + tx.hash };
  } catch (e) {
    return { published: false, reason: 'The transaction could not be sent just now.' };
  }
}

// Rebuilds a root from the log: true when the listed calls hash to the anchor's root and each call names the anchor.
export function verifyAnchor(anchor, callsById) {
  const cs = anchor.calls.map((id) => callsById.get(id));
  if (cs.some((c) => !c || c.anchor_id !== anchor.anchor_id)) return false;
  return merkleRoot(cs.map((c) => c.hash)) === anchor.root && cs.every((c, i) => c.hash === anchor.call_hashes[i]);
}
