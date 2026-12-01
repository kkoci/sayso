// Whole-receipt check: identity (checks 1 and 2) then payment (1, 4 to 10). Browser-safe.
// The receipt is AUTHORISED only if both are. A receipt with no identity proof fails check 2:
// the spec requires it, and "a real adult said yes" can't be shown without it.
import type { AccountSignatureMap, SpikeReceipt } from '@mandate/receipt';
import { checkIdentity, type IdentityChain } from './identity.js';
import { checkPayment, type PaymentChain } from './payment.js';
import { verdictOf, type Verdict } from './verdict.js';

export interface ReceiptVerdict {
  result: 'AUTHORISED' | 'NOT_AUTHORISED';
  /** First failing check (spec numbering), when NOT_AUTHORISED. */
  check?: string;
  reason?: string;
  identity: Verdict;
  payment: Verdict;
}

export async function checkReceipt(receipt: SpikeReceipt, chains: { payment: PaymentChain; identity: IdentityChain }): Promise<ReceiptVerdict> {
  let identity: Verdict;
  if (receipt.identity_proof === null || receipt.identity_proof === undefined || receipt.identity_proof === '') {
    identity = { result: 'NOT_AUTHORISED', check: '2', reason: 'the receipt carries no identity proof', checks: [{ check: '2', ok: false, detail: 'the receipt carries no identity proof' }] };
  } else {
    const proof = typeof receipt.identity_proof === 'string' ? receipt.identity_proof : JSON.stringify(receipt.identity_proof);
    const sig = typeof receipt.mandate_signature === 'object' ? (receipt.mandate_signature as AccountSignatureMap) : undefined;
    identity = await checkIdentity(receipt.mandate, proof, chains.identity, sig);
  }
  const payment = await checkPayment(receipt, chains.payment);
  // Both run in full; the reported check is the first real failure in either (spec numbering).
  const all = verdictOf([...identity.checks, ...payment.checks]);
  return all.result === 'NOT_AUTHORISED'
    ? { result: 'NOT_AUTHORISED', check: all.check, reason: all.reason, identity, payment }
    : { result: 'AUTHORISED', identity, payment };
}
