// POST /spike/purchase {mandate, quote, quoteSignature, mandateSignature}   (bearer token, phase 4)
//
// 0. the mandate must name the principal pinned in the compose file (MANDATE_PRINCIPAL), and
//    mandateSignature must be that account's wallet signature over mandate_id, under its keys on
//    chain. Checked first, before any budget, signing or broadcast step, dry runs included.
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
  approvalMessage, buildPurchaseRecord, encodePurchaseMemo, idSignMessage, mandateId, purchaseId, quoteFitsMandate, quoteId,
  reservationStandinData, txExpiry, validateMandate, validateQuote,
  type Mandate, type Quote, type SpikeReceipt,
} from '@mandate/receipt';
import { Budget, BudgetError, Revocations, signedByPrincipal, windowOf } from './policy.js';
import { stopRecordData } from './recover.js';
import { Broadcaster, buildPayment, buildRegisterData, grpcClient, nextNonce, type BuiltTx } from './concordium.js';
import { attestPurchase, bearerOk, type AppDeps, type PurchaseLedger } from './server.js';
import { redact } from './redact.js';

/**
 * Hard cap per purchase, whatever the mandate or an over-limit approval says (testnet demo: 100 CCD,
 * so an approved 80 CCD bottle fits; run 1 was 1 CCD).
 */
export const MAX_MICRO_CCD = 100_000_000n;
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
  /** The one principal this enforcer pays for (MANDATE_PRINCIPAL). Written literally in the compose
   *  file, so it is covered by the compose hash the attestation measures. */
  principal: string;
}

/**
 * Startup check: null if the config lets the enforcer start, else why not. The enforcer pays for one
 * principal, so it refuses to start without a valid MANDATE_PRINCIPAL (main.ts exits with code 5).
 */
export function checkStartupConfig(env: Record<string, string | undefined>): string | null {
  const p = env.MANDATE_PRINCIPAL;
  if (!p) return 'MANDATE_PRINCIPAL is not set: the enforcer pays only for the one principal named in its compose file';
  try {
    AccountAddress.fromBase58(p);
  } catch {
    return 'MANDATE_PRINCIPAL is not a Concordium account address';
  }
  return null;
}

/** The enforcer's config, from the measured compose file. Empty strings when a value is not set. */
export function purchaseConfig(): PurchaseConfig {
  return {
    spending: process.env.MANDATE_SPENDING ?? '', control: process.env.MANDATE_CONTROL ?? '',
    shop: process.env.MANDATE_SHOP ?? '', principal: process.env.MANDATE_PRINCIPAL ?? '',
  };
}

/**
 * The mandate names the pinned principal, and `signature` is that account's wallet signature over
 * mandate_id under its keys on chain. Returns the principal's account info, for the approval check.
 */
export async function checkPrincipal(mandate: Mandate, mid: string, signature: unknown, principal: string, chain: Pick<PurchaseChain, 'accountInfo'>): Promise<AccountInfo> {
  if (!principal) throw new PurchaseError(500, 'MANDATE_PRINCIPAL must be set');
  if (mandate.principal_account !== principal) throw new PurchaseError(422, "mandate names a different principal than this enforcer's");
  if (!signature || typeof signature !== 'object') throw new PurchaseError(400, 'mandate signature missing: the principal must sign the mandate id');
  const info = await chain.accountInfo(principal);
  if (!(await signedByPrincipal(idSignMessage(mid), signature as AccountTransactionSignature, info))) {
    throw new PurchaseError(403, "mandate signature does not verify against the principal account's on-chain keys");
  }
  return info;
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
  /** Per mandate: the payment whose send was attempted and not yet seen final. Stop reports it. */
  paymentsInFlight: Map<string, { purchase_id: string; tx_hash: string }>;
  /** False until recovery from the chain has caught up (recover.ts). Purchases, Stop and status wait for it. */
  sync: { ready: boolean; reason?: string };
}

export function newPolicy(ready = true): PolicyState {
  return { budget: new Budget(), revocations: new Revocations(), paymentsInFlight: new Map(), sync: { ready } };
}

export interface PurchaseBody {
  mandate: Mandate;
  quote: Quote;
  quoteSignature: AccountTransactionSignature;
  /** The principal's signature over mandate_id, carried into the receipt (verifier check 1). */
  mandateSignature?: AccountTransactionSignature;
  /** The principal's identity proof (presentation JSON), carried into the receipt (verifier check 2). */
  identityProof?: unknown;
  /** "Allow this once": the principal's signature over approvalMessage(quote_id, amount). */
  overLimitApproval?: AccountTransactionSignature;
  /** The agent card's bytes (base64), as served at reservation, carried into the receipt so the
   *  verifier can match them to the badge's on-chain hash (check 3). Not policy: the verifier checks it. */
  agentCard?: string;
}

/** Largest agent card the enforcer will carry into a receipt. */
export const MAX_AGENT_CARD_BYTES = 16 * 1024;

function checkAgentCard(b64: unknown): string {
  if (b64 === undefined || b64 === '') return '';
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) throw new PurchaseError(400, 'agentCard must be base64');
  if (Buffer.from(b64, 'base64').length > MAX_AGENT_CARD_BYTES) throw new PurchaseError(400, `agentCard is larger than ${MAX_AGENT_CARD_BYTES} bytes`);
  return b64;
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
    throw new PurchaseError(400, redact(e));
  }
  const agentCard = checkAgentCard(body.agentCard);

  // Before anything else: this enforcer's one principal, and their signature over this mandate.
  const mid = mandateId(mandate);
  const principalInfo = await checkPrincipal(mandate, mid, body.mandateSignature, cfg.principal, chain);

  // The mandate must name this enforcer and these accounts.
  if (mandate.spending_account !== cfg.spending) throw new PurchaseError(422, 'mandate names a different spending account');
  if (mandate.enforcer.control_account !== cfg.control) throw new PurchaseError(422, 'mandate names a different control account');
  if (mandate.enforcer.spend_key !== d.keys.spend.publicKeyHex) throw new PurchaseError(422, "mandate names a different spend key than this enforcer's");
  if (!mandate.enforcer.allowed_code.includes(d.info.compose_hash)) throw new PurchaseError(422, "this enforcer's compose hash is not in the mandate's allowed_code");

  // Run-1 hard caps.
  if (quote.token.kind !== 'CCD') throw new PurchaseError(422, 'this enforcer pays CCD only');
  if (BigInt(quote.amount) > MAX_MICRO_CCD) throw new PurchaseError(422, `hard cap: amount must be at most ${MAX_MICRO_CCD} microCCD`);
  if (quote.pay_to !== cfg.shop) throw new PurchaseError(422, 'hard cap: pay_to must be SHOP');

  // Revoked mandates get no new reservations (spec "Revocation: the one rule").
  if (d.revocations.get(mid)) throw new PurchaseError(403, 'mandate revoked: the principal stopped this permission');
  // A purchase is paid once: a replayed quote, or a replayed over-limit approval, stops here, also
  // when its payment was only attempted (it may have landed). Before the budget check, so a retry
  // is told why.
  const qid = quoteId(quote);
  const record = buildPurchaseRecord(mandate, mid, quote, qid);
  const pid = purchaseId(record);
  if (d.budget.hasPaid(pid)) throw new PurchaseError(409, 'this purchase was already paid or its payment was already sent (purchase_id seen before)');
  // Expiry is checked against chain time, not the host clock.
  const t = await chain.chainTime();
  const w = windowOf(mandate);
  const used = d.budget.status(mid, w);
  const problems = quoteFitsMandate(mandate, mid, quote, { at: t, spentAndReserved: used.spent + used.reserved });
  // Only the limits ("amount": per-item cap, mandate cap) can be waived, and only by the principal.
  const overLimit = problems.filter((p) => p.field === 'amount');
  const other = problems.filter((p) => p.field !== 'amount');
  if (other.length) throw new PurchaseError(422, `quote does not fit mandate: ${other.map((p) => `${p.field}: ${p.reason}`).join('; ')}`);
  if (overLimit.length && !body.overLimitApproval) {
    throw new PurchaseError(422, `quote does not fit mandate: ${overLimit.map((p) => `${p.field}: ${p.reason}`).join('; ')}`);
  }

  const shopInfo = await chain.accountInfo(quote.merchant);
  if (!(await verifyQuoteSignature(qid, quoteSignature, shopInfo))) {
    throw new PurchaseError(403, "quote signature does not verify against the shop account's on-chain keys");
  }


  // "Allow this once": the principal's signature over this exact quote id and amount.
  let approved = false;
  if (overLimit.length && body.overLimitApproval) {
    if (!(await signedByPrincipal(approvalMessage(qid, quote.amount), body.overLimitApproval, principalInfo))) {
      throw new PurchaseError(403, 'over-limit approval is not the principal\'s signature for this quote and amount');
    }
    approved = true;
  }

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
    d.budget.reserve(mid, w, amount, BigInt(mandate.cap), approved);
  } catch (e) {
    if (e instanceof BudgetError) throw new PurchaseError(422, e.message);
    throw e;
  }
  const stopped = () => new PurchaseError(403, 'mandate revoked: the principal stopped this permission; payment NOT sent');
  // True from the moment the payment send is attempted. After that nothing is released.
  let paymentAttempted = false;
  let resFinal: { block: string; outcome: 'success' | 'reject' };
  let payFinal: { block: string; outcome: 'success' | 'reject' };
  let reserveMs: number;
  let payMs: number;
  try {
    const tRes0 = Date.now();
    // Stop may have arrived while this purchase was checked and signed. Checked with no await
    // between the check and the send call.
    if (d.revocations.get(mid)) throw stopped();
    await sendAndCheck(chain, reservation, 'reservation');
    resFinal = await chain.broadcaster.waitFinalized(reservation.hash);
    if (resFinal.outcome !== 'success') throw new PurchaseError(502, `reservation rejected on chain (${reservation.hash}); payment NOT sent`);
    reserveMs = Date.now() - tRes0;

    const tPay0 = Date.now();
    // Again right before the payment: if stopped, the signed payment is discarded (never sent).
    // No await between this check, marking the purchase used, and the send call.
    if (d.revocations.get(mid)) throw stopped();
    if (d.budget.hasPaid(pid)) throw new PurchaseError(409, 'this purchase was already paid or its payment was already sent (purchase_id seen before)');
    d.budget.markUsed(pid);
    d.paymentsInFlight.set(mid, { purchase_id: pid, tx_hash: payment.hash });
    paymentAttempted = true;
    await sendAndCheck(chain, payment, 'payment');
    payFinal = await chain.broadcaster.waitFinalized(payment.hash);
    if (payFinal.outcome !== 'success') throw new PurchaseError(502, `payment rejected on chain (${payment.hash})`);
    payMs = Date.now() - tPay0;
  } catch (e) {
    // Release only when the payment send was never attempted. Once attempted (even if the call
    // threw or timed out) the payment may still land until its expiry, so the reservation stays
    // counted and the purchase_id stays used (spec release rule: never on a timeout).
    if (!paymentAttempted) d.budget.release(mid, amount);
    throw e;
  }
  d.budget.settle(mid, pid, amount);
  if (d.paymentsInFlight.get(mid)?.purchase_id === pid) d.paymentsInFlight.delete(mid);

  const att = await attestPurchase(d, pid, payment.hash);

  const receipt: SpikeReceipt = {
    v: 1,
    mandate,
    mandate_signature: body.mandateSignature as SpikeReceipt['mandate_signature'],
    identity_proof: body.identityProof ?? null,
    quote,
    quote_signature: quoteSignature as SpikeReceipt['quote_signature'],
    purchase_record: record,
    reservation: { kind: 'register-data-standin', tx: reservation.hash, block: resFinal.block, index: await chain.indexInBlock(reservation.hash) },
    payment: { tx: payment.hash, block: payFinal.block, index: await chain.indexInBlock(payment.hash) },
    agent_card: agentCard,
    attestation: { quote: att.attestation, event_log: '', collateral: '', report_data: att.report_data, spend_key: d.keys.spend.publicKeyHex },
    attestation_checked_at: att.attested_at,
    ...(approved ? { over_limit_approval: body.overLimitApproval as SpikeReceipt['quote_signature'] } : {}),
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
    throw new PurchaseError(502, `${what} send failed: ${redact(e)}`);
  }
}

/**
 * Mount POST /spike/purchase, POST /revoke and GET /mandates/:id.
 * Config from env, set literally in the compose file: MANDATE_SPENDING, MANDATE_CONTROL, MANDATE_SHOP,
 * MANDATE_PRINCIPAL.
 */
export function registerPurchaseRoute(
  app: Hono, d: AppDeps, chain: PurchaseChain = grpcPurchaseChain(),
  policy: PolicyState = newPolicy(),
) {
  let inFlight = false;
  // Public: a fixed message. The reason (node errors) goes to the log only, redacted (main.ts).
  const notReady = () => ({ error: 'catching up with the chain; try again shortly' });

  // Budget and Stop status of a mandate. Public: a shop asks this before selling. The mandate (not
  // just its id) is needed, because payments recovered from the chain are counted by its window.
  app.post('/mandates/status', async (c) => {
    if (!policy.sync.ready) return c.json(notReady(), 503);
    const body = (await c.req.json().catch(() => null)) as { mandate?: Mandate } | null;
    try {
      validateMandate(body?.mandate);
    } catch (e) {
      return c.json({ error: redact(e, [d.token]) }, 400);
    }
    const m = body!.mandate as Mandate;
    const id = mandateId(m);
    const { spent, reserved } = policy.budget.status(id, windowOf(m));
    const rev = policy.revocations.get(id);
    return c.json({ mandate_id: id, spent: String(spent), reserved: String(reserved), revoked: rev ? { at: rev.at, tx: rev.tx ?? null } : null });
  });

  // Stop: the principal's wallet signature over revokeMessage(mandate_id). No bearer token: the
  // signature is the authority, and repeating it is harmless.
  app.post('/revoke', async (c) => {
    if (!policy.sync.ready) return c.json(notReady(), 503);
    const body = (await c.req.json().catch(() => null)) as { mandate?: Mandate; signature?: AccountTransactionSignature } | null;
    try {
      validateMandate(body?.mandate);
    } catch (e) {
      return c.json({ error: redact(e, [d.token]) }, 400);
    }
    if (!body?.signature || typeof body.signature !== 'object') return c.json({ error: 'signature missing' }, 400);
    const m = body.mandate as Mandate;
    const mid = mandateId(m);
    const { principal } = purchaseConfig();
    if (!principal) return c.json({ error: 'MANDATE_PRINCIPAL must be set' }, 500);
    // Only the pinned principal's mandates can be stopped, and only with that account's keys.
    if (m.principal_account !== principal) return c.json({ error: "mandate names a different principal than this enforcer's" }, 422);
    try {
      const info = await chain.accountInfo(principal);
      const already = policy.revocations.get(mid);
      const r = await policy.revocations.revoke(mid, principal, body.signature, info, await chain.chainTime());
      // Read when the Stop took effect: a payment whose send already started may still land.
      const inFlight = policy.paymentsInFlight.get(mid) ?? null;
      // Record it on chain from CONTROL, so a restart can't undo it (recover.ts reads it back).
      let recorded: string | null = r.tx ?? null;
      if (!already && chain.broadcaster.isEnabled) try {
        const control = process.env.MANDATE_CONTROL ?? '';
        const nonce = await chain.nextNonce(control);
        const tx = await buildRegisterData({
          sender: control, data: stopRecordData(mid, body.signature), nonce: nonce.nonce, expiry: r.at + 120,
          signer: d.keys.control.accountSignerInternal(ENCLAVE_KEY_INDEX),
        });
        await chain.broadcaster.send(tx);
        const fin = await chain.broadcaster.waitFinalized(tx.hash);
        if (fin.outcome === 'success') {
          recorded = tx.hash;
          policy.revocations.setTx(mid, tx.hash);
        }
      } catch (e) {
        // Stopped in memory already; only the on-chain record failed. Say so, don't hide it.
        console.error(`stop for ${mid} not recorded on chain: ${redact(e, [d.token])}`);
      }
      return c.json({
        revoked: true, mandate_id: mid, at: r.at, recorded_on_chain: recorded,
        payment_in_flight: inFlight,
        ...(inFlight ? { note: 'a payment was already in flight when Stop arrived; it may still land. Nothing new will be paid.' } : {}),
      });
    } catch (e) {
      if (e instanceof BudgetError) return c.json({ error: redact(e, [d.token]) }, 403);
      return c.json({ error: redact(e, [d.token]) }, 502);
    }
  });

  app.post('/spike/purchase', async (c) => {
    if (!bearerOk(c.req.header('authorization'), d.token)) return c.json({ error: 'unauthorised' }, 401);
    const cfg = purchaseConfig();
    if (!cfg.spending || !cfg.control || !cfg.shop || !cfg.principal) return c.json({ error: 'MANDATE_SPENDING, MANDATE_CONTROL, MANDATE_SHOP and MANDATE_PRINCIPAL must be set' }, 500);
    if (!policy.sync.ready) return c.json(notReady(), 503);
    if (inFlight) return c.json({ error: 'a purchase is already in flight' }, 409);
    inFlight = true;
    try {
      const body = await c.req.json().catch(() => undefined);
      if (body === undefined || typeof body !== 'object' || body === null) return c.json({ error: 'the request body must be a JSON object' }, 400);
      const r = await runPurchase({ ...d, ...policy, ledger: d.ledger as InMemoryLedger }, cfg, chain, body, { dryRun: c.req.query('dry_run') === '1' });
      return c.json(r);
    } catch (e) {
      if (e instanceof PurchaseError) return c.json({ error: redact(e, [d.token]) }, e.status);
      return c.json({ error: redact(e, [d.token]) }, 500);
    } finally {
      inFlight = false;
    }
  });
}

