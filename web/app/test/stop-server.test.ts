// Stop, end to end through the app server: permission (identity checked) -> Stop signed by the
// principal -> the enforcer's revocation logic records it -> the next purchase attempt is blocked
// by the shop's requireMandate() and shows in the feed. The enforcer side is its real policy code
// (enforcer/src/policy.ts) without HTTP.
import { describe, expect, it, vi } from 'vitest';
import { AccountAddress, buildBasicAccountSigner, signMessage } from '@concordium/web-sdk';
import { mandateId, revokeMessage, type AccountSignatureMap } from '@mandate/receipt';
import { SAMPLE_ACCOUNTS, SAMPLE_BLOCKS, sampleWorld } from '@mandate/verifier/sample';
import { Budget, BudgetError, Revocations } from '../../../enforcer/src/policy.js';
import { createServer, memoryStore, PlainError, type EnforcerClient } from '../server/app.js';
import type { LiveState } from '../src/lib/types.js';

const PRINCIPAL_SEED = '06'.repeat(32); // the sample's throwaway principal key

async function setup() {
  const w = await sampleWorld();
  const budget = new Budget();
  const revocations = new Revocations();
  const purchase = vi.fn(async () => { throw new Error('must not be called'); });
  const enforcer: EnforcerClient = {
    keys: async () => ({ spendKey: w.receipt.mandate.enforcer.spend_key, composeHash: w.receipt.mandate.enforcer.allowed_code[0]! }),
    status: async (m) => { const mid = mandateId(m); return { spent: String(budget.status(mid).spent), reserved: String(budget.status(mid).reserved), revoked: !!revocations.get(mid) }; },
    revoke: async (m, sig) => {
      const info = await w.payment.accountInfo(m.principal_account, SAMPLE_BLOCKS.payment);
      try {
        await revocations.revoke(mandateId(m), m.principal_account, sig, info, 0);
      } catch (e) {
        if (e instanceof BudgetError) throw new PlainError(403, 'not signed by the principal');
        throw e;
      }
    },
    purchase,
  };
  const app = createServer({
    config: { shopName: 'Cellar & Co', shopAccount: SAMPLE_ACCOUNTS.shop, spendingAccount: SAMPLE_ACCOUNTS.spending, controlAccount: SAMPLE_ACCOUNTS.control, network: w.receipt.mandate.network, agent: w.receipt.mandate.agent },
    enforcer,
    identity: w.identity,
    verifyPresentation: w.identity.verifyPresentation,
    chainTime: async () => Date.parse('2026-12-08T21:20:00Z') / 1000,
    accountExists: async () => true,
    store: memoryStore(),
  });
  const post = (path: string, body: unknown) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const live = async () => (await (await app.request('/api/live')).json()) as LiveState;
  return { w, app, post, live, purchase };
}

describe('Stop flow (app server + enforcer policy)', () => {
  it('stops the agent with the principal signature, and the next purchase is blocked', async () => {
    const { w, post, live, purchase } = await setup();
    const m = w.receipt.mandate;
    const mid = mandateId(m);

    const ok = await post('/api/permission', { mandate: m, mandateSignature: w.receipt.mandate_signature, identityProof: w.receipt.identity_proof });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await live()).budget).toEqual({ spent: '0', reserved: '0', revoked: false });

    // Someone else's signature does not stop it.
    const stranger = await signMessage(AccountAddress.fromBase58(m.principal_account), revokeMessage(mid), buildBasicAccountSigner('77'.repeat(32)));
    const bad = await post('/api/stop', { signature: stranger });
    expect(bad.status).toBe(403);
    expect((await live()).budget!.revoked).toBe(false);

    const sig = (await signMessage(AccountAddress.fromBase58(m.principal_account), revokeMessage(mid), buildBasicAccountSigner(PRINCIPAL_SEED))) as AccountSignatureMap;
    const stop = await post('/api/stop', { signature: sig });
    expect(stop.status, await stop.clone().text()).toBe(200);
    const after = await live();
    expect(after.budget!.revoked).toBe(true);
    expect(after.events[0]).toMatchObject({ kind: 'stopped', title: 'You stopped your agent' });

    const buy = await post('/api/agent/buy', { productId: 'cotes' });
    expect(await buy.json()).toMatchObject({ status: 'refused' });
    const feed = await live();
    expect(feed.events[0]).toMatchObject({ kind: 'blocked', title: 'Tried to buy Côtes du Rhône 2021' });
    expect(feed.events[0]!.detail).toMatch(/You stopped your agent/);
    expect(purchase).not.toHaveBeenCalled();
  });

  it('an unknown bot is refused by the shop; over the limit, the agent asks instead of buying', async () => {
    const { w, post, live, purchase } = await setup();
    const bot = await (await post('/api/shop/checkout', { productId: 'rioja', as: 'unknown' })).json();
    expect(bot).toMatchObject({ who: 'unknown', ok: false, refusal: 'We only sell wine to agents a verified adult has approved.' });

    await post('/api/permission', { mandate: w.receipt.mandate, mandateSignature: w.receipt.mandate_signature, identityProof: w.receipt.identity_proof });
    const agent = await (await post('/api/shop/checkout', { productId: 'rioja', as: 'agent' })).json();
    expect(agent).toMatchObject({ who: 'agent', ok: true });
    expect(agent.lines.map((l: { text: string }) => l.text)).toEqual(['A real adult is behind it', 'Within what they allowed', 'Name: hidden']);

    const r = await (await post('/api/agent/buy', { productId: 'barolo' })).json();
    expect(r).toMatchObject({ status: 'needs_you' });
    const s = await live();
    expect(s.pending).toMatchObject({ productId: 'barolo', price: '80000000' });
    expect(s.events[0]).toMatchObject({ kind: 'asked', title: 'Asked you about an 80 CCD bottle' });
    expect(purchase).not.toHaveBeenCalled();

    await post('/api/agent/decline', {});
    expect((await live()).pending).toBeNull();
    expect((await post('/api/agent/allow', {})).status).toBe(501);
  });
});
