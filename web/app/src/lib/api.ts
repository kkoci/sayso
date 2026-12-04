// What the screens call. Two implementations: the real one (the local app server) and the preview
// one (lib/preview.ts, sample data, labelled on screen). Tests pass their own.
import type { AccountSignatureMap, Mandate, SpikeReceipt } from '@mandate/receipt';
import type { IdentityChain } from '@mandate/verifier/identity';
import type { PaymentChain } from '@mandate/verifier/payment';
import type { AppConfig, CheckoutView, JudgeInfo, LiveState, Product } from './types.js';

/** One permission in the judge pool, signed in the owner's wallet on the /pool page. */
export interface PoolDraft { mandate: Mandate; mandateId: string }

export type BuyResult =
  | { status: 'bought'; receiptId: string }
  | { status: 'needs_you' | 'refused' | 'no_quote' }
  | { status: 'error'; message: string };

export interface Api {
  preview: boolean;
  config(): Promise<AppConfig>;
  submitPermission(p: { mandate: Mandate; mandateSignature: AccountSignatureMap; identityProof: unknown; sentence?: string }): Promise<{ mandateId: string }>;
  /** Live state now and on every change. Returns an unsubscribe function. */
  subscribe(cb: (s: LiveState) => void, onProblem: (msg: string | null) => void): () => void;
  /** Stop. In judge mode the server uses the Stop the owner signed with the pool, so `null`. */
  stop(signature: AccountSignatureMap | null): Promise<void>;
  products(): Promise<Product[]>;
  checkout(productId: string, as: 'unknown' | 'agent'): Promise<CheckoutView>;
  buy(productId: string): Promise<BuyResult>;
  decline(): Promise<void>;
  /** "Allow this once": the principal's signature over approvalMessage(quote_id, amount). */
  allow(signature: AccountSignatureMap): Promise<{ receiptId: string }>;
  /** Send the agent shopping (AGENT_MODE decides how it thinks). */
  runAgent(): Promise<{ mode: 'script' | 'llm' }>;
  receipt(id: string): Promise<SpikeReceipt>;
  /** Chains the receipt check reads. Real: testnet over grpc-web from this browser. */
  chains(): Promise<{ payment: PaymentChain; identity: IdentityChain; label: string }>;
  reset(): Promise<void>;
  /** Judge mode (hosted): the pool's state for this browser. */
  judge(): Promise<JudgeInfo>;
  /** Judge mode: claim one pre-signed permission for this browser session. */
  startJudge(): Promise<{ mandateId: string }>;
  /** Pool signing (local, scripts/make-judge-pool.ts). */
  poolDrafts(): Promise<{ drafts: PoolDraft[] }>;
  poolSigned(e: { mandate: Mandate; mandateSignature: AccountSignatureMap; identityProof: unknown; stopSignature: AccountSignatureMap }): Promise<{ signed: number; of: number }>;
}

/** An error with a message that is fine to show a person. */
export class ShownError extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  } catch {
    throw new ShownError("Can't reach Sayso. Check your connection and try again.");
  }
  const body = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!r.ok) throw new ShownError(body?.error ?? (r.status === 404 ? "We couldn't find that." : 'Something went wrong. Try again.'));
  return body as T;
}

export function httpApi(): Api {
  return {
    preview: false,
    config: () => call('/api/config'),
    submitPermission: (p) => call('/api/permission', { method: 'POST', body: JSON.stringify(p) }),
    subscribe(cb, onProblem) {
      let es: EventSource | null = null;
      let closed = false;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const open = () => {
        es = new EventSource('/api/stream');
        es.addEventListener('live', (e) => {
          onProblem(null);
          cb(JSON.parse((e as MessageEvent).data) as LiveState);
        });
        es.onerror = () => {
          es?.close();
          if (closed) return;
          onProblem('Checking with the network…');
          retry = setTimeout(open, 2000);
        };
      };
      open();
      return () => {
        closed = true;
        clearTimeout(retry);
        es?.close();
      };
    },
    stop: (signature) => call('/api/stop', { method: 'POST', body: JSON.stringify({ signature }) }),
    products: () => call('/api/shop/products'),
    checkout: (productId, as) => call('/api/shop/checkout', { method: 'POST', body: JSON.stringify({ productId, as }) }),
    buy: (productId) => call('/api/agent/buy', { method: 'POST', body: JSON.stringify({ productId }) }),
    decline: () => call('/api/agent/decline', { method: 'POST' }),
    allow: (signature) => call('/api/agent/allow', { method: 'POST', body: JSON.stringify({ signature }) }),
    runAgent: () => call('/api/agent/run', { method: 'POST' }),
    receipt: (id) => call(`/api/receipts/${encodeURIComponent(id)}`),
    async chains() {
      const [{ ConcordiumGRPCWebClient }, { grpcPaymentChain, grpcIdentityChain }] = await Promise.all([
        import('@concordium/web-sdk'), import('@mandate/verifier/chains'),
      ]);
      const g = new ConcordiumGRPCWebClient('https://grpc.testnet.concordium.com', 20000, { timeout: 20000 });
      // Check 2a (the zero-knowledge proof) runs in web-sdk's wasm build on Sayso's server (the hosted
      // one, or your own); every other check, including what 2a returns, is checked here in the browser.
      const verify = async (json: string, _network: 'Testnet', block: string) => {
        const r = await call<{ ok: boolean; verified?: { challenge: string; credentialStatements: { id: string; statement: unknown[] }[] }; reason?: string }>(
          '/api/verify/presentation', { method: 'POST', body: JSON.stringify({ json, block }) });
        if (!r.ok || !r.verified) throw new Error(r.reason ?? 'proof does not verify');
        return r.verified;
      };
      return { payment: grpcPaymentChain(g), identity: grpcIdentityChain(g, verify), label: 'Concordium testnet' };
    },
    reset: () => call('/api/reset', { method: 'POST' }),
    judge: () => call('/api/judge'),
    startJudge: () => call('/api/judge/start', { method: 'POST' }),
    poolDrafts: () => call('/api/pool/drafts'),
    poolSigned: (e) => call('/api/pool/signed', { method: 'POST', body: JSON.stringify(e) }),
  };
}
