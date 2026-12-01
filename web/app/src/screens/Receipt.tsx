import { useEffect, useRef, useState } from 'react';
import { purchaseId, type SpikeReceipt } from '@mandate/receipt';
import { href, Link, useApp } from '../App.js';
import { Check, Cross, Dash } from '../components/Icons.js';
import { receiptLabel, tamperPrice, tamperSeal, verify, type Outcome, type Row } from '../lib/verify.js';

const TICK_MS = 250;

function parseInput(text: string): { receipt?: SpikeReceipt; id?: string } | null {
  const t = text.trim();
  if (!t) return null;
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t) as SpikeReceipt | { receipt: SpikeReceipt };
      return { receipt: 'receipt' in j ? j.receipt : j };
    } catch {
      return null;
    }
  }
  const m = /\/r\/([0-9a-z]+)/i.exec(t) ?? /^([0-9a-f]{64}|sample)$/.exec(t);
  return m ? { id: m[1]! } : null;
}

export function ReceiptCheck({ id: initialId }: { id?: string }) {
  const { api } = useApp();
  const [input, setInput] = useState('');
  const [id, setId] = useState<string | undefined>(initialId);
  const [original, setOriginal] = useState<SpikeReceipt | null>(null);
  const [current, setCurrent] = useState<SpikeReceipt | null>(null);
  const [tampered, setTampered] = useState<null | 'price' | 'seal'>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [prev, setPrev] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useState(0);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const [chainLabel, setChainLabel] = useState('');
  const run = useRef(0);

  const check = async (r: SpikeReceipt, stagger: boolean) => {
    const my = ++run.current;
    setBusy(true);
    setProblem(null);
    if (stagger) { setOutcome(null); setShown(0); }
    try {
      const chains = await api.chains();
      setChainLabel(chains.label);
      const o = await verify(r, chains, api.preview);
      if (import.meta.env.DEV) console.debug('[verify]', JSON.stringify({ kind: o.kind, verdict: o.verdict && { result: o.verdict.result, check: o.verdict.check, reason: o.verdict.reason, identity: o.verdict.identity.checks, payment: o.verdict.payment.checks } }));
      if (my !== run.current) return;
      setPrev(stagger ? null : outcome);
      setOutcome(o);
      if (stagger) {
        for (let i = 1; i <= o.rows.length; i++) {
          await new Promise((res) => setTimeout(res, TICK_MS));
          if (my !== run.current) return;
          setShown(i);
        }
      } else setShown(o.rows.length);
    } catch (e) {
      setProblem((e as Error).message || "We couldn't check this receipt. Try again.");
    } finally {
      if (my === run.current) setBusy(false);
    }
  };

  const load = async (receiptId: string) => {
    setProblem(null);
    setBusy(true);
    try {
      const r = await api.receipt(receiptId);
      setId(receiptId);
      setOriginal(r);
      setCurrent(r);
      setTampered(null);
      setInput(receiptLabel(r));
      await check(r, true);
    } catch (e) {
      setProblem((e as Error).message || "We couldn't find that receipt.");
      setBusy(false);
    }
  };

  useEffect(() => {
    if (initialId) void load(initialId);
  }, [initialId]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (current && input === receiptLabel(original!) && !tampered) return void check(current, true);
    const parsed = parseInput(input);
    if (!parsed) return setProblem('Paste a Sayso receipt or a receipt link.');
    if (parsed.id) return void load(parsed.id);
    const r = parsed.receipt!;
    setId(undefined);
    setOriginal(r);
    setCurrent(r);
    setTampered(null);
    try {
      setInput(receiptLabel(r));
    } catch {
      /* keep what they pasted */
    }
    void check(r, true);
  };

  const tamper = (how: 'price' | 'seal') => {
    setMenu(false);
    if (!original) return;
    const r = how === 'price' ? tamperPrice(original) : tamperSeal(original);
    setCurrent(r);
    setTampered(how);
    void check(r, false);
  };
  const putBack = () => {
    if (!original) return;
    setCurrent(original);
    setTampered(null);
    void check(original, false);
  };

  const copy = async () => {
    const theId = id ?? (original ? purchaseIdSafe(original) : undefined);
    if (!theId) return;
    await navigator.clipboard.writeText(new URL(href(`/r/${theId}`), window.location.origin).toString()).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const done = !!outcome && shown >= outcome.rows.length;
  const changedKey = (row: Row) => prev?.rows.find((p) => p.key === row.key)?.state !== row.state && !!prev;

  return (
    <div className="receipt-page">
      <header className="header">
        <Link to="/" className="brand">Sayso</Link>
        <Link to="/check" className="muted">Receipt check</Link>
      </header>
      <form onSubmit={submit}>
        <label className="paste-label" htmlFor="paste">Paste a receipt</label>
        <div className="paste-row">
          <input id="paste" className="paste" value={input} onChange={(e) => setInput(e.target.value)} onFocus={(e) => e.target.select()} placeholder="A receipt link, or the receipt itself" spellCheck={false} autoComplete="off" />
          <button className="btn btn-main" type="submit" disabled={busy}>Check</button>
        </div>
        {tampered && <p className="paste-help">You changed one {tampered === 'price' ? 'character in the price' : 'byte in the seal'}. Nothing else.</p>}
      </form>

      <section className="verdict" aria-live="polite">
        {busy && !outcome && <p className="q" role="status">Checking with the network…</p>}
        {problem && <p className="sub" role="alert">{problem}</p>}
        {outcome && done && (
          <div key={`${outcome.kind}:${tampered}`} className="settle">
            <p className="q">Was this purchase allowed?</p>
            <div className="head">
              <span className={`badge ${outcome.kind === 'allowed' ? 'ok' : outcome.kind === 'error' ? 'wait' : 'bad'}`} aria-hidden="true">
                {outcome.kind === 'allowed' ? <Check size={26} /> : <Cross size={24} />}
              </span>
              <h1>{outcome.headline}</h1>
            </div>
            <p className="sub">{outcome.sub}{api.preview && ` Read from the ${chainLabel}.`}</p>
            {(outcome.kind === 'allowed' || tampered) && original && (
              <div className="verdict-actions">
                {(id || original) && <button className="btn btn-ghost btn-sm" onClick={copy}>{copied ? 'Link copied' : 'Copy link'}</button>}
                {tampered ? (
                  <button className="btn btn-ghost btn-sm" onClick={putBack}>Put it back</button>
                ) : (
                  <div className="tamper-menu">
                    <button className="btn btn-ghost btn-sm" aria-expanded={menu} aria-haspopup="menu" onClick={() => setMenu((m) => !m)}>Try to tamper</button>
                    {menu && (
                      <div className="menu" role="menu">
                        <button role="menuitem" autoFocus onClick={() => tamper('price')}>Change the price<small>30 becomes 31, one character</small></button>
                        <button role="menuitem" onClick={() => tamper('seal')}>Change the seal<small>One byte of the hardware proof</small></button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {outcome && outcome.rows.length > 0 && (
        <ol className="checks" aria-label="Checks">
          {outcome.rows.map((row, i) => (
            <li key={row.key} className={`check ${row.state}${i < shown ? (changedKey(row) ? ' flip' : prev ? '' : ' reveal') : ' pending'}`} style={{ listStyle: 'none' }}>
              <span className={`badge small ${i < shown ? (row.state === 'pass' ? 'ok' : row.state === 'fail' ? 'bad' : 'skip') : 'wait'}`} aria-hidden="true">
                {i < shown && (row.state === 'pass' ? <Check size={15} /> : row.state === 'fail' ? <Cross size={14} /> : <Dash />)}
              </span>
              <div>
                <h3>{row.title}<span className="sr-only">{i < shown ? (row.state === 'pass' ? ': passed' : row.state === 'fail' ? ': failed' : ': not checked') : ': checking'}</span></h3>
                <p className="d">{i < shown ? row.text : ' '}</p>
                {i < shown && row.note && <p className="note">Note: {row.note}</p>}
              </div>
              {row.proof.length > 0 && i < shown ? (
                <button className="link-btn" aria-expanded={!!open[row.key]} aria-controls={`proof-${row.key}`} onClick={() => setOpen((o) => ({ ...o, [row.key]: !o[row.key] }))}>
                  {open[row.key] ? 'Hide proof' : 'Show proof'}
                </button>
              ) : <span />}
              {open[row.key] && i < shown && row.proof.length > 0 && (
                <div className="proof" id={`proof-${row.key}`}>
                  {row.proof.map((p) => (
                    <div className="row" key={p.label}>
                      <span>{p.label}</span>
                      <span className={p.warn ? 'warn' : undefined}>{p.value}{p.href && <> · <a href={p.href} target="_blank" rel="noreferrer">View on explorer</a></>}</span>
                    </div>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}

      <p className="foot">Anyone can check a Sayso receipt. You don't need an account, and nobody's name is shown.</p>
    </div>
  );
}

function purchaseIdSafe(r: SpikeReceipt): string | undefined {
  try {
    return purchaseId(r.purchase_record);
  } catch {
    return undefined;
  }
}
