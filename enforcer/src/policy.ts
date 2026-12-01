// Budget and revocation state, kept by the enforcer until the mandate contract exists.
//
// The spec puts both in the contract (`reserve` checks spent + reserved + amount <= cap; `revoke`
// stops new reservations). There is no contract yet, so the enforcer, which is the only thing that
// can sign a payment, keeps them. Limits of this stand-in, stated openly:
// - State is in memory. A restart forgets spending and revocations (a contract would not).
// - A revocation is the principal's own wallet signature; the enforcer checks it against the
//   principal's keys on chain. It is not anchored on chain.
import { verifyMessageSignature, type AccountInfo, type AccountTransactionSignature } from '@concordium/web-sdk';
import { revokeMessage } from '@mandate/receipt';

export class BudgetError extends Error {}

/** Running total per mandate: spent (payment finalized) + reserved (in flight). */
export class Budget {
  private readonly spent = new Map<string, bigint>();
  private readonly reserved = new Map<string, bigint>();

  status(mandateId: string) {
    return { spent: this.spent.get(mandateId) ?? 0n, reserved: this.reserved.get(mandateId) ?? 0n };
  }

  /** Reserve `amount` against `cap`, or throw. Spec: spent + reserved + amount <= cap. */
  reserve(mandateId: string, amount: bigint, cap: bigint) {
    const { spent, reserved } = this.status(mandateId);
    if (spent + reserved + amount > cap) {
      throw new BudgetError(`over the mandate cap: ${spent} spent + ${reserved} reserved + ${amount} > ${cap}`);
    }
    this.reserved.set(mandateId, reserved + amount);
  }

  /** Payment finalized: move from reserved to spent. */
  settle(mandateId: string, amount: bigint) {
    const { spent, reserved } = this.status(mandateId);
    this.reserved.set(mandateId, reserved - amount);
    this.spent.set(mandateId, spent + amount);
  }

  /** Nothing was paid: give the reservation back. */
  release(mandateId: string, amount: bigint) {
    const { reserved } = this.status(mandateId);
    this.reserved.set(mandateId, reserved - amount);
  }
}

export interface Revocation {
  mandate_id: string;
  principal: string;
  /** Chain time when the enforcer accepted it, unix seconds. */
  at: number;
}

export class Revocations {
  private readonly byId = new Map<string, Revocation>();

  get(mandateId: string) {
    return this.byId.get(mandateId);
  }

  /**
   * Accept a revocation if `signature` is the principal's signMessage over revokeMessage(mandateId),
   * valid under the principal account's keys in `principalInfo` (read from chain by the caller).
   */
  async revoke(mandateId: string, principal: string, signature: AccountTransactionSignature, principalInfo: AccountInfo, at: number): Promise<Revocation> {
    const existing = this.byId.get(mandateId);
    if (existing) return existing;
    let ok = false;
    try {
      ok = await verifyMessageSignature(revokeMessage(mandateId), signature, principalInfo);
    } catch {
      ok = false;
    }
    if (!ok) throw new BudgetError("stop request is not signed by the permission's principal account");
    const r = { mandate_id: mandateId, principal, at };
    this.byId.set(mandateId, r);
    return r;
  }
}
