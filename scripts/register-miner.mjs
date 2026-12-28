// Register or update a Backcast miner on the Telegraph registry (Ethereum Sepolia test network).
//
//   node --env-file=<secrets file> scripts/register-miner.mjs <hosted yaml url> --yaml miners/<file>.yaml [--update <id>] [--send]
//
// Without --send it only reads the registry, checks that the hosted file matches the local one byte for
// byte, and dry runs the call. The signing key is read from TELEGRAPH_PAYER_KEY and is never printed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createPublicClient, createWalletClient, formatUnits, formatEther, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';

const REGISTRY = '0x72a70e949362670Bf8bceAd24eFC5b8f950aa08b';
const USDC = '0xcc194e1a843B658526D0D5C431f670028582Ae17';
const RPC = process.env.TELEGRAPH_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const MIN_PRICE = 10000n; // 0.01 test USDC, the registry floor

const abi = parseAbi([
  'function registerMiner(string yamlUrl, bytes32 yamlHash, address feeAddress, uint256 minPriceUsdc, string[] supportedIntents) returns (uint256)',
  'function updateMiner(uint256 oldId, string yamlUrl, bytes32 yamlHash, address feeAddress, uint256 minPriceUsdc, string[] supportedIntents) returns (uint256)',
  'function isCanonicalIntent(string) view returns (bool)',
  'function quoteMinerBond(uint256 n) view returns (uint256, uint256)',
  'function minerBondOf(address m) view returns (uint256, uint256, uint256)',
]);
const erc20 = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function mint(address,uint256)',
]);

const flag = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const scrub = (s) => String(s).replace(/0x[0-9a-fA-F]{64}/g, '0x<hidden>');

async function main() {
  const send = process.argv.includes('--send');
  const yamlUrl = process.argv.slice(2).find((a, i, all) => !a.startsWith('--') && !(all[i - 1] ?? '').startsWith('--'));
  const yamlPath = flag('--yaml');
  if (!yamlUrl || !yamlPath) throw new Error('Give the hosted yaml url and --yaml <local file>.');
  const local = readFileSync(yamlPath);
  // The network reads yaml strictly and rejects without a retest, so check with a strict reader first.
  try {
    execFileSync(process.platform === 'win32' ? 'py' : 'python3', ['-c', 'import sys,yaml; yaml.safe_load(open(sys.argv[1],encoding="utf-8"))', yamlPath], { stdio: 'pipe' });
  } catch (e) {
    throw new Error(`The file does not read as strict yaml, so the network would reject it:\n${String(e.stderr || e.message).trim().split('\n').slice(-3).join('\n')}`);
  }
  const hash = '0x' + createHash('sha256').update(local).digest('hex');
  const hosted = Buffer.from(await (await fetch(yamlUrl, { cache: 'no-store' })).arrayBuffer());
  const hostedHash = '0x' + createHash('sha256').update(hosted).digest('hex');
  console.log(`file     ${yamlPath}\nsha256   ${hash}\nhosted   ${yamlUrl}\nmatch    ${hostedHash === hash}`);
  if (hostedHash !== hash) throw new Error('The hosted file is not the same as the local file. Deploy first.');

  // Topics come from the file itself so the call can never disagree with it.
  const text = local.toString('utf8');
  const block = text.slice(text.indexOf('supported_intents:'));
  const intents = [...block.matchAll(/^\s+-\s+([A-Z0-9_]+)\s*$/gm)].map((m) => m[1]);
  if (!intents.length) throw new Error('No supported_intents found in the file.');

  const key = process.env.TELEGRAPH_PAYER_KEY;
  if (!key) throw new Error('TELEGRAPH_PAYER_KEY is not set.');
  const account = privateKeyToAccount(key.startsWith('0x') ? key : '0x' + key);
  const client = createPublicClient({ chain: sepolia, transport: http(RPC) });
  const read = (address, a, functionName, args = []) => client.readContract({ address, abi: a, functionName, args });

  for (const i of intents) {
    const ok = await read(REGISTRY, abi, 'isCanonicalIntent', [i]);
    console.log(`topic    ${i} listed on the registry: ${ok}`);
    if (!ok) throw new Error(`${i} is not a listed topic.`);
  }
  const [bondUsd, bondUsdc] = await read(REGISTRY, abi, 'minerBondOf', [account.address]);
  const [quote] = await read(REGISTRY, abi, 'quoteMinerBond', [BigInt(intents.length)]);
  let [bal, allow, eth] = await Promise.all([
    read(USDC, erc20, 'balanceOf', [account.address]),
    read(USDC, erc20, 'allowance', [account.address, REGISTRY]),
    client.getBalance({ address: account.address }),
  ]);
  console.log(`wallet   ${account.address}\ngas      ${formatEther(eth)} test ETH\nbond     holds ${formatUnits(bondUsdc, 6)} test USDC covering ${formatUnits(bondUsd, 6)}; ${intents.length} topic(s) quote ${formatUnits(quote, 6)}\ntest USDC balance ${formatUnits(bal, 6)}, allowance ${formatUnits(allow, 6)}`);

  const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC) });
  const need = 2_000_000n; // keep 2 test USDC ready, far above any single bond step
  if (send && bal < need) {
    const tx = await wallet.writeContract({ address: USDC, abi: erc20, functionName: 'mint', args: [account.address, 5_000_000n] });
    await client.waitForTransactionReceipt({ hash: tx });
    console.log(`minted 5 test USDC  ${tx}`);
  }
  if (send && allow < need) {
    const tx = await wallet.writeContract({ address: USDC, abi: erc20, functionName: 'approve', args: [REGISTRY, 5_000_000n] });
    await client.waitForTransactionReceipt({ hash: tx });
    console.log(`approved 5 test USDC  ${tx}`);
  }

  const update = flag('--update');
  const call = update
    ? { functionName: 'updateMiner', args: [BigInt(update), yamlUrl, hash, account.address, MIN_PRICE, intents] }
    : { functionName: 'registerMiner', args: [yamlUrl, hash, account.address, MIN_PRICE, intents] };
  const sim = await client.simulateContract({ address: REGISTRY, abi, account, ...call });
  console.log(`dry run ok, registration id would be ${sim.result}`);
  if (!send) return console.log('not sent (add --send to send it)');
  const tx = await wallet.writeContract(sim.request);
  console.log(`sent     ${tx}`);
  const rc = await client.waitForTransactionReceipt({ hash: tx });
  console.log(`mined in block ${rc.blockNumber}, status ${rc.status}, registration id ${sim.result}`);
}

main().catch((e) => { console.error(scrub(e?.shortMessage ?? e?.message ?? e).split('\n').slice(0, 3).join('\n')); process.exit(1); });
