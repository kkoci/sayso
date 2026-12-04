import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Api } from './lib/api.js';
import type { AppConfig, LiveState } from './lib/types.js';
import type { Wallet } from './lib/wallet.js';
import { Permission } from './screens/Permission.js';
import { Live } from './screens/Live.js';
import { Shop } from './screens/Shop.js';
import { ReceiptCheck } from './screens/Receipt.js';
import { Judge } from './screens/Judge.js';
import { Pool } from './screens/Pool.js';

// ---------- a tiny router that keeps ?demo and ?preview across navigation ----------
const KEEP = ['demo', 'preview', 'pending', 'empty', 'replay', 'judge'];
export function href(path: string): string {
  const cur = new URLSearchParams(window.location.search);
  const keep = new URLSearchParams();
  for (const k of KEEP) if (cur.has(k)) keep.set(k, cur.get(k)!);
  const q = keep.toString();
  return q ? `${path}?${q}` : path;
}
const RouteCtx = createContext<{ path: string; go: (p: string) => void }>({ path: '/', go: () => {} });
export const useRoute = () => useContext(RouteCtx);

export function Link({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  const { go } = useRoute();
  return (
    <a href={href(to)} className={className} onClick={(e) => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); go(to); } }}>
      {children}
    </a>
  );
}

// ---------- app context ----------
interface Ctx {
  api: Api;
  wallet: Wallet;
  config: AppConfig | null;
  account: string | null;
  setAccount(a: string | null): void;
  live: LiveState | null;
  liveProblem: string | null;
}
const AppCtx = createContext<Ctx | null>(null);
export const useApp = () => {
  const c = useContext(AppCtx);
  if (!c) throw new Error('no app context');
  return c;
};

export function AppProvider({ api, wallet, children }: { api: Api; wallet: Wallet; children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [live, setLive] = useState<LiveState | null>(null);
  const [liveProblem, setLiveProblem] = useState<string | null>(null);
  useEffect(() => {
    api.config().then(setConfig).catch(() => setConfig(null));
    wallet.peek().then((a) => a && setAccount(a)).catch(() => {});
    return api.subscribe(setLive, setLiveProblem);
  }, [api, wallet]);
  const v = useMemo(() => ({ api, wallet, config, account, setAccount, live, liveProblem }), [api, wallet, config, account, live, liveProblem]);
  return <AppCtx.Provider value={v}>{children}</AppCtx.Provider>;
}

export function Header() {
  const { wallet, account, setAccount, live } = useApp();
  const [msg, setMsg] = useState<string | null>(null);
  const connect = async () => {
    setMsg(null);
    try {
      setAccount(await wallet.connect());
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <header className="header">
      <Link to="/" className="brand">Sayso</Link>
      {live?.session === 'judge' ? (
        <div className="wallet"><span className="judge-pill">Judge mode: no wallet needed</span></div>
      ) : account ? (
        <div className="wallet"><span className="dot" aria-hidden="true" />Concordium Wallet connected</div>
      ) : (
        <div className="wallet">
          {msg && <span role="status">{msg}</span>}
          <button className="btn btn-ghost btn-sm" onClick={connect}>Connect wallet</button>
        </div>
      )}
    </header>
  );
}

function Screen({ path }: { path: string }) {
  if (path === '/live') return <Live />;
  if (path === '/shop') return <Shop />;
  if (path === '/check') return <ReceiptCheck />;
  if (path === '/judge') return <Judge />;
  if (path === '/pool') return <Pool />;
  const m = /^\/r\/([^/]+)$/.exec(path);
  if (m) return <ReceiptCheck id={decodeURIComponent(m[1]!)} />;
  return <Permission />;
}

export function App() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const on = () => setPath(window.location.pathname);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  const go = useCallback((p: string) => {
    window.history.pushState(null, '', href(p));
    setPath(p);
    window.scrollTo(0, 0);
  }, []);
  const route = useMemo(() => ({ path, go }), [path, go]);
  const params = new URLSearchParams(window.location.search);
  const split = params.get('demo') === 'split';
  const { api } = useApp();
  return (
    <RouteCtx.Provider value={route}>
      {split ? (
        <div className="split">
          <div><Screen path={path === '/shop' ? '/live' : path} /></div>
          <div><Shop /></div>
        </div>
      ) : (
        <Screen path={path} />
      )}
      {api.preview && <div className="ribbon" role="note">Preview with sample data. Nothing here is real.</div>}
    </RouteCtx.Provider>
  );
}
