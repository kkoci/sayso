// Enforcer entry point: probe the v1 agent, derive and self-check both keys, serve HTTP.
import { serve } from '@hono/node-server';
import { AgentTooOldError, DstackV1 } from './dstack.js';
import { deriveKeys } from './keys.js';
import { createApp } from './server.js';
import { InMemoryLedger, registerPurchaseRoute } from './purchase.js';

async function main() {
  const dstack = new DstackV1();
  let version;
  try {
    version = await dstack.version();
  } catch (e) {
    if (e instanceof AgentTooOldError) {
      console.error(`FATAL: ${e.message}`);
      process.exit(3);
    }
    throw e;
  }
  const info = await dstack.info();
  const keys = await deriveKeys(dstack);
  const ledger = new InMemoryLedger();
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
    extend: registerPurchaseRoute,
  });
  const port = Number(process.env.PORT ?? 8000);
  serve({ fetch: app.fetch, port, hostname: '0.0.0.0' });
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
  console.error(`FATAL: ${(e as Error).message}`);
  process.exit(1);
});
