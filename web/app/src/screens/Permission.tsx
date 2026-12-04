import { useEffect, useMemo, useRef, useState } from 'react';
import { formatTimestamp, mandateId, toHex, type Mandate } from '@mandate/receipt';
import { Header, Link, useApp, useRoute } from '../App.js';
import { Shield } from '../components/Icons.js';
import { money, toSmallest, UNIT } from '../lib/money.js';
import { parseSentence, untilLabel, type Parsed } from '../lib/parse.js';
import { TESTNET_GENESIS } from '../lib/wallet.js';

type ChipKey = 'spend' | 'buy' | 'until' | 'at';
const CATEGORIES = ['wine', 'beer', 'spirits', 'groceries', 'books'];
const QUESTION_OF: Record<string, ChipKey> = { 'How much can it spend?': 'spend', 'What can it buy?': 'buy', 'Until when?': 'until' };

export function buildMandate(p: {
  principal: string; spend: string; category: string; until: { h: number; m: number };
  spendKey: string; composeHash: string; spending: string; control: string; shop: string; agent: string; now?: Date;
}): Mandate {
  const now = p.now ?? new Date();
  const end = new Date(now);
  end.setHours(p.until.h, p.until.m, 59, 0);
  if (end.getTime() <= now.getTime()) throw new Error('That time has already passed today. Pick a later time.');
  const cap = toSmallest(p.spend);
  return {
    v: 1,
    network: TESTNET_GENESIS,
    contract: '<0,0>',
    principal_account: p.principal,
    agent: p.agent,
    spending_account: p.spending,
    enforcer: { spend_key: p.spendKey, control_account: p.control, key_version: 1, allowed_code: [p.composeHash] },
    token: { kind: 'CCD', id: 'CCD', decimals: 6 },
    cap,
    per_item_cap: cap,
    merchants: [p.shop],
    categories: [p.category],
    // Only "over 18": the screen promises shops learn that and nothing else.
    required_proof: { min_age: 18 },
    // Two minutes back, so a quote issued "now" by chain time is inside the window.
    not_before: formatTimestamp(Math.floor(now.getTime() / 1000) - 120),
    expiry: formatTimestamp(Math.floor(end.getTime() / 1000)),
    exec_window_s: 60,
    nonce: toHex(crypto.getRandomValues(new Uint8Array(16))),
  };
}

export function Permission() {
  const { api, wallet, config, account, setAccount } = useApp();
  const { go } = useRoute();
  const [sentence, setSentence] = useState('Buy wine, up to 50 CCD, until midnight.');
  const [over, setOver] = useState<Partial<Parsed>>({});
  const [editing, setEditing] = useState<ChipKey | null>(null);
  const [status, setStatus] = useState<{ text: string; problem?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const chipRefs = useRef<Record<ChipKey, HTMLButtonElement | null>>({ spend: null, buy: null, until: null, at: null });

  const parsed = useMemo(() => parseSentence(sentence), [sentence]);
  const v = { ...parsed, ...over };
  const questions = [
    !v.spend && 'How much can it spend?',
    !v.category && 'What can it buy?',
    !v.until && 'Until when?',
  ].filter(Boolean) as string[];

  // Typing a new sentence drops chip edits that the sentence now answers itself.
  useEffect(() => setOver({}), [sentence]);

  const commit = (k: ChipKey, value: string) => {
    setEditing(null);
    if (k === 'spend' && /^\d+(\.\d{1,6})?$/.test(value) && Number(value) > 0) setOver((o) => ({ ...o, spend: String(Number(value)) }));
    if (k === 'buy' && value) setOver((o) => ({ ...o, category: value }));
    if (k === 'until' && /^\d{2}:\d{2}$/.test(value)) setOver((o) => ({ ...o, until: { h: Number(value.slice(0, 2)), m: Number(value.slice(3)) } }));
    setTimeout(() => chipRefs.current[k]?.focus(), 0);
  };

  const approve = async () => {
    if (questions.length) {
      setStatus({ text: questions[0]!, problem: true });
      const k = QUESTION_OF[questions[0]!];
      if (k) setEditing(k);
      return;
    }
    setBusy(true);
    try {
      if (api.preview) {
        setStatus({ text: 'Preview: nothing was signed.' });
        await new Promise((r) => setTimeout(r, 500));
        go('/live');
        return;
      }
      if (!config) throw new Error("Can't reach Sayso. Check your connection and try again.");
      if (config.problems.length) throw new Error(config.problems[0]);
      const acct = account ?? (await wallet.connect());
      setAccount(acct);
      const mandate = buildMandate({
        principal: acct, spend: v.spend!, category: v.category!, until: v.until!,
        spendKey: config.enforcer!.spendKey, composeHash: config.enforcer!.composeHash,
        spending: config.spendingAccount!, control: config.controlAccount!, shop: config.shopAccount!, agent: config.agent,
      });
      const mid = mandateId(mandate);
      setStatus({ text: 'Approve in your wallet: your permission (1 of 2).' });
      const mandateSignature = await wallet.signMandate(acct, mid);
      setStatus({ text: 'Approve in your wallet: prove you are over 18 (2 of 2).' });
      const identityProof = await wallet.prove(mandate, mid);
      setStatus({ text: 'Checking with the network…' });
      await api.submitPermission({ mandate, mandateSignature, identityProof, sentence });
      go('/live');
    } catch (e) {
      setStatus({ text: (e as Error).message || 'Something went wrong. Try again.', problem: true });
    } finally {
      setBusy(false);
    }
  };

  const chip = (k: ChipKey, label: string, value: string | undefined, editor: React.ReactNode) =>
    editing === k ? (
      <div className="chip editing">
        <span className="k">{label}</span>
        {editor}
      </div>
    ) : (
      <button
        type="button"
        ref={(el) => { chipRefs.current[k] = el; }}
        className={`chip${value ? '' : ' missing'}`}
        onClick={() => setEditing(k)}
        aria-label={`${label}: ${value ?? 'not set'}. Change`}
      >
        <span className="k">{label}</span>
        <span className="v">{value ?? 'Tap to set'}</span>
      </button>
    );
  const keys = (k: ChipKey) => (e: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (e.key === 'Enter') commit(k, (e.target as HTMLInputElement).value);
    if (e.key === 'Escape') { setEditing(null); chipRefs.current[k]?.focus(); }
  };

  return (
    <>
      <Header />
      <main className="permission">
        <h1>What can your agent do?</h1>
        <p className="lede">Say it the way you'd say it to a person.</p>
        <label className="sr-only" htmlFor="sentence">What can your agent do?</label>
        <textarea id="sentence" className="sentence" value={sentence} onChange={(e) => setSentence(e.target.value)} spellCheck={false} />
        <div className="chips">
          {chip('spend', 'Spend', v.spend && `up to ${money(toSmallest(v.spend))}`,
            <input autoFocus aria-label={`Spend, in ${UNIT}`} inputMode="decimal" defaultValue={v.spend ?? ''} onBlur={(e) => commit('spend', e.target.value)} onKeyDown={keys('spend')} />)}
          {chip('buy', 'Buy', v.category && `${v.category} only`,
            <select autoFocus aria-label="Buy" defaultValue={v.category ?? ''} onBlur={(e) => commit('buy', e.target.value)} onChange={(e) => commit('buy', e.target.value)} onKeyDown={keys('buy')}>
              <option value="" disabled>Choose</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c} only</option>)}
            </select>)}
          {chip('until', 'Until', v.until && untilLabel(v.until),
            <input autoFocus type="time" aria-label="Until" defaultValue={v.until ? `${String(v.until.h).padStart(2, '0')}:${String(v.until.m).padStart(2, '0')}` : ''} onBlur={(e) => commit('until', e.target.value)} onKeyDown={keys('until')} />)}
          {chip('at', 'At', 'verified shops',
            <select autoFocus aria-label="At" defaultValue="verified" onBlur={() => setEditing(null)} onChange={() => setEditing(null)} onKeyDown={keys('at')}>
              <option value="verified">verified shops</option>
            </select>)}
        </div>
        {questions.length > 0 && <p className="ask" role="status">{questions[0]}</p>}
        <div className="approve-row">
          <p className="promise"><Shield size={22} />Shops learn you're over 18. Never your name.</p>
          <button className="btn btn-main" onClick={approve} disabled={busy}>Approve in your wallet</button>
        </div>
        <p className={`status-line${status?.problem ? ' problem' : ''}`} role="status" aria-live="polite">{status?.text}</p>
        {config?.judge && (
          <p className="note own-wallet-note">This needs the Concordium Browser Wallet on Testnet, with an identity. No wallet? <Link to="/judge">Try it as a judge</Link>, no wallet needed.</p>
        )}
      </main>
    </>
  );
}
