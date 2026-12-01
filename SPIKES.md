# Spike results

Results log for the spike questions in `docs/spec-v1.1.md` ("Spike questions, updated")
and the run-1 prompt. Spec v1.2 (`docs/spec-v1.2.md`, 17 Nov) folds in Q2, Q5, Q7 and Q9; the
code follows v1.2 since 18 Nov. Each section: status, what was done, evidence (tx hashes, links),
answer. Status is one of `OPEN`, `PARTIAL`, `ANSWERED`, `BLOCKED (needs human)`.

Network: Concordium **testnet** only. Nothing was broadcast during the overnight runs (17 and 18 Nov
2026). Base mainnet was only read (eth_call, eth_getLogs), never written.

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

Status: PARTIAL. The hash **rule** is now confirmed against real testnet transactions. The
enforcer-built payment itself still needs a broadcast (MORNING.md).

**Finding: web-sdk 12.0.2 computes the wrong transaction hash.** The node's hash is
`SHA-256(0x00 || signatures || header || payload)`, where `0x00` is the block-item kind byte.
`Transaction.getAccountTransactionHash` / `AccountTransactionV0.getAccountTransactionHash` in web-sdk
12.0.2 hash `signatures || header || payload` **without** the kind byte. They did not match the
node on any of the 7 transactions checked (see "Readback results"). The hand serialisation in
`verifier/src/blockitems.ts` matched on all 7.

The enforcer used the SDK function for "compute the hash before sending". That would have committed
the wrong `tx_hash` in the reservation, and every receipt would fail check 8. Fixed:
`chainTxHash()` in `enforcer/src/concordium.ts` = SHA-256 of `Transaction.serializeBlockItem(tx)`.
Regression test `verifier/test/txhash.test.ts` pins it to real testnet transaction
`a4c7bc6af7d8066f6fbabda8a9dcd6e851b96e7a7f291143717c4ecd35cff30a` (block `1e0570221e01…`):
the hand serialisation and `serializeBlockItem` both give the node's hash; the SDK function does not.
`Broadcaster.send` still stops if the node returns a different hash from the local one.

Still to see live: that the hash of a payment the enforcer builds, computed before sending, is the
hash the node returns (STOP 4).

## Q3. Does a payment signed before the reservation still land after it? Timings (spike 3)

Status: BLOCKED (needs human): needs the enclave keys on SPENDING and CONTROL, and a shop-signed quote.

Built and tested offline: `POST /spike/purchase` signs the payment, hashes it, builds the
`RegisterData(purchase_id || tx_hash)` stand-in, and in dry-run returns both hashes without sending.
The live path sends the reservation, waits for finalization, then sends the payment and waits, then
attests, and returns timings `sign`, `reserve_finalized`, `payment_finalized`, `attestation`, `total`.
Sending is off unless `ENFORCER_ALLOW_BROADCAST=1`.

Simulator attestation timing (meaningless for TDX, recorded for completeness): 1 to 3 ms per
`/v1/Attest`, about 11.3 KB per attestation (`out/phase3/attest-*.json`).

## Q4. Is a 60 s payment expiry enough in practice? Shortest that worked (spike 3)

Status: BLOCKED (needs human). Measured together with Q3. `exec_window_s` comes from the mandate, so
shorter windows can be tried by making mandates with 45, 30 and 20 s.

## Q5. How does a 32-byte memo show on CCDExplorer? (spike 3)

Status: ANSWERED from source; confirm on a real payment.

The memo is `0x58 0x20 || purchase_id` (CBOR byte string, 34 bytes, far under the 256-byte limit).
CCDScan (Concordium/concordium-scan, `backend/src/decoded_text.rs`, main branch) shows a memo as
text only if it parses as a CBOR **text** string. Anything else is shown as hex:

    Memo (HEX decoded):
    5820<purchase_id as 64 hex chars>

So the purchase id is visible, but behind the `5820` prefix. For CCDScan to show it plainly, the
memo would be a CBOR text string of the hex id (`0x78 0x40` + 64 ASCII chars, 66 bytes), shown as
`Memo (CBOR decoded): <purchase_id>`.

**18 Nov: spec v1.2 adopted the text form.** The memo is now `0x78 0x40` + the 64 lowercase hex
characters (66 bytes). The decoder accepts only that exact form (`packages/receipt/src/memo.ts`).
Still to confirm on a real payment that CCDScan shows it as plain text.

## Q6. Signatures and key indexes via `GetBlockItems`; account keys at a past block (spike 3)

Status: ANSWERED (read-only, real testnet data; see "Readback results").

- Yes: signatures come back keyed by credential index and key index, e.g. `{"0":["0","1"]}` for a
  transfer from a 2-of-3 account (keys 0, 1, 2 on credential 0, threshold 2), and every signature
  checked verified against the sender's keys and threshold **read at that transaction's block**.
- Yes: account state at a past block works on the public node. Read a sender's account at height
  49,616,294 (18 Oct 2026, one month back) and the account list at height 10 (13 Jun 2022). The
  public node is not pruned.
- The public node (10.0.11) returns payloads as `rawPayload` bytes, not parsed variants, so the
  reader decodes transfer (tag 3), transfer with memo (22) and RegisterData (21) itself.
- Sponsored transactions (node 10's `accountTransactionV1`) are a separate block-item kind. Two of the
  memo transfers CCDScan listed were of that kind. The verifier only accepts v0 payments, which is
  what the enforcer builds.
- gRPC `GetBlockItems` returns each account transaction with its signatures keyed by credential
  index and key index. **web-sdk 12's `ConcordiumGRPCClient` does not wrap it**, so
  `verifier/src/blockitems.ts` calls the generated `QueriesClient` the SDK holds (a private field;
  fragile across SDK versions).
- `GetAccountInfo` takes a block hash, so the verifier checks the payment signature against the
  sender's keys and threshold at the payment's block (`verifyAccountSignature`), and then requires
  that one of the signing keys is the mandate's `spend_key` (check 9).

## Q7. Where is the allowed-compose-hash list kept, and is its history public? (phase 5)

Status: ANSWERED from docs and contract source; confirm on the real app in phase 5.

- **Phala Cloud's default is "Cloud KMS" (`--kms phala`).** Docs: "Phala manages authorization
  policies ... Phala controls authorization policies and can update them." The allow-list lives in
  Phala's backend. No public change history.
  (`phala docs read phala-cloud/key-management/cloud-vs-onchain-kms`)
- **"Onchain KMS" (`--kms ethereum` or `--kms base`) gives a public history.** Each app gets its own
  `DstackApp` contract (deployed through Phala's `KmsAuth` factory: Ethereum
  `0xd343a3f5593b93D8056aB5D60c433622d7D65a80`, Base `0x2f83172A49584C017F2B256F0FB2Dca14126Ba9C`).
  It stores `owner`, `allowedComposeHashes` and `allowedDeviceIds`. The KMS reads it at boot and
  releases keys only for an allowed compose hash. Phala's backend never writes to it.
  (`phala docs read phala-cloud/key-management/understanding-onchain-kms`)
- The contract (Dstack-TEE/dstack v0.6.4, `dstack/kms/auth-eth/contracts/DstackApp.sol`) emits
  `ComposeHashAdded` / `ComposeHashRemoved`, `EpochPolicyChanged(policy, value, epoch, enabled)` and
  an audit event `PolicyChanged(actor, policy, value, enabled)` for every change. The full history
  can be rebuilt from the chain's event logs, which is what the spec's "public record of allowed
  code" needs.
- Two things the README's trust statement must name:
  1. The **upgrade authority is the DstackApp `owner`** (a wallet by default; can be a Safe or a
     timelock). The contract is UUPS-upgradeable by that owner (`_authorizeUpgrade onlyOwner`) until
     `disableUpgrades()` is called. An owner who can upgrade the contract can change the rules, not
     just the list. Recommendation: owner = Safe or timelock, and call `disableUpgrades()`.
  2. **App epochs.** `AppEpochAdvanced` moves the app to a new epoch, and `GetKey` derives from the
     current epoch, so the enclave keys change. `/keys` now reports `root_epoch` and `app_epoch`.
- Onchain KMS means an EVM wallet paying gas on Ethereum or Base **mainnet** (the docs list no
  testnet option). That is the human's call (MORNING.md). **Decided 18 Nov: Base.**

**18 Nov, read on Base mainnet (read-only): what Phala actually deploys differs from dstack master.**

- New apps from `KmsAuth` (Base proxy `0x2f83…9C`, implementation `0x1228e5ec…961a`, owner
  `0x3926658a…a663`, i.e. Phala) are proxies to `DstackApp` implementation `0x257ff5b0…b0d9` with
  **`version() = 2`**. It supports the epoch-less interface (`0x8fd37527`), **not** app epochs
  (`0x8c0524c4`). Its bytecode has `addComposeHash`, `removeComposeHash`, `addDevice`,
  `disableUpgrades`, `transferOwnership` and `upgradeToAndCall`, but no `advanceAppEpoch` or
  `addComposeHashAtEpoch`.
- Events present: `ComposeHashAdded`, `ComposeHashRemoved`, `DeviceAdded`, `AllowAnyDeviceSet`,
  `UpgradesDisabled`, `OwnershipTransferred`, `Upgraded`, `Initialized`. **Absent:**
  `PolicyChanged`, `EpochPolicyChanged`, `AppEpochAdvanced`. The history can still be rebuilt in
  full from `ComposeHashAdded`/`Removed` plus `Upgraded`, `UpgradesDisabled` and
  `OwnershipTransferred`.
- `scripts/check-dstack-app.ts` rebuilds an app's history from `eth_getLogs` and compares it with
  live state. Tested on a real third-party app (`0x2bf132cc…ec69`, deployed at Base block
  58,402,658): 7 events, and the rebuilt allow-list (3 hashes) equals the live
  `allowedComposeHashes`. Its owner had not called `disableUpgrades()`.
- `KmsAuth.kmsInfo()` publishes the KMS root key
  `02a335aea3df11d46ae0a373d3f26fbd1d208572ecc87e630e618dac693b7af721` (secp256k1, compressed), plus
  the KMS's TDX quote and event log. This is the anchor for the `/keys` signature chain.
- The public RPC `mainnet.base.org` rate-limits `eth_getLogs` quickly. `base-rpc.publicnode.com`
  serves logs but refuses historical state without a token, so pass `--from-block` there.
- Runbook with the deploy, `addComposeHash` and `disableUpgrades()` commands: `docs/phala-deploy.md`.

## Q8. Do the enclave keys survive a restart and a same-app redeploy? (phase 5)

Status: BLOCKED (needs human: Phala login and deploy).

On the simulator the keys come from its fixed `appkeys.json`, so "same after restart" is trivially
true there (checked: spend `93ea5f10…`, control `8bf625a3…` before and after `docker compose restart`)
and says nothing about Phala.

What the docs predict for Phala: keys derive from the app's root key, which the KMS gives to any CVM
of the same app id whose compose hash is allowed. So a restart and a same-app redeploy should keep
both keys while the app epoch is unchanged. The docs also say an env-var **value** change does not
change the compose hash, so the "harmless env var" test may not produce a second compose hash at
all. MORNING.md gives two variants: an env value change, and a harmless compose-file change.

## Q9. Things in the spec (or the prompt) that turned out wrong or unclear

1. **A public `/attest` breaks check 10.** As specified, `POST /attest {purchaseId, txHash}` would
   give anyone an approved-code attestation over any pair, for example the owner's hand-made
   transfer. The enforcer now attests only purchases it built itself (404 otherwise). A dev switch
   exists for the simulator only; the enforcer refuses to start with it on any other app id.
2. **Env var values are not measured on Phala.** The compose hash covers `allowed_envs` (names) but
   not encrypted values. Policy (accounts, caps, broadcast switch) must be literal in the compose
   file. `enforcer/docker-compose.phala.yml` does this; only `ENFORCER_TOKEN` is an encrypted env.
   The spec's "measured code" paragraph should say "compose file, including its literal config".
3. **Memo form.** A CBOR byte string shows as hex on CCDScan (Q5); a text string would be readable.
   The spec left this open ("exact form to be confirmed"). Not changed.
4. **The spec does not pin the bytes of the quote signature.** Chosen: a Concordium account message
   signature (web-sdk `signMessage`, which hashes address || 8 zero bytes || message) over the 32 raw
   bytes of `quote_id`. The same choice should apply to `mandate_signature` later.
5. **"Exactly `required_proof`" needs a date.** "Age 18+" is a `dob` range whose upper bound depends
   on the day. Chosen: the mandate's `not_before` (UTC date), same shape as web-sdk `addMinimumAge`,
   so the statement is a pure function of the mandate.
6. **Concordium has a newer proof protocol** (`VerifiablePresentationV1`, wallet API
   `requestVerifiablePresentationV1`) that needs an on-chain anchor transaction per request. We use
   `requestVerifiablePresentation` with a raw challenge. Both support account credentials.
7. **dstack v0.6.5 was released on 16 Nov 2026**, after the prompt's v0.6.4. The simulator is built
   from v0.6.4 as asked. Phala's offered OS images are checked at deploy time.
8. **web-sdk 12 does not expose `GetBlockItems`** (Q6), although the gRPC API has it. Pinned to
   exactly 12.0.2 (18 Nov), with a test that checks the installed version.
9. **Prompt detail:** `buildAccountSigner({0: {1: seedHex}})` hands the seed to the SDK as a hex
   string. The enforcer instead implements `AccountSigner` inside the key object (credential 0,
   key 1), so the seed never leaves it as a string. Same signatures.
10. **Restart during a purchase.** The spec says that after a restart the enforcer can only
    rebroadcast the same payment. In run 1 the in-flight purchase is in memory only and is lost on
    restart (the signed payment just expires after `exec_window_s`). Persisting it is build-week work.
11. **web-sdk 12.0.2's transaction hash is wrong** (no block-item kind byte; Q2). Fixed in the
    enforcer. **Upstream fix prepared 18 Nov, not pushed:** branch
    `fix/account-transaction-hash-kind-byte` in `out/upstream/concordium-node-sdk-js`. It changes one
    line in each of `AccountTransactionV0.ts` and `AccountTransactionV1.ts` (`serialize` becomes
    `serializeBlockItem`) and adds tests, including our real testnet transaction `a4c7bc6a…`.
    Upstream's own V0 test pinned the wrong hash (`a86a51b1…`, i.e. without the kind byte). Their
    transaction tests: 137 pass with the fix. With the fix reverted, exactly the 5 new or changed
    hash tests fail. PR text is in `out/upstream/PR.md`, with the patch next to it. V1 is fixed by
    the same rule but not checked against a real sponsored transaction.
12. **Sponsored transactions** (node 10, `accountTransactionV1`) exist on testnet now. The spec's
    payment is a plain v0 transfer, and the verifier rejects anything else. If sponsored payments
    are ever wanted, the hash, signature and check-9 rules differ.
13. **Phala Onchain KMS is mainnet-only (Ethereum or Base).** Not a conflict with "testnet only",
    which is about Concordium, but it costs real gas. Decided: Base.
14. **Spec v1.2 vs what Phala deploys (Q7).** v1.2 names `PolicyChanged` events and app epochs.
    Phala's Base `DstackApp` (v2) has neither: `app_epoch` is always 0, and there is no on-chain
    key rotation short of a new app. The history is still public through
    `ComposeHashAdded`/`Removed`. The spec text should say so, and the verifier should read those
    events, not `PolicyChanged`.
15. **Phala's `KmsAuth` is upgradeable by Phala** (owner `0x3926…a663`). At boot the KMS asks
    `KmsAuth`, which asks our app contract. `disableUpgrades()` on our app doesn't constrain
    `KmsAuth`. That's one more trust assumption to name in the README.
16. **Wallet display schema.** The mandate is signed in the browser wallet with
    `signMessage(account, { data: <mandate_id hex>, schema: "HiAAAAA=" })` (a 32-byte array
    schema). The wallet signs the raw 32 bytes (checked in the wallet source) and shows them as hex.
    web-sdk 12.0.2's `deserializeTypeValue` ignores trailing bytes, so a display schema doesn't by
    itself show that the data is exactly 32 bytes. Harmless here, because verifiers check the
    signature over exactly the 32 id bytes. A plain-string call (`signMessage(account, "<hex>")`)
    signs the text instead and fails verification (tested).
17. **`/attest` is now bearer-only** (spec v1.2: no public attest route), and it still refuses
    purchases the enforcer didn't build. `/keys` now includes `app_compose`, so anyone can check
    sha256(app_compose) = compose_hash and read the literal policy config. On the simulator the two
    don't match because its Info is canned; check on Phala.
18. **Age cutoff on a leap day (21 Nov).** v1.2 says "cutoff from `not_before` (UTC date)" but not
    how 29 February works. The code used to add the day first and then take the years off, so on
    not_before 2026-02-28 someone born 2008-02-29 already passed. It now takes the years off first,
    then adds one day: upper (exclusive) = (not_before date minus N years) plus 1 day. A 29 Feb
    birthday turns 18 on 1 March in a non-leap year. Every other date gives the same upper as
    before (fixture: 20081126, unchanged). Added to `docs/spec-v1.2.md` as a one-line clarification (21 Nov).
19. **Fixture addresses are placeholders on purpose (21 Nov).** `fixtures/mandate.example.json`
    (principal `35G83k…`, spending `3Cn4s3…`, control `3LJ1gL…`, shop `3ToxVd…`) feeds
    `vectors.json` and the tests, so changing it would change every vector ID. The proof page now
    overlays spending, control and merchants from the git-ignored `out/accounts.json`; the
    principal still comes from the connected wallet. `make-fixtures.ts` builds the purchase
    mandate from real addresses separately.
20. **Product renamed to Sayso (21 Nov), user-facing text only.** Unchanged: the `mandate` object
    and its fields, the `mandate/v1/...` domains, `@mandate/*` packages, vectors. Also unchanged,
    by decision (21 Nov): the image and CVM name `mandate-enforcer`
    (`docs/phala-deploy.md`), the `mandate-verify` CLI name, and the vectors' description string.

21. **`phala@1.2.9` doesn't start (2 Dec).** Fresh install, Node 24: `ERR_PACKAGE_PATH_NOT_EXPORTED:
    Package subpath './ed25519' is not defined by "exports"` in `@noble/curves`. 1.2.9 pins `@noble/curves`
    2.4.0 but imports `@noble/curves/ed25519` (the 1.x path; 2.x exports `./ed25519.js`). `1.2.8` works and
    has every flag the runbook uses. Runbook and MORNING now say `phala@1.2.8`. Worth reporting upstream.
22. **Badge registration without the hosted builder (2 Dec).** The registry `<12802,0>` embeds its schema,
    so `scripts/prepare-badge.ts` builds the `register` parameter locally (no address sent to the hosted
    MCP). A node-side dry run (`invokeContract` as PRINCIPAL) of the built parameter succeeds, 2120 energy.
    `agentOf` as a view call at a past block gives owner, status, revocation and metadata hash, which is
    what check 3 needs.

## Spike 4. Registering an agent badge on testnet (CIS-8004)

Status: ANSWERED read-only (18 Nov). Registering needs a human: it is a testnet transaction from
`PRINCIPAL`, and the card needs a public URL.

**Sources.** Concordium docs (mainnet pages only, no testnet values):
<https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/index.html>, `cis-8004.html`,
`mcp-service.html`, `agent-card.html`, `concordium-badge.html`, `indexer.html`. Testnet values
come from the hosted MCP server (`https://agent-registry-mcp.concordium.com/mcp`, `/healthz` =
`{"ok":true,"version":"0.1.0"}`) and were **cross-checked on our own testnet node**
(`scripts/spike4-readback.ts`, output in `out/spikes/spike4-readback.json`).

**Testnet facts.**

| What | Value | How checked |
|---|---|---|
| CIS-8004 Agent Registry | `<12802,0>`, name `init_CIS-8004` | MCP `contract_info` + `GetInstanceInfo` on our node |
| Module ref | `0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb` | both |
| Contract owner / admin | owner `3dt3UMPz…13hhB` (instance), admin `3whdieGH…vajR8` (MCP `contract_info`, not re-read by us) | owner: node; admin: MCP |
| CIS-8 key registry | `<12801,0>` | MCP |
| Entrypoints | 22, incl. `register`, `setAgentURI`, `agentOf`, `revoke`, `transfer`, `upgrade` | node |
| CAIP-2 chain id | `ccd:4221332d34e1694168c2a0c0b3fd0f27` (first 32 hex of the testnet genesis hash) | MCP `check_badge` "expected.chain" |
| Agents so far | token ids up to 1253 (17 Nov 23:22 UTC) | MCP `recent_registrations` |

**Pitfall:** every MCP tool takes `network` and it **defaults to `mainnet`**. Always pass
`"network": "testnet"`. The Base58 token address (`token_address` tool) has no network in it;
only the CAIP-19 form below names the chain.

**What it costs (real testnet transactions, read from our node).**

| Tx | Entrypoint | Energy | Fee | CCD sent |
|---|---|---|---|---|
| `f274c964…` | `register` (minted token 1253) | 2,432 | 18.653692 CCD | 0 |
| `fdd82196…` | `register` (minted token 1252) | 2,442 | 18.696474 CCD | 0 |
| `525206e3…` | `setAgentURI` (token 1253, pin the badged card) | 1,816 | 13.928908 CCD | 0 |

So there's no registration fee, only the transaction fee: about **19 CCD to register plus about 14 CCD
to pin the final card**, so roughly 33 CCD of testnet CCD from `PRINCIPAL`.

**What ID we get.** `register` mints a CIS-2 NFT to the sender with a sequential u64 `token_id`.
The transaction's own events carry it: the CIS-2 Mint event `fe 08 <u64 LE>` (for example
`fe08e504000000000000…` = 1253), followed by the CIS-8004 `Registered` event (tag 240).
`spike4-readback.ts --tx <hash>` prints `minted_token_id`. From the token id:

- badge / token address (Base58Check of `0x02 || ULEB128(12802) || ULEB128(0) || token_id u64 LE`),
  for example token 1253 = `JyP9YD4TswwGeC8X8An8Z` (MCP `token_address`);
- **canonical, network-qualified ID (CAIP-19):**
  `ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:<badge>`. This is what goes in `mandate.agent`.
  The receipt library accepts any string there today, and the fixture has a placeholder; tightening
  that is build week.

**Verification (spec check 3)**, as the badge docs and `check_badge` do it: parse the badge, call
`agentOf(token_id)` on `<12802,0>` (owner, status `Active`, `agent_uri`, `metadata_hash`), fetch
`agent_uri`, and require SHA-256(raw body) = `metadata_hash`. Our check adds "owner = the mandate's
principal, as of the reservation block", plus the bundled card bytes from the receipt instead of a
live fetch. Real example: token 1253 passes all of `check_badge`'s checks. Its `metadata_hash`
changed from `2c5e4b0f…` at `register` to `7498c8fc…` after `setAgentURI`, which shows the two-step
flow: a card without the badge first, then the card with the badge.

**Steps for us (build week, or when you want the badge).** Owner = `PRINCIPAL`, so check 3's "owned by
the principal" holds.

1. MCP `build_agent_card` with `network: "testnet"`, `name`, `description`,
   `owner_account: <PRINCIPAL>`, `agent_uri: <public URL>`, `token_id: null`. It returns the card
   JSON and its SHA-256.
2. Host those exact bytes at `agent_uri` (any static host that serves the bytes unchanged; the hash
   is over the raw response body). **Decision for you:** where. A public repo, GitHub Pages or a gist
   all need a push or an upload.
3. MCP `build_register` with `network: "testnet"`, `sender: <PRINCIPAL>`, `agent_uri`,
   `metadata_hash_hex`. It returns `{ hex, schema_json }` (the MCP holds no keys).
4. **You** send it: `concordium-client contract update 12802 --entrypoint register
   --parameter-binary register.bin --energy 4000 --sender <PRINCIPAL> --grpc-ip
   grpc.testnet.concordium.com --grpc-port 20000 --secure` (`register.bin` = the hex as bytes),
   or the browser wallet's contract-update request. The exact `concordium-client` flags are from
   memory: check `concordium-client contract update --help` first. About 19 CCD.
5. `spike4-readback.ts --tx <hash>` gives the token id. MCP `token_address` gives the badge.
6. MCP `build_agent_card` again with `token_id` (or `build_agent_badge` on the hosted card), host the
   new bytes, then `build_set_agent_uri` (`token_id`, new `metadata_hash_hex`, `sender`), and you
   send it like step 4 with `--entrypoint setAgentURI`. About 14 CCD.
7. MCP `check_badge` with `network: "testnet"`, `id: <badge>`: expect `badge_valid: true`.

Not tried: the CIS-8 binding and `external_reference`. The `build_register` description says the
Cis10 `external_reference` variant "currently rejects on the live DevNet/TestNet deployments", so
leave it out.

## Readback results (read-only, real testnet data)

`scripts/spike-readback.ts`, run 17 Nov 2026 ~04:55 UTC against `grpc.testnet.concordium.com:20000`
(node 10.0.11). CCDScan's public API (`api-ccdscan.testnet.concordium.com/api/graphql`) was used only to
find recent transaction hashes; every fact below was read from the node. Full output:
`out/spikes/readback.json` (git-ignored). Scanning blocks blindly instead hit HTTP 429 rate limits.

| Kind | Tx hash | Height | Local hash = node | web-sdk hash = node | Signed with | Sender keys at block | Sig verifies at block |
|---|---|---|---|---|---|---|---|
| RegisterData | `fcc2f4957bdf187db1a6aee1a36b90593daa835b2e87df0945b0dc91f9c4ceeb` | 50916347 | yes | no | 0:0 | 0:{0}, t=1 | yes |
| RegisterData | `904a7550899b55cac3408f1904c5c15e11875aedc6d3e63e497b01225b52044e` | 50916344 | yes | no | 0:0 | 0:{0}, t=1 | yes |
| RegisterData | `3c14744e69bb0396887007bc77861ed615abfa2db1b8387eb1874d68b37579d5` | 50916341 | yes | no | 0:0 | 0:{0}, t=1 | yes |
| Transfer | `d4f73d90197b4e14b36607a6562e6fe1a2a13c1ee1c81cd3263e3397ee426a83` | 50915038 | yes | no | 0:0 | 0:{0}, t=1 | yes |
| Transfer | `49064215495465ff40f07462828e70defbefd1f5c5a1e66f54b7c3eaa6b60624` | 50903570 | yes | no | 0:0, 0:1 | 0:{0,1,2}, t=2 | yes |
| Transfer with memo | `647884db5f0e154f516f278fb88d03eeaae574a41697bf9f7a43e146038f4fd8` | 50903434 | yes | no | 0:0 | 0:{0}, t=1 | yes |
| Transfer | `bea44b4817dd15393aecf1203f56ff37fe01b8b69c32d3e25b9faf62bb36e31d` | 50901726 | yes | no | 0:0, 0:1 | 0:{0,1,2}, t=2 | yes |

Plus `a4c7bc6af7d8066f6fbabda8a9dcd6e851b96e7a7f291143717c4ecd35cff30a` (RegisterData), kept as the
regression fixture.

Expiry seen on these transactions: wallets set expiry about 5 minutes after inclusion (294 to 298 s);
two RegisterData senders used about 1 hour. Nothing yet on how short an expiry still lands (Q4).

The memo transfer above carries the memo `3562…3730` (32 ASCII hex characters, not CBOR), so other
apps also put raw strings in memos. CCDScan will show it as hex, like ours (Q5).

To look any of these up by hand, paste the hash into the search box on https://testnet.ccdscan.io.

## Phase 3: enforcer on the simulator

- Simulator built from source in Docker (a Linux container, so the unix socket works from Windows):
  `simulator/Dockerfile`, Dstack-TEE/dstack tag v0.6.4 = commit
  `bb800914f9578ce772917909d2218ff5ae39d1f3`, package `dstack-guest-agent-simulator` (what
  `sdk/simulator/build.sh` builds). There is no prebuilt simulator release (no `simulator-v*` tags),
  and `phala simulator start` was not used: it is marked UNSTABLE and its v1 support is unknown.
- `/v1/Version` returns `{"version":"0.6.4","rev":"git:bb800914f9578ce77291"}`. `/v0/Version` also
  answers. `/v1/<unknown>` returns 404.
- `/v1/GetKey` JSON: `key` and `public_key` hex (32 bytes each for ed25519), `signature_chain` with
  two 65-byte hex links, `root_epoch`, `app_epoch`. Both key self-checks pass.
- `/v1/Attest` returns a MessagePack V1 `VersionedAttestation`: `platform.kind = "tdx"`,
  `platform.data = {quote, event_log}`, `stack.kind = "dstack"`,
  `stack.data = {report_data, runtime_events, config}`. Byte fields are MessagePack arrays of
  integers, not `bin`. The TDX quote is v4 (tee_type 0x81) and carries our 64-byte report data at
  offset 568; the verifier now checks that too (the quote signature is not verified yet).
- `report_data` maximum is 64 bytes (guest-api-v1.md, "Attestation"). Ours is SHA-512, exactly 64.
- Simulator identity: app_id `5bb4ff9a3837357f19dc176407a5709c62eb6c56`, app_name `guest-agent`.
  `scripts/make-update-keys.ts` refuses keys from it unless `--allow-simulator-keys`.

## Other spec spike rows

| Spec row | Status | Where |
|---|---|---|
| ID proof with our own 32-byte challenge | PARTIAL (code ready) | Q1 |
| Identity verifier run locally | PARTIAL (compose file ready) | Q1 |
| Which key signed a payment | ANSWERED | Q6 |
| Memo size | ANSWERED: 66 bytes (v1.2 text form; was 34) | Q5 |
| Memo on token (PLT) transfers | Not in this run (Tier 3) | |
| State at a past block | ANSWERED: public node keeps full history | Q6 |
| Stable agent ID | ANSWERED read-only (registering needs a human) | Spike 4 |
| 60 s payment expiry | BLOCKED | Q4 |
| Proof tied to an account | PARTIAL | Q1 |
| Sign, hash, reserve, then broadcast | PARTIAL | Q2, Q3 |
| Two enclave keys, two accounts | PARTIAL (simulator) | Q3 |
| Per-purchase attestation | PARTIAL (simulator) | Q3 |
| Allow-list history | ANSWERED from docs and source | Q7 |

## Hardening notes for later

- `CONTROL` keeps the owner's key at index 0 in this run. Removing it so the enclave control key is
  the only key is a later hardening step.
- Full attestation verification in the verifier: TDX quote signature and collateral (Intel PCS or a
  PCCS), RTMR3 event-log replay to the compose hash, OS image measurement. Use `dstack-verifier`
  (Dstack-TEE/dstack, release `verifier-v0.6.5`) or its wasm build (`verifier-wasm-v0.1.0`).
- `GetKey` signature chain: implemented in `verifier/src/keychain.ts` (link 0 recovers the app root
  key, link 1 recovers the KMS root key; low-S enforced). It reproduces the spec's link-0 test vector
  exactly, and verifies the simulator's chains (app root `02818494…`, KMS root `0321529e…`). Still to
  do: pin the real KMS root key as the anchor, and wire the check into `check-payment`. For Phala's
  Base KMS the anchor is `02a335ae…7af721` (`KmsAuth.kmsInfo()`, Q7; `check-dstack-app.ts` prints it).
- Persist the in-flight purchase so a restarted enforcer can only rebroadcast the same payment.
