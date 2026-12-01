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
import { createServer, memoryStore } from '../server/app.js';
import { enforcerClient } from '../server/enforcer-client.js';
import type { LiveState } from '../src/lib/types.js';

const SEED = { principal: '06'.repeat(32), shop: '05'.repeat(32) };
const TOKEN = 'harness-token';
export const CHAIN_TIME = Date.parse('2026-12-08T21:20:00Z') / 1000;

export async function harness(opts: { agent?: { mode: 'script' | 'llm'; create?: CreateMessage } } = {}) {
  process.env.MANDATE_SPENDING = SAMPLE_ACCOUNTS.spending;
  process.env.MANDATE_CONTROL = SAMPLE_ACCOUNTS.control;
  process.env.MANDATE_SHOP = SAMPLE_ACCOUNTS.shop;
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

  const store = memoryStore();
  const agentCard = Buffer.from(SAMPLE_AGENT_CARD).toString('base64');
  const app = createServer({
    config: { shopName: 'Cellar & Co', shopAccount: SAMPLE_ACCOUNTS.shop, spendingAccount: SAMPLE_ACCOUNTS.spending, controlAccount: SAMPLE_ACCOUNTS.control, network: mandate.network, agent: mandate.agent },
    enforcer: enforcerClient((path, init) => Promise.resolve(enforcerApp.request(path, init)), TOKEN),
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
  return {
    app, post, live, store, mandate, mid, givePermission, runAgent, paid, ledger, policy, world: w, agentCard,
    signStop: () => signAs(revokeMessage(mid)),
    signApproval: (qid: string, amount: string, seed?: string) => signAs(approvalMessage(qid, amount), seed),
  };
}
