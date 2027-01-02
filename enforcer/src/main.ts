// Enforcer entry point: probe the v1 agent, derive and self-check both keys, serve HTTP.
import { serve } from '@hono/node-server';
import { AgentTooOldError, DstackV1 } from './dstack.js';
import { deriveKeys } from './keys.js';
import { createApp } from './server.js';
import { grpcClient } from './concordium.js';
import { InMemoryLedger, checkStartupConfig, grpcPurchaseChain, newPolicy, registerPurchaseRoute, type PolicyState } from './purchase.js';
import { redact } from './redact.js';
import { grpcHistoryChain, recoverHistory } from './recover.js';

/**
 * Rebuild spending and Stops from the chain before serving purchases, Stop or status. Retries until
 * it catches up (for example while a SPENDING or CONTROL transaction is still being finalized).
 */
async function catchUp(policy: PolicyState) {
  const spending = process.env.MANDATE_SPENDING;
  const control = process.env.MANDATE_CONTROL;
  if (!spending || !control) {
    policy.sync = { ready: true };
    console.log(JSON.stringify({ msg: 'no MANDATE_SPENDING/MANDATE_CONTROL: nothing to recover' }));
    return;
  }
  const from = BigInt(process.env.SAYSO_SCAN_FROM_HEIGHT ?? '0');
  const history = grpcHistoryChain(grpcClient());
  for (;;) {
    try {
      const started = Date.now();
      const r = await recoverHistory(history, { spending, control }, from);
      policy.budget.load(r.payments);
      policy.revocations.load(r.stops);
      policy.sync = { ready: true };
      console.log(JSON.stringify({ msg: 'caught up with the chain', payments: r.payments.length, stops: r.stops.length, ms: Date.now() - started }));
      return;
    } catch (e) {
      policy.sync = { ready: false, reason: (e as Error).message };
      console.error(JSON.stringify({ msg: 'not caught up yet, retrying in 10 s', reason: redact(e, [process.env.ENFORCER_TOKEN]) }));
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
}

async function main() {
  // First, before dstack or the network: the one principal this enforcer pays for.
  const bad = checkStartupConfig(process.env);
  if (bad) {
    console.error(`FATAL: ${bad}`);
    process.exit(5);
  }
  const dstack = new DstackV1();
  let version;
  try {
    version = await dstack.version();
  } catch (e) {
    if (e instanceof AgentTooOldError) {
      console.error(`FATAL: ${redact(e, [process.env.ENFORCER_TOKEN])}`);
      process.exit(3);
    }
    throw e;
  }
  const info = await dstack.info();
  const keys = await deriveKeys(dstack);
  const ledger = new InMemoryLedger();
  const policy = newPolicy(false);
  const devAttestAny = process.env.ENFORCER_DEV_ATTEST_ANY === '1';
  // The dev /attest switch is for the local simulator only (sdk/simulator app id). Refuse it anywhere else.
  const SIMULATOR_APP_ID = '5bb4ff9a3837357f19dc176407a5709c62eb6c56';
  if (devAttestAny && info.app_id !== SIMULATOR_APP_ID) {
    console.error('FATAL: ENFORCER_DEV_ATTEST_ANY=1 is only allowed on the dstack simulator');
    process.exit(4);
  }
  const app = createApp({
    dstack,
    keys,
    info,
    version,
    ledger,
    devAttestAny,
    token: process.env.ENFORCER_TOKEN,
    extend: (a, deps) => registerPurchaseRoute(a, deps, grpcPurchaseChain(), policy),
  });
  const port = Number(process.env.PORT ?? 8000);
  serve({ fetch: app.fetch, port, hostname: '0.0.0.0' });
  void catchUp(policy);
  // Public values only.
  console.log(
    JSON.stringify({
      msg: 'enforcer started',
      port,
      agent_version: version.version,
      app_id: info.app_id,
      compose_hash: info.compose_hash,
      os_image_hash: info.os_image_hash,
      spend_key: keys.spend.publicKeyHex,
      control_key: keys.control.publicKeyHex,
      dev_attest_any: devAttestAny,
    }),
  );
}

main().catch((e) => {
  console.error(`FATAL: ${redact(e, [process.env.ENFORCER_TOKEN])}`);
  process.exit(1);
});
