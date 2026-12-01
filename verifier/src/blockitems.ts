// GetBlockItems reader. web-sdk 12's ConcordiumGRPCClient does not wrap GetBlockItems, so this
// calls the generated QueriesClient it holds. It returns, for each account transaction in a block,
// the signatures by credential index and key index, the header, the decoded payload for the kinds
// we care about, and the transaction hash recomputed locally from those parts.
//
// Hash = SHA-256(0x00 block-item kind || signatures || header || payload), serialised by hand here
// (independently of web-sdk's builder, which the enforcer uses), and compared to the node's hash.
import { Buffer } from 'buffer';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { AccountAddress, BlockHash, type AccountTransactionSignature, type ConcordiumGRPCClient } from '@concordium/web-sdk';

export type ChainPayload =
  | { kind: 'transfer'; to: string; microCcd: bigint }
  | { kind: 'transferWithMemo'; to: string; microCcd: bigint; memo: Uint8Array }
  | { kind: 'registerData'; data: Uint8Array }
  | { kind: 'other'; oneofKind: string | undefined };

export interface ChainTx {
  /** Position in the block (order of GetBlockItems). */
  index: number;
  /**
   * Block item kind as the node reports it. Only "accountTransaction" (a plain v0 account
   * transaction) is decoded. Anything else, including sponsored `accountTransactionV1` items,
   * is listed with an empty sender, no signatures and payload kind "other", so a check that
   * points at it fails with a clear reason instead of a position mismatch (spec v1.2, Q9.12).
   */
  blockItemKind: string;
  hashFromNode: string;
  hashLocal: string;
  sender: string;
  nonce: bigint;
  energy: bigint;
  expiry: bigint;
  /** credential index -> key index -> signature hex. */
  signature: AccountTransactionSignature;
  /** Header || payload digest that was signed (SHA-256), for signature checks. */
  signDigest: Uint8Array;
  payload: ChainPayload;
}

interface RawClient {
  getBlockItems(input: unknown): { responses: AsyncIterable<RawBlockItem> };
}
interface RawBlockItem {
  hash?: { value: Uint8Array };
  blockItem: { oneofKind: string | undefined; accountTransaction?: RawAccountTx };
}
interface RawAccountTx {
  signature?: { signatures: Record<number, { signatures: Record<number, { value: Uint8Array }> }> };
  header?: { sender?: { value: Uint8Array }; sequenceNumber?: { value: bigint }; energyAmount?: { value: bigint }; expiry?: { value: bigint } };
  payload?: { payload: { oneofKind: string | undefined; [k: string]: unknown } };
}

const u8 = (n: number) => Buffer.from([n]);
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(n); return b; };
// Copy into a fresh ArrayBuffer (Buffer.slice is a view on a shared pool, not a copy).
const ab = (u: Uint8Array): ArrayBuffer => new Uint8Array(u).buffer as ArrayBuffer;
const sha256 = (...parts: Uint8Array[]) => Buffer.from(nobleSha256(Buffer.concat(parts)));

function serializeSignatures(sig: AccountTransactionSignature): Buffer {
  const creds = Object.keys(sig).map(Number).sort((a, b) => a - b);
  const parts: Buffer[] = [u8(creds.length)];
  for (const c of creds) {
    const keys = Object.keys(sig[c]!).map(Number).sort((a, b) => a - b);
    parts.push(u8(c), u8(keys.length));
    for (const k of keys) {
      const s = Buffer.from(sig[c]![k]!, 'hex');
      parts.push(u8(k), u16(s.length), s);
    }
  }
  return Buffer.concat(parts);
}

/** Decode transfer (tag 3), transferWithMemo (22) and registerData (21) from raw payload bytes. */
export function decodeRawPayload(b: Buffer): ChainPayload {
  try {
    const tag = b[0];
    const addr = (o: number) => AccountAddress.toBase58(AccountAddress.fromBuffer(ab(b.subarray(o, o + 32))));
    if (tag === 3 && b.length === 41) return { kind: 'transfer', to: addr(1), microCcd: b.readBigUInt64BE(33) };
    if (tag === 22) {
      const len = b.readUInt16BE(33);
      if (b.length !== 35 + len + 8) throw new Error('bad length');
      return { kind: 'transferWithMemo', to: addr(1), memo: Uint8Array.from(b.subarray(35, 35 + len)), microCcd: b.readBigUInt64BE(35 + len) };
    }
    if (tag === 21) {
      const len = b.readUInt16BE(1);
      if (b.length !== 3 + len) throw new Error('bad length');
      return { kind: 'registerData', data: Uint8Array.from(b.subarray(3, 3 + len)) };
    }
    return { kind: 'other', oneofKind: `raw:${tag}` };
  } catch {
    return { kind: 'other', oneofKind: 'raw:malformed' };
  }
}

function serializePayload(p: { oneofKind: string | undefined; [k: string]: unknown }): { bytes: Buffer | null; decoded: ChainPayload } {
  switch (p.oneofKind) {
    case 'rawPayload': {
      // The public node (10.0.x) returns payloads as raw bytes; decode the kinds we use.
      const b = Buffer.from(p.rawPayload as Uint8Array);
      return { bytes: b, decoded: decodeRawPayload(b) };
    }
    case 'transfer': {
      const t = p.transfer as { amount: { value: bigint }; receiver: { value: Uint8Array } };
      return {
        bytes: Buffer.concat([u8(3), Buffer.from(t.receiver.value), u64(t.amount.value)]),
        decoded: { kind: 'transfer', to: AccountAddress.toBase58(AccountAddress.fromBuffer(ab(t.receiver.value))), microCcd: t.amount.value },
      };
    }
    case 'transferWithMemo': {
      const t = p.transferWithMemo as { amount: { value: bigint }; receiver: { value: Uint8Array }; memo: { value: Uint8Array } };
      return {
        bytes: Buffer.concat([u8(22), Buffer.from(t.receiver.value), u16(t.memo.value.length), Buffer.from(t.memo.value), u64(t.amount.value)]),
        decoded: { kind: 'transferWithMemo', to: AccountAddress.toBase58(AccountAddress.fromBuffer(ab(t.receiver.value))), microCcd: t.amount.value, memo: Uint8Array.from(t.memo.value) },
      };
    }
    case 'registerData': {
      const d = (p.registerData as { value: Uint8Array }).value;
      return { bytes: Buffer.concat([u8(21), u16(d.length), Buffer.from(d)]), decoded: { kind: 'registerData', data: Uint8Array.from(d) } };
    }
    default:
      return { bytes: null, decoded: { kind: 'other', oneofKind: p.oneofKind } };
  }
}

export async function getBlockAccountTransactions(grpc: ConcordiumGRPCClient, blockHashHex: string): Promise<ChainTx[]> {
  const raw = (grpc as unknown as { client: RawClient }).client;
  const input = { blockHashInput: { oneofKind: 'given', given: { value: BlockHash.toBuffer(BlockHash.fromHexString(blockHashHex)) } } };
  const out: ChainTx[] = [];
  let index = 0;
  for await (const item of raw.getBlockItems(input).responses) {
    const i = index++;
    const kind = item.blockItem.oneofKind ?? 'unknown';
    if (kind !== 'accountTransaction' || !item.blockItem.accountTransaction) {
      out.push({
        index: i, blockItemKind: kind, hashFromNode: Buffer.from(item.hash!.value).toString('hex'), hashLocal: '',
        sender: '', nonce: 0n, energy: 0n, expiry: 0n, signature: {}, signDigest: new Uint8Array(),
        payload: { kind: 'other', oneofKind: kind },
      });
      continue;
    }
    const tx = item.blockItem.accountTransaction;
    const h = tx.header!;
    const signature: AccountTransactionSignature = {};
    for (const [c, m] of Object.entries(tx.signature?.signatures ?? {})) {
      signature[Number(c)] = Object.fromEntries(Object.entries(m.signatures).map(([k, s]) => [Number(k), Buffer.from(s.value).toString('hex')]));
    }
    const { bytes, decoded } = serializePayload(tx.payload!.payload);
    let hashLocal = '';
    let signDigest = new Uint8Array();
    if (bytes) {
      const header = Buffer.concat([Buffer.from(h.sender!.value), u64(h.sequenceNumber!.value), u64(h.energyAmount!.value), u32(bytes.length), u64(h.expiry!.value)]);
      hashLocal = sha256(u8(0), serializeSignatures(signature), header, bytes).toString('hex');
      signDigest = Uint8Array.from(sha256(header, bytes));
    }
    out.push({
      index: i,
      blockItemKind: kind,
      hashFromNode: Buffer.from(item.hash!.value).toString('hex'),
      hashLocal,
      sender: AccountAddress.toBase58(AccountAddress.fromBuffer(ab(h.sender!.value))),
      nonce: h.sequenceNumber!.value,
      energy: h.energyAmount!.value,
      expiry: h.expiry!.value,
      signature,
      signDigest,
      payload: decoded,
    });
  }
  return out;
}
