import type { Mandate } from './types.js';

/**
 * Canonical Concordium atomic statements for a mandate's `required_proof`.
 *
 * Both the proof-request page and the verifier build the statement with this function, and the
 * verifier demands the proven statement equals it exactly (spec check 2: "shows exactly
 * `required_proof`. A valid proof of something else does not count").
 *
 * Age: same shape as web-sdk `addMinimumAge(age)`, i.e. `dob` in [18000101, cutoff) where the
 * upper bound is exclusive and cutoff = (reference date + 1 day) with the year reduced by `age`.
 * web-sdk uses "today"; we use the mandate's `not_before` (UTC date) so the statement is a pure
 * function of the mandate and therefore reproducible by any verifier, at any later time.
 *
 * Country: `countryOfResidence` in the set, sorted.
 */
export const MIN_DOB = '18000101';

export type CanonicalStatement =
  | { type: 'AttributeInRange'; attributeTag: 'dob'; lower: string; upper: string }
  | { type: 'AttributeInSet'; attributeTag: 'countryOfResidence'; set: string[] };

export function ageCutoff(referenceIso: string, minAge: number): string {
  const d = new Date(referenceIso);
  d.setUTCDate(d.getUTCDate() + 1);
  const yyyy = String(d.getUTCFullYear() - minAge).padStart(4, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

export function requiredStatements(mandate: Pick<Mandate, 'required_proof' | 'not_before'>): CanonicalStatement[] {
  const out: CanonicalStatement[] = [];
  const rp = mandate.required_proof;
  if (rp.min_age !== undefined) {
    out.push({ type: 'AttributeInRange', attributeTag: 'dob', lower: MIN_DOB, upper: ageCutoff(mandate.not_before, rp.min_age) });
  }
  if (rp.country_in !== undefined) {
    out.push({ type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: [...rp.country_in].sort() });
  }
  return out;
}

/** Human wording for display. Only what was proved; country of residence is not a delivery address. */
export function describeRequiredProof(mandate: Pick<Mandate, 'required_proof'>): string {
  const parts: string[] = [];
  if (mandate.required_proof.min_age !== undefined) parts.push(`age ${mandate.required_proof.min_age}+`);
  if (mandate.required_proof.country_in) parts.push(`country of residence in ${mandate.required_proof.country_in.join(', ')}`);
  return `the mandate's principal proved ${parts.join(' and ')}`;
}
