# Spike results

Results log for the spike questions in `docs/spec-v1.1.md` ("Spike questions, updated")
and the run-1 prompt. Each section: status, what was done, evidence (tx hashes, links),
answer. Status is one of `OPEN`, `PARTIAL`, `ANSWERED`, `BLOCKED (needs human)`.

Network: Concordium **testnet** only.

## Q1. Can a testnet identity proof be tied to a specific account credential? (spike 2, P0)

Status: OPEN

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
