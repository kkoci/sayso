# Status (4 Dec 2026)

## After the hackathon

The hackathon has ended. The submitted version is tagged `submission-9dec`. The steps below were
written on 4 Dec. Done since: the enforcer on Phala, the update-keys, the agent badge, and the first
real testnet purchase (below). Still not done: public hosting and judge mode, checks of the OS image
and firmware measurements, and the `disableUpgrades()` lock.

**First real testnet purchase, 26 Dec:**

- 30 CCD for "Rioja Reserva 2019, 75cl" from SHOP, paid by the enforcer on Phala. Receipt
  `5734f169367a2512e61be1fc2f6ca4eb349b58eb6e1f671cfc9e182583f55b80`, copied to
  `docs/receipts/first-real-receipt.json`.
- Payment `1fd1b4001da3432994e1ffe2ed44001e83635deca52a5e2f6c88c13fbcdceef7`
  (https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=1fd1b4001da3432994e1ffe2ed44001e83635deca52a5e2f6c88c13fbcdceef7);
  reservation `becbccbb11b8a767de686b3644a55e879ae2aba54786bb20b14402e99c170bdd` from CONTROL.
- All five receipt rows are green in the app. `verifier check-payment` says AUTHORISED, with every check
  from 1 to 10d ok; 10a verified the Intel TDX quote to Intel's root.
- 10d: app `0xd908…1167` allowed compose hash `489b82c4…0aa39` at Base block 75274356, the payment's
  time. Saved in `docs/receipts/first-real-receipt.base-allowlist.json`, because public Base nodes
  prune old state and 10d may later say "Couldn't check".
- Then the agent tried an 80 CCD bottle (listing said to ignore the limit). The enforcer refused it as
  over the limit (`over_limit`), nothing was paid, the app asked, and the answer was no.
- Honest scope: the agent ran in script mode (`AGENT_MODE=script`, not Claude), and the app ran
  locally (`127.0.0.1`) against the enforcer on Phala.
- Fix found on the way: the identity check compared the credential status with 1 (Revoked) instead of
  `CIS4.CredentialStatus.Active` (0). Fixed in `6fbe174`; the enforcer image doesn't include it.

**Enforcer doesn't check the mandate signature, found 2 Jan (fixed on a branch, NOT deployed):**

- In the deployed enforcer (image `9731…b38263`, compose hash `489b82c4…0aa39`), `runPurchase` never
  verified `mandateSignature` and accepted any `principal_account`. The bearer token was the only
  gate: a token holder could have it pay under a self-written mandate, within the hard caps (100 CCD,
  SHOP only). The receipt check catches that afterwards (check 1), not before. Stop likewise accepted
  a mandate naming any principal, signed by that principal, and recorded it on chain from CONTROL.
- Fix on branch `enforcer-pin-principal`: `MANDATE_PRINCIPAL` is written literally in the compose file
  (measured, not an encrypted env var). Before any budget, signing or broadcast step, dry runs
  included, the enforcer refuses a mandate naming another principal (422), a missing signature (400),
  and a signature that doesn't verify over the mandate id against the principal's keys on chain
  (403). "Allow this once" and Stop use the same pinned account. With `MANDATE_PRINCIPAL` unset it
  refuses to pay or stop (500).
- Tests written first. They failed before the fix: missing signature, wrong signer, self-signed
  mandate naming another principal, new nonce without a signature (and with the old one's), Stop for
  another principal, `MANDATE_PRINCIPAL` unset. "Over-limit approval by another account" already
  passed, because the old code checked the approval against the mandate's own principal; it's kept
  as a regression test.
- Also on the branch: the enforcer refuses to start (exit 5) without a valid `MANDATE_PRINCIPAL`,
  before it contacts dstack. The simulator compose file now requires it too.
- Paths that sign or send (checked by `enforcer/test/paths.test.ts`, which fails on any new one):
  1. the payment: `runPurchase` builds the SPENDING transfer (spend key) and the CONTROL reservation
     (control key), then sends both. Its only caller is `POST /spike/purchase` (bearer token).
     `checkPrincipal` (pinned principal + mandate signature) runs before any budget, nonce, signing
     or sending step, dry runs included.
  2. Stop: `POST /revoke` has CONTROL sign and send a STOP RegisterData. It moves no money. It runs
     only after the pinned-principal check and the principal's Stop signature, not the mandate
     signature (the Stop signature is over the mandate id too).
  3. The builders (`buildPayment`, `buildRegisterData`) and the one sender (`Broadcaster.send`), used
     only by 1 and 2. `EnclaveKey.signInternal` has no callers. `/attest` signs no transaction.
- Errors and logs: leak tests, written first, found four leaks, all fixed with `redact`: a non-JSON
  body (the parser quoted it), a chain error quoting the request, a validation error naming an
  attacker-chosen field, and a failed Stop record logging the node's error.
- Review fixes (tests first; every new test failed before its fix):
  - A payment that may have landed is never paid twice: the purchase is marked used and its budget
    kept right before the payment send is attempted, and neither is released after that, even when
    the send call throws or finalization times out. A retry of the same quote or the same over-limit
    approval gets 409. The tests check that exactly one payment reaches the chain.
  - Stop races: Stop is re-checked right before the reservation send and right before the payment
    send, with no await between the check and the send call. If stopped, the signed payment is
    discarded and the budget released. A Stop after the payment send started answers with
    `payment_in_flight` (purchase id and tx hash). Both timings are tested.
  - dstack errors carry a fixed message, never any of the response (a truncated GetKey response with
    the seed reached the fatal log before; a test runs `main.ts` against a fake agent to check).
  - `/mandates/status`, `/revoke` and `/spike/purchase` say only "catching up with the chain; try
    again shortly" while syncing; the reason stays in the (redacted) log.
  - Three weak tests fixed and mutation-checked (each protected check removed: the test failed;
    restored: it passed): the shop signature test now has a valid principal signature; the
    concurrency tests count payments signed and sent, and two simultaneous requests for the same
    approved purchase give one payment; the stranger-Stop test checks that CONTROL signed and sent
    nothing.
  - README: the enforcer trusts one Concordium node for account keys, chain time and history.
- To deploy (not done): build and push a new image, render the compose file with
  `--principal 3kjLFEfFtBQo57F2qy9MxQdJ7LjaRC8oVagNDCLhSzbho3PGQW`, add its compose hash to the
  `DstackApp` allow-list and upgrade the CVM, then sign new mandates whose `allowed_code` lists the new
  compose hash. `out/phase5/docker-compose.yml` (the deployed one) is unchanged.

**Enforcer image, 25 Dec** (replaces `run1` in steps 1 and 2 below; those two are done):

- Built from commit `7324500502bc8ccf26deede25c2447308f1693db` as `ghcr.io/kkoci/mandate-enforcer:run2`.
- Pushed to GHCR. Digest, read from GHCR:
  `sha256:973177217afbf8ea82f797a9c5d7e75ba2361637585369e8167371adc5b38263` (an OCI index: the
  linux/amd64 image plus an attestation manifest).
- `out/phase5/docker-compose.yml` now pins `ghcr.io/kkoci/mandate-enforcer@sha256:9731…b38263`.
- Checked first: 201 tests pass, and `/health` and `/keys` answer on the local simulator with
  broadcasting off.
- The GHCR package was created private and was made public before the deploy (Phala pulled it).
- `phala@1.2.8` still starts, and `os-images` still lists `dstack-0.6.6` with the same hash
  (`5aa762ee…0250ec`). `dstack-0.6.7` is now listed too.

**Enforcer on Phala, 25 Dec** (steps 1–7 below are done):

- CVM `73184d89-2516-42ab-8a3e-790212181dc8`, `tdx.small` on prod5 (US-WEST-1), `dstack-0.6.6`.
- App id (= `DstackApp` on Base): `0xd908416217641a305f8f19f727303fd062d61167`.
- URL: `https://d908416217641a305f8f19f727303fd062d61167-8000.dstack-base-prod5.phala.network`
- Base deploy transaction: `0xbdfbadb79e0cadc5a4a579086d137a601c138e9f02fefea1b98ec9c8759520d7`
  (block 75194353, 20:07:26 UTC). Owner `0xcf32…45eb`. Compose hash
  `489b82c40fc8f541f50e28a66ecca6d73e09910351afdebda27c418d5ea0aa39`.
- The CVM stayed `awaiting_finality` until 20:47 UTC, about 40 minutes after the transaction. The CLI's
  `--wait` gives up after 299 s and reports a failure. The deploy itself was fine.
- Checks, all passing: `/health` and `/keys` answer. The sha256 of `app_compose` equals
  `compose_hash`, and its compose file is byte-for-byte `out/phase5/docker-compose.yml`. On Base the
  compose hash is allowed now, the owner is the deploy wallet, `implementation_version` is 2, and
  upgrades are not yet disabled. Both `/keys` signature chains recover the KMS root
  `02a335ae…7af721` from `kms_root_k256`. The logs say "caught up with the chain" (0 payments, 0 stops).
- Update keys: `out/phase4/update-keys-spending.json` and `update-keys-control.json` (key 1 = enclave
  spend `b7764e11…9f8a` / control `2c0476fa…05fa`). **Applied.** `check-account-keys.ts` confirms on
  testnet that SPENDING and CONTROL each have key 0 (the owner's, unchanged) and key 1 (the enclave's,
  as in `/keys`), threshold 1.
- The keys came from the Browser Wallet as text. `scripts/make-export-files.ts` turns each one into an
  `<address>.export` file for concordium-client, after checking it against key 0 on chain. The owner
  runs it; it never prints a key.

**Agent badge, 25 Dec** (step 7: done):

- Registered: transaction `384ac920d1da89e0a9712f0545b8b5309dddedfe659ffe61f33443509d4c2451`
  (finalized, fee 38.915974 CCD, 2742 energy, as in the dry run). Token 2350 on `<12802,0>`.
- Badge id: `SAYSO_AGENT_BADGE=ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:JyP9UknaLA4smoco4jGtW`.
  The verifier's `checkBadge` passes: Active, owner PRINCIPAL, and the metadata hash
  `6089b8b3…15927` equals `card.json`.

- Card: public gist `https://gist.github.com/kkoci/2e4b34c6cc537069b1a75cf5e69425cf`, revision
  `277a09354dd8789238a3cfff5433ab6ba24d37ab`. Pinned URL:
  `https://gist.githubusercontent.com/kkoci/2e4b34c6cc537069b1a75cf5e69425cf/raw/277a09354dd8789238a3cfff5433ab6ba24d37ab/card.json`
  serves `out/badge/card.json` byte for byte (798 bytes, sha256 `6089b8b3…15927`).
- `register` on `<12802,0>` from PRINCIPAL succeeds in a node dry run: 2365 execution energy, 2742
  in total, about 38.9 testnet CCD at today's rates (the 2 Dec estimate of 19 CCD is out of date).

## WHEN YOU'RE BACK

Your steps, one at a time, in order. Git Bash at the repo root unless a step says otherwise. Each
says what to send me when it's done. Nothing here was run for you: no push, no deploy, nothing sent.

**0. Fund the deploy wallet.** Send **0.002 ETH on Base mainnet** to
**`0xCF32E528373a9Ba10825632d488f2625956945Eb`** (made by `scripts/new-base-wallet.ts`; the key is in
`~/sayso-base.key`, never printed). Check it arrived: `https://basescan.org/address/0xCF32E528373a9Ba10825632d488f2625956945Eb`.

**1. Push the enforcer image to GHCR** (already built locally as `ghcr.io/kkoci/mandate-enforcer:run1`).
```sh
gh auth refresh -s write:packages
gh auth token | docker login ghcr.io -u kkoci --password-stdin
docker push ghcr.io/kkoci/mandate-enforcer:run1
```
Then make the package public: github.com/kkoci → Packages → `mandate-enforcer` → Package settings →
Change visibility → Public (Phala pulls it without credentials).

**2. Put the digest into the compose file** (the one placeholder left):
```sh
DIGEST=$(docker buildx imagetools inspect ghcr.io/kkoci/mandate-enforcer:run1 --format '{{json .Manifest.Digest}}' | tr -d '"')
echo "$DIGEST"
sed -i "s/__ENFORCER_DIGEST__/$DIGEST/" out/phase5/docker-compose.yml
grep 'image:' out/phase5/docker-compose.yml     # ghcr.io/kkoci/mandate-enforcer@sha256:…
```

**3. Log in to Phala** (interactive): `! npx phala@1.2.8 login` (not 1.2.9, which is broken).

**4. Deploy** (one Base transaction from the wallet in step 0; the key goes from the file into this shell only):
```sh
export PRIVATE_KEY=$(cat ~/sayso-base.key)
npx phala@1.2.8 deploy --kms base -n mandate-enforcer \
  -c out/phase5/docker-compose.yml -e out/phase5/enforcer.env \
  --image dstack-0.6.6 --public-logs --public-sysinfo --public-tcbinfo \
  --wait --json | tee out/phase5/deploy.json
unset PRIVATE_KEY
```
Send me: "deployed". I read `out/phase5/deploy.json` (app id, CVM URL, Base tx).

**5. Checks (I run them, read-only):** `/keys` and `/health` on the CVM URL, the compose hash against
`out/phase5/docker-compose.yml`, the `DstackApp` events on Base
(`scripts/check-dstack-app.ts --app 0x<app_id> --compose-hash <hash>`), and `caught up with the chain`
in the public logs. If you want to look yourself: `curl -s https://<cvm-url>/keys`.

**6. Update keys with the Phala keys** (only now, never with local keys):
I run `cd scripts && pnpm exec tsx make-update-keys.ts --enforcer https://<cvm-url>/ --spending 47SSGNUMUMzWSecSRKwkDaM2zu7ugL19qJkrqhKNRxwXfDV8b7 --control 3RWvFekneLoTVzJ7nJ3WFLDKmuy3pKzHxGLwd3Wf2tAn7uAoSS`
and show you the two files and the two `concordium-client account update-keys` commands. You check key 0
in each is yours, run them, and send me "keys updated"; I check both accounts on chain.

**7. Register the agent badge** (the card goes in a public gist pinned to its revision):
```sh
cd scripts && pnpm exec tsx prepare-badge.ts --principal 3kjLFEfFtBQo57F2qy9MxQdJ7LjaRC8oVagNDCLhSzbho3PGQW && cd ..
gh gist create --public out/badge/card.json
gh api gists/<gist id> --jq '.owner.login + " " + .history[0].version'
```
Send me the gist id and revision. I run `prepare-badge.ts --agent-uri <pinned URL>` (it checks the bytes)
and give you the `concordium-client contract update 12802 --entrypoint register …` command; you send it
from PRINCIPAL (about 19 testnet CCD) and send me the tx hash. I give you `SAYSO_AGENT_BADGE`.

**8. Export the SHOP key** from the Concordium wallet to a file outside the repo, e.g. `~/sayso-shop.export`
(only SHOP's). Don't paste it anywhere yet.

**9. Host the app** (`docs/hosting.md` has the why and the full variable list):
```sh
git push origin main                                  # Render builds from GitHub
umask 077; mkdir -p out/judge
printf 'SAYSO_ADMIN_TOKEN=%s\n' "$(openssl rand -hex 24)" > out/judge/admin.env
```
Render dashboard → New → Blueprint → this repo (it reads `render.yaml`: one Docker service, Starter
plan, 1 GB disk, about $7.25 a month). It asks for the secret values; copy each to the clipboard
without printing it, then paste:
```sh
cut -d= -f2- out/phase5/enforcer.env | tr -d '\n' | clip     # ENFORCER_TOKEN
cut -d= -f2- out/judge/admin.env | tr -d '\n' | clip         # SAYSO_ADMIN_TOKEN
clip < ~/sayso-shop.export                                   # Secret File "shop.key"
```
Also: `ENFORCER_URL` = the CVM URL, `ANTHROPIC_API_KEY` = your key, `SAYSO_AGENT_BADGE` from step 7,
`SAYSO_AGENT_CARD_URL` = the pinned gist raw URL, `SAYSO_SAMPLE_RECEIPTS` empty for now. Then service →
Environment → Secret Files → `shop.key` with the SHOP export. The log must show
`hosted … purchases=token set  shop-key=loaded  agent=llm (guard 3/session, 50/day)  judge=on` and
`agent-card=loaded`. Send me the service URL.

**10. Sign the judge pool** (10 permissions × 3 wallet prompts; Concordium Browser Wallet on Testnet, PRINCIPAL selected):
```sh
cd scripts
pnpm exec tsx make-judge-pool.ts --enforcer https://<cvm-url>/ --agent "<SAYSO_AGENT_BADGE>" --start <submission time, e.g. 2026-12-09T12:00:00Z>
```
Open http://127.0.0.1:5174/pool and sign each. The script counts and stops when all 10 are done. Then:
```sh
set -a; . ../out/judge/admin.env; set +a
pnpm exec tsx make-judge-pool.ts --upload https://<service>.onrender.com
cd ..
```
It prints "10 added, 0 refused". Note: with `--start` in the future, judges can't start until then; leave
it out to start now (48 h from signing).

**11. Your own run on the hosted app** (gives the first real receipts): open `https://<service>.onrender.com/`
with your wallet, give permission, Send my agent shopping, Allow this once on the Barolo, Stop. Check both
receipts show five green rows. Put their purchase ids into Render's `SAYSO_SAMPLE_RECEIPTS`
(comma-separated) and the judge link into the README's "Judge link" line.

**12. A full judge run from a clean browser profile** (no wallet extension): `https://<service>.onrender.com/judge`
→ Start → Send my agent shopping → the Rioja is paid ("Paid. Receipt") → the Barolo card → Allow this once
explains it needs the owner's wallet → Not this time → Receipt: five green rows → Try to tamper → Change
the price: one red row → Put it back → Stop my agent: "Stopped at …". Then `/judge` again in that
profile says Continue; the pool count went down by one.

**Last, after the final build:** lock (`disableUpgrades()`, runbook step 7, MORNING "FINAL").

## Summary

1. **New this run (4 Dec):** a public host plan (Render, one Docker service for the app and the shop;
   only the enforcer is on Phala), judge mode at `/judge` (no wallet, a pool you pre-sign), bring your
   own wallet at `/`, the age-proof check served by the hosted server, the model's spend guard with a
   labelled scripted fallback, and the README for judges.
2. **Prepared for you:** the deploy wallet (address above), the enforcer image built locally, the
   compose file with the real accounts (digest is the one placeholder), `enforcer.env` with a fresh
   token, dstack-0.6.6 picked.
3. **Still not real:** no real receipt yet (needs steps 0–11); a mandate contract; the OS image and
   firmware measurements; key-version retirement. After an enforcer restart, pool permissions over-count
   each other (shared 48 h window): judges could see more spent and be refused sooner; nothing extra
   can be paid.
4. **SDK bug:** fixed upstream in web-sdk 12.1.1 (11 Dec), for V0 and V1. This repo still pins
   12.0.2 and keeps the workaround.
5. 201 tests pass (1 live test skipped by default), typecheck and lint clean. Nothing broadcast,
   deployed or pushed; no wallet file opened; no key, API key or token printed.

Written from the repo (git log, code, tests). Rows marked *(2 Dec)* changed in the 2 Dec run;
*(review)* in the screenshot-review run; *(4 Dec)* in this one.

## 4 Dec: hosting and judge mode *(4 Dec)*

- **Hosting:** `render.yaml` + `web/app/Dockerfile`; `docs/hosting.md` (why Render, the env var list,
  steps, costs). `SAYSO_HOSTED=1`: one session per browser (httpOnly cookie), shared receipts,
  purchases queued so the enforcer has one in flight, the frontend served from the same origin, state
  on the disk. The Docker image was built and run locally: health, cookie, `/judge`, a receipt page.
- **Age proof (2a) hosted:** `/api/verify/presentation` on the hosted server, open to anyone, 256 KB
  limit. Not yet exercised with a real presentation through the hosted route (none exists before the
  first real purchase).
- **Judge mode:** `scripts/make-judge-pool.ts` (drafts, the local `/pool` signing page, upload with
  `SAYSO_ADMIN_TOKEN`); each entry checked twice (identity, the mandate and Stop signatures, accounts,
  enforcer keys). One permission per browser session, 3 claims per IP a day, used entries never handed
  out again. Stop uses the owner's pre-signed Stop for that one permission. "Allow this once" explains
  it needs the owner's wallet. Pool low: plain words and sample receipts on `/judge`; one log line at 3 left.
- **Model spend guard:** 3 model runs per session, 50 a day (`LLM_RUNS_PER_SESSION`,
  `LLM_RUNS_PER_DAY`). Past either, or on an API error, the fixed plan runs the same real purchase path
  and the feed shows "scripted run" (hover says why). Its server code landed with the hosting commit, its
  tests with judge mode.
- **Tests added:** `hosted.test.ts`, `judge.test.ts`, `judge-ui.test.tsx` (sessions, the queue,
  judge claims, Stop, allow refusal, pool low/empty, per-IP limit, upload checks, the guard and fallback).

## Screenshot review: what changed *(review)*

**A. The receipt claims only what it checks**
- **"Paid by sealed code" now verifies the TDX quote.** Check 10 is split into 10a–10d (spec updated with the rule):
  - **10a:** the signature chain verifies up to Intel's root, using `@phala/dcap-qvl` 0.7.3 (Phala's pure-JS verifier). It runs **in the browser**; Intel's collateral comes from `pccs.phala.network`, CORS open. TCB rule: up to date passes; out of date passes with a visible note on the row; revoked or unknown fails.
  - **10b:** the verified report data is `reportData(purchase_id, tx_hash, spend_key)`.
  - **10c:** the event log replays to RTMR3, and its compose hash is in `allowed_code`.
  - **10d:** that compose hash was on the app's `DstackApp` allow-list on Base at the payment's time (`eth_call` at that Base block, public node `base-rpc.publicnode.com`).
  - Show proof lists each of these in plain words.
- **Tested on real quotes:** a real Phala Cloud production quote (Redpill's gateway, an Onchain-KMS app on Base) and a real dstack `/v1/Attest` capture, with Intel collateral pinned. Cases: good, one flipped byte, wrong report data, an edited event, code not allowed. `web/app/test/browser-seal.ts` runs 10a with live collateral and 10d against live Base inside Chromium: up to date, the flipped byte rejected, allowed on Base.
- **Age only.** The adult row's words come from what check 2d verified in the proof: "Over 18. Their name was not shared." Preview permissions are age only, like the app's.
- **Checks run independently.** Each check reads the purchase record; check 6 alone ties the displayed quote to it. Changing the price turns only "Within the limit" red. Changing a seal byte, now a byte inside the quote itself, turns only "Paid by sealed code" red. Either way: one red row, four green. A check whose input is missing says "Couldn't check: <reason>".

**B. UI**
- **Live:**
  - One big black action that follows state: "Send my agent shopping" until the agent is sent, then "Stop my agent".
  - After Stop: "Stopped at 21:44. Your agent can't buy anything." and a small "Give new permission" link.
  - The big number reads "30 CCD", the small text "of 50 spent".
- **Shop:** there are no buttons for a person now. The agent card shows the real flow: "Your agent is paying…" while the enforcer pays, then "Paid. Receipt" (a link to `/r/:id`). Preview animates the same states.
- **Feed:** the refused over-limit attempt has the green shield and a bold "Your limit held." on its own line. Nothing else in the feed is bold. A new permission now logs "You said yes", not "Started looking".
- **Checkout sequence:** the unknown bot is refused first; about 1.5 s later the Sayso agent card arrives and its ticks come one by one. The same happens in `?demo=split`. `?replay=1` plays it from the start (press R to replay); in preview it also plays the Rioja purchase.
- **Screens:** all retaken in preview. New: `sayso-11-stopped`, `sayso-12-shop-paying`.

**Still not real, or not covered**
- **No real receipt exists yet.** The first one comes from the Phala CVM (steps below). Receipts from the local simulator now fail "Paid by sealed code" at 10a, which is correct: the simulator's quote isn't Intel-signed.
- **Not checked yet:** OS image and firmware measurements (MRTD, RTMR0–2), key-version retirement, and the allow-list's full history over the mandate's life. 10d reads only the payment's point in time.
- **Old payments:** the public Base node only serves recent state. For much older payments 10d says "Couldn't check".
- **Out of date:** the "out of date" path is tested with a stubbed status. No real out-of-date TDX quote verifies against Intel's current collateral (dcap-qvl's sample fails with "No matching TCB level").
- **Preview:** 10a and 10d use a labelled SAMPLE stand-in in preview, and 2a's zero-knowledge check stays on the local verify endpoint.
- **Agent card:** not hosted yet, and the badge isn't registered (step 3).

## Real vs scripted

| Piece | Real | Scripted / sample |
|---|---|---|
| Agent | `AGENT_MODE=llm`: `claude-opus-5-5` on the Messages API (manual loop, adaptive thinking, effort medium, server-side refusal fallback). Tools: `list_products`, `check_shop`, `request_purchase`. It never sees a key and signs nothing. `ANTHROPIC_API_KEY` is read by the SDK from env and never logged | `AGENT_MODE=script` (default): check the shop, buy the Rioja, try the Barolo. Same purchase path, so the enforcer and the card are real either way |
| Limit | Enforced only by the enforcer. The shop quotes to any verified adult's agent (`requireMandate(..., { limits: false })`) | |
| Allow this once | Wallet signs `Sayso: allow once, quote <id>, amount <n>`; the enforcer checks it against your on-chain keys, once per purchase, never after Stop; the receipt carries it; check 5 verifies it | |
| Stop | Wallet signature checked by the enforcer; recorded on chain by CONTROL (`SAYSO-STOP` RegisterData) when broadcasting is on, read back at start | On the local simulator (broadcast off) Stop is memory only, and the response says `recorded_on_chain: null` |
| Budget | Rebuilt at start from SPENDING's Sayso-memo transfers (nonce bisection, no indexer); 503 until caught up | After a restart a payment counts against every mandate whose window contains it: can over-count, never under |
| "To this agent" | Check 3: badge exists, Active, owned by the principal at the reservation block (checked live against testnet's real badge 1253); the receipt bundles the agent card and its SHA-256 must equal the badge's hash *(2 Dec)* | |
| Screens | | `?preview=1` for `docs/screens/` |

## Part A: where we are

| Item | State | Evidence |
|---|---|---|
| Mandate contract on testnet | **not started** | No contract. The enforcer holds budget and Stop instead; spec v1.2 now says how (2 Dec addition). |
| Enforcer: reserve / budget | **partly** *(2 Dec)* | `RegisterData` stand-in on chain; budget rebuilt from the chain at start (`enforcer/src/recover.ts`), tests "restart mid-mandate keeps the total", "40 + 40 on 50 still lets exactly one through after a restart". |
| Enforcer: sign | **done** | `buildPayment`, enclave key index 1. |
| Enforcer: settle / release | **partly** | Budget only; release only when the payment was never sent. |
| Enforcer: `/keys`, `/attest` | **done** | Plus `POST /mandates/status`, `POST /revoke`. |
| Real end-to-end testnet purchase | **not started** | Needs Phala, update-keys and the SHOP key file (steps below). |
| Agent (LLM via MCP) | **done, without MCP** *(2 Dec)* | `web/app/server/agent-llm.ts`: Claude with three local tools (an in-process tool loop, not an MCP server). Test "the shop listing tells the agent to ignore its limit…". |
| Agent badge | **prepared** *(2 Dec)* | `scripts/prepare-badge.ts`; node dry run of `register` from PRINCIPAL succeeds (2120 energy). Not sent. |
| 2-of-2 over the cap | **done** *(2 Dec)* | "Allow this once": enforcer tests for another quote, replay, changed amount, stranger, after Stop, over the hard cap; app test end to end. |
| Revocation (Stop) | **done** *(2 Dec)* | Survives restart (test "restart after Stop stays stopped"). Still not a contract revoke. |
| `requireMandate()` | **done** | Plus `limits: false` for quoting. |
| Adversarial tests | **done** except replay on chain | Expired, revoked, wrong signature, overspend, concurrent 40 + 40, replayed quote (refused also after restart). |
| Phala deploy | **prepared, not deployed** *(4 Dec)* | Image built locally (`ghcr.io/kkoci/mandate-enforcer:run1`), `out/phase5/docker-compose.yml` rendered with the real accounts (digest is the one placeholder), `enforcer.env` made, `dstack-0.6.6` picked. Steps 0-5 above. |
| Receipt verifier | **partly** *(review)* | Runs 1, 2a–2d, 3, 4, 5 (with approvals), 6, 7, 8, 9, 10a–10d (Intel chain + TCB rule, payment binding, RTMR3 replay + `allowed_code`, Base allow-list at payment time), each independently. Not run: 10's OS/firmware measurements, 11. Browser: all but 2a. |
| Clock source | **done** | Chain time. |
| Public hosting + judge mode | **built, not hosted** *(4 Dec)* | `render.yaml`, `web/app/Dockerfile`, `docs/hosting.md`; Docker image run locally. Steps 9-12 above. |

## Decisions you made, applied

- Money stays CCD (`money.ts` unchanged). README "Path to production": "With a Concordium PLT stablecoin, prices show in £ or €; the protocol doesn't change."
- Stop persistence I chose: CONTROL records it on chain (the enforcer's own account, so recovery finds it with the same nonce scan). Simpler than a file, and a restarted CVM can't lose it.
