#!/usr/bin/env node
// Mandate verifier CLI. Standalone: never imports enforcer code, never touches the dstack socket,
// never sends a transaction.
//
//   mandate-verify check-identity --mandate m.json --proof p.json [--mandate-sig m.sig.json] [--verifier-url http://localhost:8080]
//   mandate-verify check-payment  --receipt r.json
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { AccountSignatureMap, Mandate } from '@mandate/receipt';
import { grpcClient } from './chain.js';
import { checkIdentity } from './identity.js';
import { sdkIdentityChain } from './identity-chain.js';
import type { Verdict } from './verdict.js';

function print(v: Verdict, json: boolean) {
  if (json) {
    console.log(JSON.stringify(v, null, 2));
  } else {
    for (const c of v.checks) console.log(`  [${c.ok ? 'ok' : 'FAIL'}] ${c.check}: ${c.detail}`);
    console.log(v.result === 'AUTHORISED' ? 'AUTHORISED' : `NOT_AUTHORISED (check ${v.check}): ${v.reason}`);
  }
  process.exitCode = v.result === 'AUTHORISED' ? 0 : 1;
}

const [cmd, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
  args: rest,
  options: {
    mandate: { type: 'string' },
    proof: { type: 'string' },
    'mandate-sig': { type: 'string' },
    receipt: { type: 'string' },
    'verifier-url': { type: 'string' },
    json: { type: 'boolean', default: false },
  },
});

switch (cmd) {
  case 'check-identity': {
    if (!values.mandate || !values.proof) throw new Error('usage: check-identity --mandate m.json --proof p.json');
    const mandate = JSON.parse(readFileSync(values.mandate, 'utf8')) as Mandate;
    const proof = readFileSync(values.proof, 'utf8');
    const chain = sdkIdentityChain(grpcClient(), { verifierUrl: values['verifier-url'] });
    const sig = values['mandate-sig'] ? (JSON.parse(readFileSync(values['mandate-sig'], 'utf8')) as AccountSignatureMap) : undefined;
    print(await checkIdentity(mandate, proof, chain, sig), values.json);
    break;
  }
  case 'check-payment': {
    if (!values.receipt) throw new Error('usage: check-payment --receipt r.json');
    const { checkPaymentCli } = await import('./payment-cli.js');
    print(await checkPaymentCli(values.receipt), values.json);
    break;
  }
  default:
    console.error('commands: check-identity, check-payment');
    process.exitCode = 2;
}
