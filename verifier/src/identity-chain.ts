// Real chain access for the identity check: Concordium web-sdk (same Rust verification code as
// web3id-verifier, compiled to wasm), or a locally run `concordium/web3id-verifier` service.
import {
  AccountAddress, BlockHash, CredentialRegistrationId, VerifiablePresentation, getPublicData, verifyMessageSignature,
  type ConcordiumGRPCClient,
} from '@concordium/web-sdk';
import { verifyPresentation } from '@concordium/web-sdk/wasm';
import type { IdentityChain, VerifiedRequest } from './identity.js';

export function sdkIdentityChain(grpc: ConcordiumGRPCClient, opts: { verifierUrl?: string } = {}): IdentityChain {
  return {
    async block() {
      const cs = await grpc.getConsensusStatus();
      return BlockHash.toHexString(cs.lastFinalizedBlock);
    },

    async verifyPresentation(json, network, block) {
      if (opts.verifierUrl) return verifyWithService(opts.verifierUrl, json);
      const bh = BlockHash.fromHexString(block);
      const presentation = VerifiablePresentation.fromString(json);
      const publicData = await getPublicData(grpc, network, presentation, bh);
      for (const d of publicData) {
        if (d.status !== 1 /* CIS4.CredentialStatus.Active */) throw new Error(`credential is not active (status ${d.status})`);
      }
      const globalContext = await grpc.getCryptographicParameters(bh);
      return verifyPresentation(presentation, globalContext, publicData.map((d) => d.inputs)) as VerifiedRequest;
    },

    async verifyAccountMessage(account, message, signature, block) {
      const ai = await grpc.getAccountInfo(AccountAddress.fromBase58(account), BlockHash.fromHexString(block));
      return verifyMessageSignature(message, signature, ai);
    },

    async accountOfCredential(credIdHex, block) {
      try {
        const ai = await grpc.getAccountInfo(CredentialRegistrationId.fromHexString(credIdHex), BlockHash.fromHexString(block));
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

/** `POST {url}/v0/verify` on concordium/web3id-verifier. 200 = valid; body has challenge + statements. */
async function verifyWithService(url: string, json: string): Promise<VerifiedRequest> {
  const res = await fetch(new URL('/v0/verify', url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: json });
  const text = await res.text();
  if (!res.ok) throw new Error(`web3id-verifier ${res.status}: ${text}`);
  const body = JSON.parse(text) as { challenge: string; credentialStatements: VerifiedRequest['credentialStatements'] };
  return { challenge: body.challenge, credentialStatements: body.credentialStatements };
}
