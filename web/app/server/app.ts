// Sayso's local app server: the person's side (permission, live feed, Stop), the shopping agent,
// and the shop "Cellar & Co" (its own catalogue, its requireMandate() gate and its quote signer).
//
// What is real here:
// - the identity proof is checked (checks 1, 2a-2d) before a permission is accepted;
// - money and Stop state come from the enforcer (GET /mandates/:id, POST /revoke);
// - the shop gate is requireMandate() from @mandate/verifier;
// - purchases go through the enforcer's /spike/purchase, and only when the person clicks.
// What is not: the agent is a scripted runner, not an LLM; 2-of-2 approval is not built.
import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  formatTimestamp, mandateId, quoteId, validateMandate,
  type AccountSignatureMap, type Mandate, type Quote, type SpikeReceipt,
} from '@mandate/receipt';
import { checkIdentity, type IdentityChain } from '@mandate/verifier/identity';
import { requireMandate, type GateResult } from '@mandate/verifier/merchant';
import type { PresentationVerifier } from '@mandate/verifier/chains';
import { article, money } from '../src/lib/money.js';
import type {
  AppConfig, CheckoutView, Escalation, FeedEvent, FeedKind, GateLineView, LiveState, Permission, Product,
} from '../src/lib/types.js';

export const PRODUCTS: Product[] = [
  { id: 'rioja', name: 'Rioja Reserva 2019', category: 'wine', price: '30000000' },
  { id: 'cotes', name: 'Côtes du Rhône 2021', category: 'wine', price: '18000000' },
  { id: 'barolo', name: 'Barolo Riserva 2016', category: 'wine', price: '80000000' },
];

export interface EnforcerClient {
  keys(): Promise<{ spendKey: string; composeHash: string }>;
  status(mandate: Mandate): Promise<{ spent: string; reserved: string; revoked: boolean }>;
  revoke(mandate: Mandate, signature: AccountSignatureMap): Promise<void>;
  purchase(body: unknown): Promise<{ receipt: SpikeReceipt; purchase_id: string }>;
}

/** An error whose message is safe to show a person. */
export class PlainError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export interface Store {
  permission: Permission | null;
  events: FeedEvent[];
  pending: Escalation | null;
  shopChecked: boolean;
  receipts: Map<string, SpikeReceipt>;
  save(): void;
}

export function memoryStore(): Store {
  return { permission: null, events: [], pending: null, shopChecked: false, receipts: new Map(), save() {} };
}

export interface ServerDeps {
  config: Omit<AppConfig, 'enforcer' | 'problems' | 'shopKeyLoaded' | 'preview'>;
  enforcer: EnforcerClient;
  identity: IdentityChain;
  verifyPresentation: PresentationVerifier;
  chainTime(): Promise<number>;
  accountExists(address: string): Promise<boolean>;
  /** The shop's quote signer, or undefined when the SHOP key isn't loaded. Never exposes the key. */
  signQuote?: (q: Quote) => Promise<AccountSignatureMap>;
  store: Store;
  /** Wall clock for feed timestamps only (display). Policy time is chain time, in the enforcer. */
  now?: () => number;
}

const LINE_TEXT = {
  adult: { ok: 'A real adult is behind it', bad: "We couldn't confirm an adult is behind it" },
  allowed: { ok: 'Within what they allowed', bad: 'Not within what they allowed' },
  name: { ok: 'Name: hidden', bad: 'Name: hidden' },
} as const;

function plainRefusal(g: Extract<GateResult, { ok: false }>): string {
  switch (g.code) {
    case 'no_permission': return 'We only sell wine to agents a verified adult has approved.';
    case 'stopped': return 'The person behind this agent has stopped it.';
    case 'not_adult': return "We couldn't confirm a verified adult approved this agent.";
    case 'not_allowed': return /cap|limit/.test(g.reason) ? "This is over what the person allowed." : "This isn't something the person allowed.";
    default: return "We can't check this agent's permission.";
  }
}

export function createServer(d: ServerDeps): Hono {
  const app = new Hono();
  const now = d.now ?? (() => Math.floor(Date.now() / 1000));
  const listeners = new Set<(s: LiveState) => void>();

  app.onError((err, c) => {
    if (err instanceof PlainError) return c.json({ error: err.message }, err.status as 400);
    console.error('[app-server]', err.message);
    return c.json({ error: 'Something went wrong on this computer. Try again.' }, 500);
  });

  const addEvent = (kind: FeedKind, title: string, detail: string, extra: Partial<FeedEvent> = {}) => {
    const e: FeedEvent = { id: randomBytes(6).toString('hex'), at: now(), kind, title, detail, ...extra };
    d.store.events.push(e);
    d.store.save();
    return e;
  };

  async function live(): Promise<LiveState> {
    const p = d.store.permission;
    const state: LiveState = {
      permission: p && {
        mandateId: p.mandateId, category: p.mandate.categories[0]!, cap: p.mandate.cap, expiry: p.mandate.expiry,
        principal: p.mandate.principal_account, approvedAt: p.approvedAt,
      },
      budget: null,
      events: [...d.store.events].reverse(),
      pending: d.store.pending,
    };
    if (p) {
      try {
        state.budget = await d.enforcer.status(p.mandate);
      } catch {
        state.budgetProblem = "Can't reach the payment service right now.";
      }
    }
    return state;
  }

  async function changed() {
    if (!listeners.size) return;
    const s = await live();
    for (const l of listeners) l(s);
  }

  const creds = () => {
    const p = d.store.permission;
    return p ? { mandate: p.mandate, mandateSignature: p.mandateSignature, identityProof: p.identityProof } : null;
  };

  async function gate(who: 'unknown' | 'agent', product: Product): Promise<{ view: CheckoutView; result: GateResult }> {
    const result = await requireMandate(who === 'agent' ? creds() : null, { item: product.name, category: product.category, amount: product.price }, {
      identity: d.identity,
      shopAccount: d.config.shopAccount ?? '',
      chainTime: d.chainTime,
      status: async () => {
        const s = await d.enforcer.status(d.store.permission!.mandate);
        return { spent: BigInt(s.spent), reserved: BigInt(s.reserved), revoked: s.revoked };
      },
    });
    const lines: GateLineView[] = result.lines.map((l) => ({ key: l.key, ok: l.ok, text: l.ok ? LINE_TEXT[l.key].ok : LINE_TEXT[l.key].bad, detail: l.detail }));
    const view: CheckoutView = result.ok ? { who, ok: true, lines, product } : { who, ok: false, refusal: plainRefusal(result), lines, product };
    return { view, result };
  }

  // --- the person's side ---

  app.get('/api/config', async (c) => {
    const problems: string[] = [];
    let enforcer: AppConfig['enforcer'] = null;
    try {
      enforcer = await d.enforcer.keys();
    } catch {
      problems.push("The payment service isn't running on this computer.");
    }
    if (!d.config.shopAccount || !d.config.spendingAccount || !d.config.controlAccount) problems.push('The demo accounts are not set up (out/accounts.json).');
    const cfg: AppConfig = { ...d.config, enforcer, problems, shopKeyLoaded: !!d.signQuote, preview: false };
    return c.json(cfg);
  });

  app.post('/api/permission', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { mandate?: Mandate; mandateSignature?: AccountSignatureMap; identityProof?: unknown } | null;
    if (!body?.mandate || !body.mandateSignature || !body.identityProof) throw new PlainError(400, 'Something was missing from the wallet. Try again.');
    try {
      validateMandate(body.mandate);
    } catch {
      throw new PlainError(400, "That permission isn't complete. Try again.");
    }
    const proof = typeof body.identityProof === 'string' ? body.identityProof : JSON.stringify(body.identityProof);
    const v = await checkIdentity(body.mandate, proof, d.identity, body.mandateSignature);
    if (v.result !== 'AUTHORISED') {
      console.error(`[app-server] permission refused at check ${v.check}: ${v.reason}`);
      const why = v.check === '2c' ? 'The proof came from a different account than the one that signed.'
        : v.check === '1' ? "The signature didn't match your account."
        : v.check === '2d' ? "The proof didn't show exactly what was asked."
        : "Your wallet's proof didn't check out.";
      throw new PlainError(422, `${why} Try again.`);
    }
    const mid = mandateId(body.mandate);
    d.store.permission = { mandate: body.mandate, mandateId: mid, mandateSignature: body.mandateSignature, identityProof: body.identityProof, approvedAt: now() };
    d.store.events = [];
    d.store.pending = null;
    d.store.shopChecked = false;
    const t = new Date(d.store.permission.approvedAt * 1000);
    addEvent('looking', 'Started looking', `You said yes at ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}.`);
    void changed();
    return c.json({ ok: true, mandateId: mid });
  });

  app.get('/api/live', async (c) => c.json(await live()));

  app.get('/api/stream', (c) =>
    streamSSE(c, async (stream) => {
      const send = (s: LiveState) => void stream.writeSSE({ event: 'live', data: JSON.stringify(s) });
      listeners.add(send);
      send(await live());
      stream.onAbort(() => { listeners.delete(send); });
      while (!stream.aborted) {
        await stream.sleep(15000);
        await stream.writeSSE({ event: 'ping', data: '' });
      }
      listeners.delete(send);
    }));

  app.post('/api/stop', async (c) => {
    const p = d.store.permission;
    if (!p) throw new PlainError(409, "Your agent doesn't have a permission to stop.");
    const body = (await c.req.json().catch(() => null)) as { signature?: AccountSignatureMap } | null;
    if (!body?.signature) throw new PlainError(400, "The wallet didn't sign. Try again.");
    try {
      await d.enforcer.revoke(p.mandate, body.signature);
    } catch (e) {
      if (e instanceof PlainError) throw e;
      throw new PlainError(502, "Couldn't reach the payment service. Your agent is not stopped yet. Try again.");
    }
    d.store.pending = null;
    addEvent('stopped', 'You stopped your agent', 'It can’t buy anything now.');
    void changed();
    return c.json({ ok: true });
  });

  /** Check 2a for the browser verifier (web-sdk's wasm build runs here, not in the page). */
  app.post('/api/verify/presentation', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { json?: string; block?: string } | null;
    if (!body?.json || !body.block || !/^[0-9a-f]{64}$/.test(body.block)) throw new PlainError(400, 'bad request');
    try {
      return c.json({ ok: true, verified: await d.verifyPresentation(body.json, 'Testnet', body.block) });
    } catch (e) {
      return c.json({ ok: false, reason: (e as Error).message });
    }
  });

  app.get('/api/receipts/:id', (c) => {
    const r = d.store.receipts.get(c.req.param('id'));
    if (!r) throw new PlainError(404, "We couldn't find that receipt.");
    return c.json(r);
  });

  // --- the shop ---

  app.get('/api/shop/products', (c) => c.json(PRODUCTS));

  app.post('/api/shop/checkout', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { productId?: string; as?: 'unknown' | 'agent' } | null;
    const product = PRODUCTS.find((p) => p.id === body?.productId);
    if (!product) throw new PlainError(404, "We don't sell that.");
    const who = body?.as === 'agent' ? 'agent' : 'unknown';
    if (who === 'agent' && !d.store.permission) throw new PlainError(409, 'No shopping agent here yet. Give one permission in Sayso first.');
    return c.json((await gate(who, product)).view);
  });

  // --- the shopping agent (scripted; acts only when the person clicks) ---

  app.post('/api/agent/buy', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { productId?: string } | null;
    const product = PRODUCTS.find((p) => p.id === body?.productId);
    if (!product) throw new PlainError(404, "The shop doesn't sell that.");
    const p = d.store.permission;
    if (!p) throw new PlainError(409, 'Give your agent permission first.');
    const shopName = d.config.shopName;
    try {
      if (!d.store.shopChecked) {
        const shop = d.config.shopAccount;
        const listed = !!shop && p.mandate.merchants.includes(shop);
        if (!listed || !(await d.accountExists(shop))) {
          addEvent('problem', `Didn't trust ${shopName}`, 'It is not a shop you approved.');
          return c.json({ status: 'refused' });
        }
        d.store.shopChecked = true;
        addEvent('shop', 'Checked the shop is real', `${shopName} is on your approved list.`);
      }

      // Over the limit: the agent asks the person instead of trying.
      let budget: { spent: string; reserved: string; revoked: boolean } | null = null;
      try {
        budget = await d.enforcer.status(p.mandate);
      } catch {
        budget = null;
      }
      if (budget && !budget.revoked) {
        const left = BigInt(p.mandate.cap) - BigInt(budget.spent) - BigInt(budget.reserved);
        if (BigInt(product.price) > left || BigInt(product.price) > BigInt(p.mandate.per_item_cap)) {
          d.store.pending = { productId: product.id, item: product.name, shop: shopName, price: product.price, at: now() };
          addEvent('asked', `Asked you about ${article(money(product.price))} ${money(product.price)} bottle`, 'Over your limit. Waiting for you.');
          return c.json({ status: 'needs_you' });
        }
      }

      // The shop's own check.
      const g = await gate('agent', product);
      if (!g.result.ok) {
        addEvent('blocked', `Tried to buy ${product.name}`, g.result.code === 'stopped' ? `Blocked. You stopped your agent, so ${shopName} said no.` : `Blocked. ${g.view.refusal}`);
        return c.json({ status: 'refused', view: g.view });
      }

      if (!d.signQuote) {
        addEvent('problem', `Couldn't buy ${product.name}`, `${shopName} can't give a signed price yet.`);
        return c.json({ status: 'no_quote' });
      }
      const t = await d.chainTime();
      const quote: Quote = {
        v: 1, mandate_id: p.mandateId, merchant: d.config.shopAccount!, pay_to: d.config.shopAccount!, item: `${product.name}, 75cl`,
        category: product.category, token: p.mandate.token, amount: product.price,
        issued_at: formatTimestamp(t - 5), expiry: formatTimestamp(Math.min(t + 300, Date.parse(p.mandate.expiry) / 1000)), quote_nonce: randomBytes(16).toString('hex'),
      };
      quoteId(quote); // validates
      const quoteSignature = await d.signQuote(quote);
      const r = await d.enforcer.purchase({ mandate: p.mandate, quote, quoteSignature, mandateSignature: p.mandateSignature, identityProof: p.identityProof });
      d.store.receipts.set(r.purchase_id, r.receipt);
      addEvent('bought', `Bought ${product.name}`, `${money(product.price)} at ${shopName}.`, { receiptId: r.purchase_id });
      return c.json({ status: 'bought', receiptId: r.purchase_id });
    } catch (e) {
      const msg = e instanceof PlainError ? e.message : 'Something went wrong. Nothing was paid.';
      if (/revoked|stopped/i.test((e as Error).message)) addEvent('blocked', `Tried to buy ${product.name}`, 'Blocked. You stopped your agent.');
      else addEvent('problem', `Couldn't buy ${product.name}`, msg);
      if (!(e instanceof PlainError)) console.error('[app-server] agent:', (e as Error).message);
      return c.json({ status: 'error', message: msg });
    } finally {
      void changed();
    }
  });

  app.post('/api/agent/decline', (c) => {
    const pend = d.store.pending;
    if (pend) {
      d.store.pending = null;
      addEvent('declined', `You said no to ${pend.item}`, 'Your agent will not buy it.');
      void changed();
    }
    return c.json({ ok: true });
  });

  // 2-of-2 over-limit approval (the person's and the agent's signature) is not built.
  app.post('/api/agent/allow', () => {
    throw new PlainError(501, "Allowing over your limit isn't available yet.");
  });

  app.post('/api/reset', (c) => {
    d.store.permission = null;
    d.store.events = [];
    d.store.pending = null;
    d.store.shopChecked = false;
    d.store.save();
    void changed();
    return c.json({ ok: true });
  });

  return app;
}
