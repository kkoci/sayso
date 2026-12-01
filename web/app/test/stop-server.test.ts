// Stop, end to end: permission (identity checked) -> Stop signed by the principal -> the real
// enforcer code records it -> the next purchase attempt is blocked and shows in the feed.
import { describe, expect, it } from 'vitest';
import { AccountAddress, buildBasicAccountSigner, signMessage } from '@concordium/web-sdk';
import { revokeMessage } from '@mandate/receipt';
import { harness } from './harness.js';

describe('Stop flow (app server + real enforcer code)', () => {
  it('stops the agent with the principal signature, and the next purchase is blocked', async () => {
    const h = await harness();
    expect((await h.givePermission()).status).toBe(200);
    expect((await h.live()).budget).toEqual({ spent: '0', reserved: '0', revoked: false });

    // Someone else's signature does not stop it.
    const stranger = await signMessage(AccountAddress.fromBase58(h.mandate.principal_account), revokeMessage(h.mid), buildBasicAccountSigner('77'.repeat(32)));
    expect((await h.post('/api/stop', { signature: stranger })).status).toBe(403);
    expect((await h.live()).budget!.revoked).toBe(false);

    expect((await h.post('/api/stop', { signature: await h.signStop() })).status).toBe(200);
    const after = await h.live();
    expect(after.budget!.revoked).toBe(true);
    expect(after.events[0]).toMatchObject({ kind: 'stopped', title: 'You stopped your agent' });

    const buy = await h.post('/api/agent/buy', { productId: 'cotes' });
    expect(buy.body).toMatchObject({ status: 'refused' });
    const feed = await h.live();
    expect(feed.events[0]).toMatchObject({ kind: 'blocked', title: 'Tried to buy Côtes du Rhône 2021' });
    expect(feed.events[0]!.detail).toMatch(/You stopped your agent/);
    expect(await h.paid()).toEqual([]);
  });

  it('an unknown bot is refused by the shop; the shop gate ticks for our agent', async () => {
    const h = await harness();
    const bot = (await h.post('/api/shop/checkout', { productId: 'rioja', as: 'unknown' })).body;
    expect(bot).toMatchObject({ who: 'unknown', ok: false, refusal: 'We only sell wine to agents a verified adult has approved.' });

    await h.givePermission();
    const agent = (await h.post('/api/shop/checkout', { productId: 'rioja', as: 'agent' })).body as { ok: boolean; lines: { text: string }[] };
    expect(agent.ok).toBe(true);
    expect(agent.lines.map((l) => l.text)).toEqual(['A real adult is behind it', 'Within what they allowed', 'Name: hidden']);

    const barolo = (await h.post('/api/shop/checkout', { productId: 'barolo', as: 'agent' })).body as { ok: boolean };
    expect(barolo.ok).toBe(false);
    expect((await h.post('/api/agent/decline')).status).toBe(200);
  });
});
