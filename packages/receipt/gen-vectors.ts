// Regenerates packages/receipt/vectors.json from the fixed inputs below.
// Run: pnpm --filter @mandate/receipt exec tsx gen-vectors.ts
// Only regenerate on a deliberate spec change; the test asserts the stored ids.
import { readFileSync, writeFileSync } from 'node:fs';
import {
  buildPurchaseRecord, encodePurchaseMemo, mandateId, purchaseId, quoteId, reportData, toHex,
  type Mandate, type Quote,
} from './src/index.js';

const mandate = JSON.parse(readFileSync(new URL('../../fixtures/mandate.example.json', import.meta.url), 'utf8')) as Mandate;
const mid = mandateId(mandate);
const quote: Quote = {
  v: 1,
  mandate_id: mid,
  merchant: mandate.merchants[0]!,
  pay_to: mandate.merchants[0]!,
  item: 'Rioja Reserva 2019, 75cl',
  category: 'wine',
  token: { kind: 'CCD', id: 'CCD', decimals: 6 },
  amount: '30000000',
  issued_at: '2026-11-25T14:00:00Z',
  expiry: '2026-11-25T14:05:00Z',
  quote_nonce: 'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff',
};
const qid = quoteId(quote);
const purchase = buildPurchaseRecord(mandate, mid, quote, qid);
const pid = purchaseId(purchase);
const txHash = 'ab'.repeat(32);
const vectors = {
  description: 'Mandate receipt spec v1.1 test vectors. Hash = SHA-256(domain || 0x00 || JCS(object)).',
  inputs: { mandate, quote, purchase_record: purchase, tx_hash: txHash, spend_key: mandate.enforcer.spend_key },
  expected: {
    mandate_id: mid,
    quote_id: qid,
    purchase_id: pid,
    memo: toHex(encodePurchaseMemo(pid)),
    report_data: toHex(reportData(pid, txHash, mandate.enforcer.spend_key)),
  },
};
writeFileSync(new URL('./vectors.json', import.meta.url), JSON.stringify(vectors, null, 2) + '\n');
console.log(vectors.expected);
