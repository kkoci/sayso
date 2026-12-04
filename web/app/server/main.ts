// Start the app server with real dependencies. Local by default (127.0.0.1:8787, one person, state in
// out/app/); hosted with SAYSO_HOSTED=1 (one session per browser, serves the built frontend too).
// docs/hosting.md has the full list; every variable is read here and nowhere else.
//
//   ENFORCER_URL    default http://127.0.0.1:8000 (the local simulator compose, or the Phala CVM)
//   ENFORCER_TOKEN  bearer token for the enforcer's purchase route (never logged)
//   SHOP_KEY_FILE   the SHOP account's key file, for the shop's quote signatures (never logged,
//                   never sent anywhere; checked against SHOP's on-chain keys at start)
//   SAYSO_SPENDING, SAYSO_CONTROL, SAYSO_SHOP  the three public account addresses (default: out/accounts.json)
//   CONCORDIUM_NODE default grpc.testnet.concordium.com:20000
//   AGENT_MODE      script (default, a fixed plan) or llm (Claude; needs ANTHROPIC_API_KEY or an
//                   `ant auth login` profile; the key is read by the SDK and never logged)
//   AGENT_MODEL     default claude-opus-5-5
//   LLM_RUNS_PER_SESSION, LLM_RUNS_PER_DAY  the model's spend guard, hosted (default 3 and 50)
//   SAYSO_AGENT_BADGE the agent's registry badge id, ccd:<chain>/cis-2:<token address>
//   SAYSO_AGENT_CARD_FILE the agent card, the exact bytes hosted at the badge's agent_uri
//                   (default out/badge/card.json if it exists); bundled into every receipt
//   SAYSO_AGENT_CARD_URL instead of the file: fetch the card from its pinned URL at start
//
// Hosted only:
//   SAYSO_HOSTED=1, PORT (default 8787), HOST (default 0.0.0.0), DATA_DIR (default ./data; a disk)
//   SAYSO_INSECURE_COOKIE=1 for plain-http testing on your own machine
//   SAYSO_JUDGE=1   judge mode (/judge): the pre-signed pool in DATA_DIR/pool.json
//   SAYSO_ADMIN_TOKEN bearer token for the pool upload (never logged)
//   SAYSO_SAMPLE_RECEIPTS comma-separated purchase ids of real receipts to show when the pool is empty
//   JUDGE_CLAIMS_PER_IP default 3 a day
//
// Local pool signing (scripts/make-judge-pool.ts starts this for you):
//   SAYSO_POOL_DRAFTS  out/judge/drafts.json;  SAYSO_POOL_OUT  out/judge/pool.json
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { serve } from '@hono/node-server';
import {
  AccountAddress, BlockHash, buildAccountSigner, buildBasicAccountSigner, parseWallet, signMessage, verifyMessageSignature,
  type AccountSigner,
} from '@concordium/web-sdk';
import { idSignMessage, mandateId, quoteId, type Mandate } from '@mandate/receipt';
import { grpcClient, TESTNET_GENESIS } from '@mandate/verifier/chain';
import { sdkIdentityChain, wasmPresentationVerifier } from '@mandate/verifier/identity-chain';
import Anthropic from '@anthropic-ai/sdk';
import { createServer, ensureSessionCookie, type EnforcerClient } from './app.js';
import { enforcerClient } from './enforcer-client.js';
import { judgePool, llmLimit, type PoolEntry } from './judge.js';
import { fileStore, sessionStores } from './sessions.js';
import type { CreateMessage } from './agent-llm.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const HOSTED = process.env.SAYSO_HOSTED === '1';
const DATA = resolve(process.env.DATA_DIR ?? (HOSTED ? join(ROOT, 'data') : join(ROOT, 'out/app')));
const ENFORCER = process.env.ENFORCER_URL ?? 'http://127.0.0.1:8000';
const TOKEN = process.env.ENFORCER_TOKEN;

interface Accounts { spending?: { address: string }; control?: { address: string }; shop?: { address: string } }
const fileAccounts: Accounts = existsSync(join(ROOT, 'out/accounts.json')) ? JSON.parse(readFileSync(join(ROOT, 'out/accounts.json'), 'utf8')) : {};
const accounts = {
  spending: process.env.SAYSO_SPENDING ?? fileAccounts.spending?.address ?? null,
  control: process.env.SAYSO_CONTROL ?? fileAccounts.control?.address ?? null,
  shop: process.env.SAYSO_SHOP ?? fileAccounts.shop?.address ?? null,
};

const grpc = grpcClient();

const enforcer: EnforcerClient = enforcerClient(
  (path, init) => fetch(new URL(path, ENFORCER), { ...init, signal: AbortSignal.timeout(path.startsWith('/spike') ? 240_000 : 8_000) }),
  TOKEN,
);

/** SHOP's quote signer, checked against SHOP's on-chain keys. The key never leaves this closure. */
async function loadShopSigner(): Promise<((q: import('@mandate/receipt').Quote) => Promise<Record<string, Record<string, string>>>) | undefined> {
  const path = process.env.SHOP_KEY_FILE;
  const shop = accounts.shop;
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
  try {
    const client = new Anthropic();
    create = (params) => client.beta.messages.create(params);
  } catch {
    console.error('[app-server] AGENT_MODE=llm but the Anthropic client could not start (no credentials?); runs will be scripted');
  }
}
const num = (v: string | undefined, dflt: number) => (v && /^\d+$/.test(v) ? Number(v) : dflt);
const limit = HOSTED && agentMode === 'llm'
  ? llmLimit({ perSession: num(process.env.LLM_RUNS_PER_SESSION, 3), perDay: num(process.env.LLM_RUNS_PER_DAY, 50), dir: DATA })
  : undefined;

// The agent card, bundled into receipts so the verifier can match it to the badge's hash (check 3).
async function loadAgentCard(): Promise<Buffer | null> {
  const url = process.env.SAYSO_AGENT_CARD_URL;
  if (url) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      console.error(`[app-server] agent card: ${url} answered ${r.status}`);
    } catch (e) {
      console.error(`[app-server] agent card: couldn't fetch ${url}: ${(e as Error).message}`);
    }
    return null;
  }
  const cardFile = process.env.SAYSO_AGENT_CARD_FILE ?? join(ROOT, 'out/badge/card.json');
  return existsSync(cardFile) ? readFileSync(cardFile) : null;
}
const agentCardBytes = await loadAgentCard();
console.log(agentCardBytes
  ? `agent-card=loaded sha256 ${createHash('sha256').update(agentCardBytes).digest('hex')} (must equal the badge's metadata_hash)`
  : 'agent-card=missing: receipts will fail "To this agent" until SAYSO_AGENT_CARD_FILE or SAYSO_AGENT_CARD_URL is set');

// Judge mode: the pool, and whether an entry is still untouched (the enforcer is the judge of that).
const judge = HOSTED && process.env.SAYSO_JUDGE === '1'
  ? judgePool({
    dir: DATA,
    unused: async (e) => {
      const s = await enforcer.status(e.mandate);
      return s.spent === '0' && s.reserved === '0' && !s.revoked;
    },
  })
  : undefined;
if (judge) {
  const s = judge.status(Math.floor(Date.now() / 1000));
  console.log(`[judge] judge mode on: ${s.left} of ${s.total} pool permissions unused`);
}

// Local pool signing: drafts from make-judge-pool.ts; each signed entry is appended to SAYSO_POOL_OUT.
let poolSigning: Parameters<typeof createServer>[0]['poolSigning'];
if (!HOSTED && process.env.SAYSO_POOL_DRAFTS) {
  const drafts = (JSON.parse(readFileSync(process.env.SAYSO_POOL_DRAFTS, 'utf8')) as { drafts: Mandate[] }).drafts;
  const out = process.env.SAYSO_POOL_OUT ?? join(ROOT, 'out/judge/pool.json');
  poolSigning = {
    drafts,
    save(e: PoolEntry) {
      const have: PoolEntry[] = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : [];
      const next = [...have.filter((x) => mandateId(x.mandate) !== mandateId(e.mandate)), e];
      writeFileSync(out, JSON.stringify(next, null, 2));
      return next.length;
    },
  };
  console.log(`[app-server] pool signing on: ${drafts.length} drafts, signed ones go to ${out}`);
}

const app = createServer({
  config: {
    shopName: 'Cellar & Co',
    shopAccount: accounts.shop,
    spendingAccount: accounts.spending,
    controlAccount: accounts.control,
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
  ...(HOSTED ? { sessions: sessionStores({ dir: DATA }), secureCookie: process.env.SAYSO_INSECURE_COOKIE !== '1' } : { store: fileStore(DATA) }),
  judge,
  adminToken: process.env.SAYSO_ADMIN_TOKEN || undefined,
  sampleReceipts: (process.env.SAYSO_SAMPLE_RECEIPTS ?? '').split(',').map((s) => s.trim()).filter((s) => /^[0-9a-f]{64}$/.test(s)),
  claimsPerIp: num(process.env.JUDGE_CLAIMS_PER_IP, 3),
  poolSigning,
  agent: { mode: agentMode, create },
  llmLimit: limit,
  agentCard: agentCardBytes?.toString('base64'),
});

// Hosted: the built frontend (web/app/dist) from the same origin, so the session cookie and the
// live stream need no CORS. Any other path gets index.html (the app routes itself).
if (HOSTED) {
  const dist = resolve(process.env.SAYSO_STATIC_DIR ?? join(ROOT, 'web/app/dist'));
  const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.json': 'application/json', '.ico': 'image/x-icon', '.txt': 'text/plain',
  };
  if (!existsSync(join(dist, 'index.html'))) console.error(`[app-server] no frontend build at ${dist}; run pnpm --filter @mandate/app build`);
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/')) return c.json({ error: "We couldn't find that." }, 404);
    const want = resolve(dist, `.${decodeURIComponent(c.req.path)}`);
    const file = want.startsWith(dist + sep) && existsSync(want) && statSync(want).isFile() ? want : join(dist, 'index.html');
    const immutable = file.includes(`${sep}assets${sep}`);
    if (file.endsWith('index.html')) ensureSessionCookie(c, process.env.SAYSO_INSECURE_COOKIE !== '1');
    return c.body(readFileSync(file), 200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
    });
  });
}

const port = Number(process.env.PORT ?? process.env.APP_PORT ?? 8787);
const hostname = process.env.HOST ?? (HOSTED ? '0.0.0.0' : '127.0.0.1');
serve({ fetch: app.fetch, port, hostname });
console.log(`[app-server] http://${hostname}:${port}  ${HOSTED ? 'hosted' : 'local'}  enforcer=${ENFORCER}  purchases=${TOKEN ? 'token set' : 'no token'}  shop-key=${signQuote ? 'loaded' : 'not loaded'}  agent=${agentMode}${limit ? ` (guard ${limit.status().perSession}/session, ${limit.status().perDay}/day)` : ''}${judge ? '  judge=on' : ''}`);
