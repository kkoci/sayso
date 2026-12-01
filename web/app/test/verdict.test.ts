// The receipt page's verdict, on the sample receipt: the real verifier, grouped into five rows.
import { describe, expect, it } from 'vitest';
import { sampleWorld } from '@mandate/verifier/sample';
import { tamperPrice, tamperSeal, verify } from '../src/lib/verify.js';

const states = (o: Awaited<ReturnType<typeof verify>>) => Object.fromEntries(o.rows.map((r) => [r.key, r.state]));

describe('verdict', () => {
  it('a good receipt: "Yes. It was allowed." with five green rows', async () => {
    const w = await sampleWorld();
    const o = await verify(w.receipt, w, true);
    expect(o.kind).toBe('allowed');
    expect(o.headline).toBe('Yes. It was allowed.');
    expect(states(o)).toEqual({ adult: 'pass', agent: 'pass', shop: 'pass', limit: 'pass', sealed: 'pass' });
    expect(o.rows.find((r) => r.key === 'adult')!.text).toBe('Over 18. Their name was not shared.');
    expect(o.rows.find((r) => r.key === 'adult')!.proof.find((p) => p.label === 'Proved')!.value).toBe('age 18+');
  });

  it('the adult row never claims more than the proof: a proof showing extra facts fails, and the text does not repeat them', async () => {
    const w = await sampleWorld();
    const real = w.identity.verifyPresentation;
    const identity = {
      ...w.identity,
      verifyPresentation: async (json: string, n: 'Testnet', b: string) => {
        const v = await real(json, n, b);
        const cs = v.credentialStatements[0]!;
        return { ...v, credentialStatements: [{ ...cs, statement: [...cs.statement, { type: 'AttributeInSet', attributeTag: 'countryOfResidence', set: ['GB'] }] }] };
      },
    };
    const o = await verify(w.receipt, { payment: w.payment, identity }, true);
    const adult = o.rows.find((r) => r.key === 'adult')!;
    expect(adult.state).toBe('fail');
    expect(adult.text).not.toMatch(/UK|living/);
  });

  it('one changed byte in the seal: only "Paid by sealed code" goes red, and says why', async () => {
    const w = await sampleWorld();
    const o = await verify(tamperSeal(w.receipt), w, true);
    expect(o.headline).toBe('No. This receipt was changed.');
    expect(o.sub).toMatch(/^One check failed/);
    expect(states(o)).toEqual({ adult: 'pass', agent: 'pass', shop: 'pass', limit: 'pass', sealed: 'fail' });
    expect(o.rows.find((r) => r.key === 'sealed')!.text).toBe("The hardware proof isn't signed by genuine Intel hardware.");
  });

  it('one changed character in the price: exactly one red row ("Within the limit"), four green', async () => {
    const w = await sampleWorld();
    const t = tamperPrice(w.receipt);
    expect(t.quote.amount).toBe('31000000');
    const o = await verify(t, w, true);
    expect(o.kind).toBe('changed');
    expect(o.sub).toMatch(/^One check failed/);
    expect(states(o)).toEqual({ adult: 'pass', agent: 'pass', shop: 'pass', limit: 'fail', sealed: 'pass' });
    expect(o.rows.find((r) => r.key === 'limit')!.text).toMatch(/price on this receipt was changed/);
  });

  it('a check whose input is missing says why, and never passes', async () => {
    const w = await sampleWorld();
    const gone = { ...w.payment, txAt: async (b: string, i: number) => (b === w.receipt.payment.block ? null : w.payment.txAt(b, i)) };
    const o = await verify(w.receipt, { payment: gone, identity: w.identity }, true);
    // The payment itself is missing: "Paid by sealed code" fails (8); nothing else is faked green.
    expect(states(o).sealed).toBe('fail');
    const all = [...o.verdict!.payment.checks];
    expect(all.find((c) => c.check === '9')).toMatchObject({ ok: false, skipped: true, detail: /isn't on the network/ });
  });

  it('over the limit with a one-time approval: "Within the limit" says you approved it once', async () => {
    const w = await sampleWorld({ overLimit: true });
    const o = await verify(w.receipt, w, true);
    expect(o.kind).toBe('allowed');
    expect(o.rows.find((r) => r.key === 'limit')!.text).toBe('Over the limit, you approved it once. 80 CCD against a 50 CCD limit.');
  });

  it('the seal row shows what was checked under Show proof', async () => {
    const w = await sampleWorld();
    const o = await verify(w.receipt, w, true);
    const proof = Object.fromEntries(o.rows.find((r) => r.key === 'sealed')!.proof.map((p) => [p.label, p.value]));
    expect(proof['Hardware security']).toBe('up to date');
    expect(proof['Made for this payment']).toMatch(/^yes/);
    expect(proof['Code fingerprint']).toMatch(/in your permission's allowed list/);
    expect(proof['Intel signature']).toMatch(/^SAMPLE/);
  });

  it('an out-of-date machine passes with a note on the row, never silently', async () => {
    const w = await sampleWorld();
    const real = w.payment.seal.verifyQuote;
    const seal = { ...w.payment.seal, verifyQuote: async (q: Uint8Array) => ({ ...(await real(q)), status: 'OutOfDate' as const, advisoryIds: ['INTEL-SA-00837'] }) };
    const o = await verify(w.receipt, { payment: { ...w.payment, seal }, identity: w.identity }, true);
    expect(o.kind).toBe('allowed');
    const row = o.rows.find((r) => r.key === 'sealed')!;
    expect(row.note).toMatch(/security fixes this machine hasn't applied/);
    expect(row.proof.find((p) => p.label === 'Hardware security')).toMatchObject({ value: /^out of date/, warn: true });
  });

  it('a network failure is not reported as a forged receipt', async () => {
    const w = await sampleWorld();
    const down = { ...w.payment, block: async () => { throw new Error('fetch failed: network unavailable'); } };
    const o = await verify(w.receipt, { payment: down, identity: w.identity }, true);
    expect(o.kind).toBe('error');
    expect(o.headline).toBe("We couldn't check this receipt.");
  });
});
