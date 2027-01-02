// Budget and Stop state, kept by the enforcer until the mandate contract exists.
//
// The spec puts both in the contract (`reserve` checks spent + reserved + amount <= cap; `revoke`
// stops new reservations). There is no contract yet, so the enforcer, the only thing that can sign
// a payment, keeps them, and rebuilds them from the chain on start (recover.ts):
// - Spending: every finalized transfer out of SPENDING with a Sayso memo. A memo carries only the
//   purchase_id, which can't be traced back to a mandate, so after a restart a recovered payment
//   counts against every mandate whose window [not_before, expiry] contains it. That can over-count
//   when two mandates overlap in time; it never under-counts.
// - Stop: the principal's wallet signature, checked against the principal's keys on chain, and
//   recorded on chain by CONTROL (a STOP RegisterData) when broadcasting is on, so a restart can't
//   undo it. With broadcasting off (the local simulator) a Stop lives in memory only.
import { verifyMessageSignature, type AccountInfo, type AccountTransactionSignature } from '@concordium/web-sdk';
import { parseTimestamp, revokeMessage, type Mandate } from '@mandate/receipt';
import type { RecoveredPayment, RecoveredStop } from './recover.js';

export class BudgetError extends Error {}

export interface Window { from: number; to: number }
export const windowOf = (m: Pick<Mandate, 'not_before' | 'expiry'>): Window => ({ from: parseTimestamp(m.not_before), to: parseTimestamp(m.expiry) });

/** Running total per mandate: spent (payment finalized) + reserved (in flight). */
export class Budget {
  private readonly spent = new Map<string, bigint>();
  private readonly reserved = new Map<string, bigint>();
  private recovered: RecoveredPayment[] = [];
  /** Every purchase_id paid, recovered or made since start. A purchase is paid once. */
  private readonly paid = new Set<string>();

  /** Payments found on chain at start (recover.ts). */
  load(payments: RecoveredPayment[]) {
    this.recovered = [...payments];
    for (const p of payments) this.paid.add(p.purchaseId);
  }

  /** Paid, or its payment send was attempted (it may have landed). Either way: never again. */
  hasPaid(purchaseId: string) {
    return this.paid.has(purchaseId);
  }

  /**
   * Right before the payment send is attempted: from here the payment may land, so the purchase_id
   * is used for good and its reservation is never released (over-count, never under-count).
   */
  markUsed(purchaseId: string) {
    this.paid.add(purchaseId);
  }

  /** Spent and reserved for a mandate. With its window, recovered payments inside it count too. */
  status(mandateId: string, w?: Window) {
    let spent = this.spent.get(mandateId) ?? 0n;
    if (w) for (const p of this.recovered) if (p.time >= w.from && p.time <= w.to) spent += p.amount;
    return { spent, reserved: this.reserved.get(mandateId) ?? 0n };
  }

  /**
   * Reserve `amount` against `cap`, or throw. Spec: spent + reserved + amount <= cap.
   * `approvedOverCap`: the principal approved this one purchase over the limit (checked by the caller).
   */
  reserve(mandateId: string, w: Window, amount: bigint, cap: bigint, approvedOverCap = false) {
    const { spent, reserved } = this.status(mandateId, w);
    if (!approvedOverCap && spent + reserved + amount > cap) {
      throw new BudgetError(`over the mandate cap: ${spent} spent + ${reserved} reserved + ${amount} > ${cap}`);
    }
    this.reserved.set(mandateId, (this.reserved.get(mandateId) ?? 0n) + amount);
  }

  /** Payment finalized: move from reserved to spent. */
  settle(mandateId: string, purchaseId: string, amount: bigint) {
    this.reserved.set(mandateId, (this.reserved.get(mandateId) ?? 0n) - amount);
    this.spent.set(mandateId, (this.spent.get(mandateId) ?? 0n) + amount);
    this.paid.add(purchaseId);
  }

  /** Nothing was paid: give the reservation back. */
  release(mandateId: string, amount: bigint) {
    this.reserved.set(mandateId, (this.reserved.get(mandateId) ?? 0n) - amount);
  }
}

export interface Revocation {
  mandate_id: string;
  principal: string;
  /** Chain time when the enforcer accepted it (or the STOP record's block time), unix seconds. */
  at: number;
  /** CONTROL's STOP RegisterData transaction, when recorded on chain. */
  tx?: string;
}

/** True if `signature` is `principalInfo`'s wallet signature over `message`. */
export async function signedByPrincipal(message: string | Uint8Array, signature: AccountTransactionSignature, principalInfo: AccountInfo): Promise<boolean> {
  try {
    return await verifyMessageSignature(message, signature, principalInfo);
  } catch {
    return false;
  }
}

export class Revocations {
  private readonly byId = new Map<string, Revocation>();

  get(mandateId: string) {
    return this.byId.get(mandateId);
  }

  /** STOP records found on chain at start (recover.ts). */
  load(stops: RecoveredStop[]) {
    for (const s of stops) if (!this.byId.has(s.mandateId)) this.byId.set(s.mandateId, { mandate_id: s.mandateId, principal: '', at: s.time, tx: s.tx });
  }

  setTx(mandateId: string, tx: string) {
    const r = this.byId.get(mandateId);
    if (r) r.tx = tx;
  }

  /**
   * Accept a revocation if `signature` is the principal's signMessage over revokeMessage(mandateId),
   * valid under the principal account's keys in `principalInfo` (read from chain by the caller).
   */
  async revoke(mandateId: string, principal: string, signature: AccountTransactionSignature, principalInfo: AccountInfo, at: number): Promise<Revocation> {
    const existing = this.byId.get(mandateId);
    if (existing) return existing;
    if (!(await signedByPrincipal(revokeMessage(mandateId), signature, principalInfo))) {
      throw new BudgetError("stop request is not signed by the permission's principal account");
    }
    const r = { mandate_id: mandateId, principal, at };
    this.byId.set(mandateId, r);
    return r;
  }
}
