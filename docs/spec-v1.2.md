# Mandate receipt spec v1.2 (17 Nov 2026)

Supersedes `mandate-receipt-spec-v1.1-2026-11-16.md`. Changes come only from the overnight spike run (`SPIKES.md`, 17 Nov), as v1.1 said they should. Still frozen for the vertical slice otherwise.

## What changed from v1.1 (all from spike evidence)

| Area | v1.1 | v1.2 | Evidence |
|---|---|---|---|
| Attestation endpoint | `POST /attest` for any purchase ID and tx hash | Enforcer attests only purchases it built itself. No public attest route | Q9.1: a public route would let anyone get an approved-code attestation over the owner's hand-made transfer |
| What is measured | Compose file and image digests | Compose file **including its literal config**. Accounts, caps and the broadcast switch are literal in the compose file. Only the auth token is an encrypted env | Q9.2: Phala measures env var names, not encrypted values |
| KMS | Unspecified | Phala **Onchain KMS on Base**. Allowed compose hashes live in the app's `DstackApp` contract, with full event history | Q7: Phala's default Cloud KMS has no public history |
| Memo | CBOR byte string | **CBOR text string** of the lowercase hex purchase ID (66 bytes) | Q5: CCDScan shows text memos plainly, byte strings as hex |
| Quote and mandate signatures | Bytes unspecified | Concordium account message signature (`signMessage`) over the 32 raw bytes of the object's ID | Q9.4 |
| Age statement | "Age 18+" | Date of birth range with the cutoff computed from the mandate's `not_before` (UTC date) | Q9.5 |
| Transaction hash | Implied SDK function | SHA-256 of the serialised block item, including the kind byte. Never web-sdk 12.0.2's `getAccountTransactionHash` | Q2: that function omits the kind byte and is wrong on all 7 tested transactions |
| Payment type | Plain transfer | Plain v0 transfer with memo only. Sponsored (`accountTransactionV1`) payments are rejected | Q9.12 |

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
- Memo: the purchase ID as 64 lowercase hex characters, CBOR-encoded as a text string (`0x78 0x40` + 64 ASCII bytes, 66 bytes total). CCDScan then shows it as plain text.
- Signatures on the mandate and the quote: Concordium account message signature (`signMessage`, which signs over address, 8 zero bytes, then the message) where the message is the 32 raw bytes of `mandate_id` or `quote_id`.
- Transaction hash: SHA-256 of the serialised block item, including the leading kind byte (`0x00` for an account transaction). Do not use web-sdk 12.0.2's `getAccountTransactionHash`, which leaves that byte out.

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
- Requested with the wallet's `requestVerifiablePresentation`, using a statement against an account credential (`idQualifier.type = "cred"`). Concordium's newer V1 presentation protocol also supports account credentials and anchors each request on-chain; it is a Tier 3 upgrade.
- "Age 18+" is a date-of-birth range whose cutoff is computed from the mandate's `not_before` (UTC date), so the required statement is a pure function of the mandate.
  - Clarification (21 Nov): the exclusive upper bound is (`not_before` UTC date minus N years) plus 1 day, years first. So a 29 February birthday turns N on 1 March in a non-leap year, and if the year-shifted date doesn't exist (29 Feb into a non-leap year) the upper bound is 1 March.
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
- A plain v0 transfer with memo. Sponsored transactions (`accountTransactionV1`) are rejected by the verifier.
- Signed by the enforcer's spend key. The verifier checks the signature against the account's keys and threshold as they were at that block, not against "key index 1" by assumption.
- Expiry = `tx_expiry`. A signed payment can land until then. That is the stated exposure after a revoke.

### 6. Enforcer attestation

Putting a public key in the report data is not enough on its own: the report data is whatever the program chooses to put there. The assurance comes from which program it was. So:

- **Measured code:** the compose file pins every container image by digest, and holds all policy config as literal values (accounts, caps, broadcast switch). Phala measures env var names but not encrypted env values, so nothing that affects policy may be an encrypted env. Only the API token is. The verifier compares OS image, compose hash and image digests against the values published in the repo for that `key_version`.
- **Key origin:** the key is derived inside the enclave from dstack's key service (v1 API) for this app only. The README names who can change the app's allowed code (the upgrade authority) and what a key-service rotation does.
- **No free-form signing:** the enforcer has no endpoint that signs arbitrary bytes. It signs only a transfer it built itself from a checked quote.
- **Lifecycle:** each key has a version. The contract can retire a version. The receipt records when the attestation was checked and against which collateral.
- **A fresh attestation for every purchase.** dstack gives the same key to every code version the app is allowed to run, so an old attestation from version A does not prove version A signed today's payment. For each purchase the enforcer produces a new attestation whose report data commits to `purchase_id`, `tx_hash` and the spend key. A different code version could use the key, but it could not produce an attestation showing approved measurements for that purchase. No such attestation, no valid receipt.
- **Attest only own purchases.** The enforcer attests a purchase only if it built and signed that payment itself. There is no route that attests an arbitrary purchase ID and hash, or anyone could get an approved-code attestation over a payment the enforcer never checked.
- **Public record of allowed code.** The app uses Phala's Onchain KMS on Base. Its `DstackApp` contract holds the allowed compose hashes and emits `ComposeHashAdded`, `ComposeHashRemoved` and policy events, so the full history can be rebuilt from Base event logs. The verifier reads that history for the mandate's lifetime.
- **Upgrade authority** = the `DstackApp` owner. It can change the allow-list, and, until `disableUpgrades()` is called, the contract's rules too. For the hackathon the owner is the builder's wallet and `disableUpgrades()` is called once, after the final build (Mon 7 Dec); until then every allowed-code change is still a public Base event. A Safe or timelock is the production answer.
- **App epochs.** Advancing the app epoch changes both enclave keys. The enforcer reports `root_epoch` and `app_epoch`, and the receipt records them. The verifier checks that every version allowed during the mandate's life is in the mandate's `allowed_code`. Who can change that list (the upgrade authority) is named in the README. This is a stated trust assumption: a rogue upgrade could move funds, but could not produce an authorised receipt.
- **The contract's copy of the key and hashes is a declaration, not a proof.** The verifier checks the attestation evidence itself. Caching a result per key version is fine, with an age limit.

### 7. Agent badge

- `agent` is the canonical network-qualified badge ID from Concordium's Agent Registry.
- The verifier resolves the badge and checks, as of the reservation block: status active, owner = `principal_account` (or a documented link to it), card hash intact.
- The agent card is fetched from a URL and only its hash is on-chain. The receipt bundles the card's bytes as they were at reservation, so the check still works if the URL changes later. The app hands the enforcer the card's bytes with each purchase and the enforcer copies them into the receipt unchanged; it doesn't vouch for them. Check 3 fails a receipt that has no card, or whose card doesn't hash to the badge's `metadata_hash` (added 2 Dec).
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
  "attestation_checked_at": "...",
  "over_limit_approval": "<optional: principal's signature, see 'Allow this once'>"
}
```

Block hash plus position inside the block are recorded, because a reserve and a revoke can sit in the same block and order matters.

## Verifier checks

**Where check 2a runs (added 4 Dec).** The zero-knowledge part of 2a (`verifyPresentation` in web-sdk's wasm build) runs on the app server at `POST /api/verify/presentation`: the hosted one for judges, or your own. It reads only public chain data, takes no session and no key, and is open to anyone (256 KB limit). It returns the verified request (challenge and credential statements); the browser checks that output against the receipt itself (2b-2d) and runs every other check in the page. A receipt page therefore needs only a browser. Moving 2a into the page needs web-sdk's wasm verifier bundled for the browser, which isn't done.

**Checks run independently (added 2 Dec).** The verifier runs every check, not only up to the first failure. Each reads the purchase record (`mandate_id`, `quote_id`, `agent`, `token`, `amount`, `pay_to`), the bytes the reservation and the payment memo commit to through `purchase_id`. Check 6 alone ties the receipt's displayed quote to that record, so a changed price fails 6 and nothing else. Check 4 verifies the shop's signature over the record's `quote_id`; 5 and 8 use the record's amount and `pay_to`. A check whose input is missing (a transaction or block the node doesn't have, a hardware proof that didn't verify) is reported as "couldn't check" with the reason; it never counts as a pass. Real dependencies: 2b-2d need 2a; 9 needs the payment found; 10b-10d need 10a; 10d needs 10c.

**What the receipt says about the person (added 2 Dec).** Sayso permissions require age only (`required_proof: { "min_age": 18 }`); `country_in` stays in the format. The receipt's wording comes from the statements check 2d verified in the proof, never from the mandate alone: an age-only proof reads "Over 18. Their name was not shared."

**Check 10, as built (added 2 Dec).** 10a to 10d split check 10; all four must pass. They run on the bundled evidence in the verifier's own browser: Intel's collateral comes from a PCCS (Phala's, `pccs.phala.network`, CORS open) and the allow-list from a public Base node (`eth_call allowedComposeHashes(h)` at the last Base block at or before the payment's Concordium block time). 10b and 10c read the quote only after 10a verified it; if 10a fails they report "couldn't check". Not yet covered: OS image and image-digest measurements (MRTD, RTMR0-2), key version retirement, and the full allow-list history over the mandate's life (10d reads the point in time of the payment).

**TCB status rule (10a).** The status is the one Intel's current data gives when the receipt is checked.
- `UpToDate`: pass.
- `OutOfDate`, `OutOfDateConfigurationNeeded`, `SWHardeningNeeded`, `ConfigurationNeeded`, `ConfigurationAndSWHardeningNeeded`, `TDRelaunchAdvised`, `TDRelaunchAdvisedConfigurationNeeded`: pass with a note shown on the receipt ("out of date", with Intel's advisory IDs). The signature is genuine and the quote still binds the payment; Intel lists fixes the machine hasn't applied. Never a silent pass.
- `Revoked`, `Unknown`: fail.

| # | Check | Catches |
|---|---|---|
| 1 | Mandate hash recomputes, matches on-chain record, signed by principal | Edited or forged mandate |
| 2 | Identity proof verifies, challenge = `mandate_id`, its credential belongs to `principal_account` on-chain, shows exactly `required_proof` | Someone else's proof, or the wrong fact |
| 3 | Agent badge, as of reservation: active, owned by principal, bundled card matches the on-chain hash | Unregistered or borrowed agent |
| 4 | Shop account is listed in the mandate. Quote signature verifies against that account's on-chain keys. `pay_to` = shop account. Quote names this mandate | Fake shop, quote from another purchase |
| 5 | Quote fits mandate: shop, category, token, caps, `issued_at` and reservation inside mandate window and before quote expiry. Over a cap only with a valid `over_limit_approval` (see "Allow this once") | Out-of-policy purchase |
| 6 | `purchase_id` recomputes from mandate + quote | Substituted quote |
| 7 | Reservation exists for this `purchase_id` with amount = quote amount, same `pay_to`, and at that exact position the mandate was not revoked | Purchase after revoke, wrong amount |
| 8 | Payment is finalized. Hash = committed `tx_hash`. Sender, receiver, token, amount, memo all match. Included before `tx_expiry` | Unrelated, duplicate or late payment |
| 9 | Payment signed by the spend key under the account's keys at that block | Owner paid by hand |
| 10 | Per-purchase attestation verifies from the bundled evidence. Measurements are in the mandate's `allowed_code`. Report data commits to `purchase_id`, `tx_hash` and the spend key. Key version not retired. Allow-list history shows no unapproved version | Key not held by the approved code |
| 10a | The TDX quote's signature chain verifies up to Intel's root CA (PCK chain, CRLs, TCB info, QE identity), and the TCB status passes the rule below | Fake or replayed hardware proof |
| 10b | The verified quote's report data = `reportData(purchase_id, tx_hash, spend_key)` of this payment | A real proof for another payment |
| 10c | The event log replays to the quote's RTMR3, and the compose hash it records is in the mandate's `allowed_code` | Code the human didn't accept |
| 10d | That compose hash was allowed by the app's `DstackApp` on Base (the app the event log names) at the payment's time | Code paid outside the public record |
| 11 | Informational: mandate status now | |

The verifier never trusts a `SETTLED` flag in the contract. It looks at the chain itself.

## Output

- `AUTHORISED` or `NOT_AUTHORISED` (with check number and a plain reason, e.g. "quote does not belong to this payment")
- `MANDATE_NOW`: `ACTIVE`, `REVOKED` or `EXPIRED`

The shop's checkout acts on the first answer: ship or refuse. A green screen that changes nothing is not the product.

## Allow this once (over-limit approval, added 2 Dec)

When a quote is over the mandate's `per_item_cap` or `cap`, the principal can allow that one purchase.

- The principal signs, with `signMessage` in their wallet, the UTF-8 text
  `Sayso: allow once, quote <quote_id>, amount <amount>` (`approvalMessage` in `@mandate/receipt`). Plain text, so
  the wallet shows the person what they approve. It names the exact quote (which commits to mandate, shop,
  item and amount) and repeats the amount.
- The enforcer signs the payment only if that signature verifies under the principal account's on-chain keys.
  Two parties are needed: the principal's approval and the enforcer's key. Neither can do it alone.
- Once: the purchase has one `purchase_id`, and a `purchase_id` is paid once. A replayed approval is refused.
- Stop wins: after a revoke, no approval buys anything.
- Only the caps can be waived. Shop, category, token and time window can't. The enforcer's own hard cap per
  purchase still applies.
- The receipt carries the signature as `over_limit_approval`. Check 5 then passes an over-cap quote only if
  that signature verifies under the principal's keys at the reservation block.

## Until the contract exists: the enforcer holds budget and Stop (added 2 Dec)

Run-time stand-ins for `reserve`/`revoke`, rebuilt from the chain so a restart can't reset them:

- Spending: every finalized transfer out of `spending_account` whose memo decodes as a purchase memo. The
  enforcer finds every transaction the account sent by bisecting its nonce over finalized blocks, and refuses
  purchases, Stop and status until it has caught up. A memo names only the `purchase_id`, so after a restart a
  payment counts against every mandate whose window contains its block time (over-counts, never under).
- Stop: besides memory, the control account records it on chain as `RegisterData` of
  `"SAYSO-STOP" 0x00 || mandate_id (32) || n (1) || n × (credential index, key index, signature (64))`, the
  principal's signature over `Sayso: stop permission <mandate_id>`. Read back at start.
- Status: `POST /mandates/status {mandate}` (the window is needed to count recovered payments).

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

## Not in v1.2

Refunds, partial shipments, several items per quote, several enforcers, other chains, AP2 mapping, verified business credentials for shops, parallel payments from one spending account.
