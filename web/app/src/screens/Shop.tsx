import { useEffect, useState } from 'react';
import { Link, useApp } from '../App.js';
import { Bottle, Check, Cross, EyeOff, Shield } from '../components/Icons.js';
import { money } from '../lib/money.js';
import type { CheckoutView, Product } from '../lib/types.js';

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

export function Shop() {
  const { api, live } = useApp();
  const [products, setProducts] = useState<Product[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState('rioja');
  const [bot, setBot] = useState<CheckoutView | null>(null);
  const [agent, setAgent] = useState<CheckoutView | null>(null);
  const [agentState, setAgentState] = useState<'idle' | 'checking' | 'paying'>('idle');
  const [result, setResult] = useState<{ text: string; receiptId?: string } | null>(null);
  const hasAgent = !!live?.permission;

  useEffect(() => {
    api.products().then(setProducts).catch((e: Error) => setProblem(e.message));
    // A real request with no permission attached, so the refusal is the shop's own answer.
    api.checkout('rioja', 'unknown').then(setBot).catch(() => setBot(null));
  }, [api]);

  const revoked = !!live?.budget?.revoked;
  const spent = live?.budget?.spent;
  useEffect(() => {
    if (!hasAgent) { setAgent(null); return; }
    let gone = false;
    setAgentState('checking');
    api.checkout(chosen, 'agent')
      .then((v) => { if (!gone) setAgent(v); })
      .catch((e: Error) => { if (!gone) { setAgent(null); setResult({ text: e.message }); } })
      .finally(() => { if (!gone) setAgentState('idle'); });
    return () => { gone = true; };
  }, [api, chosen, hasAgent, revoked, spent, live?.permission?.mandateId]);

  const shown = useStagger(agent?.lines.length ?? 0, `${chosen}:${agent?.ok}:${agent?.lines.length}:${revoked}`);
  const allShown = !!agent && shown >= agent.lines.length;

  const pay = async () => {
    setAgentState('paying');
    setResult(null);
    try {
      const r = await api.buy(chosen);
      if (r.status === 'bought') setResult({ text: 'Paid. ', receiptId: r.receiptId });
      else if (r.status === 'needs_you') setResult({ text: 'The agent is asking its person.' });
      else if (r.status === 'refused') setResult({ text: 'We said no to this agent.' });
      else if (r.status === 'no_quote') setResult({ text: "We can't sign a price right now." });
      else if (r.status === 'error') setResult({ text: r.message });
    } catch (e) {
      setResult({ text: (e as Error).message });
    } finally {
      setAgentState('idle');
    }
  };

  const product = products?.find((p) => p.id === chosen);
  const overLimit = agent && !agent.ok && agent.lines.some((l) => l.key === 'allowed' && !l.ok) && !revoked;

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
              <button key={p.id} className={`product${p.id === chosen ? ' chosen' : ''}`} onClick={() => { setChosen(p.id); setResult(null); }} aria-pressed={p.id === chosen}>
                <div className="img"><Bottle size={132} /></div>
                <p className="name">{p.name}</p>
                <p className="p">{money(p.price)}</p>
              </button>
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
              <span>Shopping agent</span>
              {agent && allShown && (agent.ok ? <span className="ok">Verified</span> : <span className="no">Not allowed</span>)}
            </p>
            {!hasAgent && <p>No shopping agent yet. Its person gives it permission in Sayso first.</p>}
            {hasAgent && !agent && <p>{agentState === 'checking' ? 'Checking with the network…' : 'Waiting for a shopping agent.'}</p>}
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
                {!agent.ok && <p>{overLimit ? 'This is over what they allowed. Their agent has to ask them.' : agent.refusal}</p>}
                <div className="order settle"><span>{product.name}</span><strong>{money(product.price)}</strong></div>
                {agent.ok && (
                  <button className="btn btn-main settle" onClick={pay} disabled={agentState !== 'idle'}>
                    {agentState === 'paying' ? 'Paying…' : `Agent pays ${money(product.price)}`}
                  </button>
                )}
                {overLimit && (
                  <button className="btn btn-ghost settle" onClick={pay} disabled={agentState !== 'idle'}>Agent asks its person</button>
                )}
                {!agent.ok && !overLimit && (
                  <button className="btn btn-ghost settle" onClick={pay} disabled={agentState !== 'idle'}>Agent tries to pay {money(product.price)}</button>
                )}
              </>
            )}
            {result && (
              <p className="rail-msg settle" role="status">
                {result.text}{result.receiptId && <Link to={`/r/${result.receiptId}`}>See the receipt</Link>}
              </p>
            )}
          </div>
        </aside>
      </main>
    </div>
  );
}
