// Real chain access for the identity check in Node: Concordium web-sdk (same Rust verification code
// as web3id-verifier, compiled to wasm), or a locally run `concordium/web3id-verifier` service.
import { BlockHash, CIS4, VerifiablePresentation, getPublicData, type ConcordiumGRPCClient } from '@concordium/web-sdk';
import { verifyPresentation } from '@concordium/web-sdk/wasm';
import { grpcIdentityChain, type PresentationVerifier } from './chains.js';
import type { IdentityChain, VerifiedRequest } from './identity.js';

/** Throws unless every credential is Active. web-sdk: Active=0, Revoked=1, Expired=2, NotActivated=3. */
export function assertCredentialsActive(publicData: readonly { status: CIS4.CredentialStatus }[]): void {
  for (const d of publicData) {
    if (d.status !== CIS4.CredentialStatus.Active) {
      const name = CIS4.CredentialStatus[d.status] ?? 'unknown';
      throw new Error(`credential is not active (status ${d.status}, ${name})`);
    }
  }
}

/** Check 2a with web-sdk's wasm verifier against on-chain commitments at `block`. Throws if invalid. */
export function wasmPresentationVerifier(grpc: ConcordiumGRPCClient): PresentationVerifier {
  return async (json, network, block) => {
    const bh = BlockHash.fromHexString(block);
    const presentation = VerifiablePresentation.fromString(json);
    const publicData = await getPublicData(grpc, network, presentation, bh);
    assertCredentialsActive(publicData);
    const globalContext = await grpc.getCryptographicParameters(bh);
    return verifyPresentation(presentation, globalContext, publicData.map((d) => d.inputs)) as VerifiedRequest;
  };
}

export function sdkIdentityChain(grpc: ConcordiumGRPCClient, opts: { verifierUrl?: string } = {}): IdentityChain {
  const verify: PresentationVerifier = opts.verifierUrl ? (json) => verifyWithService(opts.verifierUrl!, json) : wasmPresentationVerifier(grpc);
  return grpcIdentityChain(grpc, verify);
}

/** `POST {url}/v0/verify` on concordium/web3id-verifier. 200 = valid; body has challenge + statements. */
async function verifyWithService(url: string, json: string): Promise<VerifiedRequest> {
  const res = await fetch(new URL('/v0/verify', url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: json });
  const text = await res.text();
  if (!res.ok) throw new Error(`web3id-verifier ${res.status}: ${text}`);
  const body = JSON.parse(text) as { challenge: string; credentialStatements: VerifiedRequest['credentialStatements'] };
  return { challenge: body.challenge, credentialStatements: body.credentialStatements };
}
