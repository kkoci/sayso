import {
  EncodingError,
  assertAmount,
  assertHex,
  assertPlainJson,
  assertTimestamp,
  parseAmount,
  parseTimestamp,
} from './encoding.js';
import type { Mandate, PurchaseRecord, Quote, TokenRef } from './types.js';

const ACCOUNT_RE = /^[1-9A-HJ-NP-Za-km-z]{50}$/;

function fail(msg: string): never {
  throw new EncodingError(msg);
}

function exactKeys(obj: unknown, keys: readonly string[], optional: readonly string[], path: string): Record<string, unknown> {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) fail(`${path}: expected an object`);
  const o = obj as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!keys.includes(k) && !optional.includes(k)) fail(`${path}.${k}: unknown field`);
  }
  for (const k of keys) if (!(k in o)) fail(`${path}.${k}: missing`);
  return o;
}

function str(v: unknown, path: string): string {
  if (typeof v !== 'string' || v.length === 0) fail(`${path}: expected a non-empty string`);
  return v;
}

function int(v: unknown, path: string, min = 0): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) fail(`${path}: expected an integer >= ${min}`);
  return v;
}

export function assertAccount(v: unknown, path: string): asserts v is string {
  if (typeof v !== 'string' || !ACCOUNT_RE.test(v)) fail(`${path}: expected a Concordium account address`);
}

export function validateToken(t: unknown, path = 'token'): TokenRef {
  const o = exactKeys(t, ['kind', 'id', 'decimals'], [], path);
  if (o.kind !== 'CCD' && o.kind !== 'PLT') fail(`${path}.kind: expected "CCD" or "PLT"`);
  str(o.id, `${path}.id`);
  int(o.decimals, `${path}.decimals`);
  if (o.kind === 'CCD' && (o.id !== 'CCD' || o.decimals !== 6)) fail(`${path}: CCD must be {id:"CCD", decimals:6}`);
  return o as unknown as TokenRef;
}

export function tokensEqual(a: TokenRef, b: TokenRef): boolean {
  return a.kind === b.kind && a.id === b.id && a.decimals === b.decimals;
}

const MANDATE_KEYS = [
  'v', 'network', 'contract', 'principal_account', 'agent', 'spending_account', 'enforcer', 'token',
  'cap', 'per_item_cap', 'merchants', 'categories', 'required_proof', 'not_before', 'expiry',
  'exec_window_s', 'nonce',
] as const;

export function validateMandate(m: unknown): asserts m is Mandate {
  assertPlainJson(m, 'mandate');
  const o = exactKeys(m, MANDATE_KEYS, [], 'mandate');
  if (o.v !== 1) fail('mandate.v: expected 1');
  assertHex(o.network, 'mandate.network', 32);
  str(o.contract, 'mandate.contract');
  assertAccount(o.principal_account, 'mandate.principal_account');
  str(o.agent, 'mandate.agent');
  assertAccount(o.spending_account, 'mandate.spending_account');
  const e = exactKeys(o.enforcer, ['spend_key', 'control_account', 'key_version', 'allowed_code'], [], 'mandate.enforcer');
  assertHex(e.spend_key, 'mandate.enforcer.spend_key', 32);
  assertAccount(e.control_account, 'mandate.enforcer.control_account');
  int(e.key_version, 'mandate.enforcer.key_version', 1);
  if (!Array.isArray(e.allowed_code) || e.allowed_code.length === 0) fail('mandate.enforcer.allowed_code: expected a non-empty list');
  e.allowed_code.forEach((h, i) => assertHex(h, `mandate.enforcer.allowed_code[${i}]`, 32));
  validateToken(o.token, 'mandate.token');
  assertAmount(o.cap, 'mandate.cap');
  assertAmount(o.per_item_cap, 'mandate.per_item_cap');
  if (parseAmount(o.per_item_cap as string) > parseAmount(o.cap as string)) fail('mandate.per_item_cap: exceeds cap');
  if (!Array.isArray(o.merchants) || o.merchants.length === 0) fail('mandate.merchants: expected a non-empty list');
  o.merchants.forEach((a, i) => assertAccount(a, `mandate.merchants[${i}]`));
  if (!Array.isArray(o.categories) || o.categories.length === 0) fail('mandate.categories: expected a non-empty list');
  o.categories.forEach((c, i) => str(c, `mandate.categories[${i}]`));
  const rp = exactKeys(o.required_proof, [], ['min_age', 'country_in'], 'mandate.required_proof');
  if (rp.min_age === undefined && rp.country_in === undefined) fail('mandate.required_proof: must require something');
  if (rp.min_age !== undefined) int(rp.min_age, 'mandate.required_proof.min_age', 1);
  if (rp.country_in !== undefined) {
    if (!Array.isArray(rp.country_in) || rp.country_in.length === 0) fail('mandate.required_proof.country_in: expected a non-empty list');
    rp.country_in.forEach((c, i) => {
      if (typeof c !== 'string' || !/^[A-Z]{2}$/.test(c)) fail(`mandate.required_proof.country_in[${i}]: expected ISO 3166-1 alpha-2`);
    });
  }
  assertTimestamp(o.not_before, 'mandate.not_before');
  assertTimestamp(o.expiry, 'mandate.expiry');
  if (parseTimestamp(o.not_before as string) >= parseTimestamp(o.expiry as string)) fail('mandate: not_before must be before expiry');
  int(o.exec_window_s, 'mandate.exec_window_s', 1);
  assertHex(o.nonce, 'mandate.nonce', 16);
}

const QUOTE_KEYS = [
  'v', 'mandate_id', 'merchant', 'pay_to', 'item', 'category', 'token', 'amount', 'issued_at', 'expiry', 'quote_nonce',
] as const;

export function validateQuote(q: unknown): asserts q is Quote {
  assertPlainJson(q, 'quote');
  const o = exactKeys(q, QUOTE_KEYS, [], 'quote');
  if (o.v !== 1) fail('quote.v: expected 1');
  assertHex(o.mandate_id, 'quote.mandate_id', 32);
  assertAccount(o.merchant, 'quote.merchant');
  assertAccount(o.pay_to, 'quote.pay_to');
  str(o.item, 'quote.item');
  str(o.category, 'quote.category');
  validateToken(o.token, 'quote.token');
  assertAmount(o.amount, 'quote.amount');
  if (parseAmount(o.amount as string) === 0n) fail('quote.amount: must be positive');
  assertTimestamp(o.issued_at, 'quote.issued_at');
  assertTimestamp(o.expiry, 'quote.expiry');
  if (parseTimestamp(o.issued_at as string) >= parseTimestamp(o.expiry as string)) fail('quote: issued_at must be before expiry');
  assertHex(o.quote_nonce, 'quote.quote_nonce', 16);
}

const PURCHASE_KEYS = ['v', 'mandate_id', 'quote_id', 'agent', 'token', 'amount', 'pay_to'] as const;

export function validatePurchaseRecord(p: unknown): asserts p is PurchaseRecord {
  assertPlainJson(p, 'purchase_record');
  const o = exactKeys(p, PURCHASE_KEYS, [], 'purchase_record');
  if (o.v !== 1) fail('purchase_record.v: expected 1');
  assertHex(o.mandate_id, 'purchase_record.mandate_id', 32);
  assertHex(o.quote_id, 'purchase_record.quote_id', 32);
  str(o.agent, 'purchase_record.agent');
  validateToken(o.token, 'purchase_record.token');
  assertAmount(o.amount, 'purchase_record.amount');
  assertAccount(o.pay_to, 'purchase_record.pay_to');
}

export interface FitProblem {
  field: string;
  reason: string;
}

/**
 * Static checks that a quote fits a mandate (spec verifier checks 4 and 5, without chain state).
 * `spentAndReserved` is the budget already used; the contract enforces the cap, this is a pre-check.
 * `at` is the unix-seconds time to check the windows against (reservation time, or now).
 */
export function quoteFitsMandate(
  mandate: Mandate,
  mandateIdHex: string,
  quote: Quote,
  opts: { at?: number; spentAndReserved?: bigint } = {},
): FitProblem[] {
  const problems: FitProblem[] = [];
  const add = (field: string, reason: string) => problems.push({ field, reason });
  if (quote.mandate_id !== mandateIdHex) add('mandate_id', 'quote names a different mandate');
  if (!mandate.merchants.includes(quote.merchant)) add('merchant', 'shop is not listed in the mandate');
  if (quote.pay_to !== quote.merchant) add('pay_to', 'pay_to must equal merchant in v1.1');
  if (!mandate.categories.includes(quote.category)) add('category', 'category not allowed by the mandate');
  if (!tokensEqual(mandate.token, quote.token)) add('token', 'token differs from the mandate');
  const amount = BigInt(quote.amount);
  if (amount > BigInt(mandate.per_item_cap)) add('amount', 'over the per-item cap');
  if (amount + (opts.spentAndReserved ?? 0n) > BigInt(mandate.cap)) add('amount', 'over the mandate cap');
  const nb = parseTimestamp(mandate.not_before);
  const mexp = parseTimestamp(mandate.expiry);
  const issued = parseTimestamp(quote.issued_at);
  const qexp = parseTimestamp(quote.expiry);
  if (issued < nb || issued >= mexp) add('issued_at', 'quote issued outside the mandate window');
  if (opts.at !== undefined) {
    if (opts.at < nb) add('time', 'before mandate not_before');
    if (opts.at >= mexp) add('time', 'mandate expired');
    if (opts.at >= qexp) add('time', 'quote expired');
  }
  return problems;
}

export function buildPurchaseRecord(mandate: Mandate, mandateIdHex: string, quote: Quote, quoteIdHex: string): PurchaseRecord {
  return {
    v: 1,
    mandate_id: mandateIdHex,
    quote_id: quoteIdHex,
    agent: mandate.agent,
    token: { ...quote.token },
    amount: quote.amount,
    pay_to: quote.pay_to,
  };
}

/**
 * tx_expiry rule from the spec: no later than mandate expiry, quote expiry, and now + exec_window_s.
 * Returns unix seconds.
 */
export function txExpiry(mandate: Mandate, quote: Quote, nowUnix: number): number {
  return Math.min(parseTimestamp(mandate.expiry), parseTimestamp(quote.expiry), nowUnix + mandate.exec_window_s);
}
