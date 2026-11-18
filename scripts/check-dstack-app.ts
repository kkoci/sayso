// Read-only: the public record of which code may get the enclave keys (spec v1.2, "Public record of
// allowed code"). For a Phala Onchain-KMS app on Base, read its DstackApp contract: owner, whether a
// compose hash is allowed now, the implementation behind the proxy, and the full event history
// (ComposeHashAdded/Removed, UpgradesDisabled, OwnershipTransferred, Upgraded, devices).
//
// No keys, no transactions: only eth_call, eth_getCode, eth_getStorageAt, eth_getLogs.
//
//   tsx check-dstack-app.ts --app 0x<DstackApp address> [--compose-hash <hex>] [--from-block N]
//       [--rpc https://mainnet.base.org] [--out ../out/phase5/dstack-app.json]
//
// --from-block defaults to the block the proxy was created in (found by bisecting eth_getCode).
import { parseArgs } from 'node:util';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { writeJson } from './lib.js';

const { values } = parseArgs({
  options: {
    app: { type: 'string' },
    'compose-hash': { type: 'string' },
    'from-block': { type: 'string' },
    rpc: { type: 'string', default: process.env.BASE_RPC_URL ?? 'https://mainnet.base.org' },
    chunk: { type: 'string', default: '9000' },
    out: { type: 'string' },
  },
});
if (!values.app || !/^0x[0-9a-fA-F]{40}$/.test(values.app)) throw new Error('--app 0x<40 hex> required');
const APP = values.app.toLowerCase();
const RPC = values.rpc!;
const BASE_CHAIN_ID = 8453;
// Phala's KmsAuth on Base (docs: "Cloud vs Onchain KMS"). Only used to label the factory event.
const PHALA_KMSAUTH_BASE = '0x2f83172a49584c017f2b256f0fb2dca14126ba9c';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const wait = lastCall + 250 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const body = (await r.json().catch(() => ({ error: { message: `HTTP ${r.status}` } }))) as { result?: T; error?: { code?: number; message: string } };
    if (body.error) {
      const limited = r.status === 429 || /limit|rate|too many/i.test(body.error.message);
      if (limited && attempt < 8) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new Error(`${method}: ${body.error.message}`);
    }
    return body.result as T;
  }
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const id = (sig: string) => '0x' + hex(keccak_256(new TextEncoder().encode(sig)));
const sel = (sig: string) => id(sig).slice(0, 10);
const word = (h: string) => h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const addrOf = (w: string) => '0x' + word(w).slice(24);
const call = (sig: string, args = '') => rpc<string>('eth_call', [{ to: APP, data: sel(sig) + args }, 'latest']);
const blockHex = (n: number) => '0x' + n.toString(16);

const EVENTS: Record<string, string> = {};
for (const e of [
  'ComposeHashAdded(bytes32)', 'ComposeHashRemoved(bytes32)', 'DeviceAdded(bytes32)', 'DeviceRemoved(bytes32)',
  'AllowAnyDeviceSet(bool)', 'UpgradesDisabled()', 'OwnershipTransferred(address,address)', 'Upgraded(address)',
  'Initialized(uint64)', 'Initialized(uint8)',
  // Newer DstackApp versions (dstack master) also emit these; Phala's Base implementation v2 does not.
  'PolicyChanged(address,bytes32,bytes32,bool)', 'EpochPolicyChanged(bytes32,bytes32,uint256,bool)', 'AppEpochAdvanced(uint256)',
]) EVENTS[id(e)] = e;

async function deployBlock(head: number): Promise<number> {
  const has = async (n: number) => (await rpc<string>('eth_getCode', [APP, blockHex(n)])) !== '0x';
  if (!(await has(head))) throw new Error(`no contract at ${APP} on this chain`);
  let lo = 0, hi = head; // invariant: no code at lo (or lo = 0), code at hi
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await has(mid)) hi = mid; else lo = mid;
  }
  return hi;
}

async function main() {
  const chainId = parseInt(await rpc<string>('eth_chainId', []), 16);
  if (chainId !== BASE_CHAIN_ID) console.warn(`WARNING: chain id ${chainId}, not Base mainnet (${BASE_CHAIN_ID})`);
  const head = parseInt(await rpc<string>('eth_blockNumber', []), 16);

  const implSlot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'; // EIP-1967
  const impl = addrOf(await rpc<string>('eth_getStorageAt', [APP, implSlot, 'latest']));
  const owner = addrOf(await call('owner()'));
  const version = parseInt(await rpc<string>('eth_call', [{ to: impl, data: sel('version()') }, 'latest']).catch(() => '0x0'), 16);
  const supports = async (iface: string) => BigInt(await call('supportsInterface(bytes4)', iface.slice(2).padEnd(64, '0')).catch(() => '0x0')) === 1n;
  const epochs = await supports('0x8c0524c4');
  const allowAnyDevice = BigInt(await call('allowAnyDevice()').catch(() => '0x0')) === 1n;
  // KMS root public key (secp256k1, compressed) as published by Phala's KmsAuth: the anchor for
  // the /keys signature chain (verifier/src/keychain.ts kmsRootKeyFromChain must recover this).
  const kmsInfo = await rpc<string>('eth_call', [{ to: PHALA_KMSAUTH_BASE, data: sel('kmsInfo()') }, 'latest']);
  const kb = Buffer.from(kmsInfo.slice(2), 'hex');
  const o0 = Number(kb.readBigUInt64BE(24));
  const kmsRootK256 = kb.subarray(o0 + 32, o0 + 32 + Number(kb.readBigUInt64BE(o0 + 24))).toString('hex');
  let composeAllowed: boolean | undefined;
  if (values['compose-hash']) {
    composeAllowed = BigInt(await call('allowedComposeHashes(bytes32)', word(values['compose-hash']))) === 1n;
  }

  let from: number;
  try {
    from = values['from-block'] ? Number(values['from-block']) : await deployBlock(head);
  } catch (e) {
    throw new Error(`could not find the deploy block (${(e as Error).message}). This RPC may not serve historical state; pass --from-block <block of the deployAndRegisterApp transaction>`);
  }
  const chunk = Number(values.chunk);
  const logs: { block: number; tx: string; event: string; args: string[] }[] = [];
  for (let start = from; start <= head; start += chunk) {
    const end = Math.min(head, start + chunk - 1);
    const got = await rpc<{ blockNumber: string; transactionHash: string; topics: string[]; data: string }[]>('eth_getLogs', [
      { address: APP, fromBlock: blockHex(start), toBlock: blockHex(end) },
    ]);
    for (const l of got) {
      const ev = EVENTS[l.topics[0]!] ?? `unknown ${l.topics[0]}`;
      const data = l.data.replace(/^0x/, '');
      const args = [...l.topics.slice(1).map(word), ...(data.match(/.{64}/g) ?? [])];
      logs.push({ block: parseInt(l.blockNumber, 16), tx: l.transactionHash, event: ev, args });
    }
  }

  // Rebuild the allow-list from events alone and compare with the live contract state.
  const allowed = new Set<string>();
  let upgradesDisabled = false;
  for (const l of logs) {
    if (l.event === 'ComposeHashAdded(bytes32)') allowed.add(l.args[0]!);
    if (l.event === 'ComposeHashRemoved(bytes32)') allowed.delete(l.args[0]!);
    if (l.event === 'UpgradesDisabled()') upgradesDisabled = true;
  }
  const liveChecks: Record<string, boolean> = {};
  for (const h of allowed) liveChecks[h] = BigInt(await call('allowedComposeHashes(bytes32)', h)) === 1n;

  const report = {
    rpc: RPC, chain_id: chainId, head, app: APP, implementation: impl, implementation_version: version,
    app_epochs_supported: epochs, kms_root_k256: kmsRootK256, owner, allow_any_device: allowAnyDevice, from_block: from,
    compose_hash_checked: values['compose-hash'] ?? null, compose_hash_allowed_now: composeAllowed ?? null,
    upgrades_disabled: upgradesDisabled,
    allowed_compose_hashes_from_events: [...allowed],
    events_agree_with_state: Object.values(liveChecks).every(Boolean),
    events: logs,
    note: `factory ${PHALA_KMSAUTH_BASE}; history rebuilt from eth_getLogs over [${from}, ${head}]`,
  };
  console.log(JSON.stringify({ ...report, events: `${logs.length} events` }, null, 2));
  const isAddrEvent = (e: string) => e.startsWith('OwnershipTransferred(') || e.startsWith('Upgraded(');
  for (const l of logs) console.log(`${l.block} ${l.event} ${l.args.map((a) => (isAddrEvent(l.event) ? addrOf(a) : a)).join(' ')} tx ${l.tx}`);
  if (values.out) writeJson(values.out, report);
}

await main();
