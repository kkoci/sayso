// Fakes shared by the enforcer tests and the app's end-to-end tests: a dstack v1 transport over
// fixed seeds, an AccountInfo with chosen keys, and an in-memory chain that keeps history.
import * as ed from '@noble/ed25519';
import { AccountAddress, type AccountInfo } from '@concordium/web-sdk';
import { hexToBytes, toHex } from '@mandate/receipt';
import type { DstackTransport } from '../src/dstack.js';
import { CONTROL_DOMAIN, SPEND_DOMAIN } from '../src/keys.js';
import type { BuiltTx } from '../src/concordium.js';
import type { PurchaseChain } from '../src/purchase.js';
import type { HistoryChain, SentTx } from '../src/recover.js';

export const SEEDS: Record<string, string> = {
  [SPEND_DOMAIN]: '11'.repeat(32),
  [CONTROL_DOMAIN]: '22'.repeat(32),
};
export const COMPOSE_HASH = 'cc'.repeat(32);

export async function pub(seedHex: string) {
  return toHex(await ed.getPublicKeyAsync(hexToBytes(seedHex)));
}

export function fakeTransport(opts: { lie?: boolean; old?: boolean } = {}): DstackTransport & { attested: string[] } {
  const attested: string[] = [];
  return {
    attested,
    async post(path, body) {
      const b = body as Record<string, string>;
      if (opts.old) return { status: 404, body: '<html>404 Not Found</html>' };
      switch (path) {
        case '/v1/Version':
          return { status: 200, body: JSON.stringify({ version: '0.6.4-test', rev: 'abc' }) };
        case '/v1/Info':
          return { status: 200, body: JSON.stringify({ app_id: 'aa'.repeat(20), app_name: 'mandate-enforcer', compose_hash: COMPOSE_HASH, os_image_hash: 'dd'.repeat(32), instance_id: '', device_id: '', mr_aggregated: 'ee'.repeat(32), app_compose: '{}', vm_config: '{}', key_provider_info: '', cloud_vendor: '', cloud_product: '' }) };
        case '/v1/GetKey': {
          const seed = SEEDS[b.domain!]!;
          const pk = opts.lie ? await pub('44'.repeat(32)) : await pub(seed);
          return { status: 200, body: JSON.stringify({ key: seed, public_key: pk, signature_chain: ['01'.repeat(65), '02'.repeat(65)], root_epoch: 0, app_epoch: 0 }) };
        }
        case '/v1/Attest':
          attested.push(b.report_data!);
          return { status: 200, body: JSON.stringify({ attestation: 'ab' + b.report_data }) };
        default:
          return { status: 404, body: JSON.stringify({ error: `Service not found: ${path}` }) };
      }
    },
  };
}

/** Minimal AccountInfo for signature checks: credential 0 with the given ed25519 keys and threshold. */
export function fakeAccountInfo(address: string, keys: Record<number, string>, threshold = 1): AccountInfo {
  return {
    accountAddress: AccountAddress.fromBase58(address),
    accountThreshold: 1,
    accountCredentials: {
      0: { v: 0, value: { type: 'normal', contents: { credentialPublicKeys: { threshold, keys: Object.fromEntries(Object.entries(keys).map(([i, k]) => [i, { schemeId: 'Ed25519', verifyKey: k }])) } } } },
    },
  } as unknown as AccountInfo;
}

/** 'transfer' (a payment, with memo) or 'registerData' (a reservation or a STOP record), from the built tx. */
export function txKind(built: BuiltTx): 'transfer' | 'registerData' | 'other' {
  const t = (built.finalized as unknown as { payload: { type: number } }).payload.type;
  return t === 22 ? 'transfer' : t === 21 ? 'registerData' : 'other';
}

/** An in-memory chain: one block per transaction, nonces per sender, readable as history. */
export class FakeLedger {
  private height = 1000n;
  private readonly blocks: { height: bigint; time: number; sender: string; tx: SentTx }[] = [];
  private readonly nonces = new Map<string, bigint>();

  add(built: BuiltTx) {
    const f = built.finalized as unknown as {
      header: { sender: Parameters<typeof AccountAddress.toBase58>[0]; nonce: { value: bigint } };
      payload: { type: number; amount?: { microCcdAmount: bigint }; toAddress?: Parameters<typeof AccountAddress.toBase58>[0]; memo?: { data: ArrayBuffer }; data?: { data: ArrayBuffer } };
    };
    const sender = AccountAddress.toBase58(f.header.sender);
    const expected = this.nonces.get(sender) ?? 1n;
    if (f.header.nonce.value !== expected) throw new Error(`nonce ${f.header.nonce.value}, expected ${expected}`);
    this.nonces.set(sender, expected + 1n);
    const hex = (b: ArrayBuffer) => Buffer.from(b).toString('hex');
    const time = Math.floor(Date.now() / 1000);
    const p = f.payload;
    const tx: SentTx = p.type === 22
      ? { hash: built.hash, time, success: true, kind: 'transferWithMemo', amount: p.amount!.microCcdAmount, to: AccountAddress.toBase58(p.toAddress!), dataHex: hex(p.memo!.data) }
      : p.type === 21
        ? { hash: built.hash, time, success: true, kind: 'registerData', dataHex: hex(p.data!.data) }
        : { hash: built.hash, time, success: true, kind: 'other' };
    this.blocks.push({ height: ++this.height, time, sender, tx });
  }

  /** Every transaction on chain from `sender` (all of them when omitted), oldest first. */
  sent(sender?: string): SentTx[] {
    return this.blocks.filter((b) => !sender || b.sender === sender).map((b) => b.tx);
  }

  purchaseChain(): Partial<PurchaseChain> {
    return {
      nextNonce: async (a) => ({ nonce: this.nonces.get(a) ?? 1n, allFinal: true }),
      broadcaster: {
        isEnabled: true,
        send: async (tx) => { await new Promise((r) => setTimeout(r, 5)); this.add(tx); return tx.hash; },
        waitFinalized: async (h) => ({ block: this.blocks.find((b) => b.tx.hash === h)!.height.toString(16).padStart(64, '0'), outcome: 'success' as const }),
      },
    };
  }

  history(): HistoryChain {
    return {
      lastFinalHeight: async () => this.height,
      nonceAt: async (a, h) => 1n + BigInt(this.blocks.filter((b) => b.sender === a && b.height <= h).length),
      sentAt: async (a, h) => this.blocks.filter((b) => b.sender === a && b.height === h).map((b) => b.tx),
      allFinal: async () => true,
    };
  }
}
