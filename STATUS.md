# Status (1 Dec 2026)

1. **UI works** end to end on screen: give permission (wallet signs + proves age), agent at work, Stop, over-limit ask, the shop, "Was this allowed?" with Try to tamper, Copy link, and `?demo=split`. Screenshots: `docs/screens/`.
2. **Real:** the identity check before a permission is accepted, Stop (principal's wallet signature, checked by the enforcer against on-chain keys), budget and money (from the enforcer), the shop's `requireMandate()`, and the receipt verifier (the real `mandate-verify` code, running in the browser against testnet over grpc-web; only the zero-knowledge check 2a goes to the local server).
3. **Not real / DEMO_:** `DEMO_PREVIEW` (`?preview=1`, sample data, ribbon on screen, used for the screenshots). The agent is a scripted runner, not an LLM. "Allow this once" (2-of-2) is disabled with a tooltip: not built.
4. **Blocked:** a real purchase, so a real receipt. It needs the enclave key on SPENDING (STOP 2 and 3) and the SHOP key file (STOP 4.1). Until then the feed can't show "Bought…", and "Yes. It was allowed." only appears on the sample receipt.
5. **One decision for you:** money is shown as **CCD**, not £ (spec v1.2 "Demo units" vs the brief; see D2 below). 132 tests pass, typecheck and lint clean. Nothing broadcast, pushed or deployed; no wallet file opened.

Written from the repo (git log, code, tests), not from memory. **done / partly / not started**, with the
evidence. Rows marked *(this run)* changed today.

## Part A: where we are

| Item | State | Evidence |
|---|---|---|
| Mandate contract on testnet | **not started** | No contract source in the repo. The reservation is `RegisterData(purchase_id ‖ tx_hash)` from CONTROL (`enforcer/src/purchase.ts`). |
| Enforcer: reserve | **partly** *(this run)* | Stand-in on chain as before, plus a running budget: spent + reserved + amount must fit `cap` (`enforcer/src/policy.ts` `Budget`, commit 63b092c). In memory: a restart forgets it. |
| Enforcer: sign | **done** | `buildPayment` with the enclave spend key at index 1, hashed locally first (`concordium.ts`, commit fcc7b81). |
| Enforcer: settle / release | **partly** *(this run)* | Budget only: settle when the payment finalizes, release only if the payment was never sent (never on a timeout). No contract to settle on. |
| Enforcer: `/keys`, `/attest` | **done** | `enforcer/src/server.ts`; `/attest` bearer-only and only for its own purchases (commit 66272bf). New: `GET /mandates/:id`, `POST /revoke`. |
| Real end-to-end testnet purchase | **not started** | No payment hash in the repo or `out/`. Needs MORNING.md STOP 2, 3 and 4. |
| Agent (LLM via MCP) | **not started** | The app's agent is a scripted runner in `web/app/server/app.ts` (`/api/agent/buy`): it checks the shop, asks over the limit, asks the shop's gate, then calls the enforcer. No LLM, no MCP. |
| Agent badge | **partly** (research only) | SPIKES "Spike 4". Not registered; verifier check 3 not built. The receipt's "To this agent" row says "Registry: not checked yet" under Show proof. |
| 2-of-2 escalation over the cap | **not started** | `POST /api/agent/allow` answers 501. The over-limit ask itself is real: the agent asks instead of trying, and "Not this time" is recorded in the feed. |
| Revocation (Stop) | **partly** *(this run)* | Real at the enforcer: the principal signs `Sayso: stop permission <mandate_id>` in the wallet; `/revoke` checks it against the principal's keys on chain; reservations stop at once. Not on chain (no contract), in memory. Tests: enforcer "Stop: a revocation signed by the principal…", app "Stop flow". |
| Merchant verification / `requireMandate()` | **done** *(this run)* | `verifier/src/merchant.ts`: identity (checks 1, 2a–2d), shop listed, category, price, running total, chain-time window, not stopped. 6 tests in `verifier/test/receipt.test.ts`. The shop page calls it for real (`/api/shop/checkout`). |
| Adversarial: expired | **done** | Enforcer against chain time (test "expiry is checked against chain time"); verifier check 5; `requireMandate` test "expired permission". |
| Adversarial: revoked | **partly** *(this run)* | Enforcer refuses after Stop (403) and the shop gate refuses; tested. Verifier check 7 "not revoked at reservation" needs the contract. |
| Adversarial: wrong signature | **done** | Quote (enforcer), mandate (check 1), payment (check 9), Stop (enforcer + app tests). |
| Adversarial: replay | **partly** | Swapped quote fails check 6, unrelated transfer fails check 8. A repeated `purchase_id` is only refused on chain once a contract exists. |
| Adversarial: overspend | **done** *(this run)* | Test "40 then 40 on a 50 cap, the second is refused and nothing is sent". |
| Adversarial: concurrent 40 + 40 on 50 | **done** *(this run)* | Test "concurrent 40 + 40 on a 50 cap: exactly one goes through" (one 200, the other 409 in-flight or 422 over cap). |
| Phala deploy | **not started** (prepared) | `docs/phala-deploy.md` never run: no `out/phase5/docker-compose.yml`, no CVM URL, no Base tx. |
| Receipt verifier (`mandate-verify`) | **partly**, browser **yes** *(this run)* | Runs 1, 2a–2d, 4, 5, 6, 7 (stand-in), 8, 9, 10 (report data only). Not run: 3 (badge), 10's Intel quote signature and compose-hash replay, 11. **In the browser:** every check except 2a, against testnet over grpc-web (smoke run today read real accounts and blocks from the page). **2a** (the zero-knowledge proof) uses web-sdk's wasm build, which I did not get into the browser bundle this run: the page calls the local server's `POST /api/verify/presentation` for it and checks what comes back itself. |
| Clock source | **fixed** *(this run)* | Was `Date.now()`. Now the last finalized block's slot time (`chain.chainTime()`), test both ways, README line. Commit 5b45d3e. |
| D1 + leap-day line | **already in** | D1 decided 21 Nov. Leap-day line at `docs/spec-v1.2.md` line 94 (commit e6e803b). |

## Part B: the app (`web/app`)

| Screen | State | Real or not |
|---|---|---|
| Give permission `/` | done | Real wallet calls (same as proof-test): sign `mandate_id`, then the age proof with challenge = `mandate_id`. The server runs `checkIdentity` before accepting. Needs the enforcer's `/keys` (spend key, compose hash) to build the mandate; without it the screen says "The payment service isn't running on this computer." Parser: deterministic, asks "How much can it spend?" etc. |
| Agent at work `/live` | done | Feed over SSE from the server. Money from the enforcer's `/mandates/:id`; if it can't be reached the figure is "–" with a plain note, never a made-up number. Stop is the real revocation; after it the screen goes grey and the next attempt shows as "Blocked". |
| Over your limit (modal) | done | Real ask. "Allow this once" disabled with a tooltip (2-of-2 not built). |
| The shop `/shop` | done | "Unknown bot" is a real request with no permission, refused by `requireMandate()`. Our agent's ticks are the same call with the permission. "Agent pays" is the click that buys. Ticks arrive 250 ms apart. |
| Was this allowed? `/r/:id`, `/check` | done | Real verifier in the browser. Try to tamper: "Change the price" (fails check 6) or "Change the seal" (fails check 10, the mockup's ending). Copy link. Rows that rest on a check that never ran say "Not checked", not green. |
| `?demo=split` | done | Sayso left 55%, shop right 45%; the over-limit modal covers only the Sayso half. |
| `DEMO_PREVIEW` (`?preview=1`) | DEMO | Sample data, no server, no wallet. Ribbon "Preview with sample data. Nothing here is real." on every screen. The receipt check still runs the real verifier code on `verifier/src/sample.ts` (throwaway keys, in-memory chain; its 2a is a stand-in). Used for `docs/screens/`. Not for the video. |

States in plain English: loading "Checking with the network…", empty "Nothing yet tonight.", errors such as
"The wallet didn't answer. Try again." Technical reasons go to the server log only. Keyboard: every control
is a real button or input, focus ring visible, the modal takes focus, the disabled "Allow" stays focusable so
its tooltip can be read. Colours meet AA (muted text 5.9:1 on the background).

Tests added this run: parser (5), verdict on a good and two tampered receipts plus a network failure (4),
Stop through the server (2) and in the UI (2), `requireMandate` (6), `checkReceipt` (4), enforcer budget/Stop
(4), chain clock (1). Total 132.

### Decisions for you

- **D2. Money label: CCD, not £.** The brief says "£30 of £50" and bans "CCD" from the main screens; spec v1.2
  "Demo units" says use the token that actually moves and never "£30" with CCD underneath. I followed the
  spec. The label is one constant (`web/app/src/lib/money.ts`, `UNIT`); a PLT test stablecoin would make "£"
  honest.
- **D3. Age only, no country.** The screen promises "Shops learn you're over 18. Never your name.", so new
  permissions ask for `min_age: 18` only (as `scripts/make-fixtures.ts` already did). The receipt says
  "Over 18." Add `country_in` back if you want "living in the UK".
- **D4. Per-purchase hard cap raised from 1 to 50 CCD** (`MAX_MICRO_CCD`), so the demo prices (30, 18, 80
  against a 50 limit) work. Testnet only; the mandate's own cap is still the binding one.
- Explorer links use `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=<hash>`. Not clicked
  against a real transaction yet (there isn't one). Check it once after the first purchase.

## Tomorrow, one step at a time

All from the repo root in Git Bash. Nothing here sends a transaction until step 9.

1. Start Docker Desktop, then rebuild the local enforcer (it has new routes):
   `docker compose -f enforcer/docker-compose.sim.yml up -d --build`. Check: `curl http://127.0.0.1:8000/keys`.
2. In a second terminal: `pnpm --filter @mandate/app server`. It prints `enforcer=… purchases=no token shop-key=not loaded`; that's expected for now.
3. In a third terminal: `pnpm --filter @mandate/app dev`, then open http://127.0.0.1:5174 in the browser with the Concordium Wallet on **testnet**.
4. Click **Connect wallet**, pick `PRINCIPAL`. Leave the sentence as it is, click **Approve in your wallet**, approve both popups (the permission, then the age proof). You should land on "Agent at work" with "Started looking". This also finishes STOP 1's goal with the real wallet. If it says something else, copy the sentence on screen and the server terminal's last line to me.
5. Open http://127.0.0.1:5174/shop. Expect "Sorry, we can't sell to you" for the unknown bot, and three ticks for your agent after a few seconds.
6. Back on `/live`, click **Stop my agent** and approve in the wallet. The screen should go grey within seconds. On `/shop`, click **Agent tries to pay**: the shop refuses, and the feed on `/live` shows "Tried to buy … Blocked. You stopped your agent".
7. Tell me D2 (CCD or a stablecoin) and D3 (age only, or age and country).
8. Do MORNING.md STOP 2 and STOP 3 (Phala deploy, enclave keys on SPENDING and CONTROL).
9. Do STOP 4.1 (SHOP key file outside the repo), then restart step 2 with `ENFORCER_URL=https://<cvm>/ ENFORCER_TOKEN=… SHOP_KEY_FILE=<path> pnpm --filter @mandate/app server`. Give a new permission (step 4), then on `/?demo=split` click **Agent pays 30 CCD**: this is the first real purchase. Click **Receipt** in the feed; expect "Yes. It was allowed." with the agent row noting the registry check isn't built.
10. Record the video on `/?demo=split`, ending on the receipt with **Try to tamper → Change the seal**.
