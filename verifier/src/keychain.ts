// Verify a dstack v1 GetKey signature chain (Dstack-TEE/dstack docs/guest-api-v1.md, "Verifying a chain").
//
//   claim  = LP("dstack-guest-v1-key-claim") || LP(algorithm) || LP(domain) || LP(public_key)
//   link0  = r || s || v  over keccak256(claim), by the app root key (recoverable secp256k1, low-S)
//   link1  = r || s || v  over keccak256("dstack-kms-issued" || ":" || app_id || app_root_pubkey), by the KMS root key
//
// Step 1 of the spec (the KMS root key anchor) must come from a source independent of the agent
// being checked: the DstackKms contract's kmsInfo().k256Pubkey, or a value pinned out of band.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

const N_HALF = secp256k1.Point.CURVE().n >> 1n;

export function lp(x: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + x.length);
  new DataView(out.buffer).setUint32(0, x.length, false);
  out.set(x, 4);
  return out;
}

export function keyClaim(algorithm: 'ed25519' | 'secp256k1', domain: string, publicKey: Uint8Array): Uint8Array {
  return concatBytes(lp(utf8ToBytes('dstack-guest-v1-key-claim')), lp(utf8ToBytes(algorithm)), lp(utf8ToBytes(domain)), lp(publicKey));
}

/** Recover the signer of a 65-byte r||s||v link over `digest`; rejects high-S. Returns SEC1-compressed key. */
export function recoverLink(link: Uint8Array, digest: Uint8Array): Uint8Array {
  if (link.length !== 65) throw new Error(`signature link must be 65 bytes, got ${link.length}`);
  const v = link[64]!;
  if (v > 3) throw new Error(`recovery id ${v} out of range`);
  const sig = secp256k1.Signature.fromBytes(link.subarray(0, 64), 'compact');
  if (sig.s > N_HALF) throw new Error('non-canonical high-S signature');
  return sig.addRecoveryBit(v).recoverPublicKey(digest).toBytes(true);
}

/** Link 0: the app root public key that signed this key's claim. */
export function appRootKeyFromChain(algorithm: 'ed25519' | 'secp256k1', domain: string, publicKey: Uint8Array, link0: Uint8Array): Uint8Array {
  return recoverLink(link0, keccak_256(keyClaim(algorithm, domain, publicKey)));
}

/** Link 1: the KMS root key that issued the app root key to `appId`. */
export function kmsRootKeyFromChain(appId: Uint8Array, appRootPubkey: Uint8Array, link1: Uint8Array): Uint8Array {
  const msg = concatBytes(utf8ToBytes('dstack-kms-issued'), utf8ToBytes(':'), appId, appRootPubkey);
  return recoverLink(link1, keccak_256(msg));
}

export interface ChainCheck {
  appRootPubkey: string;
  kmsRootPubkey: string;
  anchored: boolean;
}

/** Full chain check. `kmsAnchor` is the trusted KMS root key (hex, SEC1 compressed), if known. */
export function verifyKeyChain(p: {
  algorithm: 'ed25519' | 'secp256k1';
  domain: string;
  publicKeyHex: string;
  chainHex: string[];
  appIdHex: string;
  kmsAnchorHex?: string;
}): ChainCheck {
  if (p.chainHex.length !== 2) throw new Error('expected a two-link signature chain');
  const hex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
  const root = appRootKeyFromChain(p.algorithm, p.domain, hex(p.publicKeyHex), hex(p.chainHex[0]!));
  const kms = kmsRootKeyFromChain(hex(p.appIdHex), root, hex(p.chainHex[1]!));
  const kmsHex = Buffer.from(kms).toString('hex');
  if (p.kmsAnchorHex !== undefined && p.kmsAnchorHex !== kmsHex) {
    throw new Error(`KMS root key ${kmsHex} is not the trusted anchor ${p.kmsAnchorHex}`);
  }
  return { appRootPubkey: Buffer.from(root).toString('hex'), kmsRootPubkey: kmsHex, anchored: p.kmsAnchorHex !== undefined };
}
