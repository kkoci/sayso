// Phase 4 step 1. From the enforcer's GET /keys, write the two update-keys files and print the exact
// concordium-client commands. Sends nothing. The human runs the commands.
//
//   tsx make-update-keys.ts --enforcer https://<app>/ (or a saved keys.json)
//       --spending <SPENDING address> --control <CONTROL address>
//       [--spending-key0 <hex>] [--control-key0 <hex>]   (your existing key 0; read from chain if omitted)
//       [--allow-simulator-keys]                          (never without the human's OK)
//
// Each file lists every key credential 0 should end up with: key 0 = your existing key,
// key 1 = enclave key, threshold 1.
import { parseArgs } from 'node:util';
import { credential0, fetchEnforcerKeys, writeJson } from './lib.js';

const { values } = parseArgs({
  options: {
    enforcer: { type: 'string' },
    spending: { type: 'string' },
    control: { type: 'string' },
    'spending-key0': { type: 'string' },
    'control-key0': { type: 'string' },
    out: { type: 'string', default: '../out/phase4' },
    'allow-simulator-keys': { type: 'boolean', default: false },
  },
});
if (!values.enforcer || !values.spending || !values.control) {
  throw new Error('usage: --enforcer <url|keys.json> --spending <addr> --control <addr> [--spending-key0 hex] [--control-key0 hex]');
}

const keys = await fetchEnforcerKeys(values.enforcer);
// The dstack simulator (sdk/simulator, v0.6.4) reports app_id 5bb4ff9a... and app_name "guest-agent".
const SIMULATOR_APP_IDS = ['5bb4ff9a3837357f19dc176407a5709c62eb6c56'];
const looksSimulated = SIMULATOR_APP_IDS.includes(keys.app_id) || keys.app_name === 'guest-agent' || /simulator/i.test(keys.agent_version.version + keys.agent_version.rev) || keys.os_image_hash === '';
if (looksSimulated && !values['allow-simulator-keys']) {
  console.error('These keys look like they come from the dstack SIMULATOR (agent/app name or empty OS image hash).');
  console.error('Simulator keys must never go on a real account without the owner saying so. Pass --allow-simulator-keys only with that OK.');
  process.exit(2);
}

for (const [label, addr, enclaveKey, given] of [
  ['spending', values.spending, keys.spend.public_key, values['spending-key0']],
  ['control', values.control, keys.control.public_key, values['control-key0']],
] as const) {
  const c = await credential0(addr);
  const onChainKey0 = c.keys['0'];
  if (given && given !== onChainKey0) {
    throw new Error(`${label}: the key 0 you gave (${given}) is not ${addr}'s key 0 on chain (${onChainKey0}). Stopping.`);
  }
  if (Object.keys(c.keys).length !== 1) {
    console.warn(`${label}: credential 0 currently has ${Object.keys(c.keys).length} keys (${JSON.stringify(c.keys)}); the file replaces them all with key 0 + enclave key 1.`);
  }
  if (c.accountThreshold !== 1 || Object.keys(c.info.accountCredentials).length !== 1) {
    console.warn(`${label}: account has ${Object.keys(c.info.accountCredentials).length} credentials, account threshold ${c.accountThreshold}. Expected 1 and 1.`);
  }
  const file = `${values.out}/update-keys-${label}.json`;
  writeJson(file, { keys: { '0': { verifyKey: given ?? onChainKey0 }, '1': { verifyKey: enclaveKey } }, threshold: 1 });
  console.log(`\n# ${label.toUpperCase()} ${addr}`);
  console.log(`#   key 0 (yours, unchanged): ${given ?? onChainKey0}`);
  console.log(`#   key 1 (enclave ${label === 'spending' ? keys.spend.domain : keys.control.domain}): ${enclaveKey}`);
  console.log(`#   threshold 1, credential id ${c.credId}`);
  console.log(`#   wrote ${file}`);
  console.log(
    `concordium-client account update-keys ${file.replace('../', '')} --credId ${c.credId} --sender ${addr} ` +
      '--grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure',
  );
}
console.log(`\n# enclave app_id ${keys.app_id}, compose_hash ${keys.compose_hash}, os_image_hash ${keys.os_image_hash}, agent ${keys.agent_version.version}`);
