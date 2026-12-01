// Chain adapters over any web-sdk ConcordiumGRPCClient: the Node client (CLI, server) or the
// grpc-web client (browser). Browser-safe: no Node imports. Read-only.
import {
  AccountAddress, BlockHash, CredentialRegistrationId, TransactionHash, verifyMessageSignature,
  type ConcordiumGRPCClient,
} from '@concordium/web-sdk';
import { getBlockAccountTransactions, type ChainTx } from './blockitems.js';
import type { IdentityChain, VerifiedRequest } from './identity.js';
import type { PaymentChain } from './payment.js';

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

/** The zero-knowledge check (2a). In Node it is web-sdk's wasm build; in a browser, a local endpoint. */
export type PresentationVerifier = (presentationJson: string, network: 'Testnet', block: string) => Promise<VerifiedRequest>;

export function grpcIdentityChain(g: ConcordiumGRPCClient, verify: PresentationVerifier): IdentityChain {
  return {
    async block() {
      const cs = await g.getConsensusStatus();
      return BlockHash.toHexString(cs.lastFinalizedBlock);
    },
    verifyPresentation: verify,
    async verifyAccountMessage(account, message, signature, block) {
      const ai = await g.getAccountInfo(AccountAddress.fromBase58(account), BlockHash.fromHexString(block));
      return verifyMessageSignature(message, signature, ai);
    },
    async accountOfCredential(credIdHex, block) {
      try {
        const ai = await g.getAccountInfo(CredentialRegistrationId.fromHexString(credIdHex), BlockHash.fromHexString(block));
        const holds = Object.values(ai.accountCredentials).some((c) => {
          const v = c.value;
          const id = v.type === 'initial' ? v.contents.regId : v.contents.credId;
          return id === credIdHex;
        });
        return holds ? AccountAddress.toBase58(ai.accountAddress) : null;
      } catch (e) {
        if (/not found|NOT_FOUND/i.test((e as Error).message)) return null;
        throw e;
      }
    },
  };
}
