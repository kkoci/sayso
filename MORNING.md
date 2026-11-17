# Morning: what needs you

Written overnight on 17 Nov 2026. Each section is one STOP from the run-1 prompt.
Nothing was broadcast to any chain overnight, and nothing was deployed.

All commands run from the repo root (`C:\Users\kkoci\Documents\concordium\mandate`) in Git Bash unless noted.

## Where things stand

| Phase | State |
|---|---|
| 0 scaffold | done |
| 1 receipt library | done, 58 tests, vectors in `packages/receipt/vectors.json` |
| 2 identity proof | code done (page + `check-identity`), needs your wallet clicks: **STOP 1** |
| 3 enforcer on simulator | done: simulator built from dstack v0.6.4 in Docker, enforcer runs against it |
| 4 payment path | code done and tested offline (dry run, verifier negatives); live run needs **STOP 2 to 4** |
| 5 Phala | researched (Q7 answered from docs + contract source); deploy needs **STOP 2** and **STOP 5** |

Read `SPIKES.md` Q9 first: four findings change things (web-sdk 12.0.2 computes the wrong
transaction hash, already fixed; public `/attest`; env vars not measured on Phala; memo display).

## Decisions I need from you (short answers are fine)

1. **KMS for the Phala app.** Default `--kms phala` (Cloud KMS) keeps the allowed-compose-hash list
   in Phala's backend with no public history. `--kms base` (or `ethereum`) puts it in a per-app
   `DstackApp` contract whose every change is a public event. The spec wants public history, so I
   recommend **Base**. It needs an EVM wallet with a little ETH on Base **mainnet** (no testnet
   option in Phala's docs) and its private key passed to `phala deploy --private-key` once.
2. **Where the enforcer image lives.** Phala must pull it. Options: a **public** GHCR image
   (simplest; the code becomes visible, which verification wants eventually anyway), or a private
   registry with pull credentials given to Phala. The repo itself stays private either way.
3. **Simulator keys on real accounts:** I assumed **no** (phase 4 runs with the Phala keys, as the
   prompt says). Say so if you want a simulator-key dry run on testnet first.

---

## STOP 1: Phase 2, identity proof (wallet clicks)

Goal: one proof from `PRINCIPAL` that must pass, and two proofs that must fail
(`PRINCIPAL_B` on the same mandate, and a wrong challenge).

You need: Concordium Browser Wallet on **testnet**, with both `PRINCIPAL` and `PRINCIPAL_B` in it,
and each account backed by a testnet identity (the proof needs a date of birth and country of
residence on the identity; age 18+ and country `GB` are the fixture's requirement, see step 4).

1. Start the page:
   ```sh
   pnpm --filter @mandate/proof-test dev
   ```
   Open http://127.0.0.1:5173 in the browser that has the wallet.

2. Click **Connect wallet**. Approve in the wallet. In the wallet, select `PRINCIPAL` first.
   The line under the button must say `on testnet`.

3. Click **Use connected account as principal**. Check `principal_account` in the box is `PRINCIPAL`.

4. If your testnet identity is not resident in `GB`, edit `"country_in": ["GB"]` in the box to your
   identity's country (two letters) before locking. Leave `min_age` at 18.

5. Click **Lock mandate**, then **Download m.json**. Move it to `out/identity/m.json`
   (create the folder).

6. Click **Request proof (challenge = mandate_id)**. In the wallet popup, pick the **`PRINCIPAL`**
   account's credential and approve. Click **Download proof JSON**, save as
   `out/identity/p-principal.json`.

7. Click **Request proof (challenge = mandate_id)** again. This time pick **`PRINCIPAL_B`** in the
   wallet popup (switch accounts in the popup or in the wallet first, do not reload the page).
   Download, save as `out/identity/p-principal-b.json`.

8. Click **Negative test: proof with a different challenge**, pick `PRINCIPAL`, download, save as
   `out/identity/p-wrong-challenge.json`.

9. Run the checks:
   ```sh
   cd verifier
   pnpm verify check-identity --mandate ../out/identity/m.json --proof ../out/identity/p-principal.json
   pnpm verify check-identity --mandate ../out/identity/m.json --proof ../out/identity/p-principal-b.json
   pnpm verify check-identity --mandate ../out/identity/m.json --proof ../out/identity/p-wrong-challenge.json
   ```
   Expected: `AUTHORISED`, then `NOT_AUTHORISED (check 2c)`, then `NOT_AUTHORISED (check 2b)`.

10. Optional, the spec's "Concordium's own verifier service, run locally": start Docker Desktop, then
    ```sh
    docker compose -f verifier/docker-compose.web3id-verifier.yml up -d
    ```
    and repeat step 9 with `--verifier-url http://127.0.0.1:8080` added to each command.

11. Tell me the three outputs (or just say "done", the files are in `out/identity/`).
    The proofs contain no private data beyond what the statement proves, but `out/` is git-ignored anyway.

If the wallet popup refuses the request, or offers only an "identity" proof and no account to pick,
copy the exact message. That is the case the prompt says to stop on, and I'll write it up.

---

## STOP 2: Phase 5, deploy the enforcer on Phala (needed before phase 4, which uses the Phala keys)

Answer decisions 1 and 2 above first. Then:

1. Log in to Phala (interactive, so run it with the `!` prefix in this session):
   ```
   ! npx phala@1.2.7 login
   ```
2. Tell me "logged in". I will then, without sending any chain transaction:
   - run `npx phala os-images` and pick a dstack OS image **0.6.3 or newer** (if none is offered,
     I stop and tell you what is),
   - build the enforcer image and push it to the registry you chose (for GHCR I need
     `! gh auth refresh -s write:packages` from you once),
   - render `out/phase5/docker-compose.yml` with the image digest and your three addresses
     (`scripts/render-phala-compose.ts`), and log its compose hash,
   - show you the exact `phala deploy` command before running it.
3. Give me the three addresses: `SPENDING`, `CONTROL`, `SHOP` (and `PRINCIPAL` for the mandate).
4. If you chose Base: the deploy needs your EVM key once (`--private-key`). Run that one command
   yourself with `!` so the key never passes through me; I'll print it with a placeholder.
5. Pick a bearer token for the purchase route and keep it out of the chat:
   ```
   ! openssl rand -hex 24 > out/phase5/enforcer-token && echo saved
   ```

---

## STOP 3: Phase 4 step 1, add the enclave keys to SPENDING and CONTROL

Needs the deployed enforcer's URL from STOP 2. Nothing here touches your wallet files.

1. I run (read-only; it reads your current key 0 from chain and refuses simulator keys):
   ```sh
   cd scripts
   pnpm exec tsx make-update-keys.ts --enforcer https://<enforcer-url>/ --spending <SPENDING> --control <CONTROL>
   ```
   It writes `out/phase4/update-keys-spending.json` and `out/phase4/update-keys-control.json`
   (key 0 = your existing key, key 1 = enclave key, threshold 1) and prints two
   `concordium-client account update-keys ... --credId ... --sender ... --secure` commands.
2. **You** run the two printed commands with `concordium-client` (it will ask for your key
   password). Check that key 0 in each file is the key you expect before confirming.
3. Say "keys updated". I then run, read-only:
   ```sh
   pnpm exec tsx check-account-keys.ts --enforcer https://<enforcer-url>/ --spending <SPENDING> --control <CONTROL>
   ```
   and log the result (block hash, keys, thresholds) in SPIKES.md.

---

## STOP 4: Phase 4 steps 2 to 6, the live purchase and the negative tests

1. Export **only the SHOP test key** from your wallet to a file, for example
   `C:\Users\kkoci\mandate-secrets\shop-key.json` (outside the repo). Tell me the path. I load it
   only inside `scripts/sign-quote.ts` to sign, never print it, and the script checks the signature
   against SHOP's on-chain keys.
2. Make sure SPENDING holds a few CCD (each purchase is at most 1 CCD, plus fees) and CONTROL holds
   about 1 CCD for `RegisterData` fees.
3. Then I run, in order (the quote expires 5 minutes after it is made):
   ```sh
   cd scripts
   pnpm exec tsx make-fixtures.ts --enforcer https://<url>/ --principal <PRINCIPAL> --spending <SPENDING> --control <CONTROL> --shop <SHOP> --amount 100000
   pnpm exec tsx sign-quote.ts --quote ../out/phase4/quote-<id>.json --shop <SHOP> --key-file <path>
   ENFORCER_TOKEN=$(cat ../out/phase5/enforcer-token) pnpm exec tsx purchase.ts --enforcer https://<url>/ --mandate ../out/phase4/mandate.json --quote ../out/phase4/quote-<id>.json --sig ../out/phase4/quote-<id>.sig.json --dry-run
   ```
   then the same `purchase.ts` command **without `--dry-run`**. That one sends two testnet
   transactions (reservation, then payment of 0.1 CCD to SHOP). I will ask you before running it.
4. Verify and run the negatives:
   ```sh
   cd verifier
   pnpm verify check-payment --receipt ../out/phase4/purchase-<id>.json          # AUTHORISED
   ```
   - swapped quote: I make a second quote, you let me sign it with the SHOP key, I swap it into the
     receipt → expect `NOT_AUTHORISED (check 6)`,
   - edited amount → expect `NOT_AUTHORISED (check 6)`,
   - unrelated transfer: **you** send 0.1 CCD from SPENDING to SHOP with your recovery key (key 0),
     with any memo, and give me the transaction hash. I point a copy of the receipt at it →
     expect `NOT_AUTHORISED (check 8)`.
5. For Q4 (shortest expiry that works) I repeat the purchase with mandates of 45, 30 and 20 s
   `exec_window_s`, if you are happy to spend a few more testnet CCD.

---

## STOP 5: Phase 5, keys across restart and redeploy

1. I record `/keys` (both public keys, compose hash, app id, OS image, epochs).
2. Restart the CVM (`npx phala cvms restart <id>`), record `/keys` again. Expect: same keys.
3. Redeploy under the **same app** with a changed env var **value** (`phala deploy --cvm-id <id> -e ...`).
   Per Phala's docs this does **not** change the compose hash. Record compose hash and keys.
4. Redeploy under the same app with a harmless **compose-file** change (for example a comment-free
   extra label). This gives a second compose hash. With Onchain KMS it needs a new
   `addComposeHash` from your EVM wallet (again a `!` command you run). Record both compose
   hashes and the keys. This is the "same key across upgrades" case the per-purchase attestation
   exists for.

---

## Already running locally (you can stop it)

- `docker compose -f enforcer/docker-compose.sim.yml ps`: dstack simulator + enforcer on
  `127.0.0.1:8000` (simulator keys, broadcasting off).
- Stop with `docker compose -f enforcer/docker-compose.sim.yml down`.
