// Rebuild the enforcer's budget and Stop state from the chain after a restart.
//
// Concordium nodes don't index transactions by account, so this uses the account nonce instead:
// the nonce of SPENDING (or CONTROL) as of a finalized block counts every transaction it had sent
// by then. Bisecting block heights finds every block where the nonce went up, and that block's
// transaction summaries hold the transactions themselves. Nothing can be skipped: if the nonces
// found don't add up, recovery fails and the enforcer keeps refusing to serve.
//
// - SPENDING: successful transfers with a Sayso memo (CBOR text purchase_id) are spending.
// - CONTROL: RegisterData records. 64 bytes = a reservation stand-in (purchase_id || tx_hash);
//   a STOP record (see stopRecordData) = a Stop the principal signed.
import {
  AccountAddress, TransactionKindString, TransactionSummaryType,
  type ConcordiumGRPCClient,
} from '@concordium/web-sdk';
import { decodePurchaseMemo, hexToBytes, toHex, type AccountSignatureMap } from '@mandate/receipt';

export interface SentTx {
  hash: string;
  /** Block slot time, unix seconds. */
  time: number;
  success: boolean;
  kind: 'transferWithMemo' | 'registerData' | 'other';
  amount?: bigint;
  to?: string;
  /** Memo or registered data, raw bytes as hex. */
  dataHex?: string;
}

/** Read-only chain access for recovery. */
export interface HistoryChain {
  lastFinalHeight(): Promise<bigint>;
  /** Next nonce of `address` as of the finalized block at `height`. 1 if the account didn't exist yet. */
  nonceAt(address: string, height: bigint): Promise<bigint>;
  /** Account transactions sent by `address` in the block at `height`, in block order. */
  sentAt(address: string, height: bigint): Promise<SentTx[]>;
  /** True if every transaction `address` has sent is finalized. */
  allFinal(address: string): Promise<boolean>;
}

const STOP_TAG = new TextEncoder().encode('SAYSO-STOP\0');

/**
 * CONTROL's on-chain record of a Stop: "SAYSO-STOP\0" || mandate_id (32) || n (1) ||
 * n × (credential index (1) || key index (1) || ed25519 signature (64)). The signature is the
 * principal's wallet signature over revokeMessage(mandate_id), so anyone can check who stopped it.
 */
export function stopRecordData(mandateIdHex: string, signature: AccountSignatureMap): Uint8Array {
  const sigs: [number, number, string][] = [];
  for (const [ci, ks] of Object.entries(signature)) for (const [ki, s] of Object.entries(ks)) sigs.push([Number(ci), Number(ki), s]);
  if (sigs.length === 0 || sigs.length > 3) throw new Error('stop record holds 1 to 3 signatures');
  const out = new Uint8Array(STOP_TAG.length + 32 + 1 + 66 * sigs.length);
  out.set(STOP_TAG, 0);
  out.set(hexToBytes(mandateIdHex), STOP_TAG.length);
  out[STOP_TAG.length + 32] = sigs.length;
  sigs.forEach(([ci, ki, s], i) => {
    const o = STOP_TAG.length + 33 + 66 * i;
    const b = hexToBytes(s);
    if (b.length !== 64) throw new Error('expected a 64-byte ed25519 signature');
    out[o] = ci;
    out[o + 1] = ki;
    out.set(b, o + 2);
  });
  return out;
}

export function parseStopRecord(data: Uint8Array): { mandateId: string; signature: AccountSignatureMap } | null {
  if (data.length < STOP_TAG.length + 33 + 66 || !STOP_TAG.every((b, i) => data[i] === b)) return null;
  const n = data[STOP_TAG.length + 32]!;
  if (data.length !== STOP_TAG.length + 33 + 66 * n) return null;
  const signature: AccountSignatureMap = {};
  for (let i = 0; i < n; i++) {
    const o = STOP_TAG.length + 33 + 66 * i;
    (signature[String(data[o])] ??= {})[String(data[o + 1])] = toHex(data.subarray(o + 2, o + 66));
  }
  return { mandateId: toHex(data.subarray(STOP_TAG.length, STOP_TAG.length + 32)), signature };
}

/** Heights of every block in (lo, hi] where `address`'s nonce went up, plus how much it went up. */
async function nonceSteps(c: HistoryChain, address: string, lo: bigint, nLo: bigint, hi: bigint, nHi: bigint, out: { height: bigint; count: bigint }[]) {
  if (nLo === nHi) return;
  if (hi === lo + 1n) {
    out.push({ height: hi, count: nHi - nLo });
    return;
  }
  const mid = (lo + hi) / 2n;
  const nMid = await c.nonceAt(address, mid);
  await nonceSteps(c, address, lo, nLo, mid, nMid, out);
  await nonceSteps(c, address, mid, nMid, hi, nHi, out);
}

/** Every transaction `address` has sent, up to the last finalized block. Throws if the count doesn't add up. */
export async function sentHistory(c: HistoryChain, address: string, fromHeight = 0n): Promise<SentTx[]> {
  const hi = await c.lastFinalHeight();
  const lo = fromHeight > 0n ? fromHeight - 1n : 0n;
  const nLo = fromHeight > 0n ? await c.nonceAt(address, lo) : 1n;
  const nHi = await c.nonceAt(address, hi);
  const steps: { height: bigint; count: bigint }[] = [];
  await nonceSteps(c, address, lo, nLo, hi, nHi, steps);
  const txs: SentTx[] = [];
  for (const s of steps) {
    const sent = await c.sentAt(address, s.height);
    if (BigInt(sent.length) !== s.count) {
      throw new Error(`block at height ${s.height}: nonce went up by ${s.count} but ${sent.length} transactions from ${address} were found`);
    }
    txs.push(...sent);
  }
  return txs;
}

export interface RecoveredPayment { purchaseId: string; amount: bigint; time: number; tx: string }
export interface RecoveredStop { mandateId: string; signature: AccountSignatureMap; time: number; tx: string }

export async function recoverHistory(c: HistoryChain, accounts: { spending: string; control: string }, fromHeight = 0n) {
  for (const a of [accounts.spending, accounts.control]) {
    if (!(await c.allFinal(a))) throw new Error(`${a} has a transaction that is not finalized yet`);
  }
  const payments: RecoveredPayment[] = [];
  for (const t of await sentHistory(c, accounts.spending, fromHeight)) {
    if (!t.success || t.kind !== 'transferWithMemo' || !t.dataHex || t.amount === undefined) continue;
    try {
      payments.push({ purchaseId: decodePurchaseMemo(hexToBytes(t.dataHex)), amount: t.amount, time: t.time, tx: t.hash });
    } catch {
      // Not a Sayso memo: not agent spending (for example the owner paying by hand).
    }
  }
  const stops: RecoveredStop[] = [];
  for (const t of await sentHistory(c, accounts.control, fromHeight)) {
    if (!t.success || t.kind !== 'registerData' || !t.dataHex) continue;
    const s = parseStopRecord(hexToBytes(t.dataHex));
    if (s) stops.push({ ...s, time: t.time, tx: t.hash });
  }
  return { payments, stops };
}

/** HistoryChain over a web-sdk gRPC client. Read-only. */
export function grpcHistoryChain(g: ConcordiumGRPCClient): HistoryChain {
  const blockAt = async (h: bigint) => {
    const bs = await g.getBlocksAtHeight(h);
    if (!bs[0]) throw new Error(`no finalized block at height ${h}`);
    return bs[0];
  };
  return {
    async lastFinalHeight() {
      const cs = await g.getConsensusStatus();
      return cs.lastFinalizedBlockHeight;
    },
    async nonceAt(address, height) {
      try {
        const ai = await g.getAccountInfo(AccountAddress.fromBase58(address), await blockAt(height));
        return ai.accountNonce.value;
      } catch (e) {
        if (/not found|NOT_FOUND/i.test((e as Error).message)) return 1n;
        throw e;
      }
    },
    async sentAt(address, height) {
      const bh = await blockAt(height);
      const time = Math.floor((await g.getBlockInfo(bh)).blockSlotTime.getTime() / 1000);
      const out: SentTx[] = [];
      for await (const s of g.getBlockTransactionEvents(bh)) {
        const t = s as unknown as {
          type?: string; sender?: AccountAddress.Type; hash: unknown; transactionType?: string;
          transfer?: { amount: { microCcdAmount: bigint }; to: AccountAddress.Type }; memo?: { memo: string };
          dataRegistered?: { data: string };
        };
        if (t.type !== TransactionSummaryType.AccountTransaction || !t.sender || AccountAddress.toBase58(t.sender) !== address) continue;
        const hash = typeof t.hash === 'string' ? t.hash : String(t.hash);
        const success = t.transactionType !== TransactionKindString.Failed;
        if (t.transactionType === TransactionKindString.TransferWithMemo && t.transfer && t.memo) {
          out.push({ hash, time, success, kind: 'transferWithMemo', amount: t.transfer.amount.microCcdAmount, to: AccountAddress.toBase58(t.transfer.to), dataHex: t.memo.memo });
        } else if (t.transactionType === TransactionKindString.RegisterData && t.dataRegistered) {
          out.push({ hash, time, success, kind: 'registerData', dataHex: t.dataRegistered.data });
        } else {
          out.push({ hash, time, success, kind: 'other' });
        }
      }
      return out;
    },
    async allFinal(address) {
      const r = await g.getNextAccountNonce(AccountAddress.fromBase58(address));
      return r.allFinal;
    },
  };
}

