import canonicalize from 'canonicalize';
import { bytesToHex, hexToBytes as nobleHexToBytes } from '@noble/hashes/utils.js';

export class EncodingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EncodingError';
  }
}

const HEX_RE = /^(?:[0-9a-f]{2})*$/;
const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const AMOUNT_RE = /^(?:0|[1-9][0-9]*)$/;

/** Lowercase hex without 0x, optionally of an exact byte length. */
export function isHex(value: unknown, bytes?: number): value is string {
  if (typeof value !== 'string' || !HEX_RE.test(value)) return false;
  return bytes === undefined || value.length === bytes * 2;
}

export function assertHex(value: unknown, field: string, bytes?: number): asserts value is string {
  if (!isHex(value, bytes)) {
    const len = bytes === undefined ? '' : ` of ${bytes} bytes`;
    throw new EncodingError(`${field}: expected lowercase hex without 0x${len}`);
  }
}

export function hexToBytes(hex: string, field = 'hex'): Uint8Array {
  assertHex(hex, field);
  return nobleHexToBytes(hex);
}

export function toHex(bytes: Uint8Array): string {
  return bytesToHex(bytes);
}

/** RFC 3339, UTC (`Z`), whole seconds, and a real calendar date. */
export function isTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = TIME_RE.exec(value);
  if (!m) return false;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().replace('.000Z', 'Z') === value;
}

export function assertTimestamp(value: unknown, field: string): asserts value is string {
  if (!isTimestamp(value)) {
    throw new EncodingError(`${field}: expected RFC 3339 UTC whole seconds like 2026-11-25T14:05:00Z`);
  }
}

export function parseTimestamp(value: string, field = 'time'): number {
  assertTimestamp(value, field);
  return Date.parse(value) / 1000;
}

export function formatTimestamp(unixSeconds: number | bigint): string {
  const s = Number(unixSeconds);
  if (!Number.isSafeInteger(s)) throw new EncodingError('timestamp: not a whole number of seconds');
  return new Date(s * 1000).toISOString().replace('.000Z', 'Z');
}

export function isAmount(value: unknown): value is string {
  return typeof value === 'string' && AMOUNT_RE.test(value);
}

export function assertAmount(value: unknown, field: string): asserts value is string {
  if (!isAmount(value)) {
    throw new EncodingError(`${field}: expected a decimal string in smallest units, no sign, no leading zeros`);
  }
}

export function parseAmount(value: string, field = 'amount'): bigint {
  assertAmount(value, field);
  return BigInt(value);
}

/**
 * Walk a JSON value and refuse anything that is not plain JSON with integer numbers.
 * Floats, NaN, Infinity, unsafe integers, bigint, undefined, functions, Dates, and
 * non-plain objects are all rejected so the hash input is never ambiguous.
 */
export function assertPlainJson(value: unknown, path = '$'): void {
  if (value === null) return;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return;
    case 'number':
      if (!Number.isSafeInteger(value)) {
        throw new EncodingError(`${path}: numbers must be safe integers (no floats); use a decimal string for amounts`);
      }
      if (Object.is(value, -0)) throw new EncodingError(`${path}: -0 is not allowed`);
      return;
    case 'object': {
      if (Array.isArray(value)) {
        value.forEach((v, i) => assertPlainJson(v, `${path}[${i}]`));
        return;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new EncodingError(`${path}: only plain objects are allowed`);
      }
      for (const [k, v] of Object.entries(value)) {
        if (v === undefined) throw new EncodingError(`${path}.${k}: undefined is not allowed`);
        assertPlainJson(v, `${path}.${k}`);
      }
      return;
    }
    default:
      throw new EncodingError(`${path}: ${typeof value} is not allowed in hashed JSON`);
  }
}

/** RFC 8785 JSON Canonicalization Scheme bytes, after the strict checks above. */
export function jcs(value: unknown): Uint8Array {
  assertPlainJson(value);
  const s = canonicalize(value);
  if (s === undefined) throw new EncodingError('value cannot be canonicalized');
  return new TextEncoder().encode(s);
}
