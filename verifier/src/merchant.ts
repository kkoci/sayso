// requireMandate(): the shop's gate before it quotes or sells to an agent. Browser-safe.
//
// An agent must present the principal's mandate, the principal's signature over mandate_id and the
// identity proof made for it. The shop sells only if:
//   adult    checkIdentity passes: signed by the principal (1), proof verifies (2a), challenge is
//            this mandate (2b), proof belongs to the principal's account (2c), and it shows exactly
//            required_proof (2d). Because of 2d the shop learns the age/country predicate only:
//            no name, no date of birth. That is what the "Name: hidden" line rests on.
//   allowed  this shop is listed, the item's category and price fit, the running total stays under
//            the cap, chain time is inside the mandate window, and the mandate is not stopped.
// Identity is not authority: a valid agent with no mandate, or someone else's, is refused.
import {
  mandateId, parseTimestamp, quoteFitsMandate, validateMandate,
  type AccountSignatureMap, type Mandate, type Quote,
} from '@mandate/receipt';
import { checkIdentity, type IdentityChain } from './identity.js';
import type { Verdict } from './verdict.js';

export interface AgentCredentials {
  mandate: Mandate;
  mandateSignature: AccountSignatureMap;
  /** Presentation JSON (string or parsed). */
  identityProof: unknown;
}

export interface MandateStatus {
  spent: bigint;
  reserved: bigint;
  revoked: boolean;
}

export interface MerchantDeps {
  identity: IdentityChain;
  /** The shop's own Concordium account. */
  shopAccount: string;
  /** Chain time, unix seconds (last finalized block). */
  chainTime(): Promise<number>;
  /** Spent, reserved and revoked, from the mandate's budget holder (contract, or enforcer for now). */
  status(mandateId: string): Promise<MandateStatus>;
}

export interface Offer {
  item: string;
  category: string;
  /** Smallest unit, decimal string. */
  amount: string;
}

export type GateLine = { key: 'adult' | 'allowed' | 'name'; ok: boolean; detail: string };

export type GateResult =
  | { ok: true; mandateId: string; lines: GateLine[]; identity: Verdict }
  | { ok: false; reason: string; code: 'no_permission' | 'bad_permission' | 'not_adult' | 'not_allowed' | 'stopped'; lines: GateLine[]; identity?: Verdict };

/**
 * `limits: false` is for quoting: the shop still requires a verified adult's agent, a listed shop,
 * an allowed category, the window and no Stop, but leaves the spending limits to the enforcer
 * (which is also where a principal's one-time over-limit approval is checked).
 */
export async function requireMandate(creds: Partial<AgentCredentials> | null | undefined, offer: Offer, d: MerchantDeps, opts: { limits?: boolean } = {}): Promise<GateResult> {
  if (!creds || !creds.mandate || !creds.identityProof || !creds.mandateSignature) {
    return { ok: false, code: 'no_permission', reason: 'no permission presented: identity is not authority', lines: [] };
  }
  const m = creds.mandate;
  try {
    validateMandate(m);
  } catch (e) {
    return { ok: false, code: 'bad_permission', reason: `permission is malformed: ${(e as Error).message}`, lines: [] };
  }
  const mid = mandateId(m);
  const proof = typeof creds.identityProof === 'string' ? creds.identityProof : JSON.stringify(creds.identityProof);
  const identity = await checkIdentity(m, proof, d.identity, creds.mandateSignature);
  const lines: GateLine[] = [];
  if (identity.result !== 'AUTHORISED') {
    lines.push({ key: 'adult', ok: false, detail: `check ${identity.check}: ${identity.reason}` });
    return { ok: false, code: 'not_adult', reason: identity.reason, lines, identity };
  }
  lines.push({ key: 'adult', ok: true, detail: identity.checks.map((c) => `${c.check}: ${c.detail}`).join('\n') });

  const status = await d.status(mid);
  if (status.revoked) {
    lines.push({ key: 'allowed', ok: false, detail: 'the person stopped this permission' });
    return { ok: false, code: 'stopped', reason: 'the person stopped this permission', lines, identity };
  }
  const now = await d.chainTime();
  // A quote-shaped probe for the static fit checks. Its times are "now" and the mandate's expiry.
  const nowIso = new Date(now * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const probe: Quote = {
    v: 1, mandate_id: mid, merchant: d.shopAccount, pay_to: d.shopAccount, item: offer.item, category: offer.category,
    token: m.token, amount: offer.amount, issued_at: nowIso, expiry: m.expiry, quote_nonce: '00'.repeat(16),
  };
  const problems = (parseTimestamp(m.expiry) > now
    ? quoteFitsMandate(m, mid, probe, { at: now, spentAndReserved: status.spent + status.reserved })
    : [{ field: 'time', reason: 'mandate expired' }]
  ).filter((p) => opts.limits !== false || p.field !== 'amount');
  if (problems.length) {
    const reason = problems.map((p) => p.reason).join('; ');
    lines.push({ key: 'allowed', ok: false, detail: reason });
    return { ok: false, code: 'not_allowed', reason, lines, identity };
  }
  lines.push({ key: 'allowed', ok: true, detail: `shop listed; ${offer.category} allowed; ${offer.amount} fits with ${status.spent + status.reserved} used of ${m.cap}; inside the window at chain time ${nowIso}` });
  lines.push({ key: 'name', ok: true, detail: 'the proof shows exactly the required statements (check 2d): an age range and a country set, no attributes revealed' });
  return { ok: true, mandateId: mid, lines, identity };
}
