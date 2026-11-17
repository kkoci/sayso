// The enforcer's two enclave keys, derived with dstack v1 GetKey(domain, "ed25519").
//
// - spend key   (domain mandate/enforcer/spend/v1)   signs payments from SPENDING at key index 1
// - control key (domain mandate/enforcer/control/v1) signs reservations from CONTROL at key index 1
//
// Seeds live only in memory, inside an EnclaveKey's private field. Nothing here returns, logs or
// serialises a seed. The only operation is signing bytes that the enforcer itself built.
import * as ed from '@noble/ed25519';
import type { AccountSigner } from '@concordium/web-sdk';
import type { DstackV1 } from './dstack.js';

export const SPEND_DOMAIN = 'mandate/enforcer/spend/v1';
export const CONTROL_DOMAIN = 'mandate/enforcer/control/v1';

export class KeySelfCheckError extends Error {}

export class EnclaveKey {
  readonly #seed: Uint8Array;
  readonly publicKeyHex: string;

  private constructor(
    readonly domain: string,
    seed: Uint8Array,
    publicKeyHex: string,
    readonly signatureChainHex: string[],
    readonly rootEpoch: number,
    readonly appEpoch: number,
  ) {
    this.#seed = seed;
    this.publicKeyHex = publicKeyHex;
  }

  static async derive(dstack: DstackV1, domain: string): Promise<EnclaveKey> {
    const r = await dstack.getKey(domain, 'ed25519');
    if (r.key.length !== 32) throw new KeySelfCheckError(`${domain}: expected a 32-byte ed25519 seed, got ${r.key.length}`);
    if (r.public_key.length !== 32) throw new KeySelfCheckError(`${domain}: expected a 32-byte public key, got ${r.public_key.length}`);
    // Self-check: the public key we recompute from the seed must equal what the agent returned
    // (and what its signature chain commits to). Refuse to start otherwise.
    const recomputed = await ed.getPublicKeyAsync(r.key);
    const claimed = Buffer.from(r.public_key).toString('hex');
    if (Buffer.from(recomputed).toString('hex') !== claimed) {
      r.key.fill(0);
      throw new KeySelfCheckError(`${domain}: public key recomputed from the seed does not match GetKey.public_key; refusing to start`);
    }
    const key = new EnclaveKey(domain, Uint8Array.from(r.key), claimed, r.signature_chain.map((l) => Buffer.from(l).toString('hex')), r.root_epoch, r.app_epoch);
    r.key.fill(0);
    return key;
  }

  /**
   * Sign a message. Internal use only: callers are the transaction builders in concordium.ts, which
   * sign transactions the enforcer constructed itself. Never exposed through a route.
   */
  async signInternal(message: Uint8Array): Promise<Uint8Array> {
    return ed.signAsync(message, this.#seed);
  }

  /**
   * A Concordium `AccountSigner` that signs as credential 0, key `keyIndex` (the enclave keys are
   * key index 1; `buildBasicAccountSigner` would wrongly sign as key 0). The seed never leaves this
   * object. Internal use only, by the transaction builders.
   */
  accountSignerInternal(keyIndex: number): AccountSigner {
    return {
      getSignatureCount: () => 1n,
      sign: async (digest: ArrayBuffer) => {
        const sig = await ed.signAsync(new Uint8Array(digest), this.#seed);
        return { 0: { [keyIndex]: Buffer.from(sig).toString('hex') } };
      },
    };
  }

  toJSON() {
    return { domain: this.domain, public_key: this.publicKeyHex, signature_chain: this.signatureChainHex, root_epoch: this.rootEpoch, app_epoch: this.appEpoch };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `EnclaveKey(${this.domain}, ${this.publicKeyHex})`;
  }
}

export interface EnforcerKeys {
  spend: EnclaveKey;
  control: EnclaveKey;
}

export async function deriveKeys(dstack: DstackV1): Promise<EnforcerKeys> {
  const spend = await EnclaveKey.derive(dstack, SPEND_DOMAIN);
  const control = await EnclaveKey.derive(dstack, CONTROL_DOMAIN);
  if (spend.publicKeyHex === control.publicKeyHex) throw new KeySelfCheckError('spend and control keys are identical; refusing to start');
  return { spend, control };
}
