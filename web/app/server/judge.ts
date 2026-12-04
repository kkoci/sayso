// Judge mode: a pool of permissions the Sayso team signed in advance with PRINCIPAL, so a judge can
// run the whole flow from a public link without a wallet.
//
// Each pool entry is a complete permission, exactly what the wallet flow produces: the mandate, the
// principal's signature over its id, the principal's age proof for it, and, signed at the same
// time, the principal's Stop for that one mandate (so "Stop my agent" works without a wallet and
// stops only that judge's permission). The server checks every entry before it joins the pool.
//
// Each new browser session claims one unused entry. "Allow this once" can't work in judge mode: it
// needs a fresh signature from the owner's wallet, and that is the point of it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mandateId, parseTimestamp, validateMandate, type AccountSignatureMap, type Mandate } from '@mandate/receipt';

export interface PoolEntry {
  mandate: Mandate;
  mandateSignature: AccountSignatureMap;
  identityProof: unknown;
  /** The principal's signature over revokeMessage(mandate_id), made when the pool was signed. */
  stopSignature: AccountSignatureMap;
}

export interface PoolStatus {
  total: number;
  /** Unclaimed and not yet expired. */
  left: number;
}

export interface JudgePool {
  status(nowSecs: number): PoolStatus;
  /** Claim one unused entry for this session. Entries the enforcer already shows as used are skipped. */
  claim(sid: string, nowSecs: number): Promise<PoolEntry | null>;
  /** Add checked entries (duplicates by mandate id are ignored). */
  add(entries: PoolEntry[]): { added: number; total: number };
}

function writeJson(path: string, v: unknown) {
  writeFileSync(`${path}.tmp`, JSON.stringify(v, null, 2));
  renameSync(`${path}.tmp`, path);
}

/**
 * The pool, in `dir/pool.json` (entries) and `dir/pool-claims.json` (mandate id -> session).
 * `unused(e)` asks the enforcer: an entry with money spent or a Stop recorded is never handed out
 * again, even if the claims file was lost.
 */
export function judgePool(opts: {
  dir?: string;
  unused: (e: PoolEntry) => Promise<boolean>;
  log?: (line: string) => void;
  /** Log once when this many are left (default 3). */
  warnAt?: number;
}): JudgePool {
  const log = opts.log ?? ((l: string) => console.log(l));
  const warnAt = opts.warnAt ?? 3;
  const poolPath = opts.dir && join(opts.dir, 'pool.json');
  const claimsPath = opts.dir && join(opts.dir, 'pool-claims.json');
  if (opts.dir) mkdirSync(opts.dir, { recursive: true });
  let entries: PoolEntry[] = poolPath && existsSync(poolPath) ? JSON.parse(readFileSync(poolPath, 'utf8')) : [];
  const claims: Record<string, { sid: string; at: number }> = claimsPath && existsSync(claimsPath) ? JSON.parse(readFileSync(claimsPath, 'utf8')) : {};
  let warned = false;
  let busy: Promise<unknown> = Promise.resolve();

  const open = (e: PoolEntry, now: number) => !claims[mandateId(e.mandate)] && parseTimestamp(e.mandate.expiry) > now + 15 * 60;
  const status = (now: number): PoolStatus => ({ total: entries.length, left: entries.filter((e) => open(e, now)).length });

  return {
    status,
    claim(sid, now) {
      // One claim at a time, so two sessions never get the same entry.
      const run = busy.then(async () => {
        const mine = entries.find((e) => claims[mandateId(e.mandate)]?.sid === sid);
        if (mine) return mine;
        for (const e of entries) {
          if (!open(e, now)) continue;
          const mid = mandateId(e.mandate);
          // Not yet valid (signed for a later start): skip, don't burn it.
          if (parseTimestamp(e.mandate.not_before) > now + 60) continue;
          let ok = false;
          try {
            ok = await opts.unused(e);
          } catch {
            ok = false;
          }
          claims[mid] = { sid: ok ? sid : 'used-before', at: now };
          if (claimsPath) writeJson(claimsPath, claims);
          if (!ok) continue;
          const left = status(now).left;
          if (left <= warnAt && !warned) {
            warned = true;
            log(`[judge] ${left} judge permission${left === 1 ? '' : 's'} left in the pool. Sign more with scripts/make-judge-pool.ts.`);
          }
          return e;
        }
        return null;
      });
      busy = run.catch(() => {});
      return run;
    },
    add(add) {
      const have = new Set(entries.map((e) => mandateId(e.mandate)));
      let added = 0;
      for (const e of add) {
        validateMandate(e.mandate);
        const mid = mandateId(e.mandate);
        if (have.has(mid)) continue;
        have.add(mid);
        entries = [...entries, e];
        added += 1;
      }
      if (poolPath) writeJson(poolPath, entries);
      if (status(Math.floor(Date.now() / 1000)).left > warnAt) warned = false;
      return { added, total: entries.length };
    },
  };
}

/**
 * The model's spend guard: AGENT_MODE=llm runs at most `perSession` times per browser session and
 * `perDay` times a day in total (UTC). Past either, the agent runs the fixed script instead and the
 * screen says "scripted run". Counts are saved in `dir/llm-usage.json`.
 */
export interface LlmLimit {
  take(runsSoFar: number): { ok: true } | { ok: false; why: 'session' | 'day' };
  status(): { day: string; runs: number; perDay: number; perSession: number };
}

export function llmLimit(opts: { perSession: number; perDay: number; dir?: string; today?: () => string }): LlmLimit {
  const today = opts.today ?? (() => new Date().toISOString().slice(0, 10));
  const path = opts.dir && join(opts.dir, 'llm-usage.json');
  if (opts.dir) mkdirSync(opts.dir, { recursive: true });
  let usage: { day: string; runs: number } = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { day: today(), runs: 0 };
  return {
    take(runsSoFar) {
      if (usage.day !== today()) usage = { day: today(), runs: 0 };
      if (runsSoFar >= opts.perSession) return { ok: false, why: 'session' };
      if (usage.runs >= opts.perDay) return { ok: false, why: 'day' };
      usage = { ...usage, runs: usage.runs + 1 };
      if (path) writeJson(path, usage);
      return { ok: true };
    },
    status: () => ({ ...usage, perDay: opts.perDay, perSession: opts.perSession }),
  };
}
