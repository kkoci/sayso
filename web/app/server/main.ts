// Start the app server on 127.0.0.1:8787 with real dependencies.
//
//   ENFORCER_URL    default http://127.0.0.1:8000 (the local simulator compose, or the Phala CVM)
//   ENFORCER_TOKEN  bearer token for the enforcer's purchase route (never logged)
//   SHOP_KEY_FILE   the SHOP account's key file, for the shop's quote signatures (never logged,
//                   never sent anywhere; checked against SHOP's on-chain keys at start)
//   CONCORDIUM_NODE default grpc.testnet.concordium.com:20000
//   AGENT_MODE      script (default, a fixed plan for safe recording) or llm (Claude, needs
//                   ANTHROPIC_API_KEY or an `ant auth login` profile; the key is never logged)
//   AGENT_MODEL     default claude-opus-5-5
//   SAYSO_AGENT_BADGE the agent's registry badge id, ccd:<chain>/cis-2:<token address>
//   SAYSO_AGENT_CARD_FILE the agent card, the exact bytes hosted at the badge's agent_uri
//                   (default out/badge/card.json if it exists); bundled into every receipt
//
// State (permission, feed, receipts) lives in out/app/ (git-ignored).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import {
  AccountAddress, BlockHash, buildAccountSigner, buildBasicAccountSigner, parseWallet, signMessage, verifyMessageSignature,
  type AccountSigner,
} from '@concordium/web-sdk';
import { idSignMessage, quoteId, type SpikeReceipt } from '@mandate/receipt';
import { grpcClient, TESTNET_GENESIS } from '@mandate/verifier/chain';
import { sdkIdentityChain, wasmPresentationVerifier } from '@mandate/verifier/identity-chain';
import Anthropic from '@anthropic-ai/sdk';
import { createServer, type Store } from './app.js';
import { enforcerClient } from './enforcer-client.js';
import type { CreateMessage } from './agent-llm.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, 'out/app');
const ENFORCER = process.env.ENFORCER_URL ?? 'http://127.0.0.1:8000';
const TOKEN = process.env.ENFORCER_TOKEN;

interface Accounts { spending?: { address: string }; control?: { address: string }; shop?: { address: string } }
const accounts: Accounts = existsSync(join(ROOT, 'out/accounts.json')) ? JSON.parse(readFileSync(join(ROOT, 'out/accounts.json'), 'utf8')) : {};

const grpc = grpcClient();

function fileStore(): Store {
  mkdirSync(join(OUT, 'receipts'), { recursive: true });
  const statePath = join(OUT, 'state.json');
  const saved = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  const receipts = new Map<string, SpikeReceipt>();
  for (const f of readdirSync(join(OUT, 'receipts'))) {
    if (f.endsWith('.json')) receipts.set(f.slice(0, -5), JSON.parse(readFileSync(join(OUT, 'receipts', f), 'utf8')));
  }
  const store: Store = {
    permission: saved.permission ?? null,
    events: saved.events ?? [],
    pending: saved.pending ?? null,
    pendingQuote: saved.pendingQuote ?? null,
    shopChecked: saved.shopChecked ?? false,
    goal: saved.goal,
    receipts: new Proxy(receipts, {
      get(target, prop) {
        if (prop === 'set') {
          return (k: string, v: SpikeReceipt) => {
            writeFileSync(join(OUT, 'receipts', `${k}.json`), JSON.stringify(v, null, 2));
            return target.set(k, v);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }),
    save() {
      writeFileSync(statePath, JSON.stringify({ permission: store.permission, events: store.events, pending: store.pending, pendingQuote: store.pendingQuote, shopChecked: store.shopChecked, goal: store.goal }, null, 2));
    },
  };
  return store;
}

const enforcer = enforcerClient(
  (path, init) => fetch(new URL(path, ENFORCER), { ...init, signal: AbortSignal.timeout(path.startsWith('/spike') ? 240_000 : 8_000) }),
  TOKEN,
);

/** SHOP's quote signer, checked against SHOP's on-chain keys. The key never leaves this closure. */
async function loadShopSigner(): Promise<((q: import('@mandate/receipt').Quote) => Promise<Record<string, Record<string, string>>>) | undefined> {
  const path = process.env.SHOP_KEY_FILE;
  const shop = accounts.shop?.address;
  if (!path || !shop) return undefined;
  let signer: AccountSigner;
  try {
    const text = readFileSync(path, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(text)) signer = buildBasicAccountSigner(text.toLowerCase());
    else {
      const wallet = parseWallet(text);
      if (wallet.value.address !== shop) throw new Error('the key file belongs to a different account');
      signer = buildAccountSigner(wallet);
    }
  } catch (e) {
    console.error(`[app-server] SHOP_KEY_FILE not loaded: ${(e as Error).message.replace(/[0-9a-fA-F]{32,}/g, '<redacted>')}`);
    return undefined;
  }
  const sign = async (q: import('@mandate/receipt').Quote) => signMessage(AccountAddress.fromBase58(shop), idSignMessage(quoteId(q)), signer) as Promise<Record<string, Record<string, string>>>;
  const probe = '00'.repeat(32);
  const sig = await signMessage(AccountAddress.fromBase58(shop), idSignMessage(probe), signer);
  const cs = await grpc.getConsensusStatus();
  const info = await grpc.getAccountInfo(AccountAddress.fromBase58(shop), cs.lastFinalizedBlock);
  if (!(await verifyMessageSignature(idSignMessage(probe), sig, info))) {
    console.error("[app-server] SHOP_KEY_FILE does not match SHOP's on-chain keys; the shop will not sign prices");
    return undefined;
  }
  console.log('[app-server] shop key loaded and checked against SHOP on chain');
  return sign;
}

const signQuote = await loadShopSigner();

// The agent. The Anthropic client reads its credentials from the environment itself; this file
// never reads, prints or forwards the key.
const agentMode = process.env.AGENT_MODE === 'llm' ? 'llm' : 'script';
let create: CreateMessage | undefined;
if (agentMode === 'llm') {
  const client = new Anthropic();
  create = (params) => client.beta.messages.create(params);
}
// The agent card, bundled into receipts so the verifier can match it to the badge's hash (check 3).
const cardFile = process.env.SAYSO_AGENT_CARD_FILE ?? join(ROOT, 'out/badge/card.json');
const agentCardBytes = existsSync(cardFile) ? readFileSync(cardFile) : null;
console.log(agentCardBytes
  ? `agent-card=loaded sha256 ${createHash('sha256').update(agentCardBytes).digest('hex')} (must equal the badge's metadata_hash)`
  : 'agent-card=missing: receipts will fail "To this agent" until SAYSO_AGENT_CARD_FILE is set');

const app = createServer({
  config: {
    shopName: 'Cellar & Co',
    shopAccount: accounts.shop?.address ?? null,
    spendingAccount: accounts.spending?.address ?? null,
    controlAccount: accounts.control?.address ?? null,
    network: TESTNET_GENESIS,
    // The agent's registry badge (CAIP-19), once registered (STATUS.md, badge step). Until then a
    // placeholder, and receipts fail check 3 "To this agent", as they should.
    agent: process.env.SAYSO_AGENT_BADGE ?? 'ccd:testnet:agent-registry:none/run1',
  },
  enforcer,
  identity: sdkIdentityChain(grpc),
  verifyPresentation: wasmPresentationVerifier(grpc),
  chainTime: async () => {
    const cs = await grpc.getConsensusStatus();
    const bi = await grpc.getBlockInfo(cs.lastFinalizedBlock);
    return Math.floor(bi.blockSlotTime.getTime() / 1000);
  },
  accountExists: async (a) => {
    try {
      const cs = await grpc.getConsensusStatus();
      await grpc.getAccountInfo(AccountAddress.fromBase58(a), BlockHash.fromHexString(BlockHash.toHexString(cs.lastFinalizedBlock)));
      return true;
    } catch {
      return false;
    }
  },
  signQuote,
  store: fileStore(),
  agent: { mode: agentMode, create },
  agentCard: agentCardBytes?.toString('base64'),
});

const port = Number(process.env.APP_PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
console.log(`[app-server] http://127.0.0.1:${port}  enforcer=${ENFORCER}  purchases=${TOKEN ? 'token set' : 'no token'}  shop-key=${signQuote ? 'loaded' : 'not loaded'}  agent=${agentMode}`);
