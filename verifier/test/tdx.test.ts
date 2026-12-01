// Check 10 (the seal) on real Intel TDX quotes, with Intel's collateral pinned at fetch time so the
// tests run offline. Sources: test/fixtures/README.md.
import { readFileSync } from 'node:fs';
import { encode } from '@msgpack/msgpack';
import { describe, expect, it } from 'vitest';
import { toHex } from '@mandate/receipt';
import {
  baseAllowList, checkSeal, dcapQuoteVerifier, parseEventLog, parseSealEvidence, replayRtmr3, tcbRule,
  type SealChain, type SealInput,
} from '../src/tdx.js';
import type { CheckResult } from '../src/verdict.js';

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const phala = fixture('phala-cloud-redpill.json') as { quote: string; event_log: string; report_data: string; collateral: never; checked_at_unix: number; fetched_at: string };
const dstack = fixture('dstack-v1-attest.json') as { attestation: string; collateral: never; checked_at_unix: number };

const PHALA_APP = '89c51ab856bee41efe78c40309a4deb277a02a0f';
const PHALA_COMPOSE = 'f7136328f40a78a102ecebf9ccdbfd5cdf7f446fb42ddfe0b41e3dc8ddd7ace1';

/** The real quote and event log in the dstack v1 VersionedAttestation shape receipts carry. */
const wrap = (quoteHex: string, eventLog: unknown, rd: string) =>
  toHex(encode({ version: 1, platform: { kind: 'tdx', data: { quote: Buffer.from(quoteHex, 'hex'), event_log: eventLog } }, stack: { kind: 'dstack', data: { report_data: Buffer.from(rd, 'hex') } } }));

function phalaSeal(allowed = true): SealChain & { asked: unknown[] } {
  const asked: unknown[] = [];
  return {
    asked,
    verifyQuote: dcapQuoteVerifier({ collateral: phala.collateral, now: () => phala.checked_at_unix }),
    composeAllowedAt: async (app, hash, at) => {
      asked.push({ app, hash, at });
      return { allowed, block: 1, blockTime: at, where: 'Base block 1' };
    },
  };
}
const input = (over: Partial<SealInput> = {}): SealInput => ({
  attestationHex: wrap(phala.quote, phala.event_log, phala.report_data),
  statedReportData: phala.report_data, statedSpendKey: 'k', spendKey: 'k',
  expectedReportData: phala.report_data, allowedCode: [PHALA_COMPOSE], paymentTime: 1_796_000_000, ...over,
});
const byId = (r: CheckResult[]): Record<string, CheckResult> => Object.fromEntries(r.map((c) => [c.check, c]));

describe('real Phala Cloud TDX quote', () => {
  it('verifies up to Intel’s root, is up to date, and its event log replays to RTMR3', async () => {
    const q = await dcapQuoteVerifier({ collateral: phala.collateral, now: () => phala.checked_at_unix })(Buffer.from(phala.quote, 'hex'));
    expect(q.status).toBe('UpToDate');
    expect(toHex(q.reportData)).toBe(phala.report_data);
    const replay = replayRtmr3(parseEventLog(phala.event_log));
    expect(toHex(replay.rtmr3)).toBe(toHex(q.rtmr3));
    expect(replay).toMatchObject({ composeHash: PHALA_COMPOSE, appId: PHALA_APP });
  });

  it('all four seal checks pass, and 10d asks Base about the measured app and compose hash at the payment time', async () => {
    const seal = phalaSeal();
    const r = byId(await checkSeal(input(), seal));
    expect(Object.keys(r)).toEqual(['10a', '10b', '10c', '10d']);
    expect(Object.values(r).every((c) => c.ok)).toBe(true);
    expect(r['10a']!.detail).toMatch(/Intel's root.*up to date/);
    expect(seal.asked).toEqual([{ app: PHALA_APP, hash: PHALA_COMPOSE, at: 1_796_000_000 }]);
  });

  it('one flipped byte in the quote fails 10a, and nothing it says is trusted', async () => {
    const bad = Buffer.from(phala.quote, 'hex');
    bad[200]! ^= 0x01; // inside the signed TD report
    const r = byId(await checkSeal(input({ attestationHex: wrap(bad.toString('hex'), phala.event_log, phala.report_data) }), phalaSeal()));
    expect(r['10a']).toMatchObject({ ok: false, detail: /doesn't verify up to Intel's root/ });
    for (const c of ['10b', '10c', '10d']) expect(r[c]).toMatchObject({ ok: false, skipped: true });
  });

  it('the wrong report data fails 10b only', async () => {
    const other = 'ab'.repeat(64);
    const r = byId(await checkSeal(input({ expectedReportData: other, statedReportData: other }), phalaSeal()));
    expect(r['10a']!.ok).toBe(true);
    expect(r['10b']).toMatchObject({ ok: false, detail: /made for a different payment/ });
    expect(r['10c']!.ok).toBe(true);
    expect(r['10d']!.ok).toBe(true);
  });

  it('an edited event (another compose hash) fails 10c', async () => {
    const log = JSON.parse(phala.event_log) as { event: string; event_payload: string }[];
    log.find((e) => e.event === 'compose-hash')!.event_payload = 'c0'.repeat(32);
    const r = byId(await checkSeal(input({ attestationHex: wrap(phala.quote, JSON.stringify(log), phala.report_data), allowedCode: ['c0'.repeat(32)] }), phalaSeal()));
    expect(r['10c']).toMatchObject({ ok: false, detail: /doesn't match its digest/ });
  });

  it('code not in the permission fails 10c; code not on the Base list at the payment fails 10d', async () => {
    expect(byId(await checkSeal(input({ allowedCode: ['00'.repeat(32)] }), phalaSeal()))['10c']).toMatchObject({ ok: false, detail: /not in the permission's allowed list/ });
    expect(byId(await checkSeal(input(), phalaSeal(false)))['10d']).toMatchObject({ ok: false, detail: /not on the app's allowed list on Base/ });
  });
});

describe('real dstack /v1/Attest (MessagePack, the shape the enforcer bundles)', () => {
  it('parses, verifies to Intel’s root, and the MessagePack event log replays to RTMR3', async () => {
    const ev = parseSealEvidence(dstack.attestation);
    expect(ev.platform).toBe('tdx');
    const q = await dcapQuoteVerifier({ collateral: dstack.collateral, now: () => dstack.checked_at_unix })(ev.quote);
    expect(q.status).toBe('UpToDate');
    expect(toHex(q.reportData)).toBe('42'.repeat(64));
    expect(toHex(replayRtmr3(ev.events).rtmr3)).toBe(toHex(q.rtmr3));
  });
});

describe('TCB status rule', () => {
  it('up to date passes; out of date passes with a visible note; revoked and unknown fail', () => {
    expect(tcbRule('UpToDate')).toEqual({ pass: true, words: 'up to date' });
    expect(tcbRule('OutOfDate', ['INTEL-SA-00837'])).toMatchObject({ pass: true, words: 'out of date', note: /INTEL-SA-00837.*still genuine/ });
    expect(tcbRule('SWHardeningNeeded')).toMatchObject({ pass: true, words: 'out of date', note: /security fixes/ });
    expect(tcbRule('Revoked').pass).toBe(false);
    expect(tcbRule('Unknown').pass).toBe(false);
  });

  it('an out-of-date machine shows the note on 10a, not a silent pass', async () => {
    const seal = phalaSeal();
    const real = seal.verifyQuote;
    seal.verifyQuote = async (q) => ({ ...(await real(q)), status: 'OutOfDate', advisoryIds: ['INTEL-SA-00837'] });
    const r = byId(await checkSeal(input(), seal));
    expect(r['10a']).toMatchObject({ ok: true, detail: /out of date/, note: /hasn't applied/ });
  });
});

// Live: the real Base allow-list for that Phala Cloud app at the time the quote was fetched.
// Off by default (network); run with LIVE=1.
describe.skipIf(!process.env.LIVE)('live Base allow-list', () => {
  it('the Phala Cloud app allowed its compose hash when its quote was fetched', async () => {
    const r = await baseAllowList()(PHALA_APP, PHALA_COMPOSE, phala.checked_at_unix);
    expect(r.allowed).toBe(true);
    expect(r.blockTime).toBeLessThanOrEqual(phala.checked_at_unix);
    expect((await baseAllowList()(PHALA_APP, '00'.repeat(32), phala.checked_at_unix)).allowed).toBe(false);
  }, 60_000);
});
