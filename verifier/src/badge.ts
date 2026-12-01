// Spec check 3, the agent badge: the mandate's `agent` is a CIS-8004 Agent Registry badge, as a
// CAIP-19 id `ccd:<chain>/cis-2:<token address>`. As of the reservation block the badge must exist,
// be Active (not revoked), and be owned by the mandate's principal. The receipt must bundle the
// agent card as it was at reservation, and SHA-256 of its bytes must equal the badge's
// metadata_hash on chain. A receipt without the card fails. Browser-safe.
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes } from '@noble/hashes/utils.js';
import { toHex } from '@mandate/receipt';

/** Testnet registry, from SPIKES "Spike 4" (checked on our node). */
export const TESTNET_REGISTRY = { index: 12802n, subindex: 0n };

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function b58decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error('not base58');
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch === '1') bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}

function b58encode(b: Uint8Array): string {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x === 0) s = '1' + s; else break; }
  return s;
}

const checksum = (b: Uint8Array) => sha256(sha256(b)).subarray(0, 4);

function leb128(n: bigint): Uint8Array {
  const out: number[] = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    out.push(byte);
  } while (n > 0n);
  return Uint8Array.from(out);
}

function readLeb128(b: Uint8Array, at: number): [bigint, number] {
  let n = 0n;
  let shift = 0n;
  for (let i = at; i < b.length; i++) {
    n |= BigInt(b[i]! & 0x7f) << shift;
    if ((b[i]! & 0x80) === 0) return [n, i + 1];
    shift += 7n;
  }
  throw new Error('bad LEB128');
}

export interface BadgeId {
  /** CAIP-2 chain reference: first 32 hex characters of the genesis block hash. */
  chain: string;
  contract: { index: bigint; subindex: bigint };
  /** CIS-2 token id bytes, hex (u64 little-endian for the registry). */
  tokenIdHex: string;
}

/** Parse `ccd:<chain>/cis-2:<base58check token address>`. Null if it isn't one. */
export function parseBadgeId(agent: string): BadgeId | null {
  const m = /^ccd:([0-9a-f]{32})\/cis-2:([1-9A-HJ-NP-Za-km-z]+)$/.exec(agent);
  if (!m) return null;
  try {
    const raw = b58decode(m[2]!);
    if (raw.length < 6) return null;
    const body = raw.subarray(0, raw.length - 4);
    if (toHex(checksum(body)) !== toHex(raw.subarray(raw.length - 4))) return null;
    if (body[0] !== 0x02) return null;
    const [index, a] = readLeb128(body, 1);
    const [subindex, b] = readLeb128(body, a);
    return { chain: m[1]!, contract: { index, subindex }, tokenIdHex: toHex(body.subarray(b)) };
  } catch {
    return null;
  }
}

/** The CAIP-19 badge id for a registry token (u64 token id), e.g. for a freshly minted badge. */
export function badgeId(genesisHex: string, tokenId: bigint, contract = TESTNET_REGISTRY): string {
  const t = new Uint8Array(8);
  new DataView(t.buffer).setBigUint64(0, tokenId, true);
  const body = concatBytes(Uint8Array.of(0x02), leb128(contract.index), leb128(contract.subindex), t);
  return `ccd:${genesisHex.slice(0, 32)}/cis-2:${b58encode(concatBytes(body, checksum(body)))}`;
}

/** What `CIS-8004.agentOf` says about a badge, normalised. */
export interface AgentRecord {
  owner: string;
  status: string;
  revokedAt: string | null;
  /** SHA-256 of the agent card, hex; null if none was registered. */
  metadataHash: string | null;
  agentUri: string | null;
  registeredAt: string | null;
}

export interface BadgeChain {
  /** `CIS-8004.agentOf(token)` on `contract` as of `block`; null if no such badge. */
  agentOf(contract: { index: bigint; subindex: bigint }, tokenIdHex: string, block: string): Promise<AgentRecord | null>;
}

export type BadgeResult = { ok: true; detail: string; badge: BadgeId; record: AgentRecord } | { ok: false; reason: string };

export async function checkBadge(
  p: { agent: string; principal: string; network: string; agentCardB64: string; block: string },
  chain: BadgeChain,
): Promise<BadgeResult> {
  const badge = parseBadgeId(p.agent);
  if (!badge) return { ok: false, reason: 'the agent named in the permission is not a registry badge id' };
  if (badge.chain !== p.network.slice(0, 32)) return { ok: false, reason: 'the badge is on a different chain than the permission' };
  const rec = await chain.agentOf(badge.contract, badge.tokenIdHex, p.block);
  if (!rec) return { ok: false, reason: 'no such badge in the agent registry at the purchase' };
  if (rec.status !== 'Active' || rec.revokedAt) return { ok: false, reason: `the badge was ${rec.status.toLowerCase()} at the purchase` };
  if (rec.owner !== p.principal) return { ok: false, reason: `the badge belonged to ${rec.owner}, not the permission's principal` };
  if (!p.agentCardB64) return { ok: false, reason: "the receipt doesn't include the agent card, so it can't be matched to the badge" };
  if (!rec.metadataHash) return { ok: false, reason: 'the badge has no agent card hash on chain to match the bundled card against' };
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(p.agentCardB64), (c) => c.charCodeAt(0));
  } catch {
    return { ok: false, reason: 'the bundled agent card is not valid base64' };
  }
  if (toHex(sha256(bytes)) !== rec.metadataHash) return { ok: false, reason: "the bundled agent card does not match the badge's hash" };
  return { ok: true, badge, record: rec, detail: 'badge active and owned by the principal at the reservation block; bundled agent card matches the badge' };
}
