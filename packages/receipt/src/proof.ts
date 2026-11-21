import type { Mandate } from './types.js';

/**
 * Canonical Concordium atomic statements for a mandate's `required_proof`.
 *
 * Both the proof-request page and the verifier build the statement with this function, and the
 * verifier demands the proven statement equals it exactly (spec check 2: "shows exactly
 * `required_proof`. A valid proof of something else does not count").
 *
 * Age: same shape as web-sdk `addMinimumAge(age)`, i.e. `dob` in [18000101, upper) with `upper`
 * exclusive. web-sdk uses "today"; we use the mandate's `not_before` (UTC date) so the statement is
 * a pure function of the mandate and therefore reproducible by any verifier, at any later time.
 *
 * upper = (not_before's UTC date minus `age` years) plus 1 day. Someone born on that "minus `age`
 * years" date is exactly `age` on not_before and passes; a day later fails. Years come off first,
 * then the day is added, so a 29 February birthday turns `age` on 1 March in a non-leap year:
 * not_before 2026-02-28 gives upper 20080229 (born 2008-02-29 fails), 2026-03-01 gives 20080302.
 * If the year-shifted date doesn't exist (not_before 29 Feb, target year not leap), it rolls to
 * 1 March, which is then itself the exclusive upper. `upper` is always a real calendar date.
 *
 * Country: `countryOfResidence` in the set, sorted.
 */
export const MIN_DOB = '18000101';

export type CanonicalStatement =
  | { type: 'AttributeInRange'; attributeTag: 'dob'; lower: string; upper: string }
  | { type: 'AttributeInSet'; attributeTag: 'countryOfResidence'; set: string[] };

export function ageCutoff(referenceIso: string, minAge: number): string {
  if (!Number.isInteger(minAge) || minAge < 0) throw new Error(`ageCutoff: bad age ${minAge}`);
  const ref = new Date(referenceIso);
  if (Number.isNaN(ref.getTime())) throw new Error(`ageCutoff: bad date ${referenceIso}`);
  const y = ref.getUTCFullYear() - minAge;
  const m = ref.getUTCMonth();
  const d = ref.getUTCDate();
  const shifted = new Date(0);
  shifted.setUTCFullYear(y, m, d); // setUTCFullYear avoids Date.UTC's 0..99 year mapping
  // 29 Feb into a non-leap year rolls to 1 Mar: that is already the first date that fails.
  if (shifted.getUTCDate() === d) shifted.setUTCDate(d + 1);
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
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
