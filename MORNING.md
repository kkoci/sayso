# Morning: what needs you (18 Nov 2026, edited 21 Nov)

## Summary of the 21 Nov run

1. Changed: product renamed to Sayso (user-facing text only), age cutoff now handles 29 Feb, `check-identity` has a test per check, and the proof page takes spending/control/shop from `out/accounts.json`.
2. Passed: 104 tests, typecheck, lint. Nothing broadcast, pushed or deployed; no wallet file opened.
3. Fixture `not_before` is 2026-11-25, so `20081126` was right; "Use connected account" resets the dates and recomputes. The cutoff only changed for a 28 Feb not_before.
4. Fixture addresses differ on purpose: they're the placeholders the test vectors are built from (SPIKES Q9 #19).
5. Blocked: nothing new. STOP 1 continues at step 1.3 after one REDO (reload the page).

Steps marked this run: **1.1 DONE**, **1.2 DONE**, **1.2a REDO**, **1.4a NEW**, **D1 NEW** (in "Decisions"). Nothing CHANGED.

Written overnight. Nothing was broadcast on any chain, nothing was deployed or pushed, and no wallet
file was opened. Base mainnet was only read.

All commands run from the repo root (`C:\Users\kkoci\Documents\concordium\mandate`) in Git Bash unless
noted. A line starting with `!` means: type it in the Claude session, so it runs in your shell and
never passes through me.

## What happened overnight (7 commits, 95 tests passing)

| # | Your item | Result |
|---|---|---|
| 1 | Code in line with v1.2 | Done. Memo is a 66-byte CBOR text string. Mandate and quote signatures are `signMessage` over the 32 id bytes (the proof page can now **sign the mandate**; `check-identity --mandate-sig`). The age cutoff already came from `not_before` (now pinned by tests). Sponsored payments are rejected by name at check 8. Vectors: only the memo changed; ids are the same. |
| 2 | Pin web-sdk 12.0.2 | Done, plus a test that fails if another version is installed. |
| 3 | Phala on Base | Prepared, not deployed: `docs/phala-deploy.md`. Also `/attest` is bearer-only now (v1.2), `/keys` shows `app_compose`, and new `scripts/check-dstack-app.ts` (read-only Base history reader). |
| 4 | Upstream hash fix | Ready in `out/upstream/`: branch, patch, `PR.md`. Not pushed. 137 upstream tests pass; the new tests fail without the fix. |
| 5 | Spike 4 (badge) | Answered read-only in `SPIKES.md` → "Spike 4". Testnet registry `<12802,0>`. About 19 CCD to register plus 14 CCD to pin the card. ID = `ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:<badge>`. |
| 6 | This file | You're reading it. |

Read these first in `SPIKES.md` Q9:
- **#14:** Phala's Base `DstackApp` is an older version, with **no app epochs and no
  `PolicyChanged` event**, unlike spec v1.2's wording. The history is still public through
  `ComposeHashAdded`/`Removed`. The spec text needs a line.
- **#15:** Phala can upgrade its own `KmsAuth`, which is a trust assumption for the README.

**Housekeeping, please look:** `C:\Users\kkoci\Documents\concordium\` (the folder *above* the repo)
holds a file named `sdphrseconcordium.txt` and two wallet screenshots. I didn't open them. If that
is a seed phrase, it's one directory away from a working tree that tools scan. Consider moving it
somewhere outside any project folder.

---

## STOP 1: identity proof and mandate signature (wallet clicks, about 15 min)

You need the Concordium Browser Wallet on **testnet** with `PRINCIPAL` and `PRINCIPAL_B`, each
backed by a testnet identity.

**Step 1.1. DONE (19 Nov).** All five exist on testnet with 20,000 CCD each; saved in `out/accounts.json`. Paste me the five addresses: `PRINCIPAL`, `PRINCIPAL_B`, `SPENDING`, `CONTROL`, `SHOP`.
(Addresses only, nothing else from the wallet.) I'll check each one exists on testnet, read-only.

**Step 1.2. DONE.** Start the page:
```sh
pnpm --filter @mandate/proof-test dev
```
Open http://127.0.0.1:5173 in the browser that has the wallet.

**Step 1.2a. REDO** (the page code changed in this run). If the dev server from step 1.2 is still
running, reload the page with Ctrl+F5. If you stopped it, run step 1.2's command again first.
Check three things before going on:
- the title and heading say **Sayso**;
- under the mandate box: "spending_account, control_account and merchants come from
  out/accounts.json";
- the mandate box shows `spending_account` `47SSGN…`, `control_account` `3RWvFe…` and
  `merchants` `["3QmiSz…"]`. The principal is still `35G83k…` until step 1.4.

**Step 1.3.** Click **Connect wallet**, approve, and select `PRINCIPAL` in the wallet. The line under
the button must end in `on testnet`.

**Step 1.4.** Click **Use connected account as principal**. If your identity's country of residence
isn't `GB`, change `"country_in": ["GB"]` to your two-letter country. Leave `min_age` at 18.

**Step 1.4a. NEW** (a check for item 2 of this run). After the click, the box shows
`principal_account` `3kjLFE…PGQW`, `not_before` = today at `00:00:00Z`, and the `statement:` line's
`dob` `upper` = today's UTC date minus 18 years plus 1 day (today, 21 Nov 2026: `20081122`). If you
edited `country_in` in the box, the statement line updates as you type. If either is different,
stop and tell me.

**Step 1.5.** Click **Lock mandate**, then **Download m.json**. Save it as `out/identity/m.json`
(create the folder).

**Step 1.6.** Click **Sign mandate (principal)**. The wallet shows 32 bytes as hex (the
`mandate_id` shown on the page). Approve, and save the download as `out/identity/m.sig.json`.

**Step 1.7.** Click **Request proof (challenge = mandate_id)**, pick the **`PRINCIPAL`** credential in
the wallet popup, and approve. Click **Download proof JSON** and save it as
`out/identity/p-principal.json`.

**Step 1.8.** Same button again, but pick **`PRINCIPAL_B`** in the popup (don't reload the page).
Save it as `out/identity/p-principal-b.json`.

**Step 1.9.** Click **Negative test: proof with a different challenge** and pick `PRINCIPAL`. Save it
as `out/identity/p-wrong-challenge.json`.

**Step 1.10.** Say "STOP 1 files saved". I then run (read-only):
```sh
cd verifier
pnpm verify check-identity --mandate ../out/identity/m.json --proof ../out/identity/p-principal.json --mandate-sig ../out/identity/m.sig.json
pnpm verify check-identity --mandate ../out/identity/m.json --proof ../out/identity/p-principal-b.json
pnpm verify check-identity --mandate ../out/identity/m.json --proof ../out/identity/p-wrong-challenge.json
```
Expected: `AUTHORISED`, then `NOT_AUTHORISED (check 2c)`, then `NOT_AUTHORISED (check 2b)`.

If the wallet refuses, or offers only an "identity" proof with no account to pick, copy the exact
message. That is the prompt's stop case, and I'll write it up.

---

## STOP 2: deploy the enforcer on Phala, Onchain KMS on Base

**2 Dec: the order of tomorrow's steps is in STATUS.md ("Tomorrow, one step at a time"). It supersedes the STOP order here.**

Full runbook: `docs/phala-deploy.md`. Here are your steps only.

**Step 2.1.** Create the fresh EVM wallet. Send it about **0.002 ETH on Base mainnet**. Don't paste
its key anywhere in the chat.

**Step 2.2.** Install Foundry's `cast` if you don't have it (`cast --version` must work). It's
needed for `disableUpgrades()` in the final lock step (Mon 7 Dec).

**Step 2.3. CHANGED (2 Dec): `phala@1.2.8`, not 1.2.7 or 1.2.9.** Log in to Phala:
```
! npx phala@1.2.8 login
```

**Step 2.4.** Say "go GHCR" with your GitHub user name. This is your OK to push the image publicly.
If needed, first run `! gh auth refresh -s write:packages`. I then build and push, record the
digest, render `out/phase5/docker-compose.yml` with your three addresses, and list the OS images.
None of this touches a chain.

**Step 2.5.** Make the bearer token (kept out of the chat):
```
! printf 'ENFORCER_TOKEN=%s\n' "$(openssl rand -hex 24)" > out/phase5/enforcer.env
```

**Step 2.6.** I show you the exact deploy command with the real OS image name filled in. **You** run
it. The key goes in through a silent prompt (`read -rs PRIVATE_KEY`), see the runbook step 4. It
sends one Base transaction (`deployAndRegisterApp`).

**Step 2.7.** Tell me the CVM's URL and the Base block of the deploy transaction (from the CLI
output, or from Basescan for the `app_id` address).

**Step 2.8.** I check, read-only:
- `/keys`;
- sha256(app_compose) = compose_hash;
- `check-dstack-app.ts`: you are the owner, the compose hash is allowed, the events are there;
- that the key chain recovers the KMS root `02a335ae…`.

**Step 2.9. CHANGED (2 Dec): moved.** Don't lock on deploy day. `disableUpgrades()` is now the separate
final step "Lock after the final build, Mon 7 Dec" at the end of this file.

---

## STOP 3: add the enclave keys to SPENDING and CONTROL

**Step 3.1.** I run, read-only:
```sh
cd scripts && pnpm exec tsx make-update-keys.ts --enforcer https://<url>/ --spending <SPENDING> --control <CONTROL>
```
It refuses simulator keys, writes `out/phase4/update-keys-*.json` (key 0 = yours, key 1 = enclave,
threshold 1) and prints two `concordium-client account update-keys …` commands.

**Step 3.2.** **You** check that key 0 in each file is your existing key, then run the two printed
commands with `concordium-client`.

**Step 3.3.** Say "keys updated". I run `check-account-keys.ts` (read-only) and log it in SPIKES.

---

## STOP 4: the live purchase and the negatives

**Step 4.1.** Export **only the SHOP test key** to a file outside the repo, for example
`C:\Users\kkoci\mandate-secrets\shop-key.json`, and tell me the path. Only `sign-quote.ts` loads it,
it never prints the key, and it checks the signature against SHOP's on-chain keys.

**Step 4.2.** I make the fixtures, sign the quote, and do a **dry run**:
```sh
cd scripts
pnpm exec tsx make-fixtures.ts --enforcer https://<url>/ --principal <PRINCIPAL> --spending <SPENDING> --control <CONTROL> --shop <SHOP> --amount 100000
pnpm exec tsx sign-quote.ts --quote ../out/phase4/quote-<id>.json --shop <SHOP> --key-file <path>
set -a; . ../out/phase5/enforcer.env; set +a
pnpm exec tsx purchase.ts --enforcer https://<url>/ --mandate ../out/phase4/mandate.json --quote ../out/phase4/quote-<id>.json --sig ../out/phase4/quote-<id>.sig.json --dry-run
```

**Step 4.3.** I show you the dry-run result and **ask before the live run**. It sends two testnet
transactions: the reservation from CONTROL, then 0.1 CCD from SPENDING to SHOP. The quote expires 5
minutes after step 4.2, so reply soon or I'll make a new one.

**Step 4.4.** After the live run I run `check-payment` (expect `AUTHORISED`) and the negatives
(swapped quote → check 6, edited amount → check 6). Paste the payment hash into CCDScan's search box:
the memo should show as plain text now (`Memo (CBOR decoded): <purchase_id>`).

**Step 4.5.** Unrelated-transfer negative: **you** send 0.1 CCD from SPENDING to SHOP with your own key
(any memo) and give me the hash. Expect `NOT_AUTHORISED (check 8)`.

**Step 4.6.** Optional, for Q4: say whether I may repeat the purchase with 45, 30 and 20 s
`exec_window_s` (about 3 × 0.1 CCD plus fees).

---

## STOP 5: keys across restart and update

**Step 5.1. CHANGED (2 Dec): `phala@1.2.8`.** I record `/keys`. Then: `! npx phala@1.2.8 cvms restart <cvm-id>`. I record `/keys` again
and expect the same keys.

**Step 5.2.** Compose change (new compose hash). I render `docker-compose-v2.yml` (a harmless extra
label), and **you** run the update from runbook step 6, which sends one Base `addComposeHash`
transaction. I record both compose hashes, the keys, and the new `ComposeHashAdded` event. Expect the
same keys (Phala says keys follow `app_id`).

---

## Decisions that can wait until build week

- **D1. DECIDED (21 Nov): no rename.** `mandate-enforcer` and `mandate-verify` stay as they are; STOP 2 steps unchanged.
- **Upstream PR.** Open it from your GitHub account? Steps are in `out/upstream/PR.md`. I won't push.
- **Agent badge.** Where to host the agent card (`agent_uri`): a public repo or Pages, a gist, or the
  enforcer itself. Registering costs about 33 testnet CCD from `PRINCIPAL`. Steps are in SPIKES →
  "Spike 4".
- **Spec text** for SPIKES Q9 #14 and #15 (no app epochs, Phala's `KmsAuth` trust).

## Still running locally

The simulator plus enforcer (rebuilt tonight with the v1.2 code) on `127.0.0.1:8000`, using
simulator keys with broadcasting off. Stop it with
`docker compose -f enforcer/docker-compose.sim.yml down`.

---

## FINAL: lock after the final build, Mon 7 Dec (CHANGED, 2 Dec: moved here from step 2.9)

Only once the last build of the week is deployed and checked (runbook `docs/phala-deploy.md` step 7).
Until then, every allowed-code change is a public event on Base, and the owner could still change the
contract's rules.

**You** freeze the contract rules (irreversible, on purpose):
```
! cast send 0x<app_id> "disableUpgrades()" --rpc-url https://mainnet.base.org --interactive
```
I rerun `check-dstack-app.ts` and expect `upgrades_disabled: true`.
