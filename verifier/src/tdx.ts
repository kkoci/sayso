// Spec check 10, the seal: the per-purchase TDX attestation, verified from the bundled evidence.
//
//   10a  The TDX quote's signature chain verifies up to Intel's root CA (Intel's PCK chain, CRLs,
//        TCB info and QE identity: Phala's @phala/dcap-qvl, pure JS, runs in the browser). The TCB
//        status decides pass, pass with a note, or fail (see tcbRule).
//   10b  The quote's report data is reportData(purchase_id, tx_hash, spend_key) for this payment.
//   10c  Replaying the event log reproduces the quote's RTMR3, and the compose hash it records is in
//        the mandate's allowed_code.
//   10d  That compose hash was on the app's allow-list (its DstackApp contract on Base) at the
//        payment's time. The app is the one the event log names (`app-id`), so it is measured too.
//
// Browser-safe. Network: Phala's PCCS (Intel collateral, CORS open) and a Base JSON-RPC node.
import { sha384 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { concatBytes } from '@noble/hashes/utils.js';
import { decode, encode } from '@msgpack/msgpack';
import { Buffer } from 'buffer';
import { toHex } from '@mandate/receipt';
import { CheckFailed, CheckRunner, type CheckResult } from './verdict.js';

export type TcbStatus =
  | 'UpToDate' | 'SWHardeningNeeded' | 'ConfigurationNeeded' | 'ConfigurationAndSWHardeningNeeded'
  | 'OutOfDate' | 'OutOfDateConfigurationNeeded' | 'Revoked' | 'TDRelaunchAdvised'
  | 'TDRelaunchAdvisedConfigurationNeeded' | 'Unknown';

/** What a genuine quote says, after its Intel signature chain verified. */
export interface VerifiedQuote {
  status: TcbStatus;
  advisoryIds: string[];
  reportData: Uint8Array;
  rtmr3: Uint8Array;
  /** Where Intel's collateral came from, and when it was checked (unix seconds). */
  collateralFrom: string;
  checkedAt: number;
}

/** Seal checks that need the network. Real: dcapQuoteVerifier + baseAllowList. */
export interface SealChain {
  /** Verify the quote's signature chain to Intel's root. Throws if it doesn't verify. */
  verifyQuote(quote: Uint8Array): Promise<VerifiedQuote>;
  /** Was `composeHash` allowed by the DstackApp at `app` at unix time `at`? */
  composeAllowedAt(app: string, composeHash: string, at: number): Promise<{ allowed: boolean; block: number; blockTime: number; where: string }>;
}

// ---------------------------------------------------------------------------------------------
// TCB status rule (spec v1.2, check 10a, added 2 Dec)
// ---------------------------------------------------------------------------------------------

export interface TcbRule {
  pass: boolean;
  /** Plain words for Show proof. */
  words: string;
  /** Set when it passes but a person should know something. */
  note?: string;
}

/**
 * - UpToDate: pass.
 * - OutOfDate / needs configuration / SW hardening / relaunch advised: pass, with a visible note.
 *   The signature is still Intel's and the quote still binds this payment; Intel lists security
 *   fixes this machine hasn't applied. Never a silent pass.
 * - Revoked or Unknown: fail.
 */
export function tcbRule(status: TcbStatus, advisoryIds: string[] = []): TcbRule {
  const adv = advisoryIds.length ? ` (Intel advisories ${advisoryIds.join(', ')})` : '';
  switch (status) {
    case 'UpToDate':
      return { pass: true, words: 'up to date' };
    case 'Revoked':
      return { pass: false, words: "revoked: Intel no longer trusts this machine's keys" };
    case 'Unknown':
      return { pass: false, words: "unknown: Intel's data doesn't cover this machine" };
    default:
      return {
        pass: true,
        words: 'out of date',
        note: `Intel lists security fixes this machine hasn't applied yet${adv}. The hardware signature is still genuine.`,
      };
  }
}

// ---------------------------------------------------------------------------------------------
// Evidence: the dstack v1 VersionedAttestation (MessagePack) the enforcer bundles
// ---------------------------------------------------------------------------------------------

export interface EventEntry {
  imr: number;
  eventType: number;
  digest: Uint8Array;
  event: string;
  payload: Uint8Array;
}

export interface SealEvidence {
  platform: string;
  quote: Uint8Array;
  events: EventEntry[];
  /** report_data as the attestation's stack section states it (not signed; the quote's is). */
  stackReportData: Uint8Array;
}

const DSTACK_RUNTIME_EVENT = 0x08000001;

function bytes(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  if (v && typeof v === 'object' && (v as { type?: string }).type === 'Buffer') return Uint8Array.from((v as { data: number[] }).data);
  if (typeof v === 'string' && /^([0-9a-f]{2})*$/i.test(v)) return Uint8Array.from(Buffer.from(v, 'hex'));
  if (v === undefined || v === null || v === '') return new Uint8Array();
  throw new Error('unreadable bytes in the attestation');
}

/** Event log entries, from the MessagePack array or the JSON string form (both are seen in dstack). */
export function parseEventLog(raw: unknown): EventEntry[] {
  const list = typeof raw === 'string' ? (JSON.parse(raw) as unknown[]) : (raw as unknown[]);
  if (!Array.isArray(list)) throw new Error('the attestation has no event log');
  return list.map((e) => {
    const o = e as Record<string, unknown>;
    return {
      imr: Number(o.imr),
      eventType: Number(o.event_type),
      digest: bytes(o.digest),
      event: String(o.event ?? ''),
      payload: bytes(o.event_payload),
    };
  });
}

export function parseSealEvidence(attestationHex: string): SealEvidence {
  const raw = Uint8Array.from(Buffer.from(attestationHex, 'hex'));
  if (raw.length === 0) throw new Error('the receipt has no attestation');
  const doc = decode(raw) as { platform?: { kind?: string; data?: Record<string, unknown> }; stack?: { data?: Record<string, unknown> } };
  const quote = bytes(doc.platform?.data?.quote);
  if (quote.length === 0) throw new Error('the attestation has no TDX quote');
  return {
    platform: String(doc.platform?.kind ?? ''),
    quote,
    events: parseEventLog(doc.platform?.data?.event_log ?? []),
    stackReportData: bytes(doc.stack?.data?.report_data),
  };
}

/** The same attestation with one byte of its TDX quote flipped (inside the signed TD report). */
export function flipQuoteByte(attestationHex: string, at = 200): string {
  const doc = decode(Uint8Array.from(Buffer.from(attestationHex, 'hex'))) as { platform: { data: { quote: Uint8Array } } };
  const q = Uint8Array.from(bytes(doc.platform.data.quote));
  q[at] = q[at]! ^ 0x01;
  doc.platform.data.quote = q;
  return toHex(encode(doc));
}

/** The digest a dstack runtime event must have (v1 binary form, or v2 canonical JSON). */
function runtimeDigests(e: EventEntry): Uint8Array[] {
  const enc = new TextEncoder();
  const type = new Uint8Array(4);
  new DataView(type.buffer).setUint32(0, DSTACK_RUNTIME_EVENT, true);
  const v1 = sha384(concatBytes(type, enc.encode(':'), enc.encode(e.event), enc.encode(':'), e.payload));
  const v2 = sha384(enc.encode(`{"name":${JSON.stringify(e.event)},"payload":"${toHex(e.payload)}","type":${DSTACK_RUNTIME_EVENT}}`));
  return [v1, v2];
}

export interface Rtmr3Replay {
  rtmr3: Uint8Array;
  composeHash: string | null;
  appId: string | null;
  keyProvider: string | null;
}

/**
 * Replay RTMR3 from the event log: start at 48 zero bytes, then rtmr = SHA-384(rtmr || digest) for
 * each IMR 3 event in order. Each dstack runtime event's digest must recompute from its name and
 * payload, or its payload could say anything.
 */
export function replayRtmr3(events: EventEntry[]): Rtmr3Replay {
  let mr: Uint8Array = new Uint8Array(48);
  let composeHash: string | null = null;
  let appId: string | null = null;
  let keyProvider: string | null = null;
  for (const e of events) {
    if (e.imr !== 3) continue;
    if (e.eventType === DSTACK_RUNTIME_EVENT) {
      const ok = runtimeDigests(e).some((d) => toHex(d) === toHex(e.digest));
      if (!ok) throw new Error(`event "${e.event}" in the log doesn't match its digest`);
      if (e.event === 'compose-hash') composeHash = toHex(e.payload);
      if (e.event === 'app-id') appId = toHex(e.payload);
      if (e.event === 'key-provider') keyProvider = new TextDecoder().decode(e.payload);
    }
    mr = sha384(concatBytes(mr, e.digest));
  }
  return { rtmr3: mr, composeHash, appId, keyProvider };
}

// ---------------------------------------------------------------------------------------------
// Check 10a-10d
// ---------------------------------------------------------------------------------------------

export interface SealInput {
  /** receipt.attestation.quote: hex of the dstack v1 VersionedAttestation. */
  attestationHex: string;
  /** receipt.attestation.report_data / spend_key: the receipt's own copies. */
  statedReportData: string;
  statedSpendKey: string;
  /** reportData(purchase_id, tx_hash, spend_key) for this payment, hex. */
  expectedReportData: string;
  spendKey: string;
  allowedCode: string[];
  /** The payment's block time (unix seconds): when the code had to be allowed. Null if unknown. */
  paymentTime: number | null;
}

/**
 * Runs 10a to 10d. 10b and 10c read the quote only after 10a verified it; if 10a fails they report
 * "couldn't check" rather than trusting unsigned bytes. 10d needs 10c's compose hash and app id.
 */
export async function checkSeal(i: SealInput, seal: SealChain): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const step = async (fn: (r: CheckRunner) => Promise<void>) => {
    const r = new CheckRunner();
    try {
      await fn(r);
    } catch (e) {
      if (!(e instanceof CheckFailed)) r.checks.push({ check: out.length ? out[out.length - 1]!.check : '10a', ok: false, detail: (e as Error).message });
    }
    out.push(...r.checks);
    return r.checks.every((c) => c.ok);
  };
  const skip = (check: string, why: string) => out.push({ check, ok: false, skipped: true, detail: why });

  let ev: SealEvidence | undefined;
  let q: VerifiedQuote | undefined;
  const genuine = await step(async (r: CheckRunner) => {
    let e1: SealEvidence;
    try {
      e1 = parseSealEvidence(i.attestationHex);
    } catch (e) {
      r.fail('10a', `the hardware proof is unreadable: ${(e as Error).message}`);
    }
    r.require(e1.platform === 'tdx' || e1.platform === 'gcp-tdx', '10a', `the hardware proof is from "${e1.platform}", not Intel TDX`);
    let q1: VerifiedQuote;
    try {
      q1 = await seal.verifyQuote(e1.quote);
    } catch (e) {
      r.fail('10a', `the hardware signature doesn't verify up to Intel's root: ${(e as Error).message}`);
    }
    const tcb = tcbRule(q1.status, q1.advisoryIds);
    r.require(tcb.pass, '10a', `the machine's security status is ${tcb.words}`);
    r.pass('10a', `quote signed by Intel TDX hardware, chain verified to Intel's root (${q1.collateralFrom}); security status ${tcb.words}`, tcb.note);
    ev = e1;
    q = q1;
  });

  if (!genuine || !q || !ev) {
    skip('10b', "the hardware proof didn't verify, so what it says can't be read");
    skip('10c', "the hardware proof didn't verify, so the code it measured can't be read");
    skip('10d', 'no verified code fingerprint to look up');
    return out;
  }
  const quote = q;
  const evidence = ev;

  await step(async (r: CheckRunner) => {
    r.require(i.statedSpendKey === i.spendKey, '10b', 'the hardware proof is for a different payment key');
    r.require(toHex(quote.reportData) === i.expectedReportData, '10b', 'the hardware proof was made for a different payment');
    r.require(i.statedReportData === i.expectedReportData, '10b', "the receipt's copy of the report data differs from the hardware proof");
    r.pass('10b', 'report data = (purchase_id, tx_hash, spend_key) of this payment');
  });

  let replay: Rtmr3Replay | undefined;
  const measured = await step(async (r: CheckRunner) => {
    let rp: Rtmr3Replay;
    try {
      rp = replayRtmr3(evidence.events);
    } catch (e) {
      r.fail('10c', `the code record is inconsistent: ${(e as Error).message}`);
    }
    replay = rp;
    r.require(toHex(rp.rtmr3) === toHex(quote.rtmr3), '10c', "the code record doesn't match what the hardware measured (RTMR3)");
    const ch = rp.composeHash;
    r.require(ch, '10c', 'the code record has no compose hash');
    const allowed = i.allowedCode.map((h) => h.replace(/^0x/, '').toLowerCase());
    r.require(allowed.includes(ch), '10c', `the code that paid (${ch.slice(0, 12)}…) is not in the permission's allowed list`);
    r.pass('10c', `measured compose hash ${ch} is in the mandate's allowed_code`);
  });

  const done: Rtmr3Replay | undefined = replay;
  if (!measured || !done?.composeHash) {
    skip('10d', 'no verified code fingerprint to look up');
    return out;
  }
  const composeHash = done.composeHash;
  const appId = done.appId;
  const at = i.paymentTime;
  if (at === null) {
    skip('10d', "the payment's block isn't on the network, so its time is unknown");
    return out;
  }
  await step(async (r: CheckRunner) => {
    r.require(appId, '10d', 'the code record names no app');
    let onBase: Awaited<ReturnType<SealChain['composeAllowedAt']>>;
    try {
      onBase = await seal.composeAllowedAt(appId, composeHash, at);
    } catch (e) {
      out.push({ check: '10d', ok: false, skipped: true, detail: `couldn't read the app's allow-list on Base: ${(e as Error).message}` });
      return;
    }
    r.require(onBase.allowed, '10d', `the code was not on the app's allowed list on Base at the payment (${onBase.where})`);
    r.pass('10d', `app 0x${appId} allowed compose hash ${composeHash.slice(0, 12)}… at ${onBase.where}, the payment's time`);
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Real network adapters
// ---------------------------------------------------------------------------------------------

type Qvl = typeof import('@phala/dcap-qvl');
type QvlCollateral = Awaited<ReturnType<Qvl['getCollateral']>>;

/** Intel signature chain via @phala/dcap-qvl. Collateral from Phala's PCCS unless pinned (tests). */
export function dcapQuoteVerifier(opts: { pccsUrl?: string; collateral?: QvlCollateral; now?: () => number } = {}): SealChain['verifyQuote'] {
  return async (quote) => {
    const q = (await import('@phala/dcap-qvl')) as Qvl & { default?: Qvl };
    const qvl = ('default' in q && q.default ? q.default : q) as Qvl;
    const url = opts.pccsUrl ?? qvl.PHALA_PCCS_URL;
    const collateral = opts.collateral ?? (await qvl.getCollateral(url, Buffer.from(quote), { timeoutMs: 20000 }));
    const now = opts.now ? opts.now() : Math.floor(Date.now() / 1000);
    const r = qvl.verify(Buffer.from(quote), collateral, now);
    const td = r.report.asTd10() ?? r.report.asTd15()?.base ?? r.report.asTd15Ex()?.base.base;
    if (!td) throw new Error('the quote is not a TDX quote');
    return {
      status: r.status, advisoryIds: r.advisory_ids, reportData: Uint8Array.from(td.reportData), rtmr3: Uint8Array.from(td.rtMr3),
      collateralFrom: opts.collateral ? 'pinned Intel collateral' : `Intel collateral via ${new URL(url).host}`, checkedAt: now,
    };
  };
}

/** A public Base node with CORS that serves eth_getLogs and recent historical eth_call. */
export const BASE_RPC = 'https://base-rpc.publicnode.com';
const BASE_BLOCK_SECONDS = 2;

/**
 * Read `allowedComposeHashes(hash)` on the app's DstackApp at the last Base block at or before `at`.
 * Read-only JSON-RPC (eth_getBlockByNumber, eth_call at that block).
 */
export function baseAllowList(rpc = BASE_RPC, fetcher: typeof fetch = (...a) => fetch(...a)): SealChain['composeAllowedAt'] {
  let id = 0;
  const call = async <T>(method: string, params: unknown[]): Promise<T> => {
    const r = await fetcher(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const body = (await r.json()) as { result?: T; error?: { message: string } };
    if (body.error) throw new Error(`Base node: ${body.error.message}`);
    return body.result as T;
  };
  const blockAt = async (n: number | 'latest') => {
    const b = await call<{ number: string; timestamp: string }>('eth_getBlockByNumber', [n === 'latest' ? n : '0x' + n.toString(16), false]);
    return { n: parseInt(b.number, 16), t: parseInt(b.timestamp, 16) };
  };
  const sel = toHex(keccak_256(new TextEncoder().encode('allowedComposeHashes(bytes32)'))).slice(0, 8);
  return async (app, composeHash, at) => {
    if (!/^(0x)?[0-9a-f]{40}$/i.test(app)) throw new Error('the event log names no valid app id');
    let b = await blockAt('latest');
    if (at > b.t) throw new Error('the payment is later than the newest Base block');
    // Base makes a block every 2 seconds; estimate, then step until block.t <= at < next.t.
    for (let i = 0; i < 8; i++) {
      const guess = b.n + Math.floor((at - b.t) / BASE_BLOCK_SECONDS);
      if (guess === b.n && b.t <= at) break;
      b = await blockAt(guess);
    }
    while (b.t > at) b = await blockAt(b.n - 1);
    const out = await call<string>('eth_call', [{ to: '0x' + app.replace(/^0x/, ''), data: '0x' + sel + composeHash.replace(/^0x/, '').padStart(64, '0') }, '0x' + b.n.toString(16)]);
    const allowed = out !== '0x' && BigInt(out) === 1n;
    return { allowed, block: b.n, blockTime: b.t, where: `Base block ${b.n}` };
  };
}

export function realSealChain(o: { rpc?: string; pccsUrl?: string } = {}): SealChain {
  return { verifyQuote: dcapQuoteVerifier({ pccsUrl: o.pccsUrl }), composeAllowedAt: baseAllowList(o.rpc) };
}
