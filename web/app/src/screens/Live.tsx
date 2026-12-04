import { useEffect, useRef, useState } from 'react';
import { Header, Link, useApp, useRoute } from '../App.js';
import { Bottle, Shield } from '../components/Icons.js';
import { JUDGE_ALLOW_TEXT } from '../lib/judge-copy.js';
import { money } from '../lib/money.js';
import type { Escalation, FeedEvent } from '../lib/types.js';

const hhmm = (unix: number) => new Date(unix * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const isoHhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

function scopeLine(category: string, expiry: string) {
  const t = isoHhmm(expiry);
  const h = Number(t.slice(0, 2));
  return `${category.charAt(0).toUpperCase()}${category.slice(1)}, until ${t} ${h >= 17 ? 'tonight' : 'today'}`;
}

export function Live() {
  const { api, wallet, live, liveProblem, account, setAccount } = useApp();
  const { go } = useRoute();
  const [stopMsg, setStopMsg] = useState<{ text: string; problem?: boolean } | null>(null);
  const [stopping, setStopping] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendMsg, setSendMsg] = useState<string | null>(null);
  const send = async () => {
    setSending(true);
    setSendMsg(null);
    try {
      await api.runAgent();
    } catch (e) {
      setSendMsg((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  if (!live) {
    return (<><Header /><main className="live"><p className="empty" role="status">{liveProblem ?? 'Checking with the network…'}</p></main></>);
  }
  const p = live.permission;
  if (!p) {
    return (
      <>
        <Header />
        <main className="live">
          <div>
            <div className="budget">
              <p className="scope">No permission yet</p>
              <p className="empty">Your agent can't buy anything until you say what it may do.</p>
              <button className="btn btn-main" onClick={() => go('/')}>Give permission</button>
            </div>
          </div>
          <section aria-labelledby="tonight"><h2 id="tonight" className="feed-title">Tonight</h2><p className="empty">Nothing yet tonight.</p></section>
        </main>
      </>
    );
  }
  const b = live.budget;
  const stopped = !!b?.revoked;
  const stoppedAt = live.events.find((e) => e.kind === 'stopped')?.at;
  const pct = b ? Math.min(100, Number((BigInt(b.spent) * 10000n) / BigInt(p.cap)) / 100) : 0;

  const judge = live.session === 'judge';
  const stop = async () => {
    setStopping(true);
    if (judge) {
      // Judge mode: the owner signed this permission's Stop with the pool; the server sends it.
      setStopMsg({ text: 'Stopping…' });
      try {
        await api.stop(null);
        setStopMsg(null);
      } catch (e) {
        setStopMsg({ text: (e as Error).message, problem: true });
      } finally {
        setStopping(false);
      }
      return;
    }
    setStopMsg({ text: 'Approve in your wallet to stop your agent.' });
    try {
      const acct = account ?? (await wallet.connect());
      setAccount(acct);
      if (!api.preview && acct !== p.principal) throw new Error('Switch your wallet to the account that gave this permission, then try again.');
      const sig = await wallet.signStop(acct, p.mandateId);
      setStopMsg({ text: 'Stopping…' });
      await api.stop(sig);
      setStopMsg(null);
    } catch (e) {
      setStopMsg({ text: (e as Error).message || "The wallet didn't answer. Try again.", problem: true });
    } finally {
      setStopping(false);
    }
  };

  return (
    <>
      <Header />
      <main className={`live${stopped ? ' stopped' : ''}`}>
        <div>
          <div className="budget">
            <p className="scope">{scopeLine(p.category, p.expiry)}</p>
            <p className="figure" aria-label={b ? `${money(b.spent)} of ${money(p.cap)} spent` : 'Spending not available'}>
              <span className="big">{b ? money(b.spent) : '–'}</span>
              <span className="of">of {money(p.cap, false)} spent</span>
            </p>
            <div className="bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
            {live.budgetProblem && <p className="note" style={{ marginTop: 12 }}>{live.budgetProblem}</p>}
          </div>
          {stopped ? (
            <div className="stopped-line" role="status">
              <p>{stoppedAt ? `Stopped at ${hhmm(stoppedAt)}. ` : 'Stopped. '}Your agent can't buy anything.</p>
              {judge
                ? <Link to="/judge" className="small-link">Back to the start</Link>
                : <Link to="/" className="small-link">Give new permission</Link>}
            </div>
          ) : live.agentActive ? (
            <>
              <button className="btn btn-main primary" onClick={stop} disabled={stopping}>
                <span className="sq" aria-hidden="true" />Stop my agent
              </button>
              <p className={`stop-note${stopMsg?.problem ? ' problem' : ''}`} role="status" aria-live="polite">{stopMsg?.text ?? 'Takes effect in seconds.'}</p>
            </>
          ) : (
            <>
              <button className="btn btn-main primary" onClick={send} disabled={sending}>{sending ? 'Sending your agent…' : 'Send my agent shopping'}</button>
              <p className={`stop-note${sendMsg ? ' problem' : ''}`} role="status" aria-live="polite">{sendMsg ?? 'It shops within the limit you set.'}</p>
            </>
          )}
        </div>
        <section aria-labelledby="tonight">
          <h2 id="tonight" className="feed-title">
            Tonight
            {live.lastRun?.mode === 'script' && <span className="run-label" title={live.lastRun.why}>scripted run</span>}
          </h2>
          {live.events.length === 0 ? <p className="empty">Nothing yet tonight.</p> : (
            <ul className="feed" aria-live="polite">
              {live.events.map((e) => <FeedItem key={e.id} e={e} />)}
            </ul>
          )}
          {liveProblem && <p className="note" role="status">{liveProblem}</p>}
        </section>
      </main>
      {live.pending && !stopped && b && <OverLimit pending={live.pending} cap={p.cap} spent={b.spent} principal={p.principal} judge={judge} />}
    </>
  );
}

function FeedItem({ e }: { e: FeedEvent }) {
  return (
    <li className={`${e.kind}${e.held ? ' held' : ''}`}>
      <time dateTime={new Date(e.at * 1000).toISOString()}>{hhmm(e.at)}</time>
      <div>
        <p className="t">{e.held && <Shield size={20} className="held-icon" />}{e.title}</p>
        {e.held && <p className="held-line">Your limit held.</p>}
        <p className="d">{e.detail}{e.receiptId && <> <Link to={`/r/${e.receiptId}`}>Receipt</Link></>}</p>
      </div>
    </li>
  );
}

export function OverLimit({ pending, cap, spent, principal, judge = false }: { pending: Escalation; cap: string; spent: string; principal: string; judge?: boolean }) {
  const { api, wallet, account, setAccount } = useApp();
  const [busy, setBusy] = useState(false);
  // "Allow this once": you sign this exact price in your wallet; the payment service checks your
  // signature and only then signs the payment. Neither can do it alone.
  const allow = async () => {
    // Judge mode: no wallet here, and only the owner's wallet can approve going over the limit.
    if (judge) {
      setMsg(JUDGE_ALLOW_TEXT);
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const acct = account ?? (await wallet.connect());
      setAccount(acct);
      if (!api.preview && acct !== principal) throw new Error('Switch your wallet to the account that gave this permission, then try again.');
      const sig = await wallet.signApproval(acct, pending.quoteId, pending.price);
      await api.allow(sig);
    } catch (e) {
      setMsg((e as Error).message || "The wallet didn't answer. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const [msg, setMsg] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const decline = async () => {
    try {
      await api.decline();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <div className="scrim">
      <div ref={box} tabIndex={-1} className="modal" role="dialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby="ask-why">
        <p className="eyebrow">Your agent is asking</p>
        <div className="item">
          <div className="tile"><Bottle size={64} /></div>
          <div>
            <h2 id="ask-title">{pending.item}</h2>
            <p className="shop">{pending.shop}</p>
            <p className="price">{money(pending.price)}</p>
          </div>
        </div>
        <div className="limit-box" id="ask-why">
          <strong>Over your limit</strong>
          <p>Your limit is {money(cap)} and {money(spent)} is spent. It can't buy this without you.</p>
        </div>
        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={allow} disabled={busy}>{busy ? 'Approve in your wallet…' : 'Allow this once'}</button>
          <button className="btn btn-main" onClick={decline}>Not this time</button>
        </div>
        {msg && <p className="fine" role="status">{msg}</p>}
        <p className="fine">Allowing takes your approval and your agent's. Neither can do it alone.</p>
      </div>
    </div>
  );
}
