// check-payment for run-1 receipts (SpikeReceipt: a RegisterData stand-in instead of a contract
// reservation). Check numbers follow the spec's "Verifier checks" table; 7 is the stand-in.
//
// Not checked in run 1 (no contract): 1 is partial (the principal's mandate signature is
// checked when the receipt carries one; there is no on-chain mandate record yet), 2 (identity: see
// check-identity), 11 (mandate status).
//
// Every check runs on its own (spec "Checks run independently", 2 Dec). Each reads the purchase
// record, the bytes the reservation and the payment commit to; check 6 alone ties the receipt's
// displayed quote to that record. A check whose input is missing (a transaction that isn't on
// chain, a block the node doesn't know) reports "couldn't check" with the reason, never a pass.
import {
  approvalMessage, buildPurchaseRecord, decodePurchaseMemo, idSignMessage, mandateId, parseReservationStandinData, parseTimestamp, purchaseId,
  quoteFitsMandate, quoteId, reportData, toHex, validateMandate, validateQuote,
  type SpikeReceipt,
} from '@mandate/receipt';
import { verifyAccountSignature, verifyMessageSignature, type AccountInfo } from '@concordium/web-sdk';
import type { ChainTx } from './blockitems.js';
import { checkSeal, type SealChain } from './tdx.js';
import { checkBadge, type BadgeChain } from './badge.js';
import { CheckFailed, CheckRunner, verdictOf, type CheckResult, type Verdict } from './verdict.js';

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
  /** Intel quote verification and the Base allow-list (check 10). */
  seal: SealChain;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Runs one check; a thrown error (network, unreadable data) becomes "couldn't check". */
async function section(out: CheckResult[], id: string, fn: (r: CheckRunner) => Promise<void>): Promise<boolean> {
  const r = new CheckRunner();
  try {
    await fn(r);
  } catch (e) {
    if (!(e instanceof CheckFailed)) r.checks.push({ check: id, ok: false, skipped: true, error: true, detail: (e as Error).message || String(e) });
  }
  out.push(...r.checks);
  return r.checks.length > 0 && r.checks.every((c) => c.ok);
}
const couldnt = (out: CheckResult[], id: string, why: string) => out.push({ check: id, ok: false, skipped: true, detail: why });

export async function checkPayment(receipt: SpikeReceipt, chain: PaymentChain): Promise<Verdict> {
  const out: CheckResult[] = [];
  const { mandate, quote } = receipt;
  const record = receipt.purchase_record;
  try {
    validateMandate(mandate);
    validateQuote(quote);
  } catch (e) {
    return verdictOf([{ check: 'input', ok: false, detail: (e as Error).message }]);
  }
  const mid = mandateId(mandate);
  // The purchase this receipt is for: the record's id, which the reservation and memo commit to.
  let pid: string;
  try {
    pid = purchaseId(record);
  } catch (e) {
    return verdictOf([{ check: '6', ok: false, detail: `the purchase record is malformed: ${(e as Error).message}` }]);
  }

  // 6. The displayed quote belongs to this purchase: the record rebuilds from mandate + quote.
  await section(out, '6', async (r: CheckRunner) => {
    const rebuilt = buildPurchaseRecord(mandate, mid, quote, quoteId(quote));
    r.require(sameJson(rebuilt, record), '6', 'quote does not belong to this payment: the purchase record does not rebuild from this mandate and quote');
    r.pass('6', `purchase_id ${pid}`);
  });

  // Shared lookups. Each check that needs one says so if it's missing.
  const resBlock = await chain.block(receipt.reservation.block).catch((e: Error) => e);
  const payBlock = await chain.block(receipt.payment.block).catch((e: Error) => e);
  const resTx = await chain.txAt(receipt.reservation.block, receipt.reservation.index).catch((e: Error) => e);
  const payTx = await chain.txAt(receipt.payment.block, receipt.payment.index).catch((e: Error) => e);
  const netErr = [resBlock, payBlock, resTx, payTx].find((x): x is Error => x instanceof Error);

  // 7 (stand-in). Reservation: RegisterData from CONTROL holding pid || tx_hash, finalized.
  let anchored: { purchaseId: string; txHash: string } | undefined;
  await section(out, '7', async (r: CheckRunner) => {
    if (resBlock instanceof Error) throw resBlock;
    if (resTx instanceof Error) throw resTx;
    r.require(resBlock.finalized, '7', 'reservation block is not finalized');
    r.require(resTx && resTx.hashFromNode === receipt.reservation.tx, '7', 'no such reservation transaction at the recorded block position');
    r.require(resTx.blockItemKind === 'accountTransaction', '7', `reservation is a ${resTx.blockItemKind} block item, not a plain v0 account transaction`);
    r.require((await chain.finalizedIn(resTx.hashFromNode)) === receipt.reservation.block, '7', 'reservation is not finalized in the recorded block');
    r.require(resTx.sender === mandate.enforcer.control_account, '7', `reservation was sent by ${resTx.sender}, not the mandate's control account`);
    r.require(resTx.payload.kind === 'registerData', '7', 'reservation is not a RegisterData transaction');
    let a: { purchaseId: string; txHash: string };
    try {
      a = parseReservationStandinData(resTx.payload.data);
    } catch (e) {
      r.fail('7', (e as Error).message);
    }
    r.require(a.purchaseId === pid, '7', 'reservation is for a different purchase');
    anchored = a;
    r.pass('7', `reservation ${resTx.hashFromNode} from CONTROL commits to this purchase_id and tx_hash ${a.txHash.slice(0, 16)}…`);
  });

  // 3. Agent badge as of the reservation block: exists, Active, owned by the principal; the
  //    bundled card matches its hash (a receipt without the card fails).
  await section(out, '3', async (r: CheckRunner) => {
    r.require(record.agent === mandate.agent, '3', 'the purchase names a different agent than the permission');
    const badge = await checkBadge({
      agent: mandate.agent, principal: mandate.principal_account, network: mandate.network,
      agentCardB64: receipt.agent_card ?? '', block: receipt.reservation.block,
    }, chain);
    r.require(badge.ok, '3', badge.ok ? '' : badge.reason);
    r.pass('3', badge.detail);
  });

  // 1 (partial). Principal's signature over mandate_id (signMessage over the 32 raw bytes),
  //    checked against the principal's keys at the reservation block. Run-1 receipts may carry
  //    none (empty string); then check 1 is reported as not run.
  await section(out, '1', async (r: CheckRunner) => {
    if (typeof receipt.mandate_signature === 'string') {
      r.require(receipt.mandate_signature === '', '1', 'mandate_signature must be an account signature map or empty');
      r.pass('1', 'NOT RUN: receipt carries no mandate signature (run 1); no on-chain mandate record yet');
      return;
    }
    const principalAtRes = await chain.accountInfo(mandate.principal_account, receipt.reservation.block);
    let ok = false;
    try {
      ok = await verifyMessageSignature(idSignMessage(mid), receipt.mandate_signature, principalAtRes);
    } catch {
      ok = false;
    }
    r.require(ok, '1', "mandate signature does not verify against the principal account's keys at the reservation block");
    r.pass('1', 'mandate signed by the principal account (no on-chain mandate record yet)');
  });

  // 4. Shop account listed, the purchase names this mandate, pay_to = merchant, and the shop signed
  //    the quote this purchase is for (record.quote_id) with its keys at the reservation block.
  await section(out, '4', async (r: CheckRunner) => {
    r.require(mandate.merchants.includes(quote.merchant), '4', 'shop is not listed in the mandate');
    r.require(record.mandate_id === mid, '4', 'the purchase names a different mandate');
    r.require(record.pay_to === quote.merchant, '4', 'pay_to differs from the shop account');
    const shopAtRes = await chain.accountInfo(quote.merchant, receipt.reservation.block);
    let quoteSigOk = false;
    try {
      quoteSigOk = await verifyMessageSignature(idSignMessage(record.quote_id), receipt.quote_signature, shopAtRes);
    } catch {
      quoteSigOk = false;
    }
    r.require(quoteSigOk, '4', "quote signature does not verify against the shop account's keys at the reservation block");
    r.pass('4', 'quote signed by the listed shop account');
  });

  // 5. The purchase fits the mandate at reservation time (amount, token and pay_to from the
  //    record). Over the limits only with the principal's one-time approval: their signature over
  //    approvalMessage(quote_id, amount), checked against their keys at the reservation block.
  if (resBlock instanceof Error) {
    couldnt(out, '5', `the reservation's block isn't on the network, so its time is unknown (${resBlock.message})`);
  } else {
    await section(out, '5', async (r: CheckRunner) => {
      const asPaid = { ...quote, amount: record.amount, token: record.token, pay_to: record.pay_to };
      const fit = quoteFitsMandate(mandate, mid, asPaid, { at: resBlock.time });
      const limits = fit.filter((p) => p.field === 'amount');
      const rest = fit.filter((p) => p.field !== 'amount');
      r.require(rest.length === 0, '5', `quote does not fit the mandate at reservation: ${rest.map((p) => p.reason).join('; ')}`);
      if (!limits.length) return r.pass('5', 'quote fits the mandate at reservation time');
      r.require(receipt.over_limit_approval, '5', `quote is over the mandate's limit (${limits.map((p) => p.reason).join('; ')}) and the receipt carries no approval`);
      const principalAtRes = await chain.accountInfo(mandate.principal_account, receipt.reservation.block);
      let approved = false;
      try {
        approved = await verifyMessageSignature(approvalMessage(record.quote_id, record.amount), receipt.over_limit_approval, principalAtRes);
      } catch {
        approved = false;
      }
      r.require(approved, '5', "the over-limit approval is not the principal's signature for this quote and amount");
      r.pass('5', 'over the limit, approved once by the principal for this exact quote and amount');
    });
  }

  // 8. Payment finalized, hash = committed tx_hash, sender/receiver/amount/memo match the record,
  //    in time, after the reservation.
  const payFound = !(payTx instanceof Error) && !(payBlock instanceof Error) && payTx !== null && payTx.hashFromNode === receipt.payment.tx;
  await section(out, '8', async (r: CheckRunner) => {
    if (payBlock instanceof Error) throw payBlock;
    if (payTx instanceof Error) throw payTx;
    r.require(payBlock.finalized, '8', 'payment block is not finalized');
    r.require(payTx && payTx.hashFromNode === receipt.payment.tx, '8', 'no such payment transaction at the recorded block position');
    const pay = payTx;
    r.require(pay.blockItemKind === 'accountTransaction', '8', `payment is a ${pay.blockItemKind} block item; only a plain v0 transfer with memo is accepted (sponsored transactions are rejected)`);
    r.require((await chain.finalizedIn(pay.hashFromNode)) === receipt.payment.block, '8', 'payment is not finalized in the recorded block');
    r.require(pay.hashLocal === pay.hashFromNode, '8', 'payment hash does not recompute from its contents');
    r.require(pay.sender === mandate.spending_account, '8', `payment sent by ${pay.sender}, not the mandate's spending account`);
    r.require(pay.payload.kind === 'transferWithMemo', '8', 'payment is not a CCD transfer with memo');
    r.require(pay.payload.to === record.pay_to, '8', `payment went to ${pay.payload.to}, not the purchase's pay_to`);
    r.require(pay.payload.microCcd === BigInt(record.amount), '8', `payment amount ${pay.payload.microCcd} differs from the purchase amount ${record.amount}`);
    let memoPid = '';
    try {
      memoPid = decodePurchaseMemo(pay.payload.memo);
    } catch {
      r.fail('8', 'payment memo is not a CBOR-encoded purchase_id');
    }
    r.require(memoPid === pid, '8', 'payment memo names a different purchase');
    if (!anchored || resBlock instanceof Error) {
      couldnt(r.checks, '8', "there's no verified reservation to compare the payment with");
      return;
    }
    r.require(pay.hashFromNode === anchored.txHash, '8', 'this payment is not the one the reservation committed to (hash differs from the committed tx_hash)');
    const latest = Math.min(parseTimestamp(mandate.expiry), parseTimestamp(quote.expiry), resBlock.time + mandate.exec_window_s);
    r.require(Number(pay.expiry) <= latest, '8', `payment expiry ${pay.expiry} is later than allowed (${latest})`);
    r.require(payBlock.time <= Number(pay.expiry), '8', 'payment included after its expiry');
    const before = resBlock.height < payBlock.height || (resBlock.hash === payBlock.hash && receipt.reservation.index < receipt.payment.index);
    r.require(before, '8', 'payment was finalized before (or without) its reservation');
    r.pass('8', `payment ${pay.hashFromNode} matches the purchase and the reservation, finalized after it`);
  });

  // 9. Signed by the spend key, under SPENDING's keys and threshold at that block.
  if (!payFound) {
    couldnt(out, '9', netErr ? `the network didn't answer (${netErr.message})` : "the payment isn't on the network at the recorded position");
  } else {
    const pay = payTx as ChainTx;
    await section(out, '9', async (r: CheckRunner) => {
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
    });
  }

  // 10. The seal: 10a Intel chain + TCB rule, 10b binds this payment, 10c measured code is
  //     allowed by the mandate, 10d it was on the app's Base allow-list at the payment (tdx.ts).
  //     Binds to the payment hash the receipt names; 8 checks that hash is the real payment.
  out.push(...(await checkSeal({
    attestationHex: receipt.attestation.quote, statedReportData: receipt.attestation.report_data, statedSpendKey: receipt.attestation.spend_key,
    expectedReportData: toHex(reportData(pid, receipt.payment.tx, mandate.enforcer.spend_key)), spendKey: mandate.enforcer.spend_key,
    allowedCode: mandate.enforcer.allowed_code, paymentTime: payBlock instanceof Error ? null : payBlock.time,
  }, chain.seal)));

  return verdictOf(out);
}
