import { describe, expect, it } from 'vitest';
import { encodePurchaseMemo, toHex } from '@mandate/receipt';
import { parseStopRecord, recoverHistory, sentHistory, stopRecordData, type HistoryChain, type SentTx } from '../src/recover.js';

const MID = 'ab'.repeat(32);
const SIG = { 0: { 0: 'cd'.repeat(64) } };

function chain(txs: { h: bigint; from: string; tx: SentTx }[], last = 5000n, hide = false): HistoryChain {
  return {
    lastFinalHeight: async () => last,
    nonceAt: async (a, h) => 1n + BigInt(txs.filter((t) => t.from === a && t.h <= h).length),
    // `hide`: the node "forgets" one transaction in a block. Recovery must notice, not under-count.
    sentAt: async (a, h) => txs.filter((t) => t.from === a && t.h === h).slice(hide ? 1 : 0).map((t) => t.tx),
    allFinal: async () => true,
  };
}
const pay = (amount: bigint, pid: string, time = 100): SentTx => ({ hash: pid, time, success: true, kind: 'transferWithMemo', amount, to: 'x', dataHex: toHex(encodePurchaseMemo(pid)) });

describe('recovery from the chain', () => {
  it('STOP record round-trips', () => {
    expect(parseStopRecord(stopRecordData(MID, SIG))).toEqual({ mandateId: MID, signature: SIG });
    expect(parseStopRecord(new Uint8Array(64))).toBeNull();
  });

  it('finds every payment by bisecting nonces, and skips non-Sayso and failed transfers', async () => {
    const txs = [
      { h: 17n, from: 'S', tx: pay(30n, '01'.repeat(32)) },
      { h: 17n, from: 'S', tx: pay(5n, '02'.repeat(32)) },
      { h: 2400n, from: 'S', tx: { hash: 'h', time: 1, success: true, kind: 'transferWithMemo' as const, amount: 9n, to: 'x', dataHex: '6869' } },
      { h: 3000n, from: 'S', tx: { ...pay(7n, '03'.repeat(32)), success: false } },
      { h: 4999n, from: 'C', tx: { hash: 'stop', time: 50, success: true, kind: 'registerData' as const, dataHex: toHex(stopRecordData(MID, SIG)) } },
      { h: 4000n, from: 'C', tx: { hash: 'res', time: 40, success: true, kind: 'registerData' as const, dataHex: '00'.repeat(64) } },
    ];
    expect((await sentHistory(chain(txs), 'S')).length).toBe(4);
    const r = await recoverHistory(chain(txs), { spending: 'S', control: 'C' });
    expect(r.payments.map((p) => p.amount)).toEqual([30n, 5n]);
    expect(r.stops).toEqual([{ mandateId: MID, signature: SIG, time: 50, tx: 'stop' }]);
  });

  it('fails closed when the transactions found do not add up to the nonce', async () => {
    const txs = [{ h: 10n, from: 'S', tx: pay(1n, '01'.repeat(32)) }, { h: 10n, from: 'S', tx: pay(2n, '02'.repeat(32)) }];
    await expect(sentHistory(chain(txs, 100n, true), 'S')).rejects.toThrow(/nonce went up by 2 but 1/);
  });

  it('waits while a transaction is not finalized', async () => {
    const c = { ...chain([]), allFinal: async () => false };
    await expect(recoverHistory(c, { spending: 'S', control: 'C' })).rejects.toThrow(/not finalized/);
  });
});
