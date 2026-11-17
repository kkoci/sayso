import { readFileSync } from 'node:fs';
import { AccountAddress, BlockHash, TransactionHash, type ConcordiumGRPCClient } from '@concordium/web-sdk';
import type { SpikeReceipt } from '@mandate/receipt';
import { getBlockAccountTransactions, type ChainTx } from './blockitems.js';
import { grpcClient } from './chain.js';
import { checkPayment, type PaymentChain } from './payment.js';
import type { Verdict } from './verdict.js';

export function grpcPaymentChain(g: ConcordiumGRPCClient): PaymentChain {
  const txCache = new Map<string, ChainTx[]>();
  return {
    async block(hash) {
      const bi = await g.getBlockInfo(BlockHash.fromHexString(hash));
      return { hash, height: bi.blockHeight, time: Math.floor(bi.blockSlotTime.getTime() / 1000), finalized: bi.finalized };
    },
    async txAt(block, index) {
      if (!txCache.has(block)) txCache.set(block, await getBlockAccountTransactions(g, block));
      return txCache.get(block)!.find((t) => t.index === index) ?? null;
    },
    async finalizedIn(txHash) {
      const st = await g.getBlockItemStatus(TransactionHash.fromHexString(txHash));
      return st.status === 'finalized' ? BlockHash.toHexString(st.outcome.blockHash) : null;
    },
    accountInfo: (address, block) => g.getAccountInfo(AccountAddress.fromBase58(address), BlockHash.fromHexString(block)),
  };
}

export async function checkPaymentCli(path: string): Promise<Verdict> {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as SpikeReceipt | { receipt: SpikeReceipt };
  const receipt = 'receipt' in raw ? raw.receipt : raw;
  return checkPayment(receipt, grpcPaymentChain(grpcClient()));
}
