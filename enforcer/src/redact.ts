// Error text and log lines leave the enclave (HTTP responses, the Phala log viewer). They must never
// carry a signature, the bearer token or an identity proof, even when a library error quotes its
// input. Everything the enforcer returns or logs from an error goes through `redact`.

/** Longest error text returned or logged. */
export const MAX_ERROR_CHARS = 300;

// Hex or base64 runs this long are signatures (128 hex), proofs or quotes. Hashes, keys and
// addresses (64 hex, 50 base58) are shorter and stay readable.
const LONG_HEX = /[0-9a-fA-F]{96,}/g;
const LONG_B64 = /[A-Za-z0-9+/_-]{96,}={0,2}/g;
// Field names of identity proofs and signature maps: a message that quotes one is dropped whole.
const PROOF_WORDS = /proofValue|presentationContext|verifiableCredential|credentialSubject|identityProof|identity_proof|mandateSignature|mandate_signature|quoteSignature|quote_signature|overLimitApproval|signature/i;

/** Safe text for a response or log line: no secrets, no long opaque values, bounded length. */
export function redact(message: unknown, secrets: (string | undefined)[] = []): string {
  let s = message instanceof Error ? message.message : String(message);
  for (const x of secrets) if (x && x.length >= 8) s = s.split(x).join('[redacted]');
  s = s.replace(LONG_HEX, '[redacted]').replace(LONG_B64, '[redacted]');
  if (PROOF_WORDS.test(s) && /[{"]/.test(s)) return '[redacted: the error quoted a signature or an identity proof]';
  return s.length > MAX_ERROR_CHARS ? `${s.slice(0, MAX_ERROR_CHARS)}…` : s;
}
