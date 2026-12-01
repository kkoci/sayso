// POST /spike/purchase {mandate, quote, quoteSignature}   (bearer token, phase 4)
//
// 1. verify the quote signature against SHOP's on-chain keys; check the quote names this mandate
//    and fits it; run-1 hard caps (<= 1 CCD, pay_to == SHOP)
// 2. build the purchase record and purchase_id
// 3. build + sign the payment (SPENDING -> pay_to, memo = CBOR text string of purchase_id hex, expiry = tx_expiry),
//    signed with the spend key at key index 1, and hash it locally BEFORE sending anything
// 4. stand-in reservation: CONTROL sends RegisterData(purchase_id || tx_hash), wait for finalization
// 5. only then broadcast the payment and wait for finalization
// 6. attest reportData(purchase_id, tx_hash, spend_key)
// 7. return the receipt and timings
//
// `?dry_run=1` stops after step 3 and returns what would be sent. Nothing is broadcast unless
// ENFORCER_ALLOW_BROADCAST=1. One purchase in flight at a time.
import {
  AccountAddress, verifyMessageSignature,
  type AccountInfo, type AccountTransactionSignature, type ConcordiumGRPCClient,
} from '@concordium/web-sdk';
import type { Hono } from 'hono';
import {
  buildPurchaseRecord, encodePurchaseMemo, idSignMessage, mandateId, purchaseId, quoteFitsMandate, quoteId,
  reservationStandinData, txExpiry, validateMandate, validateQuote,
  type Mandate, type Quote, type SpikeReceipt,
} from '@mandate/receipt';
import { Budget, BudgetError, Revocations } from './policy.js';
import { Broadcaster, buildPayment, buildRegisterData, grpcClient, nextNonce, type BuiltTx } from './concordium.js';
import { attestPurchase, bearerOk, type AppDeps, type PurchaseLedger } from './server.js';

/** Hard cap per purchase, whatever the mandate says (testnet demo: 50 CCD; run 1 was 1 CCD). */
export const MAX_MICRO_CCD = 50_000_000n;
export const ENCLAVE_KEY_INDEX = 1;

export class InMemoryLedger implements PurchaseLedger {
  private readonly pairs = new Set<string>();
  add(purchaseId: string, txHash: string) {
    this.pairs.add(`${purchaseId}:${txHash}`);
  }
  has(purchaseId: string, txHash: string) {
    return this.pairs.has(`${purchaseId}:${txHash}`);
  }
}

export interface PurchaseConfig {
  spending: string;
  control: string;
  shop: string;
}

export interface PurchaseChain {
  accountInfo(address: string): Promise<AccountInfo>;
  nextNonce(address: string): Promise<{ nonce: bigint; allFinal: boolean }>;
  broadcaster: Pick<Broadcaster, 'isEnabled' | 'send' | 'waitFinalized'>;
  /** Index of the transaction inside its block. */
  indexInBlock(txHash: string): Promise<number>;
  /**
   * "Now" for every expiry and window check: the slot time of the last finalized block, unix
   * seconds. Never the host clock: a TDX guest's clock is set by the host, which we don't trust.
   */
  chainTime(): Promise<number>;
}

export function grpcPurchaseChain(grpc: ConcordiumGRPCClient = grpcClient()): PurchaseChain {
  return {
    accountInfo: async (a) => {
      const cs = await grpc.getConsensusStatus();
      return grpc.getAccountInfo(AccountAddress.fromBase58(a), cs.lastFinalizedBlock);
    },
    nextNonce: (a) => nextNonce(grpc, a),
    broadcaster: new Broadcaster(grpc),
    chainTime: async () => {
      const cs = await grpc.getConsensusStatus();
      const bi = await grpc.getBlockInfo(cs.lastFinalizedBlock);
      return Math.floor(bi.blockSlotTime.getTime() / 1000);
    },
    indexInBlock: async (h) => {
      const { TransactionHash } = await import('@concordium/web-sdk');
      const st = await grpc.getBlockItemStatus(TransactionHash.fromHexString(h));
      if (st.status !== 'finalized') throw new Error('not finalized');
      const idx = (st.outcome.summary as { index?: bigint } | null)?.index;
      if (idx === undefined) throw new Error('no index in block item summary');
      return Number(idx);
    },
  };
}

export class PurchaseError extends Error {
  constructor(public readonly status: 400 | 403 | 409 | 422 | 500 | 502, message: string) {
    super(message);
  }
}

/** Shop quote signature: Concordium account message signature over the 32 raw bytes of quote_id. */
export async function verifyQuoteSignature(qid: string, sig: AccountTransactionSignature, shopInfo: AccountInfo): Promise<boolean> {
  try {
    return await verifyMessageSignature(idSignMessage(qid), sig, shopInfo);
  } catch {
    return false;
  }
}

export interface PurchaseResult {
  dry_run: boolean;
  purchase_id: string;
  quote_id: string;
  mandate_id: string;
  payment: { tx_hash: string; nonce: string; expiry: number; memo_hex: string };
  reservation: { tx_hash: string; nonce: string; data_hex: string };
  receipt?: SpikeReceipt;
  timings_ms?: Record<string, number>;
}

export interface PolicyState {
  budget: Budget;
  revocations: Revocations;
}

export interface PurchaseBody {
  mandate: Mandate;
  quote: Quote;
  quoteSignature: AccountTransactionSignature;
  /** The principal's signature over mandate_id, carried into the receipt (verifier check 1). */
  mandateSignature?: AccountTransactionSignature;
  /** The principal's identity proof (presentation JSON), carried into the receipt (verifier check 2). */
  identityProof?: unknown;
}

export async function runPurchase(
  d: Pick<AppDeps, 'keys' | 'dstack' | 'info'> & { ledger: InMemoryLedger } & PolicyState,
  cfg: PurchaseConfig,
  chain: PurchaseChain,
  body: PurchaseBody,
  opts: { dryRun: boolean },
): Promise<PurchaseResult> {
  const t0 = Date.now(); // timings only, never policy
  const { mandate, quote, quoteSignature } = body;
  try {
    validateMandate(mandate);
    validateQuote(quote);
  } catch (e) {
    throw new PurchaseError(400, (e as Error).message);
  }

  // The mandate must name this enforcer and these accounts.
  if (mandate.spending_account !== cfg.spending) throw new PurchaseError(422, 'mandate names a different spending account');
  if (mandate.enforcer.control_account !== cfg.control) throw new PurchaseError(422, 'mandate names a different control account');
  if (mandate.enforcer.spend_key !== d.keys.spend.publicKeyHex) throw new PurchaseError(422, "mandate names a different spend key than this enforcer's");
  if (!mandate.enforcer.allowed_code.includes(d.info.compose_hash)) throw new PurchaseError(422, "this enforcer's compose hash is not in the mandate's allowed_code");

  // Run-1 hard caps.
  if (quote.token.kind !== 'CCD') throw new PurchaseError(422, 'this enforcer pays CCD only');
  if (BigInt(quote.amount) > MAX_MICRO_CCD) throw new PurchaseError(422, `hard cap: amount must be at most ${MAX_MICRO_CCD} microCCD`);
  if (quote.pay_to !== cfg.shop) throw new PurchaseError(422, 'hard cap: pay_to must be SHOP');

  const mid = mandateId(mandate);
  // Revoked mandates get no new reservations (spec "Revocation: the one rule").
  if (d.revocations.get(mid)) throw new PurchaseError(403, 'mandate revoked: the principal stopped this permission');
  // Expiry is checked against chain time, not the host clock.
  const t = await chain.chainTime();
  const used = d.budget.status(mid);
  const problems = quoteFitsMandate(mandate, mid, quote, { at: t, spentAndReserved: used.spent + used.reserved });
  if (problems.length) throw new PurchaseError(422, `quote does not fit mandate: ${problems.map((p) => `${p.field}: ${p.reason}`).join('; ')}`);

  const qid = quoteId(quote);
  const shopInfo = await chain.accountInfo(quote.merchant);
  if (!(await verifyQuoteSignature(qid, quoteSignature, shopInfo))) {
    throw new PurchaseError(403, "quote signature does not verify against the shop account's on-chain keys");
  }

  const record = buildPurchaseRecord(mandate, mid, quote, qid);
  const pid = purchaseId(record);

  // One payment in flight per spending account: refuse unless every SPENDING tx is finalized.
  const spendNonce = await chain.nextNonce(cfg.spending);
  if (!spendNonce.allFinal) throw new PurchaseError(409, 'SPENDING has a non-finalized transaction; one payment in flight at a time');
  const controlNonce = await chain.nextNonce(cfg.control);
  if (!controlNonce.allFinal) throw new PurchaseError(409, 'CONTROL has a non-finalized transaction');

  const expiry = txExpiry(mandate, quote, t);
  const memo = encodePurchaseMemo(pid);
  const tSign0 = Date.now();
  const payment = await buildPayment({
    sender: cfg.spending,
    to: quote.pay_to,
    microCcd: BigInt(quote.amount),
    memo,
    nonce: spendNonce.nonce,
    expiry,
    signer: d.keys.spend.accountSignerInternal(ENCLAVE_KEY_INDEX),
  });
  const signMs = Date.now() - tSign0;
  const anchorData = reservationStandinData(pid, payment.hash);
  const reservation = await buildRegisterData({
    sender: cfg.control,
    data: anchorData,
    nonce: controlNonce.nonce,
    expiry: t + mandate.exec_window_s,
    signer: d.keys.control.accountSignerInternal(ENCLAVE_KEY_INDEX),
  });
  d.ledger.add(pid, payment.hash);

  const result: PurchaseResult = {
    dry_run: opts.dryRun,
    purchase_id: pid,
    quote_id: qid,
    mandate_id: mid,
    payment: { tx_hash: payment.hash, nonce: String(payment.nonce), expiry: payment.expiry, memo_hex: Buffer.from(memo).toString('hex') },
    reservation: { tx_hash: reservation.hash, nonce: String(reservation.nonce), data_hex: Buffer.from(anchorData).toString('hex') },
  };
  if (opts.dryRun) return { ...result, timings_ms: { sign: signMs } };
  if (!chain.broadcaster.isEnabled) throw new PurchaseError(403, 'broadcast disabled on this enforcer (ENFORCER_ALLOW_BROADCAST is not 1)');

  // Budget first (stand-in for the contract's cap check), then reserve on chain and wait for
  // finalization; only then send the payment.
  const amount = BigInt(quote.amount);
  try {
    d.budget.reserve(mid, amount, BigInt(mandate.cap));
  } catch (e) {
    if (e instanceof BudgetError) throw new PurchaseError(422, e.message);
    throw e;
  }
  let paymentSent = false;
  let resFinal: { block: string; outcome: 'success' | 'reject' };
  let payFinal: { block: string; outcome: 'success' | 'reject' };
  let reserveMs: number;
  let payMs: number;
  try {
    const tRes0 = Date.now();
    await sendAndCheck(chain, reservation, 'reservation');
    resFinal = await chain.broadcaster.waitFinalized(reservation.hash);
    if (resFinal.outcome !== 'success') throw new PurchaseError(502, `reservation rejected on chain (${reservation.hash}); payment NOT sent`);
    reserveMs = Date.now() - tRes0;

    const tPay0 = Date.now();
    await sendAndCheck(chain, payment, 'payment');
    paymentSent = true;
    payFinal = await chain.broadcaster.waitFinalized(payment.hash);
    if (payFinal.outcome !== 'success') throw new PurchaseError(502, `payment rejected on chain (${payment.hash})`);
    payMs = Date.now() - tPay0;
  } catch (e) {
    // Release only when the payment was never sent. A sent payment can still land until its
    // expiry, so its reservation stays counted (spec release rule: never on a timeout).
    if (!paymentSent) d.budget.release(mid, amount);
    throw e;
  }
  d.budget.settle(mid, amount);

  const att = await attestPurchase(d, pid, payment.hash);

  const receipt: SpikeReceipt = {
    v: 1,
    mandate,
    mandate_signature: body.mandateSignature ?? '',
    identity_proof: body.identityProof ?? null,
    quote,
    quote_signature: quoteSignature as SpikeReceipt['quote_signature'],
    purchase_record: record,
    reservation: { kind: 'register-data-standin', tx: reservation.hash, block: resFinal.block, index: await chain.indexInBlock(reservation.hash) },
    payment: { tx: payment.hash, block: payFinal.block, index: await chain.indexInBlock(payment.hash) },
    agent_card: '',
    attestation: { quote: att.attestation, event_log: '', collateral: '', report_data: att.report_data, spend_key: d.keys.spend.publicKeyHex },
    attestation_checked_at: att.attested_at,
  };
  return {
    ...result,
    receipt,
    timings_ms: { sign: signMs, reserve_finalized: reserveMs, payment_finalized: payMs, attestation: att.attest_ms, total: Date.now() - t0 },
  };
}

async function sendAndCheck(chain: PurchaseChain, tx: BuiltTx, what: string) {
  try {
    await chain.broadcaster.send(tx);
  } catch (e) {
    throw new PurchaseError(502, `${what} send failed: ${(e as Error).message}`);
  }
}

/**
 * Mount POST /spike/purchase, POST /revoke and GET /mandates/:id.
 * Config from env: MANDATE_SPENDING, MANDATE_CONTROL, MANDATE_SHOP.
 */
export function registerPurchaseRoute(
  app: Hono, d: AppDeps, chain: PurchaseChain = grpcPurchaseChain(),
  policy: PolicyState = { budget: new Budget(), revocations: new Revocations() },
) {
  let inFlight = false;

  // Budget and revocation status of a mandate. Public: a shop asks this before selling.
  app.get('/mandates/:id', (c) => {
    const id = c.req.param('id');
    if (!/^[0-9a-f]{64}$/.test(id)) return c.json({ error: 'expected a mandate_id' }, 400);
    const { spent, reserved } = policy.budget.status(id);
    const rev = policy.revocations.get(id);
    return c.json({ mandate_id: id, spent: String(spent), reserved: String(reserved), revoked: rev ? { at: rev.at } : null });
  });

  // Stop: the principal's wallet signature over revokeMessage(mandate_id). No bearer token: the
  // signature is the authority, and repeating it is harmless.
  app.post('/revoke', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { mandate?: Mandate; signature?: AccountTransactionSignature } | null;
    try {
      validateMandate(body?.mandate);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
    if (!body?.signature || typeof body.signature !== 'object') return c.json({ error: 'signature missing' }, 400);
    const m = body.mandate as Mandate;
    const mid = mandateId(m);
    try {
      const info = await chain.accountInfo(m.principal_account);
      const r = await policy.revocations.revoke(mid, m.principal_account, body.signature, info, await chain.chainTime());
      return c.json({ revoked: true, mandate_id: mid, at: r.at });
    } catch (e) {
      if (e instanceof BudgetError) return c.json({ error: e.message }, 403);
      return c.json({ error: (e as Error).message }, 502);
    }
  });

  app.post('/spike/purchase', async (c) => {
    if (!bearerOk(c.req.header('authorization'), d.token)) return c.json({ error: 'unauthorised' }, 401);
    const cfg = { spending: process.env.MANDATE_SPENDING ?? '', control: process.env.MANDATE_CONTROL ?? '', shop: process.env.MANDATE_SHOP ?? '' };
    if (!cfg.spending || !cfg.control || !cfg.shop) return c.json({ error: 'MANDATE_SPENDING, MANDATE_CONTROL and MANDATE_SHOP must be set' }, 500);
    if (inFlight) return c.json({ error: 'a purchase is already in flight' }, 409);
    inFlight = true;
    try {
      const body = await c.req.json();
      const r = await runPurchase({ ...d, ...policy, ledger: d.ledger as InMemoryLedger }, cfg, chain, body, { dryRun: c.req.query('dry_run') === '1' });
      return c.json(r);
    } catch (e) {
      if (e instanceof PurchaseError) return c.json({ error: e.message }, e.status);
      return c.json({ error: (e as Error).message }, 500);
    } finally {
      inFlight = false;
    }
  });
}

