// Chain adapters over any web-sdk ConcordiumGRPCClient: the Node client (CLI, server) or the
// grpc-web client (browser). Browser-safe: no Node imports. Read-only.
import {
  AccountAddress, BlockHash, ContractAddress, ContractName, CredentialRegistrationId, EntrypointName, ReceiveName, TransactionHash,
  deserializeReceiveReturnValue, getEmbeddedModuleSchema, serializeUpdateContractParameters, verifyMessageSignature,
  type ConcordiumGRPCClient,
} from '@concordium/web-sdk';
import type { AgentRecord, BadgeChain } from './badge.js';
import { getBlockAccountTransactions, type ChainTx } from './blockitems.js';
import type { IdentityChain, VerifiedRequest } from './identity.js';
import type { PaymentChain } from './payment.js';
import { realSealChain, type SealChain } from './tdx.js';

/** `CIS-8004.agentOf` as a view call at a given block, using the contract's own embedded schema. */
export function grpcBadgeChain(g: ConcordiumGRPCClient): BadgeChain {
  const schemas = new Map<string, { raw: ArrayBuffer; name: string }>();
  return {
    async agentOf(contract, tokenIdHex, block) {
      const addr = ContractAddress.create(contract.index, contract.subindex);
      const bh = BlockHash.fromHexString(block);
      const key = `${contract.index},${contract.subindex}`;
      if (!schemas.has(key)) {
        const inst = await g.getInstanceInfo(addr, bh);
        const schema = await getEmbeddedModuleSchema(await g.getModuleSource(inst.sourceModule, bh));
        if (!schema) throw new Error('the registry contract has no embedded schema');
        schemas.set(key, { raw: schema.buffer as ArrayBuffer, name: inst.name.value.replace(/^init_/, '') });
      }
      const { raw, name } = schemas.get(key)!;
      const parameter = serializeUpdateContractParameters(ContractName.fromString(name), EntrypointName.fromString('agentOf'), tokenIdHex, raw);
      const r = await g.invokeContract({ contract: addr, method: ReceiveName.fromString(`${name}.agentOf`), parameter }, bh);
      if (r.tag !== 'success' || !r.returnValue) return null;
      const v = deserializeReceiveReturnValue(new Uint8Array(r.returnValue.buffer).buffer, raw, ContractName.fromString(name), EntrypointName.fromString('agentOf')) as
        { Some?: [Record<string, unknown>] } | { None: [] };
      const rec = 'Some' in v && v.Some ? v.Some[0] : null;
      if (!rec) return null;
      const opt = (x: unknown) => ((x as { Some?: unknown[] })?.Some?.[0] ?? null);
      const hash = opt(rec.metadata_hash) as (string | number)[] | null;
      const out: AgentRecord = {
        owner: String(rec.owner_account),
        status: Object.keys(rec.status as object)[0] ?? 'Unknown',
        revokedAt: opt(rec.revoked_at) as string | null,
        metadataHash: hash ? hash.map((b) => Number(b).toString(16).padStart(2, '0')).join('') : null,
        agentUri: opt(rec.agent_uri) as string | null,
        registeredAt: (rec.registered_at as string) ?? null,
      };
      return out;
    },
  };
}

export function grpcPaymentChain(g: ConcordiumGRPCClient, seal: SealChain = realSealChain()): PaymentChain {
  const txCache = new Map<string, ChainTx[]>();
  const badges = grpcBadgeChain(g);
  return {
    agentOf: badges.agentOf,
    seal,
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
