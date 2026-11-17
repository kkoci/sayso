import { assertHex, hexToBytes, toHex } from './encoding.js';

/** Concordium transfer memo limit. */
export const MEMO_MAX_BYTES = 256;

/**
 * Memo = the 32 raw bytes of purchase_id, CBOR-encoded as a byte string (spec "Encoding rules").
 * CBOR major type 2, length 32 needs a one-byte length: 0x58 0x20 || 32 bytes = 34 bytes.
 */
export function encodePurchaseMemo(purchaseIdHex: string): Uint8Array {
  assertHex(purchaseIdHex, 'purchase_id', 32);
  const out = new Uint8Array(34);
  out[0] = 0x58;
  out[1] = 0x20;
  out.set(hexToBytes(purchaseIdHex), 2);
  return out;
}

/** Strict inverse of encodePurchaseMemo. Returns purchase_id hex, or throws. */
export function decodePurchaseMemo(memo: Uint8Array): string {
  if (memo.length !== 34 || memo[0] !== 0x58 || memo[1] !== 0x20) {
    throw new Error('memo is not a CBOR byte string of exactly 32 bytes');
  }
  return toHex(memo.subarray(2));
}
