# Morning: what needs you

Written overnight on 17 Nov 2026. Each section is one STOP from the run-1 prompt. Do them in order.
Nothing here was broadcast to the chain overnight.

All commands run from the repo root (`C:\Users\kkoci\Documents\concordium\mandate`) in Git Bash unless noted.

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
