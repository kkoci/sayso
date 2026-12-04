// Hosted: one store per browser session (an httpOnly cookie), receipts shared, and purchases from
// several people queued so the enforcer only ever has one payment in flight.
import { describe, expect, it } from 'vitest';
import { mandateId } from '@mandate/receipt';
import { harness } from './harness.js';

describe('hosted: one session per browser', () => {
  it('a permission given in one browser is not seen by another; a receipt link works for anyone', async () => {
    const h = await harness({ hosted: {}, agent: { mode: 'script' } });
    const alice = h.browser('198.51.100.1');
    const bob = h.browser('198.51.100.2');

    const p = await h.permissionFor('a1'.repeat(16));
    expect((await alice.post('/api/permission', { mandate: p.mandate, mandateSignature: p.mandateSignature, identityProof: p.identityProof })).status).toBe(200);
    expect(alice.cookie()).toMatch(/^sayso_sid=[0-9a-f]{32}$/);
    const set = (await bob.req('/api/live')).headers.get('set-cookie')!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);

    expect((await alice.live()).permission?.mandateId).toBe(mandateId(p.mandate));
    expect((await alice.live()).session).toBe('own');
    expect((await bob.live()).permission).toBeNull();

    await alice.run();
    const bought = (await alice.live()).events.find((e) => e.kind === 'bought')!;
    expect(bought.receiptId).toMatch(/^[0-9a-f]{64}$/);
    // Bob (or anyone) can open Alice's receipt; he can't stop her agent.
    expect((await bob.req(`/api/receipts/${bought.receiptId}`)).status).toBe(200);
    expect((await bob.post('/api/stop', { signature: p.stopSignature })).status).toBe(409);
    expect((await alice.live()).budget!.revoked).toBe(false);
  });

  it('two people send their agents at once: the payments queue, both go through, nothing is refused as busy', async () => {
    const h = await harness({ hosted: {}, agent: { mode: 'script' } });
    const a = h.browser('198.51.100.1');
    const b = h.browser('198.51.100.2');
    for (const [who, nonce] of [[a, 'a2'], [b, 'b2']] as const) {
      const p = await h.permissionFor(nonce.repeat(16));
      expect((await who.post('/api/permission', { mandate: p.mandate, mandateSignature: p.mandateSignature, identityProof: p.identityProof })).status).toBe(200);
    }
    await Promise.all([a.run(), b.run()]);
    for (const who of [a, b]) {
      const s = await who.live();
      expect(s.budget!.spent).toBe('30000000');
      expect(s.events.map((e) => e.kind)).not.toContain('problem');
      expect(s.pending).toMatchObject({ productId: 'barolo' });
    }
    expect((await h.paid()).map((t) => t.amount)).toEqual([30_000_000n, 30_000_000n]);
  });

  it('the age-proof check (2a) is served to anyone, with a size limit', async () => {
    const h = await harness({ hosted: {} });
    const anyone = h.browser();
    const tooBig = await anyone.req('/api/verify/presentation', { method: 'POST', body: 'x'.repeat(300 * 1024) });
    expect(tooBig.status).toBe(413);
    const bad = await anyone.post('/api/verify/presentation', { json: '{}', block: 'nope' });
    expect(bad.status).toBe(400);
  });
});
