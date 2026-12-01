import { useEffect, useMemo, useState } from 'react';
import { Link, useApp } from '../App.js';
import { Bottle, Check, Cross, EyeOff, Shield } from '../components/Icons.js';
import { money } from '../lib/money.js';
import type { CheckoutView, LiveState, Product } from '../lib/types.js';

const TICK_MS = 250;

/** Reveal `n` items one at a time, TICK_MS apart, restarting when `key` changes. */
function useStagger(n: number, key: string): number {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    setShown(0);
    if (!n) return;
    let i = 0;
    const t = setInterval(() => {
      i += 1;
      setShown(i);
      if (i >= n) clearInterval(t);
    }, TICK_MS);
    return () => clearInterval(t);
  }, [n, key]);
  return shown;
}

/** What the agent is doing at this shop, from the live state: nobody presses anything here. */
type AgentStatus =
  | { kind: 'waiting' }
  | { kind: 'paying'; productId: string }
  | { kind: 'bought'; productId: string; receiptId?: string; key: string }
  | { kind: 'asked' | 'blocked'; productId: string; detail: string; key: string };

function statusOf(live: LiveState | null): AgentStatus {
  if (!live?.permission) return { kind: 'waiting' };
  if (live.paying) return { kind: 'paying', productId: live.paying.productId };
  const e = live.events.find((x) => x.productId && (x.kind === 'bought' || x.kind === 'asked' || x.kind === 'blocked'));
  if (!e?.productId) return { kind: 'waiting' };
  if (e.kind === 'bought') return { kind: 'bought', productId: e.productId, receiptId: e.receiptId, key: e.id };
  return { kind: e.kind as 'asked' | 'blocked', productId: e.productId, detail: e.detail, key: e.id };
}

export function Shop() {
  const { api, live } = useApp();
  const [products, setProducts] = useState<Product[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [bot, setBot] = useState<CheckoutView | null>(null);
  const [views, setViews] = useState<Record<string, CheckoutView>>({});
  const hasAgent = !!live?.permission;
  const status = statusOf(live);
  const productId = status.kind === 'waiting' ? 'rioja' : status.productId;

  useEffect(() => {
    api.products().then(setProducts).catch((e: Error) => setProblem(e.message));
    // A real request with no permission attached, so the refusal is the shop's own answer.
    api.checkout('rioja', 'unknown').then(setBot).catch(() => setBot(null));
  }, [api]);

  // The shop's own check of the agent for the bottle it is on, asked when the agent arrives
  // (waiting or paying), when it is asked about, or when it is blocked. Kept per bottle, so a paid
  // bottle keeps the answer it had at checkout.
  const viewKey = `${productId}:${status.kind === 'bought' || status.kind === 'paying' ? 'pay' : status.kind}:${live?.permission?.mandateId}:${live?.budget?.revoked}`;
  useEffect(() => {
    if (!hasAgent) return;
    if (views[viewKey]) return;
    if (status.kind === 'bought' && views[`${productId}:pay:${live?.permission?.mandateId}:${live?.budget?.revoked}`]) return;
    let gone = false;
    api.checkout(productId, 'agent')
      .then((v) => { if (!gone) setViews((m) => ({ ...m, [viewKey]: v })); })
      .catch((e: Error) => { if (!gone) setProblem(e.message); });
    return () => { gone = true; };
  }, [api, viewKey, hasAgent]);

  const agent = views[viewKey] ?? null;
  const shown = useStagger(agent?.lines.length ?? 0, viewKey);
  const allShown = !!agent && shown >= agent.lines.length;
  const product = useMemo(() => products?.find((p) => p.id === productId), [products, productId]);

  return (
    <div className="shop-page">
      <header className="shop-header">
        <span className="shop-brand">Cellar &amp; Co</span>
        <span className="pill-badge"><Shield size={18} />AI agents welcome, with Sayso</span>
      </header>
      <main className="shop-main">
        <section aria-labelledby="red">
          <h1 id="red">Red wine</h1>
          {problem && <p className="rail-msg" role="status">{problem}</p>}
          <div className="products">
            {(products ?? []).map((p) => (
              <div key={p.id} className={`product${hasAgent && p.id === productId && status.kind !== 'waiting' ? ' chosen' : ''}`}>
                <div className="img"><Bottle size={132} /></div>
                <p className="name">{p.name}</p>
                <p className="p">{money(p.price)}</p>
              </div>
            ))}
          </div>
        </section>
        <aside className="rail" aria-labelledby="checkout">
          <h2 id="checkout" className="rail-title">Agent checkout</h2>
          <div className="rail-card">
            <p className="who">Unknown bot</p>
            {bot ? (
              <>
                <h3>Sorry, we can't sell to you.</h3>
                <p>{bot.refusal}</p>
              </>
            ) : <p>Checking…</p>}
          </div>
          <div className="rail-card agent" aria-live="polite">
            <p className="who">
              <span>Sayso shopping agent</span>
              {agent && allShown && (agent.ok || status.kind === 'bought' ? <span className="ok">Verified</span> : <span className="no">Not allowed</span>)}
            </p>
            {!hasAgent && <p>No shopping agent yet. Its person gives it permission in Sayso first.</p>}
            {hasAgent && !agent && <p>Checking with the network…</p>}
            {agent && (
              <ul className="ticks">
                {agent.lines.slice(0, shown).map((l) => (
                  <li key={l.key}>
                    {l.key === 'name' ? <EyeOff className="muted" /> : l.ok ? <Check className="tick-ok" /> : <Cross />}
                    {l.key === 'name' ? <span>Name: <span className="muted">hidden</span></span> : <span>{l.text}</span>}
                  </li>
                ))}
              </ul>
            )}
            {agent && allShown && product && (
              <>
                <div className="order settle"><span>{product.name}</span><strong>{money(product.price)}</strong></div>
                <AgentLine status={status} />
              </>
            )}
          </div>
        </aside>
      </main>
    </div>
  );
}

function AgentLine({ status }: { status: AgentStatus }) {
  switch (status.kind) {
    case 'waiting':
      return <p className="agent-status" role="status">Waiting for the agent to choose.</p>;
    case 'paying':
      return <p className="agent-status paying" role="status"><span className="dot" aria-hidden="true" />Your agent is paying…</p>;
    case 'bought':
      return (
        <p className="agent-status paid settle" role="status">
          <Check className="tick-ok" /> Paid. {status.receiptId && <Link to={`/r/${status.receiptId}`}>Receipt</Link>}
        </p>
      );
    case 'asked':
      return <p className="agent-status settle" role="status">This is over what they allowed. The agent is asking its person.</p>;
    case 'blocked':
      return <p className="agent-status settle" role="status">{status.detail}</p>;
  }
}
