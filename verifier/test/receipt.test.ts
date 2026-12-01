import { describe, expect, it } from 'vitest';
import { checkReceipt } from '../src/receipt.js';
import { requireMandate, type MerchantDeps } from '../src/merchant.js';
import { SAMPLE_ACCOUNTS, sampleWorld } from '../src/sample.js';
import { flipQuoteByte } from '../src/tdx.js';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe('checkReceipt (identity + payment) on the sample receipt', () => {
  it('accepts the genuine receipt', async () => {
    const w = await sampleWorld();
    const v = await checkReceipt(w.receipt, w);
    expect(v.result, JSON.stringify(v, null, 1)).toBe('AUTHORISED');
    expect(v.identity.checks.map((c) => c.check)).toEqual(['1', '2a', '2b', '2c', '2d']);
    expect(v.payment.checks.map((c) => c.check)).toEqual(['6', '7', '3', '1', '4', '5', '8', '9', '10a', '10b', '10c', '10d']);
  });

  it('one changed digit in the price fails check 6', async () => {
    const w = await sampleWorld();
    const r = clone(w.receipt);
    r.quote.amount = '31000000';
    const v = await checkReceipt(r, w);
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '6' });
  });

  it("one changed byte in the receipt's copy of the report data fails check 10b", async () => {
    const w = await sampleWorld();
    const r = clone(w.receipt);
    r.attestation.report_data = (r.attestation.report_data[0] === '0' ? '1' : '0') + r.attestation.report_data.slice(1);
    const v = await checkReceipt(r, w);
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '10b' });
  });

  it('one changed byte inside the hardware proof itself fails check 10a', async () => {
    const w = await sampleWorld();
    const r = clone(w.receipt);
    r.attestation.quote = flipQuoteByte(r.attestation.quote);
    const v = await checkReceipt(r, w);
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '10a' });
  });

  it('the bundled agent card: the right card passes check 3, a changed card or no card fails it', async () => {
    const w = await sampleWorld();
    const good = await checkReceipt(w.receipt, w);
    expect(good.result).toBe('AUTHORISED');
    expect(good.payment.checks.find((c) => c.check === '3')!.detail).toMatch(/bundled agent card matches the badge/);

    const changed = clone(w.receipt);
    const card = atob(changed.agent_card).replace('Sayso shopping agent', 'Sayso shopping agent!');
    changed.agent_card = btoa(card);
    expect(await checkReceipt(changed, w)).toMatchObject({ result: 'NOT_AUTHORISED', check: '3', reason: /does not match the badge/ });

    const missing = clone(w.receipt);
    missing.agent_card = '';
    expect(await checkReceipt(missing, w)).toMatchObject({ result: 'NOT_AUTHORISED', check: '3', reason: /doesn't include the agent card/ });
  });

  it('over the limit with the principal one-time approval passes check 5', async () => {
    const w = await sampleWorld({ overLimit: true });
    const v = await checkReceipt(w.receipt, w);
    expect(v.result, JSON.stringify(v.payment.checks)).toBe('AUTHORISED');
    expect(v.payment.checks.find((c) => c.check === '5')!.detail).toMatch(/approved once/);
  });

  it('over the limit without an approval, or with the approval edited, fails check 5', async () => {
    const none = await sampleWorld({ overLimit: true, approve: false });
    expect(await checkReceipt(none.receipt, none)).toMatchObject({ result: 'NOT_AUTHORISED', check: '5' });
    const w = await sampleWorld({ overLimit: true });
    const r = clone(w.receipt);
    const sig = r.over_limit_approval!['0']!;
    sig['0'] = (sig['0']![0] === 'a' ? 'b' : 'a') + sig['0']!.slice(1);
    expect(await checkReceipt(r, w)).toMatchObject({ result: 'NOT_AUTHORISED', check: '5' });
  });

  it('a receipt with no identity proof fails check 2', async () => {
    const w = await sampleWorld();
    const r = clone(w.receipt);
    r.identity_proof = null;
    const v = await checkReceipt(r, w);
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2' });
  });
});

describe('requireMandate (the shop gate)', () => {
  const offer = { item: 'Rioja Reserva 2019', category: 'wine', amount: '30000000' };
  async function deps(over: Partial<{ spent: bigint; revoked: boolean; now: number }> = {}) {
    const w = await sampleWorld();
    const d: MerchantDeps = {
      identity: w.identity,
      shopAccount: SAMPLE_ACCOUNTS.shop,
      chainTime: async () => over.now ?? Date.parse('2026-12-08T21:17:00Z') / 1000,
      status: async () => ({ spent: over.spent ?? 0n, reserved: 0n, revoked: over.revoked ?? false }),
    };
    const creds = { mandate: w.receipt.mandate, mandateSignature: w.receipt.mandate_signature as never, identityProof: w.receipt.identity_proof };
    return { d, creds };
  }

  it('refuses an agent with no permission: identity is not authority', async () => {
    const { d } = await deps();
    const g = await requireMandate(null, offer, d);
    expect(g).toMatchObject({ ok: false, code: 'no_permission' });
  });

  it('sells to an agent with a valid permission, with three lines', async () => {
    const { d, creds } = await deps();
    const g = await requireMandate(creds, offer, d);
    expect(g.ok, JSON.stringify(g)).toBe(true);
    expect(g.lines.map((l) => [l.key, l.ok])).toEqual([['adult', true], ['allowed', true], ['name', true]]);
  });

  it('refuses a permission signed by someone else (check 1)', async () => {
    const { d, creds } = await deps();
    const bad = { ...creds, mandateSignature: { 0: { 0: '00'.repeat(64) } } };
    const g = await requireMandate(bad, offer, d);
    expect(g).toMatchObject({ ok: false, code: 'not_adult' });
  });

  it('refuses once the person has stopped it', async () => {
    const { d, creds } = await deps({ revoked: true });
    expect(await requireMandate(creds, offer, d)).toMatchObject({ ok: false, code: 'stopped' });
  });

  it('refuses over the limit (30 spent, 30 more on a 50 cap)', async () => {
    const { d, creds } = await deps({ spent: 30_000_000n });
    expect(await requireMandate(creds, offer, d)).toMatchObject({ ok: false, code: 'not_allowed' });
  });

  it('refuses another category and an expired permission', async () => {
    const { d, creds } = await deps();
    expect(await requireMandate(creds, { ...offer, category: 'spirits' }, d)).toMatchObject({ ok: false, code: 'not_allowed' });
    const late = await deps({ now: Date.parse('2026-12-09T00:00:01Z') / 1000 });
    expect(await requireMandate(late.creds, offer, late.d)).toMatchObject({ ok: false, code: 'not_allowed' });
  });
});
