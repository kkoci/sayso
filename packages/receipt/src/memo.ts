import { assertHex } from './encoding.js';

/** Concordium transfer memo limit. */
export const MEMO_MAX_BYTES = 256;

/** Memo length: CBOR text-string header (2 bytes) + 64 ASCII hex characters. */
export const PURCHASE_MEMO_BYTES = 66;

/**
 * Memo = purchase_id as 64 lowercase hex characters, CBOR-encoded as a text string
 * (spec v1.2 "Encoding rules"). CBOR major type 3 with a one-byte length: 0x78 0x40 || 64 ASCII
 * bytes = 66 bytes. CCDScan decodes CBOR text strings and shows them as plain text (SPIKES.md Q5).
 */
export function encodePurchaseMemo(purchaseIdHex: string): Uint8Array {
  assertHex(purchaseIdHex, 'purchase_id', 32);
  const out = new Uint8Array(PURCHASE_MEMO_BYTES);
  out[0] = 0x78;
  out[1] = 0x40;
  for (let i = 0; i < 64; i++) out[2 + i] = purchaseIdHex.charCodeAt(i);
  return out;
}

/**
 * Strict inverse of encodePurchaseMemo. Returns purchase_id hex, or throws.
 * Only the exact canonical form is accepted: no other CBOR length encoding, no uppercase hex,
 * no byte-string form (the v1.1 encoding), no trailing bytes.
 */
export function decodePurchaseMemo(memo: Uint8Array): string {
  if (memo.length !== PURCHASE_MEMO_BYTES || memo[0] !== 0x78 || memo[1] !== 0x40) {
    throw new Error('memo is not a CBOR text string of exactly 64 characters');
  }
  let s = '';
  for (let i = 2; i < memo.length; i++) s += String.fromCharCode(memo[i]!);
  if (!/^[0-9a-f]{64}$/.test(s)) throw new Error('memo text is not 64 lowercase hex characters');
  return s;
}
