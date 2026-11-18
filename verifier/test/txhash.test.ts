// Regression: the transaction hash rule, pinned to a real finalized testnet transaction
// (public chain data, read with GetBlockItems on 17 Nov 2026).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AccountTransactionV0, Transaction } from '@concordium/web-sdk';

interface Fx { tx_hash: string; sender: string; nonce: string; energy: string; expiry: string; signatures: Record<string, Record<string, string>>; raw_payload: string }
const txs = JSON.parse(readFileSync(new URL('./fixtures/testnet-txs.json', import.meta.url), 'utf8')) as Fx[];

function parts(t: Fx) {
  const u8 = (n: number) => Buffer.from([n]);
  const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const u64 = (n: string) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
  const payload = Buffer.from(t.raw_payload, 'hex');
  const header = Buffer.concat([Buffer.from(t.sender, 'hex'), u64(t.nonce), u64(t.energy), u32(payload.length), u64(t.expiry)]);
  const creds = Object.keys(t.signatures).map(Number).sort((a, b) => a - b);
  const sig: Buffer[] = [u8(creds.length)];
  for (const c of creds) {
    const ks = Object.keys(t.signatures[c]!).map(Number).sort((a, b) => a - b);
    sig.push(u8(c), u8(ks.length));
    for (const k of ks) { const s = Buffer.from(t.signatures[c]![k]!, 'hex'); sig.push(u8(k), u16(s.length), s); }
  }
  return { sig: Buffer.concat(sig), header, payload };
}
const sha = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('web-sdk version', () => {
  it('is exactly 12.0.2 (the hash workaround and the tests below are written against it)', () => {
    const pkg = JSON.parse(readFileSync(new URL('../node_modules/@concordium/web-sdk/package.json', import.meta.url), 'utf8')) as { version: string };
    expect(pkg.version).toBe('12.0.2');
  });
});

describe('transaction hash = SHA-256(0x00 || signatures || header || payload)', () => {
  for (const t of txs) {
    it(`matches the node for ${t.tx_hash.slice(0, 16)}…`, () => {
      const { sig, header, payload } = parts(t);
      expect(sha(Buffer.concat([Buffer.from([0]), sig, header, payload]))).toBe(t.tx_hash);
    });

    it('web-sdk Transaction.serializeBlockItem hashes to the node hash; web-sdk 12.0.2 getAccountTransactionHash does not', () => {
      const { sig, header, payload } = parts(t);
      const bytes = Buffer.concat([sig, header, payload]);
      const tx = AccountTransactionV0.deserialize(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer);
      expect(sha(Transaction.serializeBlockItem(tx))).toBe(t.tx_hash);
      expect(Buffer.from(AccountTransactionV0.getAccountTransactionHash(tx)).toString('hex')).not.toBe(t.tx_hash);
    });
  }
});
