// Read-only spike (sends nothing). Against real finalized testnet transactions:
//  Q2  hash recomputed locally from GetBlockItems data equals the node's transaction hash
//      (hand serialisation in verifier/src/blockitems.ts, plus web-sdk's AccountTransactionV0
//      round trip as a second, independent path)
//  Q6  GetBlockItems returns signatures by credential index and key index; each signature verifies
//      against the sender's keys and threshold read AT THAT BLOCK; account state at old blocks
//  Q5  memo bytes as stored on chain
//
// Usage: pnpm --filter @mandate/scripts exec tsx spike-readback.ts [--blocks 3000] [--want 3]
import { parseArgs } from 'node:util';
import { AccountAddress, AccountTransactionV0, BlockHash, verifyAccountSignature } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { getBlockAccountTransactions } from '../verifier/src/blockitems.js';

const { values } = parseArgs({ options: { blocks: { type: 'string', default: '3000' }, want: { type: 'string', default: '3' } } });
const node = process.env.CONCORDIUM_NODE ?? 'grpc.testnet.concordium.com:20000';
const [host, port] = node.split(':');
const g = new ConcordiumGRPCNodeClient(host!, Number(port), credentials.createSsl(), { timeout: 30000 });

const want = Number(values.want);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i < 6 && /429|UNAVAILABLE|RESOURCE_EXHAUSTED/.test(String((e as Error).message) + String((e as { code?: string }).code))) { await pause(2000 * 2 ** i); continue; }
      throw e;
    }
  }
}
const cs = await g.getConsensusStatus();
const rows: Record<string, unknown>[] = [];
let memos = 0;
let h = cs.lastFinalizedBlockHeight;
for (let i = 0; i < Number(values.blocks) && (memos < want || rows.length < want); i++, h--) {
  await pause(120);
  const [bh] = await retry(() => g.getBlocksAtHeight(h));
  if (!bh) continue;
  const info = await retry(() => g.getBlockInfo(bh));
  if (info.transactionCount === 0n) continue;
  const blockHex = BlockHash.toHexString(bh);
  const txs = await retry(() => getBlockAccountTransactions(g, blockHex));
  for (const tx of txs) {
    if (tx.payload.kind === 'other') continue;
    if (tx.payload.kind !== 'transferWithMemo' && rows.length >= want) continue;
    const atBlock = await retry(() => g.getAccountInfo(AccountAddress.fromBase58(tx.sender), bh));
    const sigOk = await verifyAccountSignature(tx.signDigest, tx.signature, atBlock);
    // Second path: let web-sdk deserialise and hash the same transaction.
    let sdkHash: string | undefined;
    try {
      const sdkTx = AccountTransactionV0.deserialize(sdkBytes(tx));
      sdkHash = Buffer.from(AccountTransactionV0.getAccountTransactionHash(sdkTx)).toString('hex');
    } catch (e) {
      sdkHash = `error: ${(e as Error).message}`;
    }
    const keysAtBlock = Object.fromEntries(Object.entries(atBlock.accountCredentials).map(([ci, c]) => [ci, {
      threshold: c.value.contents.credentialPublicKeys.threshold,
      keys: Object.keys(c.value.contents.credentialPublicKeys.keys),
    }]));
    rows.push({
      block: blockHex,
      height: String(h),
      index: tx.index,
      tx_hash_node: tx.hashFromNode,
      tx_hash_local: tx.hashLocal,
      tx_hash_sdk: sdkHash,
      hash_equal: tx.hashFromNode === tx.hashLocal && tx.hashLocal === sdkHash,
      sender: tx.sender,
      kind: tx.payload.kind,
      expiry: Number(tx.expiry),
      signature_indexes: Object.fromEntries(Object.entries(tx.signature).map(([c, ks]) => [c, Object.keys(ks)])),
      sender_keys_at_block: keysAtBlock,
      account_threshold_at_block: atBlock.accountThreshold,
      signature_verifies_at_block: sigOk,
      memo_hex: tx.payload.kind === 'transferWithMemo' ? Buffer.from(tx.payload.memo).toString('hex') : undefined,
    });
    if (tx.payload.kind === 'transferWithMemo') memos++;
  }
}

function sdkBytes(tx: Awaited<ReturnType<typeof getBlockAccountTransactions>>[number]): ArrayBuffer {
  // signatures || header || payload, the AccountTransactionV0 wire format without the kind byte.
  // Rebuilt from the same parts; this checks the SDK's parser and hasher, not our serialiser.
  const u8 = (n: number) => Buffer.from([n]);
  const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(n); return b; };
  const creds = Object.keys(tx.signature).map(Number).sort((a, b) => a - b);
  const sig: Buffer[] = [u8(creds.length)];
  for (const c of creds) {
    const ks = Object.keys(tx.signature[c]!).map(Number).sort((a, b) => a - b);
    sig.push(u8(c), u8(ks.length));
    for (const k of ks) { const s = Buffer.from(tx.signature[c]![k]!, 'hex'); sig.push(u8(k), u16(s.length), s); }
  }
  const p = tx.payload;
  const to = (a: string) => Buffer.from(AccountAddress.toBuffer(AccountAddress.fromBase58(a)));
  const payload = p.kind === 'transfer' ? Buffer.concat([u8(3), to(p.to), u64(p.microCcd)])
    : p.kind === 'transferWithMemo' ? Buffer.concat([u8(22), to(p.to), u16(p.memo.length), Buffer.from(p.memo), u64(p.microCcd)])
    : p.kind === 'registerData' ? Buffer.concat([u8(21), u16(p.data.length), Buffer.from(p.data)]) : Buffer.alloc(0);
  const header = Buffer.concat([to(tx.sender), u64(tx.nonce), u64(tx.energy), u32(payload.length), u64(tx.expiry)]);
  const all = Buffer.concat([...sig, header, payload]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length) as ArrayBuffer;
}

// Account state at an old block.
const history: Record<string, unknown> = {};
const first = rows[0];
if (first) {
  const oldHeight = cs.lastFinalizedBlockHeight > 1_300_000n ? cs.lastFinalizedBlockHeight - 1_300_000n : 1n;
  const [oldBlock] = await g.getBlocksAtHeight(oldHeight);
  const bi = await g.getBlockInfo(oldBlock!);
  history.old_block = { height: String(oldHeight), hash: BlockHash.toHexString(oldBlock!), time: bi.blockSlotTime.toISOString() };
  try {
    const ai = await g.getAccountInfo(AccountAddress.fromBase58(first.sender as string), oldBlock!);
    history.sender_at_old_block = { threshold: ai.accountThreshold, credentials: Object.keys(ai.accountCredentials).length };
  } catch (e) {
    history.sender_at_old_block = `not found at that block (${(e as Error).message.slice(0, 120)})`;
  }
  const [early] = await g.getBlocksAtHeight(10n);
  const ebi = await g.getBlockInfo(early!);
  let someAccount: AccountAddress.Type | undefined;
  for await (const a of g.getAccountList(early!)) { someAccount = a; break; }
  history.height_10 = { hash: BlockHash.toHexString(early!), time: ebi.blockSlotTime.toISOString(), first_account: someAccount ? AccountAddress.toBase58(someAccount) : null };
}

console.log(JSON.stringify({ node, at: new Date().toISOString(), last_finalized_height: String(cs.lastFinalizedBlockHeight), transactions: rows, history }, null, 2));
