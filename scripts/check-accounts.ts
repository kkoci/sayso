// Read-only: check that the five run accounts exist on testnet, and record them in
// out/accounts.json for the later steps. Prints balance, keys and thresholds per account, and
// fails if two addresses are aliases of the same account (same first 29 bytes).
//
//   tsx check-accounts.ts --principal <a> --principal-b <a> --spending <a> --control <a> --shop <a>
import { parseArgs } from 'node:util';
import { AccountAddress, CcdAmount } from '@concordium/web-sdk';
import { credential0, writeJson } from './lib.js';

const names = ['principal', 'principal-b', 'spending', 'control', 'shop'] as const;
const { values } = parseArgs({
  options: { ...Object.fromEntries(names.map((n) => [n, { type: 'string' as const }])), out: { type: 'string', default: '../out/accounts.json' } },
});
const args = values as Record<string, string | undefined>;
const missing = names.filter((n) => !args[n]);
if (missing.length) throw new Error(`missing --${missing.join(', --')}`);

let ok = true;
const seen = new Map<string, string>();
const result: Record<string, unknown> = { network: 'testnet', at: new Date().toISOString() };
for (const n of names) {
  const addr = args[n] as string;
  const canonical = Buffer.from(AccountAddress.fromBase58(addr).decodedAddress.slice(0, 29)).toString('hex');
  if (seen.has(canonical)) {
    ok = false;
    console.log(`BAD  ${n} is an alias of ${seen.get(canonical)}`);
  }
  seen.set(canonical, n);
  try {
    const c = await credential0(addr);
    const balance = CcdAmount.toCcd(c.info.accountAmount).toString();
    const creds = Object.keys(c.info.accountCredentials).length;
    result[n] = { address: addr, balance_ccd: balance, credentials: creds, keys: c.keys, threshold: c.threshold, accountThreshold: c.accountThreshold, block: c.block };
    console.log(`OK   ${n.padEnd(11)} ${addr} balance=${balance} CCD credentials=${creds} keys=${Object.keys(c.keys).length} threshold=${c.threshold}/${c.accountThreshold}`);
  } catch (e) {
    ok = false;
    result[n] = { address: addr, error: String(e) };
    console.log(`BAD  ${n.padEnd(11)} ${addr} ${String(e).slice(0, 120)}`);
  }
}
result.ok = ok;
writeJson(values.out, result);
process.exitCode = ok ? 0 : 1;
