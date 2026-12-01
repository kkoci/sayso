// Start the app server on 127.0.0.1:8787 with real dependencies.
//
//   ENFORCER_URL    default http://127.0.0.1:8000 (the local simulator compose, or the Phala CVM)
//   ENFORCER_TOKEN  bearer token for the enforcer's purchase route (never logged)
//   SHOP_KEY_FILE   the SHOP account's key file, for the shop's quote signatures (never logged,
//                   never sent anywhere; checked against SHOP's on-chain keys at start)
//   CONCORDIUM_NODE default grpc.testnet.concordium.com:20000
//
// State (permission, feed, receipts) lives in out/app/ (git-ignored).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import {
  AccountAddress, BlockHash, buildAccountSigner, buildBasicAccountSigner, parseWallet, signMessage, verifyMessageSignature,
  type AccountSigner,
} from '@concordium/web-sdk';
import { idSignMessage, quoteId, type Mandate, type SpikeReceipt } from '@mandate/receipt';
import { grpcClient, TESTNET_GENESIS } from '@mandate/verifier/chain';
import { sdkIdentityChain, wasmPresentationVerifier } from '@mandate/verifier/identity-chain';
import { createServer, PlainError, type EnforcerClient, type Store } from './app.js';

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
    shopChecked: saved.shopChecked ?? false,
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
      writeFileSync(statePath, JSON.stringify({ permission: store.permission, events: store.events, pending: store.pending, shopChecked: store.shopChecked }, null, 2));
    },
  };
  return store;
}

async function enforcerFetch(path: string, init?: RequestInit) {
  const r = await fetch(new URL(path, ENFORCER), { ...init, signal: AbortSignal.timeout(path.startsWith('/spike') ? 240_000 : 8_000) });
  const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: r.status, body };
}

/** Enforcer refusals, said plainly. The technical reason goes to the server log only. */
function plain(status: number, error: string): PlainError {
  console.error(`[app-server] enforcer ${status}: ${error}`);
  if (/revoked/.test(error)) return new PlainError(403, 'Blocked. You stopped your agent.');
  if (/over the mandate cap|per-item cap/.test(error)) return new PlainError(422, 'That is over your limit. Nothing was paid.');
  if (status === 409) return new PlainError(409, 'Your agent is still paying for something else. Try again in a minute.');
  if (/broadcast disabled/.test(error)) return new PlainError(403, "Payments are switched off on this computer's payment service. Nothing was paid.");
  if (/expired/.test(error)) return new PlainError(422, 'Your permission has run out. Nothing was paid.');
  if (/different spend key|compose hash|different spending|different control/.test(error)) return new PlainError(422, "Your permission was made for a different payment service. Give permission again.");
  return new PlainError(502, 'The payment service said no. Nothing was paid.');
}

const enforcer: EnforcerClient = {
  async keys() {
    const { status, body } = await enforcerFetch('/keys');
    if (status !== 200) throw new Error(`keys ${status}`);
    const b = body as { spend: { public_key: string }; compose_hash: string };
    return { spendKey: b.spend.public_key, composeHash: b.compose_hash };
  },
  async status(mandate) {
    const { status, body } = await enforcerFetch('/mandates/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mandate }) });
    if (status !== 200) throw new Error(`status ${status}: ${String(body.error ?? '')}`);
    return { spent: String(body.spent), reserved: String(body.reserved), revoked: body.revoked !== null };
  },
  async revoke(mandate: Mandate, signature) {
    const { status, body } = await enforcerFetch('/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mandate, signature }) });
    if (status === 403) throw new PlainError(403, "Your wallet's signature didn't match this permission. Your agent is not stopped yet.");
    if (status !== 200) throw plain(status, String(body.error));
  },
  async purchase(payload) {
    if (!TOKEN) throw new PlainError(503, "This computer's payment service isn't set up for purchases yet. Nothing was paid.");
    const { status, body } = await enforcerFetch('/spike/purchase', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(payload),
    });
    if (status !== 200) throw plain(status, String(body.error));
    return body as unknown as { receipt: SpikeReceipt; purchase_id: string };
  },
};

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
const app = createServer({
  config: {
    shopName: 'Cellar & Co',
    shopAccount: accounts.shop?.address ?? null,
    spendingAccount: accounts.spending?.address ?? null,
    controlAccount: accounts.control?.address ?? null,
    network: TESTNET_GENESIS,
    agent: 'ccd:testnet:agent-registry:none/run1',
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
});

const port = Number(process.env.APP_PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
console.log(`[app-server] http://127.0.0.1:${port}  enforcer=${ENFORCER}  purchases=${TOKEN ? 'token set' : 'no token'}  shop-key=${signQuote ? 'loaded' : 'not loaded'}`);
