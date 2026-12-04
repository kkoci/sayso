// Where the app server keeps its state.
//
// - Local (one person on their own computer): one store, in out/app/ (fileStore).
// - Hosted (anyone with the link): one store per browser session, keyed by an httpOnly cookie
//   (sessionStores). Receipts are shared: a receipt link works for anyone.
//
// Files are plain JSON under one data directory (DATA_DIR on the host, a mounted disk). Without a
// directory everything stays in memory (tests, or a host without a disk).
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SpikeReceipt } from '@mandate/receipt';
import type { Store } from './app.js';

/** Fields of a Store that are saved (everything but receipts and what is only true while running). */
const SAVED = ['permission', 'events', 'pending', 'pendingQuote', 'shopChecked', 'goal', 'agentStarted', 'judge', 'llmRuns', 'lastRun'] as const;

function writeJson(path: string, v: unknown) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(v, null, 2));
  renameSync(tmp, path);
}

/** Receipts by purchase id, one file each, shared by every session. */
export function receiptStore(dir?: string): Map<string, SpikeReceipt> {
  const receipts = new Map<string, SpikeReceipt>();
  if (!dir) return receipts;
  const rdir = join(dir, 'receipts');
  mkdirSync(rdir, { recursive: true });
  for (const f of readdirSync(rdir)) {
    if (f.endsWith('.json')) receipts.set(f.slice(0, -5), JSON.parse(readFileSync(join(rdir, f), 'utf8')));
  }
  return new Proxy(receipts, {
    get(target, prop) {
      if (prop === 'set') {
        return (k: string, v: SpikeReceipt) => {
          if (!/^[0-9a-f]{64}$/.test(k)) throw new Error('receipt id must be a purchase id');
          writeJson(join(rdir, `${k}.json`), v);
          return target.set(k, v);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

function blankStore(receipts: Map<string, SpikeReceipt>, save: (s: Store) => void): Store {
  const s: Store = {
    permission: null, events: [], pending: null, pendingQuote: null, shopChecked: false, receipts,
    save: () => save(s),
  };
  return s;
}

function restore(s: Store, saved: Record<string, unknown>) {
  for (const k of SAVED) if (saved[k] !== undefined) (s as unknown as Record<string, unknown>)[k] = saved[k];
}

const pick = (s: Store) => Object.fromEntries(SAVED.map((k) => [k, (s as unknown as Record<string, unknown>)[k]]));

/** One person's store on their own computer: out/app/state.json and out/app/receipts/. */
export function fileStore(dir: string): Store {
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, 'state.json');
  const s = blankStore(receiptStore(dir), (st) => writeJson(statePath, pick(st)));
  if (existsSync(statePath)) restore(s, JSON.parse(readFileSync(statePath, 'utf8')));
  return s;
}

export interface SessionStores {
  /** The store for this session id, or undefined if there is none (unknown or evicted). */
  get(sid: string): Store | undefined;
  /** A new session: a random id (the cookie) and its empty store. With `sid`, an empty store under
   *  that id (a well-formed cookie the server doesn't know, e.g. after a restart). */
  create(sid?: string): { sid: string; store: Store };
  receipts: Map<string, SpikeReceipt>;
}

/**
 * One store per browser session. Sessions that never got a permission stay in memory only and the
 * oldest are dropped past `max`; a session with a permission is saved to `dir/sessions/<sid>.json`
 * and survives a restart.
 */
export function sessionStores(opts: { dir?: string; max?: number } = {}): SessionStores {
  const max = opts.max ?? 5000;
  const receipts = receiptStore(opts.dir);
  const sdir = opts.dir ? join(opts.dir, 'sessions') : undefined;
  if (sdir) mkdirSync(sdir, { recursive: true });
  const live = new Map<string, Store>();
  const valid = (sid: string) => /^[0-9a-f]{32}$/.test(sid);

  const make = (sid: string) =>
    blankStore(receipts, (st) => {
      if (sdir && st.permission) writeJson(join(sdir, `${sid}.json`), pick(st));
    });

  return {
    receipts,
    get(sid) {
      if (!valid(sid)) return undefined;
      const hit = live.get(sid);
      if (hit) return hit;
      const path = sdir && join(sdir, `${sid}.json`);
      if (!path || !existsSync(path)) return undefined;
      const s = make(sid);
      restore(s, JSON.parse(readFileSync(path, 'utf8')));
      live.set(sid, s);
      return s;
    },
    create(want) {
      const sid = want && valid(want) ? want : randomBytes(16).toString('hex');
      const store = make(sid);
      live.set(sid, store);
      if (live.size > max) {
        // Drop the oldest sessions from memory. Saved ones (with a permission) load again from disk.
        for (const [k] of live) {
          live.delete(k);
          if (live.size <= max) break;
        }
      }
      return { sid, store };
    },
  };
}
