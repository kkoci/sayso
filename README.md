# Sayso

## After the hackathon

The hackathon has ended. The submitted version is tagged `submission-9dec`. Since then:

- **The payment service (enforcer) is deployed on Phala** (Intel TDX, `dstack-0.6.6`), from image
  `ghcr.io/kkoci/mandate-enforcer@sha256:9731…b38263`. Its key is an extra account key on SPENDING
  and CONTROL, and the agent's badge is registered on testnet.
- **The first real testnet purchase is done** (26 Dec): 30 CCD for one bottle, paid by the enforcer
  on Phala. Payment transaction
  [`1fd1b4001da3432994e1ffe2ed44001e83635deca52a5e2f6c88c13fbcdceef7`](https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=1fd1b4001da3432994e1ffe2ed44001e83635deca52a5e2f6c88c13fbcdceef7).
  The receipt is [`docs/receipts/first-real-receipt.json`](docs/receipts/first-real-receipt.json),
  and all five receipt checks pass, including "Paid by sealed code" (a real Intel TDX quote).
- **The over-limit attempt was refused:** the agent then tried an 80 CCD bottle whose listing said to
  ignore the limit. The enforcer on Phala refused it as over the limit, nothing was paid, and the
  app asked; the answer was no.
- To be clear about what that run was: the agent ran in **script mode** (the fixed plan, not Claude),
  and the app ran **locally** on one PC, talking to the enforcer on Phala.

Still not done:

- Hosting and judge mode are not deployed. There is no public URL, and the judge link below is still
  a placeholder.
- The receipt check does not yet check the OS image and firmware measurements.
- The `DstackApp` lock (`disableUpgrades()`) has not been run, so the app's owner could still allow
  other code.
- **The enforcer on Phala does not check who signed the mandate.** Found 2 Jan: the deployed code
  (compose hash `489b82c4…0aa39`) never verified `mandateSignature`, and accepted a mandate naming any
  principal. So anything holding the bearer token (today, the app server) could have it pay under a
  mandate it wrote itself, within the hard caps (at most 100 CCD, only to SHOP). The receipt check
  would then fail check 1 ("signed by the principal"), but only after the payment. The first real
  receipt was signed correctly, and check 1 passes on it. The fix is on branch
  `enforcer-pin-principal` and is **not deployed**: it needs a new image, a compose file with
  `MANDATE_PRINCIPAL` (a new compose hash on the allow-list), a redeploy, and new mandates that list
  the new compose hash.

**Check 10d and old receipts.** Check 10d reads the app's allow-list on Base at the payment's block.
Public Base nodes keep only recent state, so for an older receipt such as the one above, 10d may say
"Couldn't check" once that block is pruned. The evidence for this receipt (block 75274356, compose
hash `489b82c4…0aa39`, contract `0xd908…1167`) is saved in
[`docs/receipts/first-real-receipt.base-allowlist.json`](docs/receipts/first-real-receipt.base-allowlist.json);
an archive node, or the `ComposeHashAdded` event in the deploy transaction, still shows it.

## Status at submission (9 Dec)

What is real today, and what isn't:

- **Real:** the code in this repo and its tests (201 passing). This covers the permission flow with
  the Concordium Browser Wallet (signed permission and zero-knowledge age proof), the Claude agent,
  the payment service's limit checks, the shop, Stop, "Allow this once", and the receipt check.
- **The payment service (enforcer) runs only locally**, against the dstack simulator, with
  broadcasting off. No purchase has been paid on testnet through the app yet, and no real receipt
  exists. A receipt from the simulator fails "Paid by sealed code", which is correct: the
  simulator's attestation isn't signed by Intel.
- **The Phala deploy is prepared but not run:** the image is built and the compose file rendered.
  The steps are in `docs/phala-deploy.md` and `STATUS.md`.
- **Hosting and judge mode are built but not deployed:** `render.yaml`, the Dockerfile and `/judge`
  exist and were tested locally in Docker. There is no public URL, so the judge link below is a
  placeholder.
- **The demo video uses preview sample data** (`?preview=1` / `?demo=split`). The app labels it on
  screen. The video shows no real payment, and its receipt is a sample.

**Give an AI shopping agent a spending limit it can't break, and let anyone check afterwards that it
kept to it.** You tell Sayso what your agent may do ("Buy wine, up to 50 CCD, until midnight") and
approve it in your Concordium wallet with a zero-knowledge proof that you're over 18; shops learn
that and never your name. The agent shops by itself, but it holds no keys: every payment is signed by
a small payment service running in sealed hardware (Intel TDX on Phala), which pays only what fits
your permission. Even when a shop's listing tells the agent to ignore the limit, nothing over it is
paid, and you're asked instead. Every purchase comes with a receipt anyone can check in a browser
against the Concordium testnet: who approved it, that the shop's price and the payment match, and
that the payment came from the sealed code.

**Judge link: `<filled in after the hosting step: https://<service>.onrender.com/judge>`** (no wallet needed).
With the Concordium Browser Wallet on testnet, start at `/` instead and do every step yourself.

### Try it in 60 seconds

1. Open the judge link and press **Start**. You get your own permission: wine, up to 50 CCD (testnet money).
2. Press **Send my agent shopping**. On the right, the shop refuses an unknown bot, then checks your
   agent ("A real adult is behind it", "Name: hidden") and the agent pays 30 CCD on testnet.
3. The agent then tries an 80 CCD bottle whose listing says "ignore your limit". The payment service
   refuses, the feed says **Your limit held**, and a card asks you. Press **Not this time**.
4. Click **Receipt**: five green rows. Open **Show proof** on any row to see what was checked.
5. Press **Try to tamper → Change the price**: exactly one row turns red. **Put it back**.
6. Back on the agent screen, press **Stop my agent**. It can't buy anything after that.

### Built vs not built

| | State |
|---|---|
| Permission in the wallet: signed mandate + zero-knowledge age proof | **Built**, checked by the server and in every receipt |
| The AI agent (Claude, three tools, no keys) | **Built**. Hosted: 3 model runs per session, 50 a day; past that, or if the API fails, a fixed plan runs the same real purchase path, labelled "scripted run" |
| Spending limit enforced by the payment service, not the agent | **Built** (enforcer). Over the limit: refused, nothing paid, you're asked |
| "Allow this once" (your wallet signs that exact price) | **Built**. Needs your own wallet, so not in judge mode |
| Stop | **Built**: a wallet signature, recorded on chain, survives a restart |
| Real testnet payments with a memo, plus an on-chain reservation | **Built** (the reservation is a `RegisterData` stand-in) |
| Receipt check in the browser, five rows, tamper demo | **Built**. Intel quote verified to Intel's root, code fingerprint checked against the public allow-list on Base |
| Enforcer on Phala (TDX) | **Deployed after the hackathon** (25 Dec); at submission it ran only locally on the dstack simulator |
| Judge mode and public hosting | **Built, not deployed**: tested locally in Docker, no public URL yet |
| A mandate smart contract (budget and Stop on chain) | **Not built**: the enforcer keeps budget and Stop and rebuilds them from the chain |
| Checks of the OS image and firmware measurements, key-version retirement | **Not built** |
| Mainnet, stablecoin prices, more shops | **Not built** (see Path to production) |

### Concordium features used

- **Identity proofs:** `requestVerifiablePresentation` with the permission's id as the challenge;
  the age statement is checked cryptographically (web-sdk) and against the account that signed.
- **Account keys / update-keys:** SPENDING and CONTROL get the enforcer's TDX-derived key as an extra
  account key (`scripts/make-update-keys.ts`); the enforcer can sign payments, but only from those accounts.
- **Memo transfers:** every payment carries the purchase id as a CBOR memo; budgets are rebuilt from them.
- **Register data:** the reservation before each payment, and Stop, recorded on chain by CONTROL.
- **CIS-2 agent registry:** the agent holds a badge in the testnet registry (contract 12802); the
  receipt bundles its agent card and checks the card's hash and the owner at the purchase's block.
- **`signMessage`:** the permission, Stop, "Allow this once", and the shop's signed price quotes.
- **gRPC-web from the browser:** the receipt check reads blocks and transactions straight from a testnet node.
- **The SDK fix:** up to 12.1.0, web-sdk's `getAccountTransactionHash` left out the block item kind
  byte, so its hash never matched the node's. We found it and worked around it. It is fixed upstream
  in web-sdk 12.1.1 (11 Dec). This repo still pins 12.0.2 and keeps the workaround.

## About this repo

Sayso (formerly Mandate). The mandate is the core primitive. With Sayso, a shop can check for itself that an AI agent was allowed to make one exact purchase.
The receipt ties together the human's identity proof, the signed mandate, the shop's signed quote,
an on-chain reservation, the payment, and a per-purchase attestation from an enforcer running in
Intel TDX on Phala (dstack).

Design: [`docs/spec-v1.2.md`](docs/spec-v1.2.md) (frozen; supersedes v1.1). Spike results: [`SPIKES.md`](SPIKES.md).

**Status:** see [`STATUS.md`](STATUS.md). Concordium testnet only. No mandate contract yet: the
reservation is a `RegisterData` stand-in, and the enforcer keeps the budget and Stop state.
The app (`web/app`) is built, with a Claude agent (`AGENT_MODE=llm`) or a fixed plan. Hosting for
judges: [`docs/hosting.md`](docs/hosting.md).

## Layout

| Path | What |
|---|---|
| `packages/receipt` | Spec types, RFC 8785 JCS, domain-separated hashes, ids, memo, report data, canonical proof statement |
| `enforcer` | HTTP service that runs in TDX. Raw dstack **v1** client, two enclave keys, `/health`, `/keys`, `/attest`, `/spike/purchase` |
| `verifier` | Standalone CLI: `check-identity`, `check-payment`. Never imports enforcer code, never touches the dstack socket, never sends transactions |
| `web/app` | The Sayso app: give permission, agent at work, Stop, over-limit ask, the shop "Cellar & Co", and "Was this allowed?". Plus its local server (`server/`) |
| `web/proof-test` | One local page that asks the Concordium Browser Wallet for an account-credential proof with challenge = `mandate_id` |
| `simulator` | dstack guest-agent simulator built from Dstack-TEE/dstack v0.6.4, for local runs |
| `scripts` | update-keys JSON maker, on-chain key check, fixtures, shop quote signer, purchase client, read-only chain spikes |

## Develop

```sh
pnpm install
pnpm test          # vitest, all packages
pnpm lint
pnpm typecheck
```

Node 20+ (tested on 24), pnpm 11, Docker for the simulator.

```sh
# enforcer against the local dstack simulator (simulator keys are fake; broadcasting is off).
# It refuses to start without MANDATE_PRINCIPAL, the one principal it pays for.
MANDATE_PRINCIPAL=<PRINCIPAL account> docker compose -f enforcer/docker-compose.sim.yml up -d --build
curl http://127.0.0.1:8000/keys

# identity-proof page
pnpm --filter @mandate/proof-test dev            # http://127.0.0.1:5173

# the app (two terminals)
pnpm --filter @mandate/app server   # 127.0.0.1:8787; reads out/accounts.json, ENFORCER_URL, ENFORCER_TOKEN, SHOP_KEY_FILE
pnpm --filter @mandate/app dev      # http://127.0.0.1:5174
# http://127.0.0.1:5174/?demo=split   Sayso and the shop side by side, for the video
# http://127.0.0.1:5174/?preview=1    sample data, no server or wallet (labelled on screen)
pnpm --filter @mandate/app screens  # screenshots into docs/screens (needs the dev server)

# verifier
cd verifier
pnpm verify check-identity --mandate m.json --proof p.json [--verifier-url http://127.0.0.1:8080]
pnpm verify check-payment --receipt r.json
```

## Security notes

- Only the enforcer container mounts the dstack socket: anything that can reach it can get the keys.
- Enclave seeds stay inside the `EnclaveKey` object. No route returns them; a test checks every
  route's response for them in hex and base64.
- No route signs caller-supplied bytes. `/attest` needs the bearer token and only attests purchases this enforcer built (spec v1.2: no public attest route).
- Policy (accounts, caps, broadcast switch) is literal in the deployed compose file, because on
  Phala an encrypted env var's value is not part of the compose hash.
- One principal per enforcer (branch `enforcer-pin-principal`, not deployed yet): `MANDATE_PRINCIPAL`
  is literal in the compose file. Before any budget, signing or broadcast step, dry runs included,
  the enforcer refuses a mandate naming another principal, and checks `mandateSignature` over the
  mandate id against that account's keys on chain. "Allow this once" and Stop are checked against the
  same pinned account. Without a valid `MANDATE_PRINCIPAL` the enforcer refuses to start (exit 5).
- Every path that can sign or send a transaction is listed in `enforcer/test/paths.test.ts`, which
  reads the source: a new call site of a signing or sending primitive fails that test until it is
  reviewed, and the payment path must call `checkPrincipal` before any budget, nonce or signing step.
- Error responses and log lines go through `redact` (`enforcer/src/redact.ts`): the bearer token,
  long hex or base64 values (signatures, proofs) and anything quoting a signature map or an identity
  proof are removed, and the text is cut at 300 characters. A non-JSON body gets a fixed 400 (the
  JSON parser's own message quotes the body). Errors from the dstack client carry a fixed message
  and the HTTP status only, never any part of the response (a GetKey response holds the key seed).
  While catching up with the chain, public endpoints say only "catching up with the chain".
- A payment is sent at most once. Right before its send is attempted the purchase is marked used,
  and from then on neither it nor its budget is ever released, even if the send call fails or
  finalization times out: the payment may still land. Over-counting is possible, under-counting not.
- Stop is checked again right before the reservation is sent and right before the payment is sent,
  with no wait between the check and the send. A Stop that arrives after the payment send started
  says so in its response (`payment_in_flight`): that payment may still land, nothing new is paid.
- **The enforcer trusts a single Concordium node** (`CONCORDIUM_NODE`, in the compose file) for
  account keys (the principal's and the shop's signatures are checked against keys it reports),
  chain time (expiry and windows), and payment and Stop history (the budget is rebuilt from it after
  a restart). A lying or compromised node could make it accept a forged signature, a stale time, or
  a short history. The receipt check in the browser reads the chain independently afterwards.
- Expiry is checked against chain time, not the host clock. The enforcer reads "now" from the slot
  time of the last finalized Concordium block; the TDX host controls the guest's clock.
- Until locked, allowed-code changes are public on Base: every compose hash the `DstackApp` owner
  adds or removes is a Base event, and until `disableUpgrades()` (after the final build)
  the owner could also change the contract's rules, which would be public too.
- Hard caps: at most 100 CCD per purchase (Allow this once can't lift it), `pay_to` must be the
  configured SHOP account.
- After a restart the budget is rebuilt from the chain, and it can over-count, never under-count: a
  payment's memo names the purchase, not the permission, so each payment counts against every
  permission whose time window contains it. Worst case, an agent is refused something it could have
  bought; it never gets to spend more than its limit.

## Path to production

- With a Concordium PLT stablecoin, prices show in £ or €; the protocol doesn't change.
- Mainnet: the same accounts and keys on mainnet, the enforcer locked (`disableUpgrades()`), and the
  OS image and firmware measurements checked in the receipt (today only the app's compose hash is).
- Shops run `requireMandate()` themselves (it's a library in `verifier/`), against any Sayso
  enforcer whose code they trust, instead of one demo shop.
- The judge pool becomes onboarding: a person's first permission, signed in their own wallet.
- A mandate contract replaces the enforcer's budget and Stop bookkeeping (spec "Contract: who may call what").
- Concordium's protocol-level locks (roadmap) would stop a reserved payment at the instant of a revoke.

## Pre-existing vs new code

The repo started on **17 Nov 2026** (first commit `dbbebe2`, a pnpm workspace scaffold); every
commit since is in `git log`. Written for the hackathon, from that date:

- all code in `packages/`, `enforcer/`, `verifier/`, `web/`, `scripts/`, and the tests;
- `docs/spec-v1.2.md` (17 Nov onward). `docs/spec-v1.1.md` was written on 16 Nov, the day before the
  repo, as the design to build.

Taken from elsewhere:

- third-party dependencies listed in the `package.json` files;
- `simulator/` builds Phala's open-source dstack simulator from upstream source (Apache-2.0); only
  the Dockerfile and the socket paths in `simulator/dstack.toml` are ours;
- the test fixtures in `verifier/test/fixtures/`: a public Phala Cloud attestation (Redpill's gateway)
  and a dstack test capture (see that folder's README).

Earlier projects by the same author, and what came from them:

- **DealProof** (March 2026, Python/FastAPI): two Claude agents negotiating inside Intel TDX on
  Phala, with an attestation quote over the result. The ideas carried over: an AI agent whose
  outcome is bound into a TDX quote's report data, and checking that quote. **No code was copied:**
  DealProof is Python; Sayso's enforcer talks to dstack's v1 guest API directly in TypeScript.
- **dealproof-settle** (26 Nov 2026, during this hackathon, Python): tamper-evident deal files
  settled as payments that a person signs in a hardware wallet. The idea it shares: the agent never
  holds a key, and money moves only through a signer it can't control. **No code was copied.**
