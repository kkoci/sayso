# Mandate receipt spec v1.1 (16 Nov 2026)

Supersedes `mandate-receipt-spec-v1-2026-11-16.md` after a second technical review. **This version is frozen for the vertical slice.** Further changes come from what the spikes and the build show, not from more paper review. Nothing is implemented yet.

## What changed from v1

| Area | v1 | v1.1 |
|---|---|---|
| Identity proof and principal | "Challenge = mandate ID" was treated as enough | The proof's credential must be a credential of the principal's account on-chain |
| Shop identity | A "merchant badge" that Concordium does not define | The shop is a Concordium account named in the mandate. Quotes are signed with that account's key |
| Who calls `reserve` | The spending account, sharing nonces with payments | A separate enforcer control account. One payment in flight per spending account |
| Key reuse across upgrades | Key version + pinned digests | A fresh attestation per purchase, bound to the purchase and payment hash, plus a public record of every code version allowed to get the key |
| Old evidence | Fetched when verifying | Agent card bytes and attestation evidence are bundled in the receipt |
| Consent proof in the contract | Unclear | The contract only anchors a hash. The verifier checks the proof |

## What this is, and is not

- **Is:** a Concordium-native way to connect private eligibility (age, country), scoped purchasing authority, an attested signer, and the actual settled payment, in one receipt a shop can verify on its own.
- **Is not:** the invention of delegated agent payments. Google's AP2 already defines mandates and receipts. Mapping this receipt to AP2's format is a later goal. Do not claim "first" or "unique".
- **Is not:** custody. The contract coordinates budgets. It cannot stop the account's keys from moving funds. Concordium's protocol-level locks are on its roadmap for 2027, not live. This design can adopt them later.

## The idea in plain words

A file of paperwork where each page quotes the serial number of the page before. A page from another file doesn't fit.

```
identity proof --1--> mandate --2--> quote --3--> reservation --4--> payment
                         |                                              |
                    agent badge                                   enclave key (5)
```

1. The identity proof is made for this mandate (challenge = mandate ID).
2. The shop's quote names the mandate.
3. The reservation on-chain names the purchase ID (hash of mandate + quote) and the exact payment's hash.
4. The payment carries the purchase ID in its memo and matches the committed hash.
5. The payment is signed by the key the enclave's attestation commits to.

## Encoding rules

- Hashes: SHA-256. Objects are hashed over RFC 8785 canonical JSON (JCS).
- Every signature and hash has a domain prefix, so one object can't be passed off as another: `mandate/v1/mandate`, `mandate/v1/quote`, `mandate/v1/purchase`, `mandate/v1/receipt`. Hash input = prefix bytes, a zero byte, then the JCS bytes.
- Hex: lowercase, no `0x`.
- Times: RFC 3339, UTC, whole seconds (`2026-11-25T14:05:00Z`).
- Amounts: decimal strings in the token's smallest unit. No floats.
- Memo: the 32 raw bytes of the purchase ID, CBOR-encoded as a byte string. (Limit is 256 bytes. Exact form to be confirmed in spike 3.)

## Objects

### 1. Mandate (signed by the human)

```json
{
  "v": 1,
  "network": "<genesis block hash of the chain>",
  "contract": "<mandate contract address>",
  "principal_account": "<human's Concordium account>",
  "agent": "<network-qualified agent badge ID>",
  "spending_account": "<account the enforcer pays from>",
  "enforcer": {
    "spend_key": "<ed25519 public key on the spending account>",
    "control_account": "<account that calls reserve, settle, release>",
    "key_version": 1,
    "allowed_code": ["<compose hash>"]
  },
  "token": { "kind": "CCD or PLT", "id": "<token ID>", "decimals": 6 },
  "cap": "50000000",
  "per_item_cap": "50000000",
  "merchants": ["<shop's Concordium account>"],
  "categories": ["wine"],
  "required_proof": { "min_age": 18, "country_in": ["GB"] },
  "not_before": "2026-11-25T12:00:00Z",
  "expiry": "2026-11-25T23:59:59Z",
  "exec_window_s": 60,
  "nonce": "<16 random bytes>"
}
```

- `mandate_id` = domain-separated hash of the mandate.
- `required_proof` says exactly which facts the identity proof must show. A valid proof of something else does not count.
- `expiry` is a deadline for both: the reservation and the payment's inclusion must happen before it.
- `merchants` are plain Concordium accounts the human approved. No merchant registry is invented here. Verified business credentials can come later.
- `allowed_code` lists every code version the human accepts as the enforcer for this mandate.

### 2. Identity proof

- Zero-knowledge proof from the principal's Concordium ID, showing `required_proof` and nothing more.
- Challenge = `mandate_id`.
- **The proof must belong to the principal.** A proof answering the right challenge is not enough: Alice could answer a challenge made from Bob's mandate. The proof is made against an account credential, and the verifier checks that this credential ID is one of the credentials of `principal_account` on-chain at that block. The mandate signature separately proves control of that account.
- Verified with Concordium's own verifier service, run locally.
- **Two different uses:** when a mandate is created, the contract refuses a `mandate_id` it has seen (no duplicate mandates). When an old receipt is audited, the same proof is checked again and that is fine. Re-checking is not replay.
- Display only what was proved: "the mandate's principal proved age 18+ and country GB". Country of residence says nothing about the delivery address.

### 3. Quote (signed by the shop)

```json
{
  "v": 1,
  "mandate_id": "<hex>",
  "merchant": "<shop's Concordium account, listed in the mandate>",
  "pay_to": "<same account>",
  "item": "Rioja Reserva 2019, 75cl",
  "category": "wine",
  "token": { "kind": "...", "id": "...", "decimals": 6 },
  "amount": "30000000",
  "issued_at": "2026-11-25T14:00:00Z",
  "expiry": "2026-11-25T14:05:00Z",
  "quote_nonce": "<16 random bytes>"
}
```

- `quote_id` = domain-separated hash. Signed with the shop account's own key (a normal Concordium account signature).
- The verifier reads that account's keys from the chain at that block and checks the signature against them. In v1.1, `pay_to` must equal `merchant`. A signature under a key the attacker picked proves nothing.
- The shop's signature says "this shop states this item is wine at this price". It does not prove what is in the box.

### 4. Purchase record and reservation

```json
{
  "v": 1,
  "mandate_id": "<hex>",
  "quote_id": "<hex>",
  "agent": "<same badge ID as the mandate>",
  "token": { "kind": "...", "id": "...", "decimals": 6 },
  "amount": "30000000",
  "pay_to": "<same as quote>"
}
```

- `purchase_id` = domain-separated hash of the purchase record.
- The enforcer first builds and signs the payment, then calls:
  `reserve(mandate_id, purchase_id, amount, pay_to, tx_hash, tx_expiry)`
- The call is sent from the enforcer's **control account**, a separate account whose only key lives in the enclave (derived under a different name from the spending key). The spending account's nonces are used only for payments.
- **One payment in flight per spending account.** Concordium accounts use strict sequence numbers, so a second payment can't land before the first is settled or released. The enforcer refuses to reserve a new purchase while one is in flight.
- The contract accepts only if: caller is the mandate's control account, mandate exists and is not revoked, time is inside `not_before..expiry`, `tx_expiry` is no later than the mandate expiry, the quote expiry, and now + `exec_window_s`, `purchase_id` is new, and spent + reserved + amount is within the cap.
- **Only after the reservation is finalized does the enforcer broadcast the payment.** One reservation, one committed payment hash. After a restart the enforcer can only rebroadcast that same payment.

### 5. Payment

- From `spending_account` to `pay_to`, exact `amount`, exact token.
- Memo = `purchase_id`. Transaction hash = the `tx_hash` committed in the reservation.
- Signed by the enforcer's spend key. The verifier checks the signature against the account's keys and threshold as they were at that block, not against "key index 1" by assumption.
- Expiry = `tx_expiry`. A signed payment can land until then. That is the stated exposure after a revoke.

### 6. Enforcer attestation

Putting a public key in the report data is not enough on its own: the report data is whatever the program chooses to put there. The assurance comes from which program it was. So:

- **Measured code:** the compose file pins every container image by digest. The verifier compares OS image, compose hash and image digests against the values published in the repo for that `key_version`.
- **Key origin:** the key is derived inside the enclave from dstack's key service (v1 API) for this app only. The README names who can change the app's allowed code (the upgrade authority) and what a key-service rotation does.
- **No free-form signing:** the enforcer has no endpoint that signs arbitrary bytes. It signs only a transfer it built itself from a checked quote.
- **Lifecycle:** each key has a version. The contract can retire a version. The receipt records when the attestation was checked and against which collateral.
- **A fresh attestation for every purchase.** dstack gives the same key to every code version the app is allowed to run, so an old attestation from version A does not prove version A signed today's payment. For each purchase the enforcer produces a new attestation whose report data commits to `purchase_id`, `tx_hash` and the spend key. A different code version could use the key, but it could not produce an attestation showing approved measurements for that purchase. No such attestation, no valid receipt.
- **Public record of allowed code.** The list of code versions allowed to get the key (the app's compose-hash allow-list) is kept where its history is public. The verifier checks that every version allowed during the mandate's life is in the mandate's `allowed_code`. Who can change that list (the upgrade authority) is named in the README. This is a stated trust assumption: a rogue upgrade could move funds, but could not produce an authorised receipt.
- **The contract's copy of the key and hashes is a declaration, not a proof.** The verifier checks the attestation evidence itself. Caching a result per key version is fine, with an age limit.

### 7. Agent badge

- `agent` is the canonical network-qualified badge ID from Concordium's Agent Registry.
- The verifier resolves the badge and checks, as of the reservation block: status active, owner = `principal_account` (or a documented link to it), card hash intact.
- The agent card is fetched from a URL and only its hash is on-chain. The receipt bundles the card's bytes as they were at reservation, so the check still works if the URL changes later.
- If the badge is later transferred or revoked, old receipts are judged on the state at their reservation. Today's owner is never applied to an old purchase.

## The receipt

```json
{
  "v": 1,
  "mandate": {}, "mandate_signature": "...",
  "identity_proof": {},
  "quote": {}, "quote_signature": "...",
  "purchase_record": {},
  "reservation": { "tx": "<hash>", "block": "<hash>", "index": 0 },
  "payment": { "tx": "<hash>", "block": "<hash>", "index": 0 },
  "agent_card": "<bytes of the card at reservation, base64>",
  "attestation": { "quote": "...", "event_log": "...", "collateral": "<cert chain and references>" },
  "attestation_checked_at": "..."
}
```

Block hash plus position inside the block are recorded, because a reserve and a revoke can sit in the same block and order matters.

## Verifier checks

| # | Check | Catches |
|---|---|---|
| 1 | Mandate hash recomputes, matches on-chain record, signed by principal | Edited or forged mandate |
| 2 | Identity proof verifies, challenge = `mandate_id`, its credential belongs to `principal_account` on-chain, shows exactly `required_proof` | Someone else's proof, or the wrong fact |
| 3 | Agent badge, as of reservation: active, owned by principal, bundled card matches the on-chain hash | Unregistered or borrowed agent |
| 4 | Shop account is listed in the mandate. Quote signature verifies against that account's on-chain keys. `pay_to` = shop account. Quote names this mandate | Fake shop, quote from another purchase |
| 5 | Quote fits mandate: shop, category, token, caps, `issued_at` and reservation inside mandate window and before quote expiry | Out-of-policy purchase |
| 6 | `purchase_id` recomputes from mandate + quote | Substituted quote |
| 7 | Reservation exists for this `purchase_id` with amount = quote amount, same `pay_to`, and at that exact position the mandate was not revoked | Purchase after revoke, wrong amount |
| 8 | Payment is finalized. Hash = committed `tx_hash`. Sender, receiver, token, amount, memo all match. Included before `tx_expiry` | Unrelated, duplicate or late payment |
| 9 | Payment signed by the spend key under the account's keys at that block | Owner paid by hand |
| 10 | Per-purchase attestation verifies from the bundled evidence. Measurements are in the mandate's `allowed_code`. Report data commits to `purchase_id`, `tx_hash` and the spend key. Key version not retired. Allow-list history shows no unapproved version | Key not held by the approved code |
| 11 | Informational: mandate status now | |

The verifier never trusts a `SETTLED` flag in the contract. It looks at the chain itself.

## Output

- `AUTHORISED` or `NOT_AUTHORISED` (with check number and a plain reason, e.g. "quote does not belong to this payment")
- `MANDATE_NOW`: `ACTIVE`, `REVOKED` or `EXPIRED`

The shop's checkout acts on the first answer: ship or refuse. A green screen that changes nothing is not the product.

## Revocation: the one rule

- Authority is decided **at reservation**.
- Revoking stops all new reservations at once.
- A payment already reserved can still land until its `tx_expiry`, at most `exec_window_s` (target 60 s) later. This is stated openly.
- A purchase reserved before a revoke and settled inside its window is `AUTHORISED`, shown with `MANDATE_NOW: REVOKED`.
- Stopping every payment at the instant of revoke would need a payment path that checks the contract atomically. That is what protocol-level locks will give. Not in this design.

## Contract: who may call what

| Method | Allowed caller |
|---|---|
| `create_mandate` | The principal's account only. Stores the mandate fields and the hash of the consent proof |
| `reserve` | The mandate's control account only |
| `settle`, `release` | The mandate's control account only |
| `revoke` | The principal only |
| `retire_enforcer_key`, `set_enforcer` | The principal only, never the enforcer itself |

- The contract cannot verify a zero-knowledge proof. It anchors the proof's hash. Checking the proof is the verifier's job.
- If the control key is lost (for example after a key-service rotation), the principal names a new control account with `set_enforcer`.
- States: `RESERVED -> SETTLED` or `RESERVED -> RELEASED`. Each change emits an event.
- **Release rule:** only after a finalized block with a timestamp later than `tx_expiry` exists and the committed payment is not finalized. Never on a local clock or an RPC timeout.
- `settle` and `release` only affect budget accounting. A wrong or late call can waste budget but can never make a bad receipt verify.

## Honest claims (README wording)

- The approved signer only authorises transfers that fit the mandate, and a receipt not produced that way fails verification.
- The owner's recovery key can move funds directly. Such a payment is a valid transfer but never an authorised agent purchase.
- An agent can still buy the wrong item inside its limits.
- The proof shows an age predicate. It does not prove delivery address, who receives the goods, or that the whole sale is lawful.
- Not "fraud-proof", not "legally compliant", not "all agent behaviour is safe".

## Build order

**Tier 1, the vertical slice (gate: 25 Nov).** Mandate + identity proof bound to the principal's account, real agent badge, one quote signed by a shop account, reserve from the control account with the committed hash, real payment, per-purchase attestation, standalone verifier that accepts it and rejects a swapped quote.

The one thing the demo must show beyond doubt: a shop rejects a perfectly valid blockchain payment because the proof can't show this agent was authorised to make this purchase.

**Tier 2, what makes the claims true (26 Nov to 2 Dec).** Allow-list history check, bundled evidence, historical checks with block positions, attestation check with pinned digests, release rule, race test (two purchases on one budget), revoke test.

**Tier 3, sponsor fit and polish (3 to 8 Dec).** The shop's quote endpoint speaks x402: it answers HTTP 402 with the payment requirements, and accepts the order when given the payment hash plus receipt. A test stablecoin (PLT) instead of CCD if its memo works. Demo app, video, README.

Only call it x402 if the 402 exchange really happens.

## Demo units

Use the token that is actually transferred, everywhere. "30 CCD" or "30 EURtest", never "£30" on screen with CCD underneath.

## Demo attacks

| Attack | Expected |
|---|---|
| Agent with a badge but no mandate asks to buy | Shop refuses: identity is not authority |
| Over-cap purchase | `reserve` rejected, nothing sent |
| Genuine receipt | `AUTHORISED` |
| Real payment, another valid quote swapped in | `NOT_AUTHORISED`, check 6 |
| Another person's identity proof | `NOT_AUTHORISED`, check 2 |
| Replayed quote | `reserve` rejects repeated `purchase_id` |
| New purchase after revoke | `reserve` rejected |
| Two purchases racing on one budget | One reserved, one rejected |

## Spike questions, updated

The docs already answer several on paper. Each still needs one real test.

| Question | Docs say | Test |
|---|---|---|
| ID proof with our own 32-byte challenge | Yes, 64 hex characters | Real proof with a mandate hash. Reject wrong challenge and wrong person (spike 2) |
| Identity verifier run locally | Supported | Run it (spike 2) |
| Which key signed a payment | `GetBlockItems` returns signatures by credential and key index | Fetch a finalized transfer and verify it (spike 3) |
| Memo size | 256 bytes | 32-byte memo, see how the explorer shows it (spike 3) |
| Memo on token (PLT) transfers | Optional memo exists | Only if Tier 3 is reached |
| State at a past block | Queries take a block hash | Check the public testnet node keeps history (spike 3) |
| Stable agent ID | Canonical badge ID exists | Register an agent, resolve owner and status (spike 4) |
| 60 s payment expiry | Expiry is a settable field | Measure inclusion and finality times on testnet (spike 3) |
| Proof tied to an account | Proofs are made against an account credential | Alice's valid proof on Bob's mandate must fail (spike 2, do first) |
| Sign, hash, reserve, then broadcast | Not answered | Does the hash computed before sending equal the on-chain hash? Does a payment signed a few seconds earlier still land? (spike 3) |
| Two enclave keys, two accounts | dstack derives a different key per name | Control account calls a contract, spending account pays (spike 3) |
| Per-purchase attestation | dstack `Attest` takes report data | Time one attestation per payment (spike 3) |
| Allow-list history | Not answered | Where does Phala keep the app's allowed compose hashes, and is the history public? (spike 3) |

## Not in v1.1

Refunds, partial shipments, several items per quote, several enforcers, other chains, AP2 mapping, verified business credentials for shops, parallel payments from one spending account, over-cap approval by the human (stretch).
