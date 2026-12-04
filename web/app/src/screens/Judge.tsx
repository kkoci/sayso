// /judge: a judge runs the whole flow from a public link, with no wallet. Two sentences, then the
// normal "Agent at work" screen with a permission the Sayso team signed in advance.
import { useEffect, useState } from 'react';
import { Header, Link, useApp } from '../App.js';
import { Shield } from '../components/Icons.js';
import { JUDGE_INTRO } from '../lib/judge-copy.js';
import type { JudgeInfo } from '../lib/types.js';

export function Judge() {
  const { api } = useApp();
  const [info, setInfo] = useState<JudgeInfo | null>(null);
  const [msg, setMsg] = useState<{ text: string; problem?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.judge().then(setInfo).catch((e: Error) => setMsg({ text: e.message, problem: true }));
  }, [api]);

  const start = async () => {
    setBusy(true);
    setMsg({ text: 'Getting your permission ready…' });
    try {
      await api.startJudge();
      // The agent screen and the shop side by side.
      window.location.assign('/live?demo=split' + (api.preview ? '&preview=1&judge=1' : ''));
    } catch (e) {
      setMsg({ text: (e as Error).message, problem: true });
      setBusy(false);
      api.judge().then(setInfo).catch(() => {});
    }
  };

  const none = !!info && !info.mine && info.left === 0;
  return (
    <>
      <Header />
      <main className="judge">
        <p className="eyebrow">For judges</p>
        <h1>Send an AI agent shopping. It can't break your limit.</h1>
        {JUDGE_INTRO.map((s) => <p key={s} className="lede">{s}</p>)}

        {!none && (
          <div className="judge-start">
            <button className="btn btn-main" onClick={start} disabled={busy || !info?.enabled}>{info?.mine ? 'Continue' : 'Start'}</button>
            <p className={`status-line${msg?.problem ? ' problem' : ''}`} role="status" aria-live="polite">{msg?.text ?? (info && !info.enabled ? "Judge mode isn't switched on here." : '')}</p>
          </div>
        )}

        {info?.enabled && !info.mine && info.low && info.left > 0 && (
          <p className="pool-note" role="status">Only {info.left} judge {info.left === 1 ? 'run is' : 'runs are'} left. If they run out, the receipts below still work.</p>
        )}
        {none && (
          <p className="pool-note empty-pool" role="status">All judge runs have been used. You can still open real receipts and try to tamper with them.</p>
        )}
        {info && (info.low || none) && <Samples ids={info.samples} />}

        <div className="judge-more">
          <p><Shield size={20} />Have the Concordium Browser Wallet on testnet? <Link to="/">Give your own permission</Link> and do every step yourself, including "Allow this once".</p>
        </div>
      </main>
    </>
  );
}

function Samples({ ids }: { ids: string[] }) {
  return (
    <ul className="samples">
      {ids.map((id, i) => <li key={id}><Link to={`/r/${id}`}>Real receipt {i + 1}</Link> <span className="muted">(testnet)</span></li>)}
      <li><a href="/r/sample?preview=1">Sample receipt</a> <span className="muted">(sample data, labelled)</span></li>
    </ul>
  );
}
