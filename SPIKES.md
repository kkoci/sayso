# Spike results

Results log for the spike questions in `docs/spec-v1.1.md` ("Spike questions, updated")
and the run-1 prompt. Each section: status, what was done, evidence (tx hashes, links),
answer. Status is one of `OPEN`, `PARTIAL`, `ANSWERED`, `BLOCKED (needs human)`.

Network: Concordium **testnet** only.

## Q1. Can a testnet identity proof be tied to a specific account credential? (spike 2, P0)

Status: PARTIAL. Code ready, docs and source say yes; real wallet proofs need the human (MORNING.md STOP 1).

**What the sources say (17 Nov 2026)**

- Browser wallet API (`@concordium/browser-wallet-api-helpers` 3.3.0) has three proof calls:
  - `requestIdProof(account, statement, challenge)`: deprecated.
  - `requestVerifiablePresentation(challenge, statements)`: verifier-chosen hex challenge. A statement
    with `idQualifier: { type: 'cred', issuers }` asks for a proof against an **account credential**.
    The resulting credential subject id is `did:ccd:testnet:cred:<credId>`, which the chain maps to
    exactly one account. This is what we use.
  - `requestVerifiablePresentationV1(request)` (added in 3.2.0): the new protocol. Its subject claims
    have `source: ['identityCredential' | 'accountCredential']`, so account-bound proofs are still
    supported there too. But a V1 request must be **anchored on chain first** (a `RegisterData`
    transaction, `VerificationRequestV1.createAndAnchor` in web-sdk 12) and its challenge is derived
    from a context (nonce, connection id, resource id), not passed raw. More moving parts, and a
    transaction per request; not used in run 1.
- Browser wallet source (Concordium/concordium-browser-wallet, release 2.12.2 of 5 Nov 2026) still
  handles account-credential statements in the current UI (`popupX/.../VerifiablePresentationRequest`).
  So the "only identity-credential proofs" stop condition does not apply, on the evidence of source.
  Real wallet behaviour is the morning test.
- Docs: the ZK-proof tutorial (concordium.github.io `tutorials/using-ID-in-dApps/zk-proofs-tutorial.rst`)
  uses `requestVerifiablePresentation` with `idQualifier.type = "cred"` and points to the
  `web3id-verifier` service for backend verification. The docs site itself is rendered client-side,
  so it was read from the GitHub source.
- Challenge: 32 bytes, hex. `mandate_id` is exactly that.
- Verifier: Concordium's `web3id-verifier` (`POST /v0/verify`), image `concordium/web3id-verifier:0.8.0`
  (pinned by digest in `verifier/docker-compose.web3id-verifier.yml`). The CLI default instead uses
  web-sdk's `getPublicData` + `verifyPresentation`, which is the same Rust code compiled to wasm.

**How the account link is checked** (`verifier/src/identity.ts`)

1. 2a: presentation verifies against on-chain commitments at the evaluation block (latest finalized
   for now), credential status active.
2. 2b: `challenge == mandate_id`.
3. 2c: exactly one credential, it is a `cred` DID, and `GetAccountInfo(credId, block)` returns
   `principal_account` and lists that credential. An identity-credential proof fails here.
4. 2d: proven statements equal `requiredStatements(mandate)` exactly (age is
   `dob in [18000101, cutoff)` with cutoff computed from `not_before`, country is `AttributeInSet`).

Checked so far: unit tests with a fake chain for all four failure modes; the credential-to-account
lookup on real testnet data (credential `9839fe96…` resolved to `3XBgwZ5t…`, an unknown credential
resolved to none).

**Must-pass / must-fail on testnet**: pending (MORNING.md STOP 1).

## Q2. Does the locally computed transaction hash equal the on-chain hash? (spike 3)

Status: OPEN

## Q3. Does a payment signed before the reservation still land after it? Timings (spike 3)

Status: OPEN

## Q4. Is a 60 s payment expiry enough in practice? Shortest that worked (spike 3)

Status: OPEN

## Q5. How does a 32-byte memo show on CCDExplorer? (spike 3)

Status: OPEN

## Q6. Signatures and key indexes via `GetBlockItems`; account keys at a past block (spike 3)

Status: OPEN

## Q7. Where is the allowed-compose-hash list kept, and is its history public? (spike 3 / phase 5)

Status: OPEN

## Q8. Do the enclave keys survive a restart and a same-app redeploy? (phase 5)

Status: OPEN

## Q9. Things in the spec that turned out wrong

Status: OPEN

## Other spec spike rows

| Spec row | Status | Where |
|---|---|---|
| ID proof with our own 32-byte challenge | OPEN | Q1 |
| Identity verifier run locally | OPEN | Q1 |
| Which key signed a payment | OPEN | Q6 |
| Memo size | OPEN | Q5 |
| Memo on token (PLT) transfers | Not in this run (Tier 3) | |
| State at a past block | OPEN | Q6 |
| Stable agent ID | Not in this run (spike 4) | |
| 60 s payment expiry | OPEN | Q4 |
| Proof tied to an account | OPEN | Q1 |
| Sign, hash, reserve, then broadcast | OPEN | Q2, Q3 |
| Two enclave keys, two accounts | OPEN | Q3 |
| Per-purchase attestation | OPEN | Q3 |
| Allow-list history | OPEN | Q7 |

## Hardening notes for later

- `CONTROL` keeps the owner's key at index 0 in this run. Removing it so the enclave
  control key is the only key is a later hardening step.
