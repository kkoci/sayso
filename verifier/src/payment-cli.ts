import { readFileSync } from 'node:fs';
import type { SpikeReceipt } from '@mandate/receipt';
import { grpcClient } from './chain.js';
import { grpcPaymentChain } from './chains.js';
import { checkPayment } from './payment.js';
import type { Verdict } from './verdict.js';

export { grpcPaymentChain };

export async function checkPaymentCli(path: string): Promise<Verdict> {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as SpikeReceipt | { receipt: SpikeReceipt };
  const receipt = 'receipt' in raw ? raw.receipt : raw;
  return checkPayment(receipt, grpcPaymentChain(grpcClient()));
}
