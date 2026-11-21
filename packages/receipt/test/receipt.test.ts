import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  DOMAIN, EncodingError, REPORT_DATA_MAX_BYTES, buildPurchaseRecord, decodePurchaseMemo, encodePurchaseMemo,
  formatTimestamp, isTimestamp, jcs, mandateId, parseReservationStandinData, purchaseId, quoteFitsMandate,
  quoteId, reportData, reservationStandinData, toHex, txExpiry, idSignMessage, walletSignMessageObject, ID_SIGN_SCHEMA_BASE64,
  type Mandate, type PurchaseRecord, type Quote,
} from '../src/index.js';

const vectors = JSON.parse(readFileSync(new URL('../vectors.json', import.meta.url), 'utf8')) as {
  inputs: { mandate: Mandate; quote: Quote; purchase_record: PurchaseRecord; tx_hash: string; spend_key: string };
  expected: Record<string, string>;
};
const { mandate, quote, purchase_record, tx_hash, spend_key } = vectors.inputs;
const clone = <T>(x: T): T => structuredClone(x);

describe('test vectors', () => {
  it('ids match the stored vectors', () => {
    expect(mandateId(mandate)).toBe(vectors.expected.mandate_id);
    expect(quoteId(quote)).toBe(vectors.expected.quote_id);
    expect(purchaseId(purchase_record)).toBe(vectors.expected.purchase_id);
    expect(toHex(encodePurchaseMemo(vectors.expected.purchase_id!))).toBe(vectors.expected.memo);
    expect(toHex(reportData(vectors.expected.purchase_id!, tx_hash, spend_key))).toBe(vectors.expected.report_data);
  });

  it('cross-check: node:crypto over hand-written JCS gives the same purchase_id', () => {
    // Hand-written RFC 8785 form: keys sorted by UTF-16 code units, no whitespace.
    const p = purchase_record;
    const handJcs =
      `{"agent":"${p.agent}","amount":"${p.amount}","mandate_id":"${p.mandate_id}","pay_to":"${p.pay_to}",` +
      `"quote_id":"${p.quote_id}","token":{"decimals":6,"id":"CCD","kind":"CCD"},"v":1}`;
    expect(new TextDecoder().decode(jcs(p))).toBe(handJcs);
    const h = createHash('sha256').update('mandate/v1/purchase').update(Buffer.from([0])).update(handJcs).digest('hex');
    expect(h).toBe(vectors.expected.purchase_id);
  });

  it('cross-check: report data with node:crypto sha512', () => {
    const h = createHash('sha512')
      .update('mandate/v1/attest').update(Buffer.from([0]))
      .update(Buffer.from(vectors.expected.purchase_id!, 'hex'))
      .update(Buffer.from(tx_hash, 'hex'))
      .update(Buffer.from(spend_key, 'hex'))
      .digest('hex');
    expect(h).toBe(vectors.expected.report_data);
    expect(h.length / 2).toBe(REPORT_DATA_MAX_BYTES);
  });

  it('purchase record is rebuilt from mandate + quote', () => {
    expect(buildPurchaseRecord(mandate, vectors.expected.mandate_id!, quote, vectors.expected.quote_id!)).toEqual(purchase_record);
  });

  it('domains differ, so the same object hashes differently per domain', () => {
    const ids = new Set(Object.values(DOMAIN).map((d) =>
      createHash('sha256').update(d).update(Buffer.from([0])).update(jcs(purchase_record)).digest('hex')));
    expect(ids.size).toBe(Object.values(DOMAIN).length);
  });
});

/** Every leaf path of an object, with a mutated value of the same type that still validates. */
function mutations(obj: unknown, path: (string | number)[] = []): { path: (string | number)[]; mutate: (v: unknown) => unknown }[] {
  if (Array.isArray(obj)) return obj.flatMap((v, i) => mutations(v, [...path, i]));
  if (obj && typeof obj === 'object') return Object.entries(obj).flatMap(([k, v]) => mutations(v, [...path, k]));
  return [{ path, mutate: (v) => v }];
}

function setAt(obj: unknown, path: (string | number)[], value: unknown) {
  let cur = obj as Record<string | number, unknown>;
  for (const p of path.slice(0, -1)) cur = cur[p] as Record<string | number, unknown>;
  cur[path[path.length - 1]!] = value;
}
function getAt(obj: unknown, path: (string | number)[]): unknown {
  return path.reduce<unknown>((o, p) => (o as Record<string | number, unknown>)[p], obj);
}

/** A different but still-valid value for a leaf. */
function altValue(v: unknown, path: (string | number)[]): unknown {
  const key = String(path[path.length - 1]);
  if (typeof v === 'number') return key === 'v' ? 1 : v + 1;
  if (typeof v !== 'string') throw new Error('unexpected leaf');
  if (/^[0-9a-f]+$/.test(v) && v.length % 2 === 0 && v.length >= 32) return (v[0] === '0' ? '1' : '0') + v.slice(1);
  if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return v.replace(/:(\d\d)Z$/, (_, s: string) => `:${String((Number(s) + 1) % 60).padStart(2, '0')}Z`);
  if (/^\d+$/.test(v)) return String(BigInt(v) - 1n);
  if (/^[1-9A-HJ-NP-Za-km-z]{50}$/.test(v)) return '3iqr8EFCCM7nkQzGcUCY3qggZToiBnE6tu9k1ZezX1YVVV1ZTS';
  if (key === 'kind') return v === 'CCD' ? 'PLT' : 'CCD';
  if (/^[A-Z]{2}$/.test(v)) return v === 'GB' ? 'IE' : 'GB';
  return v + 'x';
}

describe('changing any single field changes the id', () => {
  const cases: [string, unknown, (x: never) => string][] = [
    ['mandate', mandate, mandateId as (x: never) => string],
    ['quote', quote, quoteId as (x: never) => string],
    ['purchase_record', purchase_record, purchaseId as (x: never) => string],
  ];
  for (const [name, obj, idFn] of cases) {
    const base = idFn(obj as never);
    for (const { path } of mutations(obj)) {
      if (path[path.length - 1] === 'v') continue; // v is fixed at 1
      it(`${name}.${path.join('.')}`, () => {
        const m = clone(obj);
        const old = getAt(m, path);
        let next = altValue(old, path);
        // token.kind CCD->PLT needs id/decimals still valid: PLT accepts any id.
        if (path.join('.').endsWith('token.id') && (getAt(m, [...path.slice(0, -1), 'kind']) === 'CCD')) {
          setAt(m, [...path.slice(0, -1), 'kind'], 'PLT');
          next = 'EURtest';
        }
        if (path.join('.').endsWith('token.decimals')) setAt(m, [...path.slice(0, -1), 'kind'], 'PLT');
        setAt(m, path, next);
        let id: string;
        try {
          id = idFn(m as never);
        } catch (e) {
          // A mutation the validator rejects is also a change the id cannot absorb.
          expect(e).toBeInstanceOf(EncodingError);
          return;
        }
        expect(id).not.toBe(base);
      });
    }
  }
});

describe('encoding rules', () => {
  it('rejects floats', () => {
    const m = clone(mandate) as unknown as Record<string, unknown>;
    m.exec_window_s = 60.5;
    expect(() => mandateId(m as unknown as Mandate)).toThrow(/integer/);
    expect(() => jcs({ a: 1.5 })).toThrow(/safe integers/);
    expect(() => jcs({ a: 2 ** 60 })).toThrow(/safe integers/);
    expect(() => jcs({ a: NaN })).toThrow();
  });

  it('rejects numeric amounts and non-canonical amount strings', () => {
    for (const bad of [30000000, '030000000', '-1', '1.5', '1e6', ' 1']) {
      const q = clone(quote) as unknown as Record<string, unknown>;
      q.amount = bad;
      expect(() => quoteId(q as unknown as Quote), String(bad)).toThrow(EncodingError);
    }
  });

  it('rejects upper-case hex and 0x', () => {
    const m = clone(mandate);
    m.nonce = m.nonce.toUpperCase().replace(/^/, '');
    m.nonce = '0x' + mandate.nonce.slice(2);
    expect(() => mandateId(m)).toThrow(EncodingError);
    const m2 = clone(mandate);
    m2.enforcer.spend_key = mandate.enforcer.spend_key.toUpperCase();
    expect(() => mandateId(m2)).toThrow(EncodingError);
  });

  it('times: UTC whole seconds only', () => {
    expect(isTimestamp('2026-11-25T14:05:00Z')).toBe(true);
    for (const bad of ['2026-11-25T14:05:00.000Z', '2026-11-25T14:05:00+00:00', '2026-11-25 14:05:00Z', '2026-02-30T00:00:00Z', '2026-11-25T14:05Z']) {
      expect(isTimestamp(bad), bad).toBe(false);
    }
    expect(formatTimestamp(1795615500)).toBe('2026-11-25T14:05:00Z');
  });

  it('rejects unknown and missing fields', () => {
    expect(() => mandateId({ ...mandate, extra: 1 } as Mandate)).toThrow(/unknown field/);
    const { nonce: _n, ...noNonce } = mandate;
    expect(() => mandateId(noNonce as Mandate)).toThrow(/missing/);
  });
});

describe('memo', () => {
  const pid = vectors.expected.purchase_id!;
  it('is a 66-byte CBOR text string of the lowercase hex purchase_id and round-trips', () => {
    const memo = encodePurchaseMemo(pid);
    expect(memo.length).toBe(66);
    // Independent construction: CBOR major type 3 (text), 1-byte length 0x40 = 64.
    expect(toHex(memo)).toBe('7840' + Buffer.from(pid, 'ascii').toString('hex'));
    expect(decodePurchaseMemo(memo)).toBe(pid);
  });
  it('rejects anything but the canonical form', () => {
    const memo = encodePurchaseMemo(pid);
    expect(() => decodePurchaseMemo(memo.subarray(1))).toThrow();
    expect(() => decodePurchaseMemo(Uint8Array.from([...memo, 0]))).toThrow();
    // v1.1 form: CBOR byte string of the 32 raw bytes.
    expect(() => decodePurchaseMemo(Uint8Array.from([0x58, 0x20, ...Buffer.from(pid, 'hex')]))).toThrow();
    // Uppercase hex text.
    expect(() => decodePurchaseMemo(Uint8Array.from([0x78, 0x40, ...Buffer.from(pid.toUpperCase(), 'ascii')]))).toThrow(/lowercase/);
    // Same text with a non-minimal CBOR length (0x79 0x00 0x40).
    expect(() => decodePurchaseMemo(Uint8Array.from([0x79, 0x00, 0x40, ...Buffer.from(pid, 'ascii')]))).toThrow();
    expect(() => encodePurchaseMemo(pid.toUpperCase())).toThrow();
  });
});

describe('id signatures', () => {
  it('signs the 32 raw bytes of the id; the wallet object carries the same bytes as hex', () => {
    const qid = vectors.expected.quote_id!;
    expect(toHex(idSignMessage(qid))).toBe(qid);
    expect(idSignMessage(qid).length).toBe(32);
    expect(walletSignMessageObject(qid)).toEqual({ data: qid, schema: ID_SIGN_SCHEMA_BASE64 });
    expect(Buffer.from(ID_SIGN_SCHEMA_BASE64, 'base64').toString('hex')).toBe('1e20000000');
    expect(() => idSignMessage(qid.slice(2))).toThrow();
  });
});

describe('reservation stand-in data', () => {
  it('is purchase_id || tx_hash and round-trips', () => {
    const d = reservationStandinData(vectors.expected.purchase_id!, tx_hash);
    expect(d.length).toBe(64);
    expect(parseReservationStandinData(d)).toEqual({ purchaseId: vectors.expected.purchase_id, txHash: tx_hash });
  });
});

describe('quote fits mandate', () => {
  const mid = vectors.expected.mandate_id!;
  it('accepts the fixture', () => {
    expect(quoteFitsMandate(mandate, mid, quote, { at: Date.parse('2026-11-25T14:01:00Z') / 1000 })).toEqual([]);
  });
  it('flags each problem', () => {
    const q = { ...clone(quote), amount: '60000000', category: 'spirits', mandate_id: '00'.repeat(32) };
    const fields = quoteFitsMandate(mandate, mid, q, { at: Date.parse('2026-11-25T14:06:00Z') / 1000 }).map((p) => p.field);
    expect(fields).toEqual(expect.arrayContaining(['mandate_id', 'category', 'amount', 'time']));
  });
  it('tx_expiry is the earliest of mandate expiry, quote expiry, now + exec window', () => {
    const now = Date.parse('2026-11-25T14:00:30Z') / 1000;
    expect(txExpiry(mandate, quote, now)).toBe(now + 60);
    expect(txExpiry(mandate, quote, now + 250)).toBe(Date.parse(quote.expiry) / 1000);
  });
});

describe('required statements', () => {
  it('builds the canonical age + country statement from the mandate', async () => {
    const { requiredStatements } = await import('../src/index.js');
    expect(requiredStatements(mandate)).toEqual([
      { type: 'AttributeInRange', attributeTag: 'dob', lower: '18000101', upper: '20081126' },
      { type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: ['GB'] },
    ]);
  });
  it('age cutoff depends only on the UTC date of not_before, never on today', async () => {
    const { requiredStatements, ageCutoff } = await import('../src/index.js');
    // Same UTC date, different times: same statement.
    const a = requiredStatements({ ...mandate, not_before: '2026-11-25T00:00:00Z' });
    const b = requiredStatements({ ...mandate, not_before: '2026-11-25T23:59:59Z' });
    expect(a).toEqual(b);
    // Different not_before date: different cutoff. Far-future not_before is not clamped to today.
    expect(ageCutoff('2030-01-31T12:00:00Z', 18)).toBe('20120201');
    expect(ageCutoff('2026-12-31T12:00:00Z', 18)).toBe('20090101');
    // Someone born exactly 18 years before not_before is inside [lower, upper): upper is exclusive.
    const upper = ageCutoff('2026-11-25T12:00:00Z', 18);
    expect('20081125' < upper).toBe(true);
    expect('20081126' < upper).toBe(false);
  });
  it('not_before 2026-11-21: upper 20081122; born 2008-11-21 passes, 2008-11-22 fails', async () => {
    const { ageCutoff } = await import('../src/index.js');
    const upper = ageCutoff('2026-11-21T09:00:00Z', 18);
    expect(upper).toBe('20081122');
    const passes = (dob: string) => '18000101' <= dob && dob < upper;
    expect(passes('20081121')).toBe(true);
    expect(passes('20081122')).toBe(false);
    expect(passes('19900101')).toBe(true);
  });
  it('29 February birthday turns 18 on 1 March in a non-leap year', async () => {
    const { ageCutoff } = await import('../src/index.js');
    const passes = (nb: string, dob: string) => dob < ageCutoff(nb, 18);
    // Born 2008-02-29 (leap). 2026 is not a leap year.
    expect(ageCutoff('2026-02-28T12:00:00Z', 18)).toBe('20080229');
    expect(passes('2026-02-28T12:00:00Z', '20080229')).toBe(false);
    expect(passes('2026-02-28T12:00:00Z', '20080228')).toBe(true);
    expect(ageCutoff('2026-03-01T12:00:00Z', 18)).toBe('20080302');
    expect(passes('2026-03-01T12:00:00Z', '20080229')).toBe(true);
    expect(passes('2026-03-01T12:00:00Z', '20080301')).toBe(true);
    expect(passes('2026-03-01T12:00:00Z', '20080302')).toBe(false);
    // not_before on 29 Feb, target year not leap: 2010-02-29 doesn't exist, upper is 1 March.
    expect(ageCutoff('2028-02-29T12:00:00Z', 18)).toBe('20100301');
    expect(passes('2028-02-29T12:00:00Z', '20100228')).toBe(true);
    expect(passes('2028-02-29T12:00:00Z', '20100301')).toBe(false);
    // Both leap: plain plus one day.
    expect(ageCutoff('2028-02-29T12:00:00Z', 20)).toBe('20080301');
    // The upper bound is always a real calendar date (the wallet sees it).
    for (const nb of ['2026-02-28', '2026-03-01', '2028-02-28', '2028-02-29', '2026-12-31', '2027-01-01']) {
      const u = ageCutoff(`${nb}T00:00:00Z`, 18);
      const d = new Date(`${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6)}T00:00:00Z`);
      expect(d.toISOString().slice(0, 10).replaceAll('-', '')).toBe(u);
    }
  });
  it('statement is a pure function of the mandate: same output whatever today is', async () => {
    const { requiredStatements } = await import('../src/index.js');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-19T10:00:00Z'));
      const a = JSON.stringify(requiredStatements(mandate));
      vi.setSystemTime(new Date('2031-06-01T23:00:00Z'));
      const b = JSON.stringify(requiredStatements(mandate));
      expect(a).toBe(b);
    } finally {
      vi.useRealTimers();
    }
    expect(() => requiredStatements({ ...mandate, not_before: 'nope' })).toThrow();
  });
});
