// After the human runs update-keys: confirm on chain that SPENDING and CONTROL have exactly
// key 0 = owner key, key 1 = enclave key, threshold 1. Read-only. Appends the result to
// out/phase4/account-keys.json for SPIKES.md.
//
//   tsx check-account-keys.ts --enforcer <url|keys.json> --spending <addr> --control <addr>
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { credential0, fetchEnforcerKeys, readJson, writeJson } from './lib.js';

const { values } = parseArgs({ options: { enforcer: { type: 'string' }, spending: { type: 'string' }, control: { type: 'string' }, out: { type: 'string', default: '../out/phase4/account-keys.json' } } });
if (!values.enforcer || !values.spending || !values.control) throw new Error('usage: --enforcer <url|keys.json> --spending <addr> --control <addr>');
const keys = await fetchEnforcerKeys(values.enforcer);
let ok = true;
const result: Record<string, unknown> = { at: new Date().toISOString() };
for (const [label, addr, enclaveKey] of [
  ['spending', values.spending, keys.spend.public_key],
  ['control', values.control, keys.control.public_key],
] as const) {
  const c = await credential0(addr);
  const good = c.keys['1'] === enclaveKey && Object.keys(c.keys).length === 2 && c.threshold === 1 && c.accountThreshold === 1;
  ok &&= good;
  result[label] = { address: addr, block: c.block, credId: c.credId, keys: c.keys, threshold: c.threshold, accountThreshold: c.accountThreshold, enclave_key: enclaveKey, ok: good };
  console.log(`${good ? 'OK  ' : 'BAD '} ${label} ${addr} keys=${JSON.stringify(c.keys)} threshold=${c.threshold} at block ${c.block}`);
}
const log = existsSync(values.out) ? readJson<unknown[]>(values.out) : [];
writeJson(values.out, [...log, result]);
process.exitCode = ok ? 0 : 1;
