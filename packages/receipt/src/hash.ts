import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { assertHex, hexToBytes, jcs, toHex } from './encoding.js';
import type { Mandate, PurchaseRecord, Quote } from './types.js';
import { validateMandate, validatePurchaseRecord, validateQuote } from './validate.js';

/** Domain prefixes. Hash input = prefix bytes || 0x00 || payload. */
export const DOMAIN = {
  mandate: 'mandate/v1/mandate',
  quote: 'mandate/v1/quote',
  purchase: 'mandate/v1/purchase',
  receipt: 'mandate/v1/receipt',
  attest: 'mandate/v1/attest',
} as const;
export type Domain = (typeof DOMAIN)[keyof typeof DOMAIN];

/** prefix bytes || 0x00 || payload */
export function domainSeparated(domain: string, payload: Uint8Array): Uint8Array {
  return concatBytes(utf8ToBytes(domain), new Uint8Array([0]), payload);
}

/** SHA-256 over (domain, 0x00, JCS(value)). Returns raw bytes. */
export function domainHashBytes(domain: Domain, value: unknown): Uint8Array {
  return sha256(domainSeparated(domain, jcs(value)));
}

/** SHA-256 over (domain, 0x00, JCS(value)) as lowercase hex. */
export function domainHash(domain: Domain, value: unknown): string {
  return toHex(domainHashBytes(domain, value));
}

export function mandateId(m: Mandate): string {
  validateMandate(m);
  return domainHash(DOMAIN.mandate, m);
}

export function quoteId(q: Quote): string {
  validateQuote(q);
  return domainHash(DOMAIN.quote, q);
}

export function purchaseId(p: PurchaseRecord): string {
  validatePurchaseRecord(p);
  return domainHash(DOMAIN.purchase, p);
}

export function receiptId(r: unknown): string {
  return domainHash(DOMAIN.receipt, r);
}

/**
 * Report data for the per-purchase attestation:
 * SHA-512 over ("mandate/v1/attest", 0x00, purchase_id[32], tx_hash[32], spend_key[32]).
 *
 * 64 bytes, which is exactly the dstack v1 `Attest` maximum (`report_data` up to 64 bytes,
 * zero-padded on the right; more is an error). See docs/guest-api-v1.md "Attestation".
 */
export function reportData(purchaseIdHex: string, txHashHex: string, spendKeyHex: string): Uint8Array {
  assertHex(purchaseIdHex, 'purchase_id', 32);
  assertHex(txHashHex, 'tx_hash', 32);
  assertHex(spendKeyHex, 'spend_key', 32);
  const payload = concatBytes(hexToBytes(purchaseIdHex), hexToBytes(txHashHex), hexToBytes(spendKeyHex));
  return sha512(domainSeparated(DOMAIN.attest, payload));
}

export const REPORT_DATA_MAX_BYTES = 64;

/** Payload of the run-1 stand-in reservation: purchase_id || tx_hash, 64 bytes. */
export function reservationStandinData(purchaseIdHex: string, txHashHex: string): Uint8Array {
  assertHex(purchaseIdHex, 'purchase_id', 32);
  assertHex(txHashHex, 'tx_hash', 32);
  return concatBytes(hexToBytes(purchaseIdHex), hexToBytes(txHashHex));
}

export function parseReservationStandinData(data: Uint8Array): { purchaseId: string; txHash: string } {
  if (data.length !== 64) throw new Error(`reservation data must be 64 bytes, got ${data.length}`);
  return { purchaseId: toHex(data.subarray(0, 32)), txHash: toHex(data.subarray(32, 64)) };
}
