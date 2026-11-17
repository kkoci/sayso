// Enforcer HTTP service. Runs inside the TDX CVM; the only container that mounts the dstack socket.
//
// Routes:
//   GET  /health
//   GET  /keys                  public keys, domains, app id, compose hash, OS image, agent version
//   POST /attest {purchaseId, txHash}
//        attestation over reportData(purchaseId, txHash, spendKey). Only for purchases this
//        enforcer built itself (see note below), unless ENFORCER_DEV_ATTEST_ANY=1 on the simulator.
//   POST /spike/purchase        phase 4, bearer token; see purchase.ts
//
// No route signs caller-supplied bytes. Ever.
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { assertHex, reportData, toHex } from '@mandate/receipt';
import type { DstackV1, InfoResponse, VersionResponse } from './dstack.js';
import type { EnforcerKeys } from './keys.js';

export interface PurchaseLedger {
  /** True if this enforcer built (and signed) the payment `txHash` for `purchaseId`. */
  has(purchaseId: string, txHash: string): boolean;
}

export interface AppDeps {
  dstack: DstackV1;
  keys: EnforcerKeys;
  info: InfoResponse;
  version: VersionResponse;
  ledger: PurchaseLedger;
  /** Allow /attest for pairs the enforcer did not build. Simulator testing only. */
  devAttestAny?: boolean;
  /** Bearer token for mutating routes. */
  token?: string;
  /** Extra routes (phase 4 purchase). */
  extend?: (app: Hono, deps: AppDeps) => void;
}

export function bearerOk(header: string | undefined, token: string | undefined): boolean {
  if (!token) return false;
  const m = /^Bearer (.+)$/.exec(header ?? '');
  if (!m) return false;
  const a = Buffer.from(m[1]!);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function publicKeysView(d: AppDeps) {
  return {
    spend: { domain: d.keys.spend.domain, algorithm: 'ed25519', public_key: d.keys.spend.publicKeyHex, signature_chain: d.keys.spend.signatureChainHex },
    control: { domain: d.keys.control.domain, algorithm: 'ed25519', public_key: d.keys.control.publicKeyHex, signature_chain: d.keys.control.signatureChainHex },
    app_id: d.info.app_id,
    app_name: d.info.app_name,
    compose_hash: d.info.compose_hash,
    os_image_hash: d.info.os_image_hash,
    mr_aggregated: d.info.mr_aggregated,
    instance_id: d.info.instance_id,
    vm_config: d.info.vm_config,
    agent_version: d.version,
  };
}

export async function attestPurchase(d: Pick<AppDeps, 'dstack' | 'keys' | 'info'>, purchaseId: string, txHash: string) {
  const rd = reportData(purchaseId, txHash, d.keys.spend.publicKeyHex);
  const started = Date.now();
  const { attestation } = await d.dstack.attest(rd);
  return {
    inputs: { purchase_id: purchaseId, tx_hash: txHash, spend_key: d.keys.spend.publicKeyHex, domain: 'mandate/v1/attest' },
    report_data: toHex(rd),
    attestation: toHex(attestation),
    compose_hash: d.info.compose_hash,
    os_image_hash: d.info.os_image_hash,
    app_id: d.info.app_id,
    attested_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    attest_ms: Date.now() - started,
  };
}

export function createApp(d: AppDeps): Hono {
  const app = new Hono();

  app.onError((err, c) => c.json({ error: err.message }, 500));

  app.get('/health', (c) => c.json({ ok: true, agent_version: d.version.version }));

  app.get('/keys', (c) => c.json(publicKeysView(d)));

  app.post('/attest', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { purchaseId?: unknown; txHash?: unknown } | null;
    try {
      assertHex(body?.purchaseId, 'purchaseId', 32);
      assertHex(body?.txHash, 'txHash', 32);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
    const purchaseId = body!.purchaseId as string;
    const txHash = body!.txHash as string;
    // An attestation over (purchase_id, tx_hash, spend_key) is what lets a verifier believe the
    // approved code made this payment. Handing one out for a pair this enforcer did not build would
    // let anyone dress up a hand-made transfer as an authorised purchase.
    if (!d.ledger.has(purchaseId, txHash) && !d.devAttestAny) {
      return c.json({ error: 'unknown purchase: this enforcer only attests payments it built itself' }, 404);
    }
    return c.json(await attestPurchase(d, purchaseId, txHash));
  });

  d.extend?.(app, d);
  return app;
}
