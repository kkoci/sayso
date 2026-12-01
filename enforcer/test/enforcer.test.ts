import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as ed from '@noble/ed25519';
import { describe, expect, it } from 'vitest';
import {
  AccountAddress, AccountTransactionV0, buildBasicAccountSigner, signMessage, verifyAccountSignature,
  type AccountInfo,
} from '@concordium/web-sdk';
import { decodePurchaseMemo, hexToBytes, mandateId, quoteId, reportData, revokeMessage, toHex, type Mandate, type Quote } from '@mandate/receipt';
import { AgentTooOldError, DstackV1, type DstackTransport } from '../src/dstack.js';
import { CONTROL_DOMAIN, KeySelfCheckError, SPEND_DOMAIN, deriveKeys } from '../src/keys.js';
import { createApp } from '../src/server.js';
import { InMemoryLedger, registerPurchaseRoute, type PurchaseChain } from '../src/purchase.js';

const SEEDS: Record<string, string> = {
  [SPEND_DOMAIN]: '11'.repeat(32),
  [CONTROL_DOMAIN]: '22'.repeat(32),
};
const SHOP_KEY = '33'.repeat(32);
const TOKEN = 'test-token-0123456789';
const COMPOSE_HASH = 'cc'.repeat(32);

const ACCOUNTS = {
  principal: '35G83kEaPTNk9DkdkbXtGyRiBvZpxAbqgYSzdLMfJLkKwHU7TE',
  spending: '3Cn4s3SJMEXMTroMva4pEM5WGER1CVKtj1nk6ypKwg7AJV6JqA',
  control: '3LJ1gLe2K1fxnVr66YbkBijJLYGBSp3wmV8VadGzb1TzcXNtAV',
  shop: '3ToxVdqkGnpa78tpGX8g96P6Qr7Mh8mzoxUF4GjfELppvEgeDe',
};

async function pub(seedHex: string) {
  return toHex(await ed.getPublicKeyAsync(hexToBytes(seedHex)));
}

function fakeTransport(opts: { lie?: boolean; old?: boolean } = {}): DstackTransport & { attested: string[] } {
  const attested: string[] = [];
  return {
    attested,
    async post(path, body) {
      const b = body as Record<string, string>;
      if (opts.old) return { status: 404, body: '<html>404 Not Found</html>' };
      switch (path) {
        case '/v1/Version':
          return { status: 200, body: JSON.stringify({ version: '0.6.4-test', rev: 'abc' }) };
        case '/v1/Info':
          return { status: 200, body: JSON.stringify({ app_id: 'aa'.repeat(20), app_name: 'mandate-enforcer', compose_hash: COMPOSE_HASH, os_image_hash: 'dd'.repeat(32), instance_id: '', device_id: '', mr_aggregated: 'ee'.repeat(32), app_compose: '{}', vm_config: '{}', key_provider_info: '', cloud_vendor: '', cloud_product: '' }) };
        case '/v1/GetKey': {
          const seed = SEEDS[b.domain!]!;
          const pk = opts.lie ? await pub('44'.repeat(32)) : await pub(seed);
          return { status: 200, body: JSON.stringify({ key: seed, public_key: pk, signature_chain: ['01'.repeat(65), '02'.repeat(65)], root_epoch: 0, app_epoch: 0 }) };
        }
        case '/v1/Attest':
          attested.push(b.report_data!);
          return { status: 200, body: JSON.stringify({ attestation: 'ab' + b.report_data }) };
        default:
          return { status: 404, body: JSON.stringify({ error: `Service not found: ${path}` }) };
      }
    },
  };
}

/** Minimal AccountInfo for signature checks: credential 0 with the given ed25519 keys and threshold. */
function fakeAccountInfo(address: string, keys: Record<number, string>, threshold = 1): AccountInfo {
  return {
    accountAddress: AccountAddress.fromBase58(address),
    accountThreshold: 1,
    accountCredentials: {
      0: { v: 0, value: { type: 'normal', contents: { credentialPublicKeys: { threshold, keys: Object.fromEntries(Object.entries(keys).map(([i, k]) => [i, { schemeId: 'Ed25519', verifyKey: k }])) } } } },
    },
  } as unknown as AccountInfo;
}

async function setup(chainOver: Partial<PurchaseChain> = {}) {
  const transport = fakeTransport();
  const dstack = new DstackV1(transport);
  const keys = await deriveKeys(dstack);
  const ledger = new InMemoryLedger();
  const shopPub = await pub(SHOP_KEY);
  const chain: PurchaseChain = {
    accountInfo: async (a) => fakeAccountInfo(a, { 0: shopPub }),
    nextNonce: async () => ({ nonce: 7n, allFinal: true }),
    broadcaster: { isEnabled: false, send: async () => { throw new Error('must not send in tests'); }, waitFinalized: async () => { throw new Error('no'); } },
    indexInBlock: async () => 0,
    chainTime: async () => Math.floor(Date.now() / 1000),
    ...chainOver,
  };
  const deps = { dstack, keys, info: await dstack.info(), version: await dstack.version(), ledger, token: TOKEN };
  const app = createApp({ ...deps, extend: (a, d) => registerPurchaseRoute(a, d, chain) });
  return { app, keys, ledger, transport, deps };
}

function fixtures(spendKey: string) {
  const mandate = JSON.parse(readFileSync(new URL('../../fixtures/mandate.example.json', import.meta.url), 'utf8')) as Mandate;
  const now = Math.floor(Date.now() / 1000);
  const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  Object.assign(mandate, { not_before: iso(now - 3600), expiry: iso(now + 86400) });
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
    process.env.MANDATE_SPENDING = ACCOUNTS.spending;
    process.env.MANDATE_CONTROL = ACCOUNTS.control;
    process.env.MANDATE_SHOP = ACCOUNTS.shop;
    const { app, keys, ledger, transport } = await setup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const quoteSignature = await signQuote(quote);
    const r = await app.request('/spike/purchase?dry_run=1', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote, quoteSignature }),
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

  it('rejects a quote signed by a key that is not on the shop account', async () => {
    const { app, keys } = await setup({ accountInfo: async (a) => fakeAccountInfo(a, { 0: await pub('55'.repeat(32)) }) });
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const r = await app.request('/spike/purchase?dry_run=1', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote, quoteSignature: await signQuote(quote) }),
    });
    expect(r.status).toBe(403);
  });

  it('enforces the run-1 caps and the one-in-flight rule', async () => {
    const { app, keys } = await setup({ nextNonce: async () => ({ nonce: 1n, allFinal: false }) });
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const big = { ...quote, amount: '50000001' };
    const post = async (q: Quote) => app.request('/spike/purchase?dry_run=1', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote: q, quoteSignature: await signQuote(q) }),
    });
    expect((await post(big)).status).toBe(422);
    expect((await post(quote)).status).toBe(409);
  });

  it('expiry is checked against chain time, not the host clock', async () => {
    process.env.MANDATE_SPENDING = ACCOUNTS.spending;
    process.env.MANDATE_CONTROL = ACCOUNTS.control;
    process.env.MANDATE_SHOP = ACCOUNTS.shop;
    const hostNow = Math.floor(Date.now() / 1000);
    const post = async (app: Awaited<ReturnType<typeof setup>>['app'], mandate: Mandate, quote: Quote) =>
      app.request('/spike/purchase?dry_run=1', {
        method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote, quoteSignature: await signQuote(quote) }),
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
    const auth = { authorization: `Bearer ${TOKEN}` };
    const bodies: string[] = [];
    const reqs: [string, RequestInit][] = [
      ['/health', {}], ['/keys', {}], ['/nope', {}],
      ['/attest', { method: 'POST', body: '{"purchaseId":"zz"}' }],
      ['/attest', { method: 'POST', headers: auth, body: '{"purchaseId":"zz"}' }],
      ['/spike/purchase?dry_run=1', { method: 'POST', headers: auth, body: JSON.stringify({ mandate, quote, quoteSignature }) }],
      ['/spike/purchase', { method: 'POST', headers: auth, body: JSON.stringify({ mandate, quote, quoteSignature }) }],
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
  const PRINCIPAL_KEY = '66'.repeat(32);
  const env = () => {
    process.env.MANDATE_SPENDING = ACCOUNTS.spending;
    process.env.MANDATE_CONTROL = ACCOUNTS.control;
    process.env.MANDATE_SHOP = ACCOUNTS.shop;
  };
  /** A chain where broadcasting "works": every tx finalizes, in its own block. */
  async function liveSetup() {
    const shopPub = await pub(SHOP_KEY);
    const principalPub = await pub(PRINCIPAL_KEY);
    let n = 0;
    return setup({
      accountInfo: async (a) => fakeAccountInfo(a, { 0: a === ACCOUNTS.principal ? principalPub : shopPub }),
      broadcaster: {
        isEnabled: true,
        send: async (tx) => { await new Promise((r) => setTimeout(r, 5)); return tx.hash; },
        waitFinalized: async () => { await new Promise((r) => setTimeout(r, 5)); return { block: (++n).toString(16).padStart(64, '0'), outcome: 'success' as const }; },
      },
    });
  }
  const buy = async (app: Awaited<ReturnType<typeof setup>>['app'], mandate: Mandate, q: Quote) =>
    app.request('/spike/purchase', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ mandate, quote: q, quoteSignature: await signQuote(q) }),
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
    const st = (await (await app.request(`/mandates/${mandateId(mandate)}`)).json()) as { spent: string; reserved: string };
    expect(st).toMatchObject({ spent: '40000000', reserved: '0' });
  });

  it('concurrent 40 + 40 on a 50 cap: exactly one goes through', async () => {
    env();
    const { app, keys } = await liveSetup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const q1 = { ...quote, amount: '40000000', quote_nonce: '03'.repeat(16) };
    const q2 = { ...quote, amount: '40000000', quote_nonce: '04'.repeat(16) };
    const [a, b] = await Promise.all([buy(app, mandate, q1), buy(app, mandate, q2)]);
    const codes = [a.status, b.status].sort();
    expect(codes[0]).toBe(200);
    expect([409, 422]).toContain(codes[1]);
    const st = (await (await app.request(`/mandates/${mandateId(mandate)}`)).json()) as { spent: string };
    expect(st.spent).toBe('40000000');
  });

  it('Stop: a revocation signed by the principal blocks the next purchase; a stranger cannot stop it', async () => {
    env();
    const { app, keys } = await liveSetup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    mandate.principal_account = ACCOUNTS.principal;
    const mid = mandateId(mandate);
    const q = { ...quote, mandate_id: mid };
    const sign = (seed: string) => signMessage(AccountAddress.fromBase58(ACCOUNTS.principal), revokeMessage(mid), buildBasicAccountSigner(seed));

    const bad = await app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: await sign('77'.repeat(32)) }) });
    expect(bad.status).toBe(403);
    const before = (await (await app.request(`/mandates/${mid}`)).json()) as { revoked: unknown };
    expect(before.revoked).toBeNull();

    const ok = await app.request('/revoke', { method: 'POST', body: JSON.stringify({ mandate, signature: await sign(PRINCIPAL_KEY) }) });
    expect(ok.status, await ok.clone().text()).toBe(200);
    const after = (await (await app.request(`/mandates/${mid}`)).json()) as { revoked: { at: number } | null };
    expect(after.revoked?.at).toBeTypeOf('number');

    const r = await buy(app, mandate, q);
    expect(r.status).toBe(403);
    expect(await r.text()).toMatch(/revoked/);
  });

  it('carries the mandate signature and identity proof into the receipt', async () => {
    env();
    const { app, keys } = await liveSetup();
    const { mandate, quote } = fixtures(keys.spend.publicKeyHex);
    const mandateSignature = { 0: { 0: 'ab'.repeat(64) } };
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
