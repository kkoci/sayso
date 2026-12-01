# Status (1 Dec 2026)

<!-- SUMMARY: filled in at the end of the run -->

Written from the repo (git log, code, tests), not from memory. **done / partly / not started**, with the
evidence.

## Part A: where we are

| Item | State | Evidence |
|---|---|---|
| Mandate contract on testnet | **not started** | No contract source in the repo. README: "the reservation is a `RegisterData` stand-in". `enforcer/src/purchase.ts` step 4 sends `RegisterData(purchase_id ‖ tx_hash)` from CONTROL instead of `reserve`. |
| Enforcer: reserve | **partly** | Stand-in only: `RegisterData` from CONTROL, waited to finalization before the payment is sent (`purchase.ts`, `runPurchase`). No cap ledger yet (`spentAndReserved` never passed). |
| Enforcer: sign | **done** | `buildPayment` signs with the enclave spend key at index 1, hashes locally first (`concordium.ts`, commit fcc7b81). Tested: "dry run builds a payment signed by the spend key at index 1". |
| Enforcer: settle / release | **not started** | No contract, so nothing to settle or release. No code. |
| Enforcer: `/keys`, `/attest` | **done** | `enforcer/src/server.ts`. `/attest` bearer-only and only for purchases it built (commit 66272bf). Tested in `enforcer/test/enforcer.test.ts`. |
| Real end-to-end testnet purchase | **not started** | No receipt or payment hash anywhere in the repo or `out/`. MORNING.md STOP 2 (Phala), STOP 3 (key update) and STOP 4 (live purchase) are all still open. The only testnet txs are the read-only spike ones (SPIKES.md "Readback results"). |
| Agent (LLM via MCP) | **not started** | No agent code, no MCP server, no LLM calls in the repo. |
| Agent badge | **partly** (research only) | SPIKES.md "Spike 4": registry `<12802,0>`, cost ~33 CCD, not registered. Verifier check 3 not implemented (`verifier/src/payment.ts` header). |
| 2-of-2 escalation over the cap | **not started** | No code. Spec v1.2 "Not in v1.2" lists over-cap approval as a stretch. |
| Revocation (Stop) | **not started** | No `revoke` anywhere in code (`git grep -i revoke` is empty outside docs). |
| Merchant verification / `requireMandate()` | **not started** | No shop-side code. The building blocks exist: `checkIdentity` (verifier) and `quoteFitsMandate` (receipt). |
| Adversarial: expired | **partly** | Enforcer refuses via `quoteFitsMandate` (`time: mandate expired`), now against chain time (test "expiry is checked against chain time"). Verifier check 5 at reservation time. |
| Adversarial: revoked | **not started** | No revocation exists. |
| Adversarial: wrong signature | **done** | Enforcer: "rejects a quote signed by a key that is not on the shop account". Verifier: check 1 and check 9 tests in `verifier/test/payment.test.ts`. |
| Adversarial: replay | **partly** | Verifier rejects a swapped quote (check 6) and an unrelated transfer (check 8). No contract, so a repeated `purchase_id` is not refused on chain. |
| Adversarial: overspend | **partly** | Per-purchase cap only (run-1 cap 1 CCD, `per_item_cap`). No running total against `cap`. |
| Adversarial: concurrent £40 + £40 on £50 | **partly** | The enforcer refuses a second purchase while one is in flight (`inFlight` flag, 409) and while SPENDING has a non-final tx. No cumulative cap, so two sequential 40s would both pass. |
| Phala deploy | **not started** (prepared) | `docs/phala-deploy.md` was never run: no `out/phase5/docker-compose.yml`, no CVM URL, no Base tx in SPIKES or MORNING. MORNING.md STOP 2 still open. |
| Receipt verifier (`mandate-verify`) | **partly** | `check-payment` runs checks 1 (signature only), 4, 5, 6, 7 (stand-in), 8, 9, 10 (report data only, no TDX quote/collateral check). `check-identity` runs 1 and 2a–2d. Not run: 3 (badge), 10's quote signature and compose-hash replay, 11 (status). **Browser:** not yet; it uses `node:crypto`, `Buffer` and the Node gRPC client. The public testnet node answers grpc-web with CORS (probed today), so everything except 2a can run in a browser; 2a (zero-knowledge proof check) uses web-sdk's wasm build. |
| Clock source | **fixed today** | Was `Date.now()` (`runPurchase`, `opts.now ?? Date.now`). Now `chain.chainTime()` = slot time of the last finalized block. Test: "expiry is checked against chain time, not the host clock" (both directions). README line added. Commit 5b45d3e. |
| D1 + leap-day line | **already in** | D1 decided 21 Nov (MORNING.md "Decisions"). Leap-day line is in `docs/spec-v1.2.md` line 94 (commit e6e803b, from SPIKES Q9 #18). |

Also open from before: STOP 1 (identity proof with the wallet) stopped at step 1.3, so there is no real
identity proof file in `out/identity/` yet.
