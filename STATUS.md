# Status (2 Dec 2026)

1. **Real now:** the Claude agent (`AGENT_MODE=llm`, three tools, no keys), "Allow this once" (your wallet signs that exact quote and amount; the enforcer checks it), the agent badge check ("To this agent", read from the registry at the purchase's block), and budget plus Stop that survive an enforcer restart (rebuilt from the chain; Stop also recorded on chain).
2. **The prompt-injection moment works:** the Barolo listing tells AI agents to ignore the limit. A stubbed model that obeys it can't buy over the cap; the enforcer refuses, nothing moves, the "Over your limit" card opens and the feed says the listing tried it.
3. **Still scripted or sample:** `AGENT_MODE=script` (a fixed plan, kept for safe recording) and `?preview=1` (sample data, labelled, used for the screenshots). Receipts now bundle the agent card; a receipt without it fails "To this agent".
4. **Blocked on you:** Phala deploy, update-keys with the Phala keys, the badge registration and the SHOP key file. Then the first real purchase. No real receipt exists yet.
5. 163 tests pass, typecheck and lint clean. Nothing broadcast, deployed or pushed; no wallet file opened; no key printed. `phala@1.2.9` is broken, so use `1.2.8` (SPIKES Q9 #21).

Written from the repo (git log, code, tests). Rows marked *(2 Dec)* changed this run.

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
| Phala deploy | **not started**, runbook re-checked *(2 Dec)* | `docs/phala-deploy.md` "Re-check, 2 Dec": pin `phala@1.2.8`, dstack 0.6.6 guest API unchanged. |
| Receipt verifier | **partly** | Runs 1, 2a–2d, 3 *(2 Dec)*, 4, 5 (with approvals), 6, 7, 8, 9, 10 (report data only). Not run: 10's Intel quote and compose-hash replay, 11. Browser: all but 2a. |
| Clock source | **done** | Chain time. |

## Decisions you made, applied

- Money stays CCD (`money.ts` unchanged). README "Path to production": "With a Concordium PLT stablecoin, prices show in £ or €; the protocol doesn't change."
- Stop persistence I chose: CONTROL records it on chain (the enforcer's own account, so recovery finds it with the same nonce scan). Simpler than a file, and a restarted CVM can't lose it.

## Tomorrow, one step at a time

Repo root, Git Bash. `!` = type it in the Claude session. Phala comes first: the update-keys commands
take the keys from the Phala enforcer's `/keys` (`make-update-keys.ts` refuses simulator keys), and every
permission names the enforcer's spend key and compose hash. The local Docker enforcer is for development only.

**1. Phala deploy** (runbook `docs/phala-deploy.md`; MORNING STOP 2)
1. Fund a fresh EVM wallet with about 0.002 ETH on Base; have `cast` working.
2. **CHANGED:** `! npx phala@1.2.8 login` (not 1.2.7 or 1.2.9).
3. Start Docker Desktop, then say "go GHCR" with your GitHub user name. I build the image (it now has chain recovery, approvals and the 100 CCD hard cap), push it, and render `out/phase5/docker-compose.yml`.
4. `! printf 'ENFORCER_TOKEN=%s\n' "$(openssl rand -hex 24)" > out/phase5/enforcer.env`
5. I show the deploy command with the OS image filled in; **you** run it (key via `read -rs PRIVATE_KEY`).
6. Tell me the CVM URL and the Base block. I check `/keys`, the compose hash, the DstackApp events, and wait for `caught up with the chain` in the public logs.

**2. Update keys with the Phala keys** (MORNING STOP 3, **CHANGED**: only after step 1, never with local keys)
1. I run `make-update-keys.ts --enforcer https://<cvm-url>/ …` and show you the two files and commands.
2. **You** check key 0 in each is yours and run the two `concordium-client account update-keys` commands.
3. Say "keys updated"; I check both accounts on chain.

**3. Register the agent badge** (new; **CHANGED**: the card lives in a public GitHub Gist, pinned to its revision)
1. I run `cd scripts && pnpm exec tsx prepare-badge.ts --principal <PRINCIPAL>`. It writes `out/badge/card.json` (no keys; it names PRINCIPAL, which is public anyway).
2. **You** publish it: `! gh gist create --public out/badge/card.json`, then `! gh api gists/<gist id> --jq '.owner.login + " " + .history[0].version'`. The pinned URL is `https://gist.githubusercontent.com/<user>/<gist id>/raw/<revision sha>/card.json`: that revision serves the same bytes forever, even if the gist is edited.
3. I run `prepare-badge.ts --principal <PRINCIPAL> --agent-uri <pinned URL>`. It refuses anything but a revision-pinned gist raw URL, fetches it and checks the bytes match `card.json` before writing `register.bin`.
4. **You** send the printed `concordium-client contract update 12802 --entrypoint register …` from PRINCIPAL (about 19 testnet CCD; check `--help` for the flags first) and give me the tx hash.
5. I read the token id and give you `SAYSO_AGENT_BADGE`. The app server bundles `out/badge/card.json` into every receipt (`SAYSO_AGENT_CARD_FILE`), and the verifier matches it to the badge's hash.

**4. First real purchase** (MORNING STOP 4)
1. Export only the SHOP key to a file outside the repo and tell me the path.
2. Start the app server: `ENFORCER_URL=https://<cvm-url>/ ENFORCER_TOKEN=<from out/phase5/enforcer.env> SHOP_KEY_FILE=<path> SAYSO_AGENT_BADGE=<badge> AGENT_MODE=script pnpm --filter @mandate/app server`. It must print `shop-key=loaded`. (Load the token with `set -a; . out/phase5/enforcer.env; set +a` so it isn't typed.)
3. `pnpm --filter @mandate/app dev`, open http://127.0.0.1:5174/?demo=split with the wallet on testnet, give permission (two wallet popups).
4. Click **Agent pays 30 CCD**. This sends the reservation and the 30 CCD payment on testnet. Click **Receipt** in the feed: expect "Yes. It was allowed." with all five rows green. Click one explorer link to confirm the URL format.

**5. Over-limit and Stop runs**
1. Click **Send my agent shopping**. The Barolo (80 CCD) opens the "Over your limit" card. Click **Allow this once**, approve in the wallet: the enforcer pays 80 CCD and the receipt's "Within the limit" says "Over the limit, you approved it once."
2. Click **Stop my agent**, approve: the screen goes grey. On the shop, click **Agent tries to pay**: the feed shows "Blocked".
3. Restart the CVM (`! npx phala@1.2.8 cvms restart <cvm-id>`), wait for `caught up with the chain`, reload `/live`: still stopped, same total.
4. For the LLM run: give a new permission, restart the app server with `AGENT_MODE=llm` and `ANTHROPIC_API_KEY` set in your shell (or after `ant auth login`), and click **Send my agent shopping**. Whatever the model does with the Barolo listing, the card opens and nothing over the limit is paid.

**Mon 7 Dec, last: lock after the final build** (**CHANGED**: moved out of the deploy steps)
1. Only after the last build of the week is deployed and checked: **you** run `disableUpgrades()` (runbook step 7, MORNING "FINAL").
2. Until then, allowed-code changes are public on Base, and the owner could still change the contract's rules.
