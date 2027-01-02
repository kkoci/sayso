// End to end in one process: the app server -> the real enforcer code (purchase, budget, Stop,
// approvals) over a fake dstack and an in-memory chain. Identity and keys come from the verifier's
// sample world (throwaway seeds). Nothing touches a network.
import { AccountAddress, buildBasicAccountSigner, signMessage } from '@concordium/web-sdk';
import {
  approvalMessage, idSignMessage, mandateId, quoteId, revokeMessage, type AccountSignatureMap, type Mandate,
} from '@mandate/receipt';
import { SAMPLE_ACCOUNTS, SAMPLE_AGENT_CARD, SAMPLE_BLOCKS, sampleWorld } from '@mandate/verifier/sample';
import { DstackV1 } from '../../../enforcer/src/dstack.js';
import { deriveKeys } from '../../../enforcer/src/keys.js';
import { InMemoryLedger, newPolicy, registerPurchaseRoute } from '../../../enforcer/src/purchase.js';
import { createApp } from '../../../enforcer/src/server.js';
import { COMPOSE_HASH, FakeLedger, fakeTransport } from '../../../enforcer/test/fakes.js';
import type { CreateMessage } from '../server/agent-llm.js';
import { createServer, memoryStore, type ServerDeps } from '../server/app.js';
import { enforcerClient } from '../server/enforcer-client.js';
import type { PoolEntry } from '../server/judge.js';
import { sessionStores } from '../server/sessions.js';
import type { LiveState } from '../src/lib/types.js';

const SEED = { principal: '06'.repeat(32), shop: '05'.repeat(32) };
const TOKEN = 'harness-token';
export const CHAIN_TIME = Date.parse('2026-12-08T21:20:00Z') / 1000;

export async function harness(opts: {
  agent?: { mode: 'script' | 'llm'; create?: CreateMessage };
  /** Hosted: one store per browser session (cookie), plus whatever judge-mode deps the test adds. */
  hosted?: Partial<Pick<ServerDeps, 'judge' | 'llmLimit' | 'adminToken' | 'claimsPerIp' | 'sampleReceipts' | 'now'>>;
} = {}) {
  process.env.MANDATE_SPENDING = SAMPLE_ACCOUNTS.spending;
  process.env.MANDATE_CONTROL = SAMPLE_ACCOUNTS.control;
  process.env.MANDATE_SHOP = SAMPLE_ACCOUNTS.shop;
  process.env.MANDATE_PRINCIPAL = SAMPLE_ACCOUNTS.principal;
  const w = await sampleWorld();

  // The enforcer, its real code.
  const dstack = new DstackV1(fakeTransport());
  const keys = await deriveKeys(dstack);
  const ledger = new FakeLedger();
  const policy = newPolicy();
  const enforcerApp = createApp({
    dstack, keys, info: await dstack.info(), version: await dstack.version(), ledger: new InMemoryLedger(), token: TOKEN,
    extend: (a, d) => registerPurchaseRoute(a, d, {
      accountInfo: (a) => w.payment.accountInfo(a, SAMPLE_BLOCKS.payment),
      indexInBlock: async () => 0,
      chainTime: async () => CHAIN_TIME,
      ...ledger.purchaseChain(),
    } as Parameters<typeof registerPurchaseRoute>[2], policy),
  });

  // A permission made for this enforcer, with the sample's identity.
  const mandate: Mandate = {
    ...w.receipt.mandate,
    enforcer: { ...w.receipt.mandate.enforcer, spend_key: keys.spend.publicKeyHex, allowed_code: [COMPOSE_HASH] },
    nonce: '7e'.repeat(16),
  };
  const mid = mandateId(mandate);
  const principal = AccountAddress.fromBase58(mandate.principal_account);
  const signAs = (msg: string | Uint8Array, seed = SEED.principal) => signMessage(principal, msg, buildBasicAccountSigner(seed)) as Promise<AccountSignatureMap>;
  const identityProof = { sample: true, challenge: mid, credential: `did:ccd:testnet:cred:${'a'.repeat(96)}` };

  const enforcer = enforcerClient((path, init) => Promise.resolve(enforcerApp.request(path, init)), TOKEN);
  const store = memoryStore();
  const sessions = opts.hosted ? sessionStores() : undefined;
  const agentCard = Buffer.from(SAMPLE_AGENT_CARD).toString('base64');
  const app = createServer({
    ...(opts.hosted ?? {}),
    sessions,
    config: { shopName: 'Cellar & Co', shopAccount: SAMPLE_ACCOUNTS.shop, spendingAccount: SAMPLE_ACCOUNTS.spending, controlAccount: SAMPLE_ACCOUNTS.control, network: mandate.network, agent: mandate.agent },
    enforcer,
    identity: w.identity,
    verifyPresentation: w.identity.verifyPresentation,
    chainTime: async () => CHAIN_TIME,
    accountExists: async () => true,
    signQuote: (q) => signMessage(AccountAddress.fromBase58(SAMPLE_ACCOUNTS.shop), idSignMessage(quoteId(q)), buildBasicAccountSigner(SEED.shop)) as Promise<AccountSignatureMap>,
    store,
    agent: opts.agent,
    agentCard,
  });

  const post = async (path: string, body: unknown = {}) => {
    const r = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const live = async () => (await (await app.request('/api/live')).json()) as LiveState;
  const givePermission = async () => post('/api/permission', { mandate, mandateSignature: await signAs(idSignMessage(mid)), identityProof, sentence: 'Buy wine, up to 50 CCD, until midnight.' });
  const runAgent = async () => {
    const r = await post('/api/agent/run');
    for (let i = 0; i < 400 && store.agentRunning; i++) await new Promise((res) => setTimeout(res, 10));
    return r;
  };
  /** SPENDING's transfers on the fake chain: what actually moved. */
  const paid = async () => {
    const h = ledger.history();
    const out = [];
    for (let height = 1n; height <= (await h.lastFinalHeight()); height++) out.push(...(await h.sentAt(SAMPLE_ACCOUNTS.spending, height)));
    return out.filter((t) => t.kind === 'transferWithMemo');
  };
  /** A second, complete permission (its own nonce), as the wallet or the pool signing makes it. */
  const permissionFor = async (nonce: string): Promise<PoolEntry> => {
    const m: Mandate = { ...mandate, nonce };
    const id = mandateId(m);
    return {
      mandate: m,
      mandateSignature: await signAs(idSignMessage(id)),
      identityProof: { sample: true, challenge: id, credential: identityProof.credential },
      stopSignature: await signAs(revokeMessage(id)),
    };
  };

  /** A browser: keeps its session cookie. Hosted only. */
  const browser = (ip = '203.0.113.7') => {
    let cookie = '';
    const req = async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (cookie) headers.set('cookie', cookie);
      headers.set('x-forwarded-for', ip);
      const r = await app.request(path, { ...init, headers });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!;
      return r;
    };
    const bpost = async (path: string, body: unknown = {}) => {
      const r = await req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    const blive = async () => (await (await req('/api/live')).json()) as LiveState;
    const store = () => sessions?.get(cookie.split('=')[1] ?? '');
    const brun = async () => {
      const r = await bpost('/api/agent/run');
      for (let i = 0; i < 600 && store()?.agentRunning; i++) await new Promise((res) => setTimeout(res, 10));
      return r;
    };
    return { req, post: bpost, live: blive, run: brun, store, cookie: () => cookie };
  };

  return {
    app, post, live, store, mandate, mid, givePermission, runAgent, paid, ledger, policy, world: w, agentCard, permissionFor, browser, sessions, enforcer,
    signStop: () => signAs(revokeMessage(mid)),
    signApproval: (qid: string, amount: string, seed?: string) => signAs(approvalMessage(qid, amount), seed),
  };
}
