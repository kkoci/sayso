// Build a phase-4 mandate and quote for real testnet accounts. Sends nothing.
//
//   tsx make-fixtures.ts --enforcer <url|keys.json> --principal <addr> --spending <addr> --control <addr>
//       --shop <addr> [--amount 100000] [--out ../out/phase4]
//
// The mandate is valid from the start of today (UTC) for 7 days; the quote is issued now and
// expires in 5 minutes, so make the quote right before the purchase.
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { formatTimestamp, mandateId, type Mandate, type Quote } from '@mandate/receipt';
import { fetchEnforcerKeys, grpc, readJson, writeJson } from './lib.js';

const { values } = parseArgs({
  options: {
    enforcer: { type: 'string' }, principal: { type: 'string' }, spending: { type: 'string' }, control: { type: 'string' },
    shop: { type: 'string' }, amount: { type: 'string', default: '100000' }, out: { type: 'string', default: '../out/phase4' },
    'quote-only': { type: 'boolean', default: false }, 'quote-nonce-seed': { type: 'string' },
  },
});

const now = Math.floor(Date.now() / 1000);
const mandatePath = `${values.out}/mandate.json`;
let mandate: Mandate;
if (values['quote-only']) {
  mandate = readJson<Mandate>(mandatePath);
} else {
  if (!values.enforcer || !values.principal || !values.spending || !values.control || !values.shop) {
    throw new Error('usage: --enforcer <url|keys.json> --principal --spending --control --shop [--amount]');
  }
  const keys = await fetchEnforcerKeys(values.enforcer);
  const genesis = (await grpc().getConsensusStatus()).genesisBlock.toString();
  const day = now - (now % 86400);
  mandate = {
    v: 1,
    network: genesis,
    contract: '<0,0>',
    principal_account: values.principal,
    agent: 'ccd:testnet:agent-registry:none/run1',
    spending_account: values.spending,
    enforcer: { spend_key: keys.spend.public_key, control_account: values.control, key_version: 1, allowed_code: [keys.compose_hash] },
    token: { kind: 'CCD', id: 'CCD', decimals: 6 },
    cap: '3000000',
    per_item_cap: '1000000',
    merchants: [values.shop],
    categories: ['wine'],
    required_proof: { min_age: 18 },
    not_before: formatTimestamp(day),
    expiry: formatTimestamp(day + 7 * 86400 - 1),
    exec_window_s: 60,
    nonce: randomBytes(16).toString('hex'),
  };
  writeJson(mandatePath, mandate);
  console.log(`mandate_id ${mandateId(mandate)} -> ${mandatePath}`);
}

const quote: Quote = {
  v: 1,
  mandate_id: mandateId(mandate),
  merchant: mandate.merchants[0]!,
  pay_to: mandate.merchants[0]!,
  item: 'Test Rioja (run 1)',
  category: 'wine',
  token: { kind: 'CCD', id: 'CCD', decimals: 6 },
  amount: values.amount,
  issued_at: formatTimestamp(now - 5),
  expiry: formatTimestamp(now + 300),
  quote_nonce: randomBytes(16).toString('hex'),
};
const qPath = `${values.out}/quote-${quote.quote_nonce.slice(0, 8)}.json`;
writeJson(qPath, quote);
console.log(`quote ${qPath} (expires ${quote.expiry})`);
