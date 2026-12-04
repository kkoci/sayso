// /pool (local only, started by scripts/make-judge-pool.ts): the owner signs the judge pool in the
// wallet. Per permission, three wallet prompts: the permission, the age proof, and its Stop (so a
// judge can stop that one permission without a wallet). The local server checks each one.
import { useEffect, useState } from 'react';
import { Header, useApp } from '../App.js';
import type { PoolDraft } from '../lib/api.js';
import { money } from '../lib/money.js';

export function Pool() {
  const { api, wallet, account, setAccount } = useApp();
  const [drafts, setDrafts] = useState<PoolDraft[] | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ text: string; problem?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.poolDrafts().then((r) => setDrafts(r.drafts)).catch((e: Error) => setMsg({ text: `${e.message} Start it with scripts/make-judge-pool.ts.`, problem: true }));
  }, [api]);

  const next = drafts?.find((d) => !done.has(d.mandateId));
  const sign = async () => {
    if (!next) return;
    setBusy(true);
    try {
      const acct = account ?? (await wallet.connect());
      setAccount(acct);
      if (acct !== next.mandate.principal_account) throw new Error(`Switch your wallet to ${next.mandate.principal_account.slice(0, 8)}… (PRINCIPAL), then try again.`);
      const n = drafts!.indexOf(next) + 1;
      setMsg({ text: `Permission ${n} of ${drafts!.length}: approve the permission in your wallet (1 of 3).` });
      const mandateSignature = await wallet.signMandate(acct, next.mandateId);
      setMsg({ text: `Permission ${n} of ${drafts!.length}: prove you are over 18 (2 of 3).` });
      const identityProof = await wallet.prove(next.mandate, next.mandateId);
      setMsg({ text: `Permission ${n} of ${drafts!.length}: sign its Stop, kept for the judge (3 of 3).` });
      const stopSignature = await wallet.signStop(acct, next.mandateId);
      setMsg({ text: 'Checking with the network…' });
      const r = await api.poolSigned({ mandate: next.mandate, mandateSignature, identityProof, stopSignature });
      setDone((s) => new Set(s).add(next.mandateId));
      setMsg({ text: `${r.signed} of ${r.of} signed and checked.` });
    } catch (e) {
      setMsg({ text: (e as Error).message, problem: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Header />
      <main className="judge">
        <p className="eyebrow">Judge pool</p>
        <h1>Sign the judge permissions</h1>
        <p className="lede">Each one: three prompts in your wallet. Nothing is paid now.</p>
        {drafts && drafts[0] && (
          <p className="lede">Each lets the agent spend up to {money(drafts[0].mandate.cap)} on {drafts[0].mandate.categories.join(', ')}, from {new Date(drafts[0].mandate.not_before).toLocaleString()} to {new Date(drafts[0].mandate.expiry).toLocaleString()}.</p>
        )}
        <div className="judge-start">
          <button className="btn btn-main" onClick={sign} disabled={busy || !next}>{next ? `Sign permission ${drafts!.indexOf(next) + 1} of ${drafts!.length}` : drafts ? 'All signed' : 'Loading…'}</button>
          <p className={`status-line${msg?.problem ? ' problem' : ''}`} role="status" aria-live="polite">{msg?.text}</p>
        </div>
      </main>
    </>
  );
}
