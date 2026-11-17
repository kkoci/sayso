// Concordium gRPC client, signers, transaction building and local hashing for the enforcer.
//
// The order in /spike/purchase is: build + sign payment -> hash locally -> reserve (RegisterData
// stand-in) and wait for finalization -> only then broadcast the payment. Everything in this file
// that sends a transaction goes through `Broadcaster`, which refuses unless broadcasting is enabled.
import { createHash } from 'node:crypto';
import {
  AccountAddress,
  BlockHash,
  CcdAmount,
  DataBlob,
  SequenceNumber,
  Transaction,
  TransactionExpiry,
  TransactionHash,
  type AccountSigner,
  type ConcordiumGRPCClient,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

export function grpcClient(): ConcordiumGRPCNodeClient {
  const node = process.env.CONCORDIUM_NODE ?? 'grpc.testnet.concordium.com:20000';
  const [host, port] = node.split(':');
  const insecure = process.env.CONCORDIUM_NODE_INSECURE === '1';
  return new ConcordiumGRPCNodeClient(host!, Number(port ?? 20000), insecure ? credentials.createInsecure() : credentials.createSsl(), {
    timeout: 20000,
  });
}

export interface BuiltTx {
  finalized: Transaction.Finalized;
  /** Transaction hash computed locally, before anything is sent. */
  hash: string;
  nonce: bigint;
  expiry: number;
}

/**
 * The chain's transaction hash: SHA-256 over the serialized block item, i.e. the block-item kind
 * byte (0x00 for a v0 account transaction) || signatures || header || payload.
 *
 * Do NOT use web-sdk 12.0.2's `Transaction.getAccountTransactionHash` /
 * `AccountTransactionV0.getAccountTransactionHash`: it hashes without the kind byte and does not
 * match the hash the node reports (checked against real testnet transactions, SPIKES.md Q2).
 */
export function chainTxHash(finalized: Transaction.Finalized): string {
  if (finalized.version !== 0) throw new Error('only v0 account transactions are built here');
  return createHash('sha256').update(Transaction.serializeBlockItem(finalized)).digest('hex');
}

async function finalizeAndHash(signable: Transaction.Signable, signer: AccountSigner, nonce: bigint, expiry: number): Promise<BuiltTx> {
  const finalized = await Transaction.signAndFinalize(signable, signer);
  return { finalized, hash: chainTxHash(finalized), nonce, expiry };
}

/** CCD transfer with memo, from `sender` at `nonce`, expiring at unix seconds `expiry`. */
export async function buildPayment(p: {
  sender: string;
  to: string;
  microCcd: bigint;
  memo: Uint8Array;
  nonce: bigint;
  expiry: number;
  signer: AccountSigner;
}): Promise<BuiltTx> {
  if (p.memo.length > 256) throw new Error('memo over 256 bytes');
  const signable = Transaction.transfer(
    { amount: CcdAmount.fromMicroCcd(p.microCcd), toAddress: AccountAddress.fromBase58(p.to) },
    new DataBlob(new Uint8Array(p.memo).buffer),
  )
    .addMetadata({
      sender: AccountAddress.fromBase58(p.sender),
      nonce: SequenceNumber.create(p.nonce),
      expiry: TransactionExpiry.fromEpochSeconds(BigInt(p.expiry)),
    })
    .build();
  return finalizeAndHash(signable, p.signer, p.nonce, p.expiry);
}

/** RegisterData transaction (the run-1 stand-in for `reserve`). */
export async function buildRegisterData(p: {
  sender: string;
  data: Uint8Array;
  nonce: bigint;
  expiry: number;
  signer: AccountSigner;
}): Promise<BuiltTx> {
  const signable = Transaction.registerData({ data: new DataBlob(new Uint8Array(p.data).buffer) })
    .addMetadata({
      sender: AccountAddress.fromBase58(p.sender),
      nonce: SequenceNumber.create(p.nonce),
      expiry: TransactionExpiry.fromEpochSeconds(BigInt(p.expiry)),
    })
    .build();
  return finalizeAndHash(signable, p.signer, p.nonce, p.expiry);
}

export async function nextNonce(grpc: ConcordiumGRPCClient, account: string): Promise<{ nonce: bigint; allFinal: boolean }> {
  const r = await grpc.getNextAccountNonce(AccountAddress.fromBase58(account));
  return { nonce: r.nonce.value, allFinal: r.allFinal };
}

/** The only path that sends transactions. Disabled unless ENFORCER_ALLOW_BROADCAST=1. */
export class Broadcaster {
  constructor(private readonly grpc: ConcordiumGRPCClient, private readonly enabled = process.env.ENFORCER_ALLOW_BROADCAST === '1') {}

  get isEnabled() {
    return this.enabled;
  }

  async send(tx: BuiltTx): Promise<string> {
    if (!this.enabled) throw new Error('broadcast disabled (set ENFORCER_ALLOW_BROADCAST=1 to allow)');
    const sent = TransactionHash.toHexString(await this.grpc.sendTransaction(tx.finalized));
    if (sent !== tx.hash) throw new Error(`node returned hash ${sent}, locally computed ${tx.hash}`);
    return sent;
  }

  /** Wait until finalized; returns block hash and finalization wall time. Throws on reject or timeout. */
  async waitFinalized(hash: string, timeoutMs = 120_000): Promise<{ block: string; outcome: 'success' | 'reject' }> {
    const res = await this.grpc.waitForTransactionFinalization(TransactionHash.fromHexString(hash), timeoutMs);
    const block = BlockHash.toHexString(res.blockHash);
    const s = res.summary as { type?: string; transactionType?: string; rejectReason?: unknown } | null;
    const rejected = s !== null && s.transactionType === 'failed';
    return { block, outcome: rejected ? 'reject' : 'success' };
  }
}
