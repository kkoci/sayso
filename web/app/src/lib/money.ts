// Money on screen is always the token that actually moves (spec v1.2 "Demo units": never "£30"
// with CCD underneath). One place to change the label.
export const UNIT = 'CCD';
const DECIMALS = 6n;
const ONE = 10n ** DECIMALS;

/** "30000000" -> "30 CCD"; "12500000" -> "12.5 CCD". */
export function money(smallest: string | bigint, unit = true): string {
  const v = BigInt(smallest);
  const whole = v / ONE;
  const frac = (v % ONE).toString().padStart(Number(DECIMALS), '0').replace(/0+$/, '');
  const n = frac ? `${whole}.${frac}` : `${whole}`;
  return unit ? `${n} ${UNIT}` : n;
}

/** "50" or "12.5" (token units, from the parser) -> smallest unit string. */
export function toSmallest(units: string): string {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(units.trim());
  if (!m) throw new Error(`not an amount: ${units}`);
  return (BigInt(m[1]!) * ONE + BigInt((m[2] ?? '').padEnd(6, '0'))).toString();
}

/** "a" or "an" before a spoken number: an 8, an 11, an 18, an 80; a 30. */
export function article(spokenNumber: string): 'a' | 'an' {
  return /^(8|11|18)(\D|$)|^8/.test(spokenNumber) ? 'an' : 'a';
}
