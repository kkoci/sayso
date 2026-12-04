// The judge pool: N permissions you sign in advance with PRINCIPAL, so judges can run Sayso from a
// public link without a wallet (docs/hosting.md, "Judge pool").
//
// 1. Sign (on your computer, with the Concordium Browser Wallet on testnet, PRINCIPAL selected):
//      cd scripts && pnpm exec tsx make-judge-pool.ts --enforcer https://<cvm-url>/ [--n 10] [--cap 50]
//          [--hours 48] [--start 2026-12-09T12:00:00Z] [--principal <addr>] [--agent <badge id>]
//    It writes out/judge/drafts.json (N permissions: wine, --cap CCD each, a --hours window from
//    --start, default now), starts the app server and the page on 127.0.0.1, and waits while you sign
//    them at http://127.0.0.1:5174/pool: per permission the permission itself, its age proof, and
//    its Stop. The local server checks each one (identity, both signatures, accounts, enforcer keys)
//    and adds it to out/judge/pool.json.
//
// 2. Upload to the hosted server (which checks every entry again):
//      set -a; . ../out/judge/admin.env; set +a      # SAYSO_ADMIN_TOKEN, never printed
//      pnpm exec tsx make-judge-pool.ts --upload https://<your app host>
//
// No keys here: the wallet signs; this script only builds the unsigned permissions and moves files.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { AccountAddress } from '@concordium/web-sdk';
import { formatTimestamp, mandateId, toHex, validateMandate, type Mandate } from '@mandate/receipt';

const TESTNET_GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'out/judge');
const DRAFTS = join(OUT, 'drafts.json');
const POOL = join(OUT, 'pool.json');

const { values } = parseArgs({
  options: {
    enforcer: { type: 'string' },
    n: { type: 'string', default: '10' },
    cap: { type: 'string', default: '50' },
    hours: { type: 'string', default: '48' },
    start: { type: 'string' },
    principal: { type: 'string' },
    agent: { type: 'string' },
    upload: { type: 'string' },
    'no-serve': { type: 'boolean', default: false },
  },
});

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

interface Accounts { principal?: { address: string }; spending?: { address: string }; control?: { address: string }; shop?: { address: string } }
const accounts: Accounts = existsSync(join(ROOT, 'out/accounts.json')) ? JSON.parse(readFileSync(join(ROOT, 'out/accounts.json'), 'utf8')) : {};

/** Exactly the permission the wallet flow builds (web/app Permission.tsx), for a fixed window. */
export function poolMandate(p: {
  principal: string; spending: string; control: string; shop: string; agent: string; spendKey: string; composeHash: string;
  capCcd: number; start: number; hours: number; nonce: string;
}): Mandate {
  const cap = String(BigInt(Math.round(p.capCcd * 1_000_000)));
  const m: Mandate = {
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
    categories: ['wine'],
    required_proof: { min_age: 18 },
    // Two minutes back, like the wallet flow, so a quote issued "now" by chain time is inside.
    not_before: formatTimestamp(p.start - 120),
    expiry: formatTimestamp(p.start + p.hours * 3600),
    exec_window_s: 60,
    nonce: p.nonce,
  };
  validateMandate(m);
  return m;
}

async function upload(host: string) {
  const token = process.env.SAYSO_ADMIN_TOKEN;
  if (!token) fail('SAYSO_ADMIN_TOKEN is not set. Load it with: set -a; . ../out/judge/admin.env; set +a');
  if (!existsSync(POOL)) fail(`${POOL} doesn't exist yet. Sign the pool first.`);
  const entries = JSON.parse(readFileSync(POOL, 'utf8')) as unknown[];
  const r = await fetch(new URL('/api/admin/pool', host), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ entries }),
  });
  const body = (await r.json().catch(() => ({}))) as { added?: number; total?: number; left?: number; refused?: { mandateId: string; why: string }[]; error?: string };
  if (!r.ok) fail(`Upload refused (${r.status}): ${body.error ?? 'no reason given'}`);
  console.log(`Uploaded ${entries.length}: ${body.added} added, ${body.refused?.length ?? 0} refused. The pool has ${body.total}, ${body.left} unused.`);
  for (const x of body.refused ?? []) console.log(`  refused ${x.mandateId.slice(0, 12)}…: ${x.why}`);
}

async function sign() {
  const enforcerUrl = values.enforcer ?? process.env.ENFORCER_URL;
  if (!enforcerUrl) fail('Give --enforcer https://<cvm-url>/ (the Phala enforcer the hosted server uses).');
  const principal = values.principal ?? accounts.principal?.address;
  const agent = values.agent ?? process.env.SAYSO_AGENT_BADGE;
  const spending = process.env.SAYSO_SPENDING ?? accounts.spending?.address;
  const control = process.env.SAYSO_CONTROL ?? accounts.control?.address;
  const shop = process.env.SAYSO_SHOP ?? accounts.shop?.address;
  if (!principal || !spending || !control || !shop) fail('Missing an account address (out/accounts.json or --principal / SAYSO_SPENDING / SAYSO_CONTROL / SAYSO_SHOP).');
  if (!agent) fail('Give --agent <badge id> (or set SAYSO_AGENT_BADGE): the same badge the hosted server names, or receipts fail "To this agent".');
  for (const a of [principal, spending, control, shop]) AccountAddress.fromBase58(a);
  const n = Number(values.n);
  const capCcd = Number(values.cap);
  const hours = Number(values.hours);
  if (!(n >= 1 && n <= 50) || !(capCcd > 0 && capCcd <= 100) || !(hours > 0 && hours <= 24 * 14)) fail('--n 1..50, --cap up to 100 (the enforcer hard cap), --hours up to 336.');
  const start = values.start ? Math.floor(Date.parse(values.start) / 1000) : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(start)) fail('--start must be an ISO time, e.g. 2026-12-09T12:00:00Z');

  const keysRes = await fetch(new URL('/keys', enforcerUrl), { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!keysRes?.ok) fail(`Couldn't read ${new URL('/keys', enforcerUrl)}.`);
  const keys = (await keysRes.json()) as { spend: { public_key: string }; compose_hash: string };
  const spendKey = keys.spend.public_key;
  const composeHash = keys.compose_hash;

  mkdirSync(OUT, { recursive: true });
  const drafts = Array.from({ length: n }, () => poolMandate({
    principal, spending, control, shop, agent, spendKey, composeHash, capCcd, start, hours,
    nonce: toHex(crypto.getRandomValues(new Uint8Array(16))),
  }));
  writeFileSync(DRAFTS, JSON.stringify({ made_at: new Date().toISOString(), drafts }, null, 2));
  console.log(`Wrote ${n} unsigned permissions to out/judge/drafts.json`);
  console.log(`  each: wine, up to ${capCcd} CCD, ${formatTimestamp(start)} for ${hours} h; principal ${principal}`);
  console.log(`  enforcer spend key ${spendKey.slice(0, 16)}…, compose hash ${composeHash.slice(0, 16)}…, agent ${agent}`);
  if (values['no-serve']) return;

  const signedNow = () => (existsSync(POOL) ? (JSON.parse(readFileSync(POOL, 'utf8')) as { mandate: Mandate }[]) : []);
  const want = new Set(drafts.map(mandateId));
  const kids: ChildProcess[] = [];
  const env = { ...process.env, ENFORCER_URL: enforcerUrl, SAYSO_POOL_DRAFTS: DRAFTS, SAYSO_POOL_OUT: POOL, SAYSO_HOSTED: '' };
  kids.push(spawn('pnpm', ['--filter', '@mandate/app', 'server'], { cwd: ROOT, env, shell: true, stdio: ['ignore', 'inherit', 'inherit'] }));
  kids.push(spawn('pnpm', ['--filter', '@mandate/app', 'dev'], { cwd: ROOT, env, shell: true, stdio: ['ignore', 'ignore', 'inherit'] }));
  const stopKids = () => {
    for (const k of kids) {
      if (k.pid === undefined || k.exitCode !== null) continue;
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(k.pid), '/T', '/F'], { stdio: 'ignore' });
      else k.kill('SIGTERM');
    }
  };
  process.on('SIGINT', () => { stopKids(); process.exit(130); });

  console.log('\nOpen http://127.0.0.1:5174/pool in the browser that has the Concordium Wallet (Testnet, PRINCIPAL selected).');
  console.log('Click "Sign permission 1 of N" and approve the three prompts; repeat. Ctrl+C stops (signed ones are kept).\n');
  let last = -1;
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    const have = signedNow().filter((e) => want.has(mandateId(e.mandate))).length;
    if (have !== last) {
      console.log(`${have} of ${n} signed and checked`);
      last = have;
    }
    if (have >= n) break;
  }
  stopKids();
  console.log(`\nDone: out/judge/pool.json has ${signedNow().length} permissions. Upload them to the hosted server:`);
  console.log('  set -a; . ../out/judge/admin.env; set +a');
  console.log('  pnpm exec tsx make-judge-pool.ts --upload https://<your app host>');
  process.exit(0);
}

if (values.upload) await upload(values.upload);
else await sign();
