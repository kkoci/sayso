// check-payment for run-1 receipts (SpikeReceipt: a RegisterData stand-in instead of a contract
// reservation). Check numbers follow the spec's "Verifier checks" table; 7 is the stand-in.
//
// Not checked in run 1 (no contract): 1 is partial (the principal's mandate signature is
// checked when the receipt carries one; there is no on-chain mandate record yet), 2 (identity: see
// check-identity), 11 (mandate status). Check 3 (agent badge) runs after 7, as of the reservation block.
import {
  approvalMessage, buildPurchaseRecord, decodePurchaseMemo, idSignMessage, mandateId, parseReservationStandinData, parseTimestamp, purchaseId,
  quoteFitsMandate, quoteId, reportData, toHex, validateMandate, validateQuote,
  type SpikeReceipt,
} from '@mandate/receipt';
import { Buffer } from 'buffer';
import { verifyAccountSignature, verifyMessageSignature, type AccountInfo } from '@concordium/web-sdk';
import type { ChainTx } from './blockitems.js';
import { parseVersionedAttestation } from './attestation.js';
import { checkBadge, type BadgeChain } from './badge.js';
import { CheckRunner, type Verdict } from './verdict.js';

export interface BlockMeta {
  hash: string;
  height: bigint;
  /** Block slot time, unix seconds. */
  time: number;
  finalized: boolean;
}

export interface PaymentChain {
  block(hash: string): Promise<BlockMeta>;
  /** Account transaction at `index` in `block`, or null. */
  txAt(block: string, index: number): Promise<ChainTx | null>;
  /** Where a transaction hash is finalized, or null if not finalized. */
  finalizedIn(txHash: string): Promise<string | null>;
  accountInfo(address: string, block: string): Promise<AccountInfo>;
  /** CIS-8004 `agentOf` at a block (check 3). */
  agentOf: BadgeChain['agentOf'];
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function checkPayment(receipt: SpikeReceipt, chain: PaymentChain): Promise<Verdict> {
  return new CheckRunner().run(async (r: CheckRunner) => {
    const { mandate, quote } = receipt;
    try {
      validateMandate(mandate);
      validateQuote(quote);
    } catch (e) {
      r.fail('input', (e as Error).message);
    }
    const mid = mandateId(mandate);
    const qid = quoteId(quote);

    // 6. purchase_id recomputes from mandate + quote.
    const rebuilt = buildPurchaseRecord(mandate, mid, quote, qid);
    r.require(sameJson(rebuilt, receipt.purchase_record), '6', 'quote does not belong to this payment: the purchase record does not rebuild from this mandate and quote');
    const pid = purchaseId(rebuilt);
    r.pass('6', `purchase_id ${pid}`);

    // 7 (stand-in). Reservation: RegisterData from CONTROL holding pid || tx_hash, finalized.
    const resBlock = await chain.block(receipt.reservation.block);
    r.require(resBlock.finalized, '7', 'reservation block is not finalized');
    const res = await chain.txAt(receipt.reservation.block, receipt.reservation.index);
    r.require(res && res.hashFromNode === receipt.reservation.tx, '7', 'no such reservation transaction at the recorded block position');
    r.require(res.blockItemKind === 'accountTransaction', '7', `reservation is a ${res.blockItemKind} block item, not a plain v0 account transaction`);
    r.require((await chain.finalizedIn(res.hashFromNode)) === receipt.reservation.block, '7', 'reservation is not finalized in the recorded block');
    r.require(res.sender === mandate.enforcer.control_account, '7', `reservation was sent by ${res.sender}, not the mandate's control account`);
    r.require(res.payload.kind === 'registerData', '7', 'reservation is not a RegisterData transaction');
    let anchored: { purchaseId: string; txHash: string };
    try {
      anchored = parseReservationStandinData(res.payload.data);
    } catch (e) {
      r.fail('7', (e as Error).message);
    }
    r.require(anchored.purchaseId === pid, '7', 'reservation is for a different purchase');
    r.pass('7', `reservation ${res.hashFromNode} from CONTROL commits to this purchase_id and tx_hash ${anchored.txHash.slice(0, 16)}…`);

    // 3. Agent badge as of the reservation block: exists, Active, owned by the principal; the
    //    bundled card matches its hash (a receipt without the card fails).
    const badge = await checkBadge({
      agent: mandate.agent, principal: mandate.principal_account, network: mandate.network,
      agentCardB64: receipt.agent_card ?? '', block: receipt.reservation.block,
    }, chain);
    r.require(badge.ok, '3', badge.ok ? '' : badge.reason);
    r.pass('3', badge.detail);

    // 1 (partial). Principal's signature over mandate_id (signMessage over the 32 raw bytes),
    //    checked against the principal's keys at the reservation block. Run-1 receipts may carry
    //    none (empty string); then check 1 is reported as not run.
    if (typeof receipt.mandate_signature === 'string') {
      r.require(receipt.mandate_signature === '', '1', 'mandate_signature must be an account signature map or empty');
      r.pass('1', 'NOT RUN: receipt carries no mandate signature (run 1); no on-chain mandate record yet');
    } else {
      const principalAtRes = await chain.accountInfo(mandate.principal_account, receipt.reservation.block);
      let ok = false;
      try {
        ok = await verifyMessageSignature(idSignMessage(mid), receipt.mandate_signature, principalAtRes);
      } catch {
        ok = false;
      }
      r.require(ok, '1', "mandate signature does not verify against the principal account's keys at the reservation block");
      r.pass('1', 'mandate signed by the principal account (no on-chain mandate record yet)');
    }

    // 4. Shop account listed, quote names this mandate, pay_to = merchant, quote signature verifies
    //    against the shop's keys at the reservation block.
    r.require(mandate.merchants.includes(quote.merchant), '4', 'shop is not listed in the mandate');
    r.require(quote.mandate_id === mid, '4', 'quote names a different mandate');
    r.require(quote.pay_to === quote.merchant, '4', 'pay_to differs from the shop account');
    const shopAtRes = await chain.accountInfo(quote.merchant, receipt.reservation.block);
    let quoteSigOk = false;
    try {
      quoteSigOk = await verifyMessageSignature(idSignMessage(qid), receipt.quote_signature, shopAtRes);
    } catch {
      quoteSigOk = false;
    }
    r.require(quoteSigOk, '4', "quote signature does not verify against the shop account's keys at the reservation block");
    r.pass('4', 'quote signed by the listed shop account');

    // 5. Quote fits mandate at reservation time. Over the limits (per-item cap, cap) only with the
    //    principal's one-time approval: their signature over approvalMessage(quote_id, amount),
    //    checked against the principal's keys at the reservation block (spec v1.2, 2 Dec addition).
    const fit = quoteFitsMandate(mandate, mid, quote, { at: resBlock.time });
    const limits = fit.filter((p) => p.field === 'amount');
    const rest = fit.filter((p) => p.field !== 'amount');
    r.require(rest.length === 0, '5', `quote does not fit the mandate at reservation: ${rest.map((p) => p.reason).join('; ')}`);
    if (limits.length) {
      r.require(receipt.over_limit_approval, '5', `quote is over the mandate's limit (${limits.map((p) => p.reason).join('; ')}) and the receipt carries no approval`);
      const principalAtRes = await chain.accountInfo(mandate.principal_account, receipt.reservation.block);
      let approved = false;
      try {
        approved = await verifyMessageSignature(approvalMessage(qid, quote.amount), receipt.over_limit_approval, principalAtRes);
      } catch {
        approved = false;
      }
      r.require(approved, '5', "the over-limit approval is not the principal's signature for this quote and amount");
      r.pass('5', 'over the limit, approved once by the principal for this exact quote and amount');
    } else {
      r.pass('5', 'quote fits the mandate at reservation time');
    }

    // 8. Payment finalized, hash = committed tx_hash, sender/receiver/amount/memo match, in time.
    const payBlock = await chain.block(receipt.payment.block);
    r.require(payBlock.finalized, '8', 'payment block is not finalized');
    const pay = await chain.txAt(receipt.payment.block, receipt.payment.index);
    r.require(pay && pay.hashFromNode === receipt.payment.tx, '8', 'no such payment transaction at the recorded block position');
    r.require(pay.blockItemKind === 'accountTransaction', '8', `payment is a ${pay.blockItemKind} block item; only a plain v0 transfer with memo is accepted (sponsored transactions are rejected)`);
    r.require((await chain.finalizedIn(pay.hashFromNode)) === receipt.payment.block, '8', 'payment is not finalized in the recorded block');
    r.require(pay.hashFromNode === anchored.txHash, '8', 'this payment is not the one the reservation committed to (hash differs from the committed tx_hash)');
    r.require(pay.hashLocal === pay.hashFromNode, '8', 'payment hash does not recompute from its contents');
    r.require(pay.sender === mandate.spending_account, '8', `payment sent by ${pay.sender}, not the mandate's spending account`);
    r.require(pay.payload.kind === 'transferWithMemo', '8', 'payment is not a CCD transfer with memo');
    r.require(pay.payload.to === quote.pay_to, '8', `payment went to ${pay.payload.to}, not the quote's pay_to`);
    r.require(pay.payload.microCcd === BigInt(quote.amount), '8', `payment amount ${pay.payload.microCcd} differs from the quote amount ${quote.amount}`);
    let memoPid = '';
    try {
      memoPid = decodePurchaseMemo(pay.payload.memo);
    } catch {
      r.fail('8', 'payment memo is not a CBOR-encoded purchase_id');
    }
    r.require(memoPid === pid, '8', 'payment memo names a different purchase');
    const latest = Math.min(parseTimestamp(mandate.expiry), parseTimestamp(quote.expiry), resBlock.time + mandate.exec_window_s);
    r.require(Number(pay.expiry) <= latest, '8', `payment expiry ${pay.expiry} is later than allowed (${latest})`);
    r.require(payBlock.time <= Number(pay.expiry), '8', 'payment included after its expiry');
    const before = resBlock.height < payBlock.height || (resBlock.hash === payBlock.hash && receipt.reservation.index < receipt.payment.index);
    r.require(before, '8', 'payment was finalized before (or without) its reservation');
    r.pass('8', `payment ${pay.hashFromNode} matches the quote and the reservation, finalized after it`);

    // 9. Signed by the spend key, under SPENDING's keys and threshold at that block.
    const spendAtPay = await chain.accountInfo(mandate.spending_account, receipt.payment.block);
    let sigOk = false;
    try {
      sigOk = await verifyAccountSignature(pay.signDigest, pay.signature, spendAtPay);
    } catch {
      sigOk = false;
    }
    r.require(sigOk, '9', "payment signatures do not satisfy the spending account's keys at that block");
    const usedSpendKey = Object.entries(pay.signature).some(([ci, ks]) =>
      Object.keys(ks).some((ki) => {
        const k = spendAtPay.accountCredentials[Number(ci)]?.value.contents.credentialPublicKeys.keys[Number(ki)];
        return k?.verifyKey === mandate.enforcer.spend_key;
      }));
    r.require(usedSpendKey, '9', "payment was not signed by the enclave spend key (the owner's key, or another key, signed it)");
    r.pass('9', 'payment signed by the enclave spend key under the account keys at that block');

    // 10 (partial in run 1). Report data commits to purchase_id, tx_hash and the spend key.
    const att = receipt.attestation;
    r.require(att.spend_key === mandate.enforcer.spend_key, '10', 'attestation is for a different spend key');
    const want = toHex(reportData(pid, pay.hashFromNode, mandate.enforcer.spend_key));
    r.require(att.report_data === want, '10', 'attestation report data does not commit to this purchase and payment');
    let parsed;
    try {
      parsed = parseVersionedAttestation(Buffer.from(att.quote, 'hex'));
    } catch (e) {
      r.fail('10', `attestation unreadable: ${(e as Error).message}`);
    }
    r.require(toHex(parsed.reportData) === want, '10', 'the attestation itself carries different report data');
    if (parsed.platformKind === 'tdx' || parsed.platformKind === 'gcp-tdx') {
      r.require(parsed.quoteReportData && toHex(parsed.quoteReportData) === want, '10', 'the TDX quote inside the attestation carries different report data');
    }
    r.pass('10', `report data commits to (purchase_id, tx_hash, spend_key); platform ${parsed.platformKind}. TODO: TDX quote + collateral + compose-hash check`);
  });
}
