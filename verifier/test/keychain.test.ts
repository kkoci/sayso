import { existsSync, readFileSync } from 'node:fs';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { describe, expect, it } from 'vitest';
import { appRootKeyFromChain, keyClaim, verifyKeyChain } from '../src/keychain.js';

// Test vector from Dstack-TEE/dstack docs/guest-api-v1.md (tag v0.6.4), "Link 0: the key claim".
const APP_ROOT_SK = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b';
const SE_SECP_PUB = '03d962450a41748021c8b02787ac36ce642ff0ae25f4c55019eb527e1112cfd764';
const LINK0 =
  '5b6193729ce7976ec67863f21692d4b98c69832698aae8e001a7d33a6f818b6e' +
  '46ca950725b6e90e8ca9bcf394abd03ce264bf9b7eec1e91693247f9dd53c269' +
  '01';
const hex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));

describe('dstack v1 key signature chain', () => {
  it('claim encoding matches the worked example', () => {
    const claim = keyClaim('secp256k1', 'storage-encryption', hex(SE_SECP_PUB));
    expect(Buffer.from(claim.subarray(0, 4)).toString('hex')).toBe('00000019');
    expect(claim.length).toBe(4 + 25 + 4 + 9 + 4 + 18 + 4 + 33);
  });

  it('link 0 of the spec vector recovers the app root key', () => {
    const root = appRootKeyFromChain('secp256k1', 'storage-encryption', hex(SE_SECP_PUB), hex(LINK0));
    expect(Buffer.from(root).toString('hex')).toBe(Buffer.from(secp256k1.getPublicKey(hex(APP_ROOT_SK), true)).toString('hex'));
  });

  it('our own signature over the claim reproduces the spec link 0 (RFC 6979)', () => {
    const digest = keccak_256(keyClaim('secp256k1', 'storage-encryption', hex(SE_SECP_PUB)));
    const sig = secp256k1.sign(digest, hex(APP_ROOT_SK), { prehash: false, format: 'recovered' });
    // noble 'recovered' = v || r || s; dstack = r || s || v
    const dstackForm = Buffer.concat([Buffer.from(sig.subarray(1)), Buffer.from(sig.subarray(0, 1))]).toString('hex');
    expect(dstackForm).toBe(LINK0);
  });

  it('verifies the chain served by the local simulator enforcer, if a /keys snapshot exists', () => {
    const f = new URL('../../out/phase3/keys-simulator.json', import.meta.url);
    if (!existsSync(f)) return;
    const k = JSON.parse(readFileSync(f, 'utf8'));
    const a = verifyKeyChain({ algorithm: 'ed25519', domain: k.spend.domain, publicKeyHex: k.spend.public_key, chainHex: k.spend.signature_chain, appIdHex: k.app_id });
    const b = verifyKeyChain({ algorithm: 'ed25519', domain: k.control.domain, publicKeyHex: k.control.public_key, chainHex: k.control.signature_chain, appIdHex: k.app_id });
    expect(a.appRootPubkey).toBe(b.appRootPubkey);
    expect(a.kmsRootPubkey).toBe(b.kmsRootPubkey);
    expect(() => verifyKeyChain({ algorithm: 'ed25519', domain: 'other', publicKeyHex: k.spend.public_key, chainHex: k.spend.signature_chain, appIdHex: k.app_id, kmsAnchorHex: a.kmsRootPubkey })).toThrow();
  });
});
