import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  AccountAddress, AccountTransactionV0, buildBasicAccountSigner, signMessage, verifyAccountSignature,
} from '@concordium/web-sdk';
import { approvalMessage, decodePurchaseMemo, hexToBytes, idSignMessage, mandateId, quoteId, reportData, revokeMessage, toHex, type Mandate, type Quote } from '@mandate/receipt';
import { AgentTooOldError, DstackV1 } from '../src/dstack.js';
import { KeySelfCheckError, SPEND_DOMAIN, deriveKeys } from '../src/keys.js';
import { createApp } from '../src/server.js';
import { InMemoryLedger, newPolicy, registerPurchaseRoute, type PolicyState, type PurchaseChain } from '../src/purchase.js';
import { recoverHistory } from '../src/recover.js';
import { COMPOSE_HASH, FakeLedger, SEEDS, fakeAccountInfo, fakeTransport, pub, txKind } from './fakes.js';


const SHOP_KEY = '33'.repeat(32);
const PRINCIPAL_KEY = '66'.repeat(32);
const STRANGER_KEY = '77'.repeat(32);
const TOKEN = 'test-token-0123456789';

const ACCOUNTS = {
  principal: '35G83kEaPTNk9DkdkbXtGyRiBvZpxAbqgYSzdLMfJLkKwHU7TE',
  spending: '3Cn4s3SJMEXMTroMva4pEM5WGER1CVKtj1nk6ypKwg7AJV6JqA',
  control: '3LJ1gLe2K1fxnVr66YbkBijJLYGBSp3wmV8VadGzb1TzcXNtAV',
  shop: '3ToxVdqkGnpa78tpGX8g96P6Qr7Mh8mzoxUF4GjfELppvEgeDe',
};
/** An account that is not the pinned principal, with its own (valid) key on chain. */
const STRANGER = AccountAddress.toBase58(AccountAddress.fromBuffer(new Uint8Array(32).fill(9).buffer));

/** The enforcer's measured config (compose file): the three accounts and the one principal. */
function env() {
  process.env.MANDATE_SPENDING = ACCOUNTS.spending;
  process.env.MANDATE_CONTROL = ACCOUNTS.control;
  process.env.MANDATE_SHOP = ACCOUNTS.shop;
  process.env.MANDATE_PRINCIPAL = ACCOUNTS.principal;
}

/** On-chain keys: the principal's, the stranger's, and the shop's for every other account. */
async function keyOf(a: string) {
  return pub(a === ACCOUNTS.principal ? PRINCIPAL_KEY : a === STRANGER ? STRANGER_KEY : SHOP_KEY);
}

/** The principal's wallet signature over mandate_id (what the Browser Wallet gives the app). */
async function signMandate(m: Mandate, account = ACCOUNTS.principal, seed = PRINCIPAL_KEY) {
  return signMessage(AccountAddress.fromBase58(account), idSignMessage(mandateId(m)), buildBasicAccountSigner(seed));
}


async function setup(chainOver: Partial<PurchaseChain> = {}, policy: PolicyState = newPolicy()) {
  const transport = fakeTransport();
  const dstack = new DstackV1(transport);
  const keys = await deriveKeys(dstack);
  const ledger = new InMemoryLedger();
  const chain: PurchaseChain = {
    accountInfo: async (a) => fakeAccountInfo(a, { 0: await keyOf(a) }),
    nextNonce: async () => ({ nonce: 7n, allFinal: true }),
    broadcaster: { isEnabled: false, send: async () => { throw new Error('must not send in tests'); }, waitFinalized: async () => { throw new Error('no'); } },
    indexInBlock: async () => 0,
    chainTime: async () => Math.floor(Date.now() / 1000),
    ...chainOver,
  };
  const deps = { dstack, keys, info: await dstack.info(), version: await dstack.version(), ledger, token: TOKEN };
  const app = createApp({ ...deps, extend: (a, d) => registerPurchaseRoute(a, d, chain, policy) });
  return { app, keys, ledger, transport, deps };
}

function fixtures(spendKey: string) {
  const mandate = JSON.parse(readFileSync(new URL('../../fixtures/mandate.example.json', import.meta.url), 'utf8')) as Mandate;
  const now = Math.floor(Date.now() / 1000);
  const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  Object.assign(mandate, { principal_account: ACCOUNTS.principal, not_before: iso(now - 3600), expiry: iso(now + 86400) });
  mandate.enforcer = { ...mandate.enforcer, spend_key: spendKey, allowed_code: [COMPOSE_HASH] };
  const mid = mandateId(mandate);
  const quote: Quote = {
    v: 1, mandate_id: mid, merchant: ACCOUNTS.shop, pay_to: ACCOUNTS.shop, item: 'Test wine', category: 'wine',
    token: { kind: 'CCD', id: 'CCD', decimals: 6 }, amount: '500000', issued_at: iso(now - 10), expiry: iso(now + 300),
    quote_nonce: '0f'.repeat(16),
  };
  return { mandate, quote };
}

async function signQuote(q: Quote) {
  return signMessage(AccountAddress.fromBase58(ACCOUNTS.shop), hexToBytes(quoteId(q)), buildBasicAccountSigner(SHOP_KEY));
}

describe('dstack v1 client', () => {
  it('detects an agent without /v1', async () => {
    await expect(new DstackV1(fakeTransport({ old: true })).version()).rejects.toBeInstanceOf(AgentTooOldError);
  });

  it('refuses to start when the returned public key does not match the seed', async () => {
    await expect(deriveKeys(new DstackV1(fakeTransport({ lie: true })))).rejects.toBeInstanceOf(KeySelfCheckError);
  });

  it('derives two different keys and never serialises a seed', async () => {
    const { keys } = await setup();
    expect(keys.spend.publicKeyHex).toBe(await pub(SEEDS[SPEND_DOMAIN]!));
    const dump = JSON.stringify(keys) + String(keys.spend) + JSON.stringify({ ...keys.spend });
    for (const s of Object.values(SEEDS)) expect(dump).not.toContain(s);
  });
});

describe('routes', () => {
  it('/attest is not public: no token -> 401; with the token, refuses purchases the enforcer did not build', async () => {
    const { app } = await setup();
    const body = JSON.stringify({ purchaseId: '01'.repeat(32), txHash: '02'.repeat(32) });
    expect((await app.request('/attest', { method: 'POST', body })).status).toBe(401);
    expect((await app.request('/attest', { method: 'POST', headers: { authorization: 'Bearer wrong' }, body })).status).toBe(401);
    const r = await app.request('/attest', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body });
    expect(r.status).toBe(404);
  });

  it('/spike/purchase needs the bearer token', async () => {
    const { app } = await setup();
    const r = await app.request('/spike/purchase?dry_run=1', { method: 'POST', body: '{}' });
    expect(r.status).toBe(401);
  });

  it('dry run builds a payment signed by the spend key at index 1, with the memo and a reservation commitment', async () => {
    env();
    const { app, keys, ledger, transport } = await setup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const quoteSignature = await signQuote(quote);
    const r = await app.request('/spike/purchase?dry_run=1', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote, quoteSignature, mandateSignature: await signMandate(mandate) }),
    });
    const body = (await r.json()) as { purchase_id: string; payment: { tx_hash: string; memo_hex: string }; reservation: { data_hex: string } };
    expect(r.status, JSON.stringify(body)).toBe(200);
    expect(decodePurchaseMemo(hexToBytes(body.payment.memo_hex))).toBe(body.purchase_id);
    expect(body.reservation.data_hex).toBe(body.purchase_id + body.payment.tx_hash);
    expect(ledger.has(body.purchase_id, body.payment.tx_hash)).toBe(true);

    // Now /attest works for this purchase, and report data is reportData(pid, tx, spendKey).
    const a = await app.request('/attest', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ purchaseId: body.purchase_id, txHash: body.payment.tx_hash }),
    });
    expect(a.status).toBe(200);
    expect(transport.attested.at(-1)).toBe(toHex(reportData(body.purchase_id, body.payment.tx_hash, keys.spend.publicKeyHex)));
  });

  it('rejects a quote signed by a key that is not on the shop account (the principal signature is valid)', async () => {
    env();
    // Only the shop's key on chain differs; the principal's is right, so only the quote check can refuse.
    const { app, keys } = await setup({ accountInfo: async (a) => fakeAccountInfo(a, { 0: a === ACCOUNTS.shop ? await pub('55'.repeat(32)) : await keyOf(a) }) });
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const r = await app.request('/spike/purchase?dry_run=1', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote, quoteSignature: await signQuote(quote), mandateSignature: await signMandate(mandate) }),
    });
    expect(r.status).toBe(403);
    expect(await r.text()).toMatch(/quote signature does not verify/);
  });

  it('enforces the run-1 caps and the one-in-flight rule', async () => {
    const { app, keys } = await setup({ nextNonce: async () => ({ nonce: 1n, allFinal: false }) });
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const big = { ...quote, amount: '50000001' };
    const post = async (q: Quote) => app.request('/spike/purchase?dry_run=1', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote: q, quoteSignature: await signQuote(q), mandateSignature: await signMandate(mandate) }),
    });
    expect((await post(big)).status).toBe(422);
    expect((await post(quote)).status).toBe(409);
  });

  it('expiry is checked against chain time, not the host clock', async () => {
    env();
    const hostNow = Math.floor(Date.now() / 1000);
    const post = async (app: Awaited<ReturnType<typeof setup>>['app'], mandate: Mandate, quote: Quote) =>
      app.request('/spike/purchase?dry_run=1', {
        method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote, quoteSignature: await signQuote(quote), mandateSignature: await signMandate(mandate) }),
      });

    // Host clock says the mandate is live, but the chain is two days later: refused.
    const late = await setup({ chainTime: async () => hostNow + 2 * 86400 });
    const f1 = fixtures(late.keys.spend.publicKeyHex);
    const r1 = await post(late.app, f1.mandate, f1.quote);
    expect(r1.status).toBe(422);
    expect(await r1.text()).toMatch(/mandate expired/);

    // Host clock is two days ahead (it would call the mandate expired), the chain is inside the window: accepted.
    const early = await setup({ chainTime: async () => hostNow });
    const f2 = fixtures(early.keys.spend.publicKeyHex);
    const realNow = Date.now;
    Date.now = () => realNow() + 2 * 86400 * 1000;
    try {
      const r2 = await post(early.app, f2.mandate, f2.quote);
      expect(r2.status, await r2.clone().text()).toBe(200);
    } finally {
      Date.now = realNow;
    }
  });

  it('no route response ever contains either seed', async () => {
    const { app, keys } = await setup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const quoteSignature = await signQuote(quote);
    const mandateSignature = await signMandate(mandate);
    const auth = { authorization: `Bearer ${TOKEN}` };
    const bodies: string[] = [];
    const reqs: [string, RequestInit][] = [
      ['/health', {}], ['/keys', {}], ['/nope', {}],
      ['/attest', { method: 'POST', body: '{"purchaseId":"zz"}' }],
      ['/attest', { method: 'POST', headers: auth, body: '{"purchaseId":"zz"}' }],
      ['/spike/purchase?dry_run=1', { method: 'POST', headers: auth, body: JSON.stringify({ mandate, quote, quoteSignature, mandateSignature }) }],
      ['/spike/purchase', { method: 'POST', headers: auth, body: JSON.stringify({ mandate, quote, quoteSignature, mandateSignature }) }],
      ['/spike/purchase', { method: 'POST', headers: auth, body: 'not json' }],
    ];
    for (const [p, init] of reqs) {
      const r = await app.request(p, init);
      bodies.push(JSON.stringify([...r.headers]) + (await r.text()));
    }
    const all = bodies.join('\n');
    for (const s of Object.values(SEEDS)) {
      for (const enc of [s, s.toUpperCase(), Buffer.from(s, 'hex').toString('base64'), Buffer.from(s, 'hex').toString('base64url')]) {
        expect(all).not.toContain(enc);
      }
    }
    expect(all).toContain(keys.spend.publicKeyHex);
  });
});

describe('budget and Stop (enforcer stand-in for the contract)', () => {
  /** A chain where broadcasting "works": every tx finalizes in its own block, and history can be read back. */
  async function liveSetup(ledger = new FakeLedger(), policy: PolicyState = newPolicy(), over?: (pc: Partial<PurchaseChain>, ledger: FakeLedger) => Partial<PurchaseChain>) {
    const pc = ledger.purchaseChain();
    const s = await setup({ ...pc, ...over?.(pc, ledger) }, policy);
    return { ...s, ledger, policy };
  }
  /** "Restart": a fresh enforcer that rebuilds its state from the same chain. */
  async function restart(ledger: FakeLedger) {
    const policy = newPolicy(false);
    const r = await recoverHistory(ledger.history(), { spending: ACCOUNTS.spending, control: ACCOUNTS.control });
    policy.budget.load(r.payments);
    policy.revocations.load(r.stops);
    policy.sync = { ready: true };
    return liveSetup(ledger, policy);
  }
  const statusOf = async (app: Awaited<ReturnType<typeof setup>>['app'], mandate: Mandate) =>
    (await (await app.request('/mandates/status', { method: 'POST', body: JSON.stringify({ mandate }) })).json()) as { spent: string; reserved: string; revoked: { at: number; tx: string | null } | null };
  const buy = async (app: Awaited<ReturnType<typeof setup>>['app'], mandate: Mandate, q: Quote) =>
    app.request('/spike/purchase', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote: q, quoteSignature: await signQuote(q), mandateSignature: await signMandate(mandate) }),
    });

  it('keeps a running total: 40 then 40 on a 50 cap, the second is refused and nothing is sent', async () => {
    env();
    const { app, keys } = await liveSetup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const q1 = { ...quote, amount: '40000000', quote_nonce: '01'.repeat(16) };
    const q2 = { ...quote, amount: '40000000', quote_nonce: '02'.repeat(16) };
    const r1 = await buy(app, mandate, q1);
    expect(r1.status, await r1.clone().text()).toBe(200);
    const r2 = await buy(app, mandate, q2);
    expect(r2.status).toBe(422);
    expect(await r2.text()).toMatch(/over the mandate cap/);
    const st = await statusOf(app, mandate);
    expect(st).toMatchObject({ spent: '40000000', reserved: '0' });
  });

  it('concurrent 40 + 40 on a 50 cap: exactly one goes through', async () => {
    env();
    const { app, keys, ledger } = await liveSetup();
    const spendSigners = vi.spyOn(keys.spend, 'accountSignerInternal');
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const q1 = { ...quote, amount: '40000000', quote_nonce: '03'.repeat(16) };
    const q2 = { ...quote, amount: '40000000', quote_nonce: '04'.repeat(16) };
    const [a, b] = await Promise.all([buy(app, mandate, q1), buy(app, mandate, q2)]);
    const codes = [a.status, b.status].sort();
    expect(codes[0]).toBe(200);
    expect([409, 422]).toContain(codes[1]);
    const st = await statusOf(app, mandate);
    expect(st.spent).toBe('40000000');
    // Exactly one payment was signed and exactly one was sent.
    expect(spendSigners).toHaveBeenCalledTimes(1);
    expect(ledger.sent(ACCOUNTS.spending).filter((t) => t.kind === 'transferWithMemo')).toHaveLength(1);
  });

  it('Stop: a revocation signed by the principal blocks the next purchase; a stranger cannot stop it', async () => {
    env();
    const { app, keys, ledger } = await liveSetup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    mandate.principal_account = ACCOUNTS.principal;
    const mid = mandateId(mandate);
    const q = { ...quote, mandate_id: mid };
    const sign = (seed: string) => signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), revokeMessage(mid), buildBasicAccountSigner(seed));

    const controlSigners = vi.spyOn(keys.control, 'accountSignerInternal');
    const bad = await app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: await sign('77'.repeat(32)) }) });
    expect(bad.status).toBe(403);
    const before = await statusOf(app, mandate);
    expect(before.revoked).toBeNull();
    // Refused before CONTROL signed or sent anything, and a purchase still goes through.
    expect(controlSigners).not.toHaveBeenCalled();
    expect(ledger.sent(ACCOUNTS.control)).toHaveLength(0);
    expect((await buy(app, mandate, { ...q, quote_nonce: '09'.repeat(16) })).status).toBe(200);
    controlSigners.mockClear();

    const ok = await app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: await sign(PRINCIPAL_KEY) }) });
    expect(ok.status, await ok.clone().text()).toBe(200);
    const after = await statusOf(app, mandate);
    expect(after.revoked?.at).toBeTypeOf('number');

    const r = await buy(app, mandate, q);
    expect(r.status).toBe(403);
    expect(await r.text()).toMatch(/revoked/);
  });

  it('restart mid-mandate keeps the total', async () => {
    env();
    const a = await liveSetup();
    const { mandate, quote } = fixtures(a.keys.spend.publicKeyHex);
    const r1 = await buy(a.app, mandate, { ...quote, amount: '30000000', quote_nonce: '11'.repeat(16) });
    expect(r1.status, await r1.clone().text()).toBe(200);

    const b = await restart(a.ledger);
    expect((await statusOf(b.app, mandate)).spent).toBe('30000000');
    expect((await buy(b.app, mandate, { ...quote, amount: '30000000', quote_nonce: '12'.repeat(16) })).status).toBe(422);
    expect((await buy(b.app, mandate, { ...quote, amount: '20000000', quote_nonce: '13'.repeat(16) })).status).toBe(200);
    expect((await statusOf(b.app, mandate)).spent).toBe('50000000');
  });

  it('restart after Stop stays stopped (CONTROL recorded it on chain)', async () => {
    env();
    const a = await liveSetup();
    const { mandate, quote } = fixtures(a.keys.spend.publicKeyHex);
    const mid = mandateId(mandate);
    const sig = await signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), revokeMessage(mid), buildBasicAccountSigner(PRINCIPAL_KEY));
    const stop = await a.app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: sig }) });
    const body = (await stop.json()) as { recorded_on_chain: string | null };
    expect(stop.status).toBe(200);
    expect(body.recorded_on_chain).toMatch(/^[0-9a-f]{64}$/);

    const b = await restart(a.ledger);
    expect((await statusOf(b.app, mandate)).revoked).toMatchObject({ tx: body.recorded_on_chain });
    const r = await buy(b.app, mandate, quote);
    expect(r.status).toBe(403);
    expect(await r.text()).toMatch(/revoked/);
  });

  it('40 + 40 on 50 still lets exactly one through after a restart, and a 40 bought before the restart still counts', async () => {
    env();
    const a = await liveSetup();
    const { mandate, quote } = fixtures(a.keys.spend.publicKeyHex);
    const b = await restart(a.ledger);
    const [x, y] = await Promise.all([
      buy(b.app, mandate, { ...quote, amount: '40000000', quote_nonce: '21'.repeat(16) }),
      buy(b.app, mandate, { ...quote, amount: '40000000', quote_nonce: '22'.repeat(16) }),
    ]);
    expect([x.status, y.status].sort()[0]).toBe(200);
    expect([409, 422]).toContain([x.status, y.status].sort()[1]);

    const c = await restart(a.ledger);
    expect((await statusOf(c.app, mandate)).spent).toBe('40000000');
    expect((await buy(c.app, mandate, { ...quote, amount: '40000000', quote_nonce: '23'.repeat(16) })).status).toBe(422);
  });

  it('refuses to serve until it has caught up with the chain', async () => {
    env();
    const a = await liveSetup(new FakeLedger(), newPolicy(false));
    const { mandate, quote } = fixtures(a.keys.spend.publicKeyHex);
    expect((await buy(a.app, mandate, quote)).status).toBe(503);
    expect((await a.app.request('/mandates/status', { method: 'POST', body: JSON.stringify({ mandate }) })).status).toBe(503);
    expect((await a.app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: {} }) })).status).toBe(503);
  });

  it('a purchase is paid once, also after a restart (replayed quote)', async () => {
    env();
    const a = await liveSetup();
    const { mandate, quote } = fixtures(a.keys.spend.publicKeyHex);
    expect((await buy(a.app, mandate, quote)).status).toBe(200);
    const again = await buy(a.app, mandate, quote);
    expect(again.status).toBe(409);
    expect(await again.text()).toMatch(/already paid/);
    const b = await restart(a.ledger);
    expect((await buy(b.app, mandate, quote)).status).toBe(409);
  });

  describe('Allow this once (over-limit approval by the principal)', () => {
    const approve = (qid: string, amount: string, seed = PRINCIPAL_KEY) =>
      signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), approvalMessage(qid, amount), buildBasicAccountSigner(seed));
    const buyWith = async (app: Awaited<ReturnType<typeof setup>>['app'], mandate: Mandate, q: Quote, overLimitApproval: unknown) =>
      app.request('/spike/purchase', {
        method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ mandate, quote: q, quoteSignature: await signQuote(q), mandateSignature: await signMandate(mandate), overLimitApproval }),
      });
    const setupOver = async () => {
      env();
      const a = await liveSetup();
      const { mandate, quote } = fixtures(a.keys.spend.publicKeyHex);
      const barolo: Quote = { ...quote, item: 'Barolo Riserva 2016', amount: '80000000', quote_nonce: '80'.repeat(16) };
      return { ...a, mandate, barolo };
    };

    it('without an approval, over the limit is refused', async () => {
      const { app, mandate, barolo } = await setupOver();
      const r = await buy(app, mandate, barolo);
      expect(r.status).toBe(422);
      expect(await r.text()).toMatch(/cap/);
    });

    it('with the principal approving this quote and amount, it goes through and the receipt carries the approval', async () => {
      const { app, mandate, barolo } = await setupOver();
      const sig = await approve(quoteId(barolo), barolo.amount);
      const r = await buyWith(app, mandate, barolo, sig);
      const body = (await r.json()) as { receipt: { over_limit_approval?: unknown } };
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect(body.receipt.over_limit_approval).toEqual(sig);
      expect((await statusOf(app, mandate)).spent).toBe('80000000');
    });

    it('an approval for another quote fails', async () => {
      const { app, mandate, barolo } = await setupOver();
      const other = { ...barolo, quote_nonce: '81'.repeat(16) };
      const r = await buyWith(app, mandate, barolo, await approve(quoteId(other), other.amount));
      expect(r.status).toBe(403);
    });

    it('replaying an approval fails', async () => {
      const { app, mandate, barolo } = await setupOver();
      const sig = await approve(quoteId(barolo), barolo.amount);
      expect((await buyWith(app, mandate, barolo, sig)).status).toBe(200);
      const again = await buyWith(app, mandate, barolo, sig);
      expect(again.status).toBe(409);
    });

    it('a changed amount fails', async () => {
      const { app, mandate, barolo } = await setupOver();
      const sig = await approve(quoteId(barolo), barolo.amount);
      const pricier = { ...barolo, amount: '90000000' };
      expect((await buyWith(app, mandate, pricier, sig)).status).toBe(403);
      // And an approval naming a different amount for the right quote.
      expect((await buyWith(app, mandate, barolo, await approve(quoteId(barolo), '90000000'))).status).toBe(403);
    });

    it('someone other than the principal cannot approve', async () => {
      const { app, mandate, barolo } = await setupOver();
      expect((await buyWith(app, mandate, barolo, await approve(quoteId(barolo), barolo.amount, '77'.repeat(32)))).status).toBe(403);
    });

    it('an approval after Stop fails', async () => {
      const { app, mandate, barolo } = await setupOver();
      const mid = mandateId(mandate);
      const stopSig = await signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), revokeMessage(mid), buildBasicAccountSigner(PRINCIPAL_KEY));
      expect((await app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: stopSig }) })).status).toBe(200);
      const r = await buyWith(app, mandate, barolo, await approve(quoteId(barolo), barolo.amount));
      expect(r.status).toBe(403);
      expect(await r.text()).toMatch(/revoked/);
    });

    it('an approval cannot lift the hard cap (100 CCD)', async () => {
      const { app, mandate, barolo } = await setupOver();
      const huge = { ...barolo, amount: '100000001' };
      expect((await buyWith(app, mandate, huge, await approve(quoteId(huge), huge.amount))).status).toBe(422);
    });
  });

  describe('a payment that may have landed is never paid twice', () => {
    /** SPENDING transfers on chain: the payments actually sent. */
    const payments = (l: FakeLedger) => l.sent(ACCOUNTS.spending).filter((t) => t.kind === 'transferWithMemo');
    /** A chain whose first payment lands but the call reports an error: on send, or while waiting. */
    async function flaky(mode: 'send-throws' | 'final-timeout') {
      let failed = false;
      return liveSetup(new FakeLedger(), newPolicy(), (pc, ledger) => ({
        broadcaster: {
          isEnabled: true,
          send: async (tx) => {
            const h = await pc.broadcaster!.send(tx);
            if (mode === 'send-throws' && !failed && txKind(tx) === 'transfer') { failed = true; throw new Error('connection reset by peer'); }
            return h;
          },
          waitFinalized: async (h) => {
            const isPayment = ledger.sent(ACCOUNTS.spending).some((t) => t.hash === h);
            if (mode === 'final-timeout' && !failed && isPayment) { failed = true; throw new Error('timed out waiting for finalization'); }
            return pc.broadcaster!.waitFinalized(h);
          },
        },
      }));
    }

    for (const mode of ['send-throws', 'final-timeout'] as const) {
      it(`${mode}: the budget stays counted, the purchase_id stays used, a retry of the same quote pays nothing`, async () => {
        env();
        const { app, keys, ledger } = await flaky(mode);
        const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
        const q = { ...quote, amount: '30000000', quote_nonce: '31'.repeat(16) };
        const r1 = await buy(app, mandate, q);
        expect(r1.status).toBeGreaterThanOrEqual(500);
        expect(payments(ledger)).toHaveLength(1);
        const st = await statusOf(app, mandate);
        expect(BigInt(st.spent) + BigInt(st.reserved)).toBe(30000000n);
        const again = await buy(app, mandate, q);
        expect(again.status).toBe(409);
        // The 30 still counts: 30 + 30 on a 50 cap is refused.
        expect((await buy(app, mandate, { ...q, quote_nonce: '32'.repeat(16) })).status).toBe(422);
        expect(payments(ledger)).toHaveLength(1);
      });

      it(`${mode}: retrying the same over-limit approval pays nothing`, async () => {
        env();
        const { app, keys, ledger } = await flaky(mode);
        const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
        const barolo: Quote = { ...quote, amount: '80000000', quote_nonce: '88'.repeat(16) };
        const overLimitApproval = await signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), approvalMessage(quoteId(barolo), barolo.amount), buildBasicAccountSigner(PRINCIPAL_KEY));
        const send = async () => app.request('/spike/purchase', {
          method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify({ mandate, quote: barolo, quoteSignature: await signQuote(barolo), mandateSignature: await signMandate(mandate), overLimitApproval }),
        });
        expect((await send()).status).toBeGreaterThanOrEqual(500);
        expect((await send()).status).toBe(409);
        expect(payments(ledger)).toHaveLength(1);
      });
    }
  });

  describe('Stop racing a purchase', () => {
    const payments = (l: FakeLedger) => l.sent(ACCOUNTS.spending).filter((t) => t.kind === 'transferWithMemo');
    const stopSig = (mid: string) => signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), revokeMessage(mid), buildBasicAccountSigner(PRINCIPAL_KEY));

    it('Stop after the first checks, before the reservation is sent: nothing of the purchase is sent, budget released', async () => {
      env();
      const box: { app?: Awaited<ReturnType<typeof setup>>['app']; mandate?: Mandate } = {};
      let stopped = false;
      const s = await liveSetup(new FakeLedger(), newPolicy(), (pc) => ({
        nextNonce: async (a) => {
          if (a === ACCOUNTS.spending && !stopped) {
            stopped = true;
            const r = await box.app!.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate: box.mandate, signature: await stopSig(mandateId(box.mandate!)) }) });
            expect(r.status).toBe(200);
          }
          return pc.nextNonce!(a);
        },
      }));
      const { mandate, quote } = fixtures(s.keys.spend.publicKeyHex);
      Object.assign(box, { app: s.app, mandate });
      const r = await buy(s.app, mandate, quote);
      expect(r.status).toBe(403);
      expect(await r.text()).toMatch(/revoked/);
      expect(stopped).toBe(true);
      expect(payments(s.ledger)).toHaveLength(0);
      // Only the STOP record went out from CONTROL: no reservation.
      expect(s.ledger.sent(ACCOUNTS.control)).toHaveLength(1);
      expect(await statusOf(s.app, mandate)).toMatchObject({ spent: '0', reserved: '0' });
    });

    it('Stop after the reservation is final, before the payment is sent: the signed payment is discarded, budget released', async () => {
      env();
      const box: { app?: Awaited<ReturnType<typeof setup>>['app']; mandate?: Mandate } = {};
      let stopped = false;
      const s = await liveSetup(new FakeLedger(), newPolicy(), (pc, ledger) => ({
        broadcaster: {
          ...pc.broadcaster!,
          waitFinalized: async (h) => {
            const fin = await pc.broadcaster!.waitFinalized(h);
            if (!stopped && ledger.sent(ACCOUNTS.control).some((t) => t.hash === h)) {
              stopped = true;
              const r = await box.app!.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate: box.mandate, signature: await stopSig(mandateId(box.mandate!)) }) });
              expect(r.status).toBe(200);
            }
            return fin;
          },
        },
      }));
      const { mandate, quote } = fixtures(s.keys.spend.publicKeyHex);
      Object.assign(box, { app: s.app, mandate });
      const r = await buy(s.app, mandate, quote);
      expect(stopped).toBe(true);
      expect(r.status).toBe(403);
      expect(await r.text()).toMatch(/revoked/);
      expect(payments(s.ledger)).toHaveLength(0);
      expect(await statusOf(s.app, mandate)).toMatchObject({ spent: '0', reserved: '0' });
    });

    it('Stop after the payment send started: the Stop response says a payment was already in flight', async () => {
      env();
      const box: { app?: Awaited<ReturnType<typeof setup>>['app']; mandate?: Mandate } = {};
      let stopBody: { revoked?: boolean; payment_in_flight?: { purchase_id: string; tx_hash: string } | null } | undefined;
      const s = await liveSetup(new FakeLedger(), newPolicy(), (pc) => ({
        broadcaster: {
          ...pc.broadcaster!,
          send: async (tx) => {
            if (txKind(tx) === 'transfer' && !stopBody) {
              const r = await box.app!.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate: box.mandate, signature: await stopSig(mandateId(box.mandate!)) }) });
              stopBody = (await r.json()) as typeof stopBody;
            }
            return pc.broadcaster!.send(tx);
          },
        },
      }));
      const { mandate, quote } = fixtures(s.keys.spend.publicKeyHex);
      Object.assign(box, { app: s.app, mandate });
      const r = await buy(s.app, mandate, quote);
      const body = (await r.json()) as { purchase_id: string; payment: { tx_hash: string } };
      expect(r.status).toBe(200);
      expect(stopBody?.revoked).toBe(true);
      expect(stopBody?.payment_in_flight).toEqual({ purchase_id: body.purchase_id, tx_hash: body.payment.tx_hash });
      expect(payments(s.ledger)).toHaveLength(1);
      // And nothing after it.
      expect((await buy(s.app, mandate, { ...quote, quote_nonce: '44'.repeat(16) })).status).toBe(403);
    });

    it('a Stop with no purchase running says no payment was in flight', async () => {
      env();
      const s = await liveSetup();
      const { mandate } = fixtures(s.keys.spend.publicKeyHex);
      const r = await s.app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: await stopSig(mandateId(mandate)) }) });
      expect(((await r.json()) as { payment_in_flight: unknown }).payment_in_flight).toBeNull();
    });
  });

  it('while catching up, public endpoints give a fixed message, never the internal reason', async () => {
    env();
    const policy = newPolicy(false);
    policy.sync.reason = `grpc error at node 10.0.0.7: ${'ab'.repeat(40)} internal detail`;
    const s = await liveSetup(new FakeLedger(), policy);
    const { mandate, quote } = fixtures(s.keys.spend.publicKeyHex);
    const texts = [
      await (await buy(s.app, mandate, quote)).text(),
      await (await s.app.request('/mandates/status', { method: 'POST', body: JSON.stringify({ mandate }) })).text(),
      await (await s.app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: {} }) })).text(),
    ];
    for (const t of texts) {
      expect(t).toBe(JSON.stringify({ error: 'catching up with the chain; try again shortly' }));
    }
  });

  it('two simultaneous requests for the same approved over-limit purchase: one payment signed, one sent', async () => {
    env();
    const s = await liveSetup();
    const spendSigners = vi.spyOn(s.keys.spend, 'accountSignerInternal');
    const { mandate, quote } = fixtures(s.keys.spend.publicKeyHex);
    const barolo: Quote = { ...quote, amount: '80000000', quote_nonce: '89'.repeat(16) };
    const overLimitApproval = await signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), approvalMessage(quoteId(barolo), barolo.amount), buildBasicAccountSigner(PRINCIPAL_KEY));
    const body = JSON.stringify({ mandate, quote: barolo, quoteSignature: await signQuote(barolo), mandateSignature: await signMandate(mandate), overLimitApproval });
    const send = () => s.app.request('/spike/purchase', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body });
    const codes = (await Promise.all([send(), send()])).map((r) => r.status).sort();
    expect(codes[0]).toBe(200);
    expect([409]).toContain(codes[1]);
    expect(spendSigners).toHaveBeenCalledTimes(1);
    expect(s.ledger.sent(ACCOUNTS.spending).filter((t) => t.kind === 'transferWithMemo')).toHaveLength(1);
    // And again later: still one.
    expect((await send()).status).toBe(409);
    expect(spendSigners).toHaveBeenCalledTimes(1);
  });

  it('carries the mandate signature and identity proof into the receipt', async () => {
    env();
    const { app, keys } = await liveSetup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const mandateSignature = await signMandate(mandate);
    const identityProof = { presentation: 'x' };
    const r = await app.request('/spike/purchase', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ mandate, quote, quoteSignature: await signQuote(quote), mandateSignature, identityProof }),
    });
    const body = (await r.json()) as { receipt: { mandate_signature: unknown; identity_proof: unknown } };
    expect(r.status).toBe(200);
    expect(body.receipt.mandate_signature).toEqual(mandateSignature);
    expect(body.receipt.identity_proof).toEqual(identityProof);
  });

  it('carries the agent card bytes into the receipt unchanged; refuses a card that is not base64 or too big', async () => {
    env();
    const { app, keys } = await liveSetup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const agentCard = Buffer.from('{"name":"Sayso shopping agent"}\n').toString('base64');
    const send = async (card: unknown) => app.request('/spike/purchase', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ mandate, quote, quoteSignature: await signQuote(quote), mandateSignature: await signMandate(mandate), agentCard: card }),
    });
    expect((await send('not base64!')).status).toBe(400);
    expect((await send(Buffer.alloc(16 * 1024 + 1).toString('base64'))).status).toBe(400);
    const r = await send(agentCard);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { receipt: { agent_card: string } }).receipt.agent_card).toBe(agentCard);
  });
});

describe('the pinned principal (MANDATE_PRINCIPAL, in the compose file)', () => {
  const post = async (app: Awaited<ReturnType<typeof setup>>['app'], body: Record<string, unknown>, dryRun = true) =>
    app.request(`/spike/purchase${dryRun ? '?dry_run=1' : ''}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) });
  /** A live chain that records every nonce read and send, so a test can see no signing or broadcast step ran. */
  async function watched() {
    const calls: string[] = [];
    const pc = new FakeLedger().purchaseChain();
    const s = await setup({
      ...pc,
      nextNonce: async (a) => { calls.push(`nonce:${a}`); return pc.nextNonce!(a); },
      broadcaster: { ...pc.broadcaster!, send: async (tx) => { calls.push('send'); return pc.broadcaster!.send(tx); } },
    });
    const reserved = async (m: Mandate) =>
      ((await (await s.app.request('/mandates/status', { method: 'POST', body: JSON.stringify({ mandate: m }) })).json()) as { reserved: string; spent: string });
    return { ...s, calls, reserved };
  }

  it('refuses a purchase with no mandate signature, also in a dry run, before any signing or budget step', async () => {
    env();
    const { app, keys, calls, reserved } = await watched();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    for (const dry of [true, false]) {
      const r = await post(app, { mandate, quote, quoteSignature: await signQuote(quote) }, dry);
      expect(r.status).toBe(400);
      expect(await r.text()).toMatch(/mandate signature/);
    }
    expect(calls).toEqual([]);
    expect(await reserved(mandate)).toMatchObject({ spent: '0', reserved: '0' });
  });

  it('refuses a mandate signature from a key that is not on the principal account (wrong signer)', async () => {
    env();
    const { app, keys, calls } = await watched();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    for (const dry of [true, false]) {
      const r = await post(app, { mandate, quote, quoteSignature: await signQuote(quote), mandateSignature: await signMandate(mandate, ACCOUNTS.principal, STRANGER_KEY) }, dry);
      expect(r.status).toBe(403);
      expect(await r.text()).toMatch(/mandate signature/);
    }
    expect(calls).toEqual([]);
  });

  it('refuses a self-signed mandate naming another principal, even though the signature is valid for that account', async () => {
    env();
    const { app, keys, calls } = await watched();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const theirs: Mandate = { ...mandate, principal_account: STRANGER };
    const q = { ...quote, mandate_id: mandateId(theirs) };
    for (const dry of [true, false]) {
      const r = await post(app, { mandate: theirs, quote: q, quoteSignature: await signQuote(q), mandateSignature: await signMandate(theirs, STRANGER, STRANGER_KEY) }, dry);
      expect(r.status).toBe(422);
      expect(await r.text()).toMatch(/principal/);
    }
    expect(calls).toEqual([]);
  });

  it('refuses a mandate with a new nonce: without a signature, and with the signature of the old one', async () => {
    env();
    const { app, keys, calls } = await watched();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const oldSig = await signMandate(mandate);
    const fresh: Mandate = { ...mandate, nonce: 'ee'.repeat(16) };
    const q = { ...quote, mandate_id: mandateId(fresh) };
    const none = await post(app, { mandate: fresh, quote: q, quoteSignature: await signQuote(q) });
    expect(none.status).toBe(400);
    const replayed = await post(app, { mandate: fresh, quote: q, quoteSignature: await signQuote(q), mandateSignature: oldSig });
    expect(replayed.status).toBe(403);
    expect(calls).toEqual([]);
    // Signed by the principal, the fresh mandate goes through.
    const ok = await post(app, { mandate: fresh, quote: q, quoteSignature: await signQuote(q), mandateSignature: await signMandate(fresh) });
    expect(ok.status, await ok.clone().text()).toBe(200);
  });

  it('refuses an over-limit approval signed by another account (a valid signature for that account)', async () => {
    env();
    const { app, keys, calls, reserved } = await watched();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const barolo: Quote = { ...quote, amount: '80000000', quote_nonce: '80'.repeat(16) };
    const overLimitApproval = await signMessage(AccountAddress.fromBase58(STRANGER), approvalMessage(quoteId(barolo), barolo.amount), buildBasicAccountSigner(STRANGER_KEY));
    const r = await post(app, { mandate, quote: barolo, quoteSignature: await signQuote(barolo), mandateSignature: await signMandate(mandate), overLimitApproval }, false);
    expect(r.status).toBe(403);
    expect(calls).toEqual([]);
    expect(await reserved(mandate)).toMatchObject({ spent: '0', reserved: '0' });
  });

  it("Stop uses the pinned principal: a mandate naming another principal can't be stopped by that account", async () => {
    env();
    const { app, keys, calls } = await watched();
    const { mandate } = fixtures(keys.spend.publicKeyHex);
    const theirs: Mandate = { ...mandate, principal_account: STRANGER };
    const sig = await signMessage(AccountAddress.fromBase58(STRANGER), revokeMessage(mandateId(theirs)), buildBasicAccountSigner(STRANGER_KEY));
    const r = await app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate: theirs, signature: sig }) });
    expect(r.status).toBe(422);
    expect(await r.text()).toMatch(/principal/);
    expect(calls).toEqual([]);
  });

  it('refuses purchases and Stop when MANDATE_PRINCIPAL is not set', async () => {
    env();
    delete process.env.MANDATE_PRINCIPAL;
    try {
      const { app, keys } = await watched();
      const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
      const r = await post(app, { mandate, quote, quoteSignature: await signQuote(quote), mandateSignature: await signMandate(mandate) });
      expect(r.status).toBe(500);
      expect(await r.text()).toMatch(/MANDATE_PRINCIPAL/);
      const sig = await signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), revokeMessage(mandateId(mandate)), buildBasicAccountSigner(PRINCIPAL_KEY));
      const s = await app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: sig }) });
      expect(s.status).toBe(500);
    } finally {
      env();
    }
  });
});

describe('errors and logs never carry signatures, the token or the identity proof', () => {
  const PROOF = { presentationContext: 'aa'.repeat(32), proofValue: [{ proof: 'PROOFSENTINEL' + 'cd'.repeat(120) }], verifiableCredential: [] };
  /** Run `fn` with console output captured; returns everything written. */
  async function captured(fn: () => Promise<void>) {
    const out: string[] = [];
    const spies = (['log', 'error', 'warn', 'info'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); }));
    try {
      await fn();
    } finally {
      for (const s of spies) s.mockRestore();
    }
    return out.join('\n');
  }
  function expectClean(text: string, sigs: string[]) {
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('PROOFSENTINEL');
    expect(text).not.toContain('cd'.repeat(48));
    for (const s of sigs) expect(text).not.toContain(s.slice(0, 48));
  }
  const sigHex = (sig: unknown) => Object.values(sig as Record<string, Record<string, string>>).flatMap((m) => Object.values(m));

  it('a body that is not JSON gets a fixed 400, not the parser message (which quotes the body)', async () => {
    env();
    const { app } = await setup();
    const r = await app.request('/spike/purchase', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: `${TOKEN} PROOFSENTINEL not json` });
    expect(r.status).toBe(400);
    const text = await r.text();
    expect(text).toMatch(/JSON/);
    expectClean(text, []);
  });

  it('a chain error that echoes the signature or proof is redacted, in the response and the log', async () => {
    env();
    const { keys } = await setup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const mandateSignature = await signMandate(mandate);
    const quoteSignature = await signQuote(quote);
    const leaky = `node said: ${JSON.stringify({ mandateSignature, quoteSignature, identityProof: PROOF })} token=${TOKEN}`;
    const { app } = await setup({ accountInfo: async () => { throw new Error(leaky); } });
    let text = '';
    const logs = await captured(async () => {
      const r = await app.request('/spike/purchase?dry_run=1', {
        method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote, quoteSignature, mandateSignature, identityProof: PROOF }),
      });
      expect(r.status).toBeGreaterThanOrEqual(400);
      text = await r.text();
    });
    expectClean(text + logs, [...sigHex(mandateSignature), ...sigHex(quoteSignature)]);
  });

  it('a validation error naming an attacker-chosen field does not echo a signature', async () => {
    env();
    const { app, keys } = await setup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const mandateSignature = await signMandate(mandate);
    const [hex] = sigHex(mandateSignature);
    const r = await app.request('/spike/purchase?dry_run=1', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ mandate: { ...mandate, [hex!]: 1 }, quote, quoteSignature: await signQuote(quote), mandateSignature }),
    });
    expect(r.status).toBe(400);
    expectClean(await r.text(), [hex!]);
  });

  it('a failed Stop record logs no signature', async () => {
    env();
    const ledger = new FakeLedger();
    const pc = ledger.purchaseChain();
    const { keys } = await setup();
    const { mandate } = fixtures(keys.spend.publicKeyHex);
    const signature = await signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), revokeMessage(mandateId(mandate)), buildBasicAccountSigner(PRINCIPAL_KEY));
    const { app } = await setup({ ...pc, broadcaster: { ...pc.broadcaster!, send: async () => { throw new Error(`rejected ${JSON.stringify(signature)} ${TOKEN}`); } } });
    let text = '';
    const logs = await captured(async () => {
      const r = await app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature }) });
      expect(r.status).toBe(200);
      text = await r.text();
    });
    expect(logs).toMatch(/not recorded on chain/);
    expectClean(text + logs, sigHex(signature));
  });

  it('refusals (wrong signer, over the limit, bad token) quote no signature, token or proof', async () => {
    env();
    const { app, keys } = await setup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const wrong = await signMandate(mandate, ACCOUNTS.principal, STRANGER_KEY);
    const quoteSignature = await signQuote(quote);
    const texts: string[] = [];
    const logs = await captured(async () => {
      for (const [auth, m, q, sig] of [
        [`Bearer ${TOKEN}`, mandate, quote, wrong],
        [`Bearer ${TOKEN}x`, mandate, quote, wrong],
        [`Bearer ${TOKEN}`, mandate, { ...quote, amount: '90000000' }, await signMandate(mandate)],
      ] as const) {
        const r = await app.request('/spike/purchase?dry_run=1', { method: 'POST', headers: { authorization: auth }, body: JSON.stringify({ mandate: m, quote: q, quoteSignature, mandateSignature: sig, identityProof: PROOF }) });
        expect(r.status).toBeGreaterThanOrEqual(400);
        texts.push(await r.text());
      }
    });
    expectClean(texts.join('\n') + logs, [...sigHex(wrong), ...sigHex(quoteSignature)]);
  });
});

describe('payment signature', () => {
  it('verifies against SPENDING keys {0: owner, 1: enclave} with threshold 1, signed at key index 1', async () => {
    const { buildPayment } = await import('../src/concordium.js');
    const { keys } = await setup();
    const tx = await buildPayment({
      sender: ACCOUNTS.spending, to: ACCOUNTS.shop, microCcd: 1n, memo: new Uint8Array(34), nonce: 1n,
      expiry: Math.floor(Date.now() / 1000) + 60, signer: keys.spend.accountSignerInternal(1),
    });
    if (tx.finalized.version !== 0) throw new Error('expected v0');
    expect(Object.keys(tx.finalized.signature[0]!)).toEqual(['1']);
    const info = fakeAccountInfo(ACCOUNTS.spending, { 0: await pub('66'.repeat(32)), 1: keys.spend.publicKeyHex });
    const digest = AccountTransactionV0.signDigest(tx.finalized);
    expect(await verifyAccountSignature(digest, tx.finalized.signature, info)).toBe(true);
    // Chain hash = SHA-256(0x00 kind || signatures || header || payload). web-sdk 12.0.2 omits the kind byte.
    const withKind = createHash("sha256").update(Buffer.concat([Buffer.from([0]), Buffer.from(AccountTransactionV0.serialize(tx.finalized))])).digest("hex");
    expect(tx.hash).toBe(withKind);
    expect(toHex(AccountTransactionV0.getAccountTransactionHash(tx.finalized))).not.toBe(tx.hash);
  });
});
