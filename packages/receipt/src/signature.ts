import { assertHex, hexToBytes } from './encoding.js';

/**
 * Signatures on the mandate (by the principal) and the quote (by the shop), spec v1.2 "Encoding
 * rules": a Concordium account message signature (`signMessage`) where the message is the 32 raw
 * bytes of `mandate_id` or `quote_id`.
 *
 * `signMessage` (web-sdk and the browser wallet) signs SHA-256(account address || 8 zero bytes ||
 * message) with the account's keys, so a message signature can never be a transaction signature.
 * The signature is the wallet's map: credential index -> key index -> signature hex.
 * Verify with web-sdk `verifyMessageSignature(idSignMessage(id), signature, accountInfo)`, using
 * the account's keys as of the block the spec names for that check.
 */
export function idSignMessage(idHex: string): Uint8Array {
  assertHex(idHex, 'id', 32);
  return hexToBytes(idHex);
}

/**
 * Concordium type schema for a 32-byte array: ByteArray tag 0x1e followed by the length 32 as a
 * little-endian u32. The browser wallet uses it only to display the message; it signs `data`.
 */
export const ID_SIGN_SCHEMA_BASE64 = 'HiAAAAA=';

/**
 * Argument for the browser wallet's `signMessage(account, message)`. A plain string would be
 * signed as its UTF-8 bytes; the `{ data, schema }` form makes the wallet sign the raw bytes of
 * `data` (concordium-browser-wallet, popup/pages/SignMessage: `Buffer.from(message.data, 'hex')`).
 */
export function walletSignMessageObject(idHex: string): { data: string; schema: string } {
  assertHex(idHex, 'id', 32);
  return { data: idHex, schema: ID_SIGN_SCHEMA_BASE64 };
}

/**
 * What the principal signs to stop a mandate (Sayso's "Stop my agent"). A plain-text wallet
 * message, so the wallet shows the person what they are signing, and it can never be confused with
 * the mandate signature (which is over the 32 raw bytes of mandate_id). Not a domain hash: nothing
 * in the receipt is computed from it.
 */
export function revokeMessage(mandateIdHex: string): string {
  assertHex(mandateIdHex, 'mandate_id', 32);
  return `Sayso: stop permission ${mandateIdHex}`;
}

/**
 * What the principal signs to allow one purchase over the limit ("Allow this once"). Bound to the
 * exact quote (quote_id already commits to the mandate, shop, item and amount) and, spelled out so
 * the wallet shows it, the amount in the token's smallest unit. Usable once: the purchase it allows
 * has one purchase_id, and a purchase_id is paid once.
 */
export function approvalMessage(quoteIdHex: string, amount: string): string {
  assertHex(quoteIdHex, 'quote_id', 32);
  if (!/^(?:0|[1-9][0-9]*)$/.test(amount)) throw new Error('amount: expected a decimal string');
  return `Sayso: allow once, quote ${quoteIdHex}, amount ${amount}`;
}
