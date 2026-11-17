import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { AccountAddress, BlockHash, type AccountInfo } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

export function grpc(): ConcordiumGRPCNodeClient {
  const node = process.env.CONCORDIUM_NODE ?? 'grpc.testnet.concordium.com:20000';
  const [host, port] = node.split(':');
  return new ConcordiumGRPCNodeClient(host!, Number(port ?? 20000), credentials.createSsl(), { timeout: 30000 });
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

export interface EnforcerKeysView {
  spend: { domain: string; public_key: string };
  control: { domain: string; public_key: string };
  app_id: string;
  app_name: string;
  compose_hash: string;
  os_image_hash: string;
  agent_version: { version: string; rev: string };
}

export async function fetchEnforcerKeys(urlOrFile: string): Promise<EnforcerKeysView> {
  if (/^https?:\/\//.test(urlOrFile)) {
    const r = await fetch(new URL('/keys', urlOrFile));
    if (!r.ok) throw new Error(`GET /keys: HTTP ${r.status}`);
    return (await r.json()) as EnforcerKeysView;
  }
  return readJson<EnforcerKeysView>(urlOrFile);
}

/** Credential 0 of an account: its credential id, keys and threshold, at the last finalized block. */
export async function credential0(address: string, block?: string): Promise<{ credId: string; keys: Record<string, string>; threshold: number; accountThreshold: number; block: string; info: AccountInfo }> {
  const g = grpc();
  const bh = block ? BlockHash.fromHexString(block) : (await g.getConsensusStatus()).lastFinalizedBlock;
  const info = await g.getAccountInfo(AccountAddress.fromBase58(address), bh);
  const c0 = info.accountCredentials[0];
  if (!c0) throw new Error(`${address} has no credential 0`);
  const v = c0.value;
  const credId = v.type === 'initial' ? v.contents.regId : v.contents.credId;
  const pk = v.contents.credentialPublicKeys;
  const keys = Object.fromEntries(Object.entries(pk.keys).map(([i, k]) => [i, k?.verifyKey ?? '?']));
  return { credId, keys, threshold: pk.threshold, accountThreshold: info.accountThreshold, block: BlockHash.toHexString(bh), info };
}
