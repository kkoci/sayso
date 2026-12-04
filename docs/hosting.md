# Hosting Sayso for judges

A judge must be able to run the core flow alone, from a public URL. This runbook puts the app on a
public host. The enforcer stays on Phala (`docs/phala-deploy.md`): it is the only part that holds a
key or signs a payment, so it is the only part that needs a TEE.

```
judge's browser ──HTTPS──> Render: "sayso" (one Docker service)        Phala CVM: the enforcer
                           ├─ the frontend (web/app/dist)              (TDX, keys from dstack)
                           ├─ the app server + the shop "Cellar & Co"  ──HTTPS + bearer──> /spike/purchase
                           └─ a 1 GB disk: sessions, receipts, pool                        /mandates/status, /revoke, /keys
judge's browser ──grpc-web──> grpc.testnet.concordium.com   (the receipt check reads the chain itself)
judge's browser ──HTTPS──> pccs.phala.network, base-rpc.publicnode.com   (checks 10a and 10d)
```

## Why Render, one service

The least setup for you: one Blueprint file (`render.yaml`, already in the repo), one service that
serves both the frontend and the server from the same origin. Same origin means the session cookie
and the live feed (Server-Sent Events) need no CORS, and there is one URL to give judges.

- **Render Starter, $7 a month,** plus a 1 GB disk ($0.25 a month). The free plan has no disk and
  sleeps after 15 minutes idle, so the first judge would wait about a minute, and every restart
  would forget sessions and receipts. Starter doesn't sleep.
- Fly.io and Railway work too, with the same Dockerfile (`web/app/Dockerfile`), but each needs a
  CLI, a volume and more steps.
- A static host for the frontend alone would need the server elsewhere anyway, plus CORS and
  cross-site cookies. One service is simpler.

## What the hosted server does differently

`SAYSO_HOSTED=1` switches the app server from "one person on their own computer" to "anyone with
the link":

- **One session per browser:** a random id in an httpOnly, Secure, SameSite=Lax cookie, set when the
  page loads. Each session has its own permission, feed and agent.
- **Shared receipts:** a receipt link (`/r/<purchase id>`) works for anyone.
- **Payments queue:** the enforcer pays from one account and refuses a second payment in flight.
  The server queues purchases, and the shop shows "Your agent is paying…" meanwhile.
- **Judge mode** (`SAYSO_JUDGE=1`): `/judge` hands each new browser session one permission from a
  pool you signed in advance (see "Judge pool" below).
- **The model's spend guard:** with `AGENT_MODE=llm`, at most 3 model runs per session and 50 a day.
  Past either limit, or if the model API fails, the agent runs the fixed plan. The feed says
  "scripted run" and why. The payments are real either way.
- **The age-proof check (receipt check 2a)** is served by this server at `/api/verify/presentation`,
  so the receipt page works for someone with only a browser. Every other check runs in the browser.

## Environment variables

| Variable | Secret | Value |
|---|---|---|
| `SAYSO_HOSTED` | no | `1` (in `render.yaml`) |
| `SAYSO_JUDGE` | no | `1` (in `render.yaml`) |
| `DATA_DIR` | no | `/var/data`, the disk (in `render.yaml`) |
| `PORT` | no | set by Render; the server listens on it (default 8787) |
| `SAYSO_SPENDING`, `SAYSO_CONTROL`, `SAYSO_SHOP` | no | the three testnet addresses (in `render.yaml`) |
| `ENFORCER_URL` | no | the Phala CVM's public URL, `https://<app-id>-8000.<gateway>/` (from the deploy) |
| `ENFORCER_TOKEN` | **yes** | the same value as in `out/phase5/enforcer.env` |
| `SHOP_KEY_FILE` | no | `/etc/secrets/shop.key` (in `render.yaml`); the file itself is a Render **Secret File** |
| `AGENT_MODE` | no | `llm` (in `render.yaml`); `script` for the fixed plan only |
| `ANTHROPIC_API_KEY` | **yes** | your Claude API key. Read by the SDK from the environment, never logged |
| `AGENT_MODEL` | no | default `claude-opus-5-5` |
| `LLM_RUNS_PER_SESSION`, `LLM_RUNS_PER_DAY` | no | `3` and `50` (in `render.yaml`) |
| `SAYSO_AGENT_BADGE` | no | the badge id that `prepare-badge.ts --token <id>` prints (CAIP-19) |
| `SAYSO_AGENT_CARD_URL` | no | the pinned gist raw URL of the agent card (the badge's `agent_uri`) |
| `SAYSO_ADMIN_TOKEN` | **yes** | the pool upload's bearer token (`out/judge/admin.env`) |
| `SAYSO_SAMPLE_RECEIPTS` | no | comma-separated purchase ids of your own real receipts, shown when the pool is empty |
| `JUDGE_CLAIMS_PER_IP` | no | `3` a day (in `render.yaml`) |
| `CONCORDIUM_NODE` | no | default `grpc.testnet.concordium.com:20000` |
| `SAYSO_INSECURE_COOKIE` | no | `1` only for plain-http testing on your own machine |

## Steps (you run them; Git Bash, repo root)

1. **Push the repo to GitHub** (Render builds from it). The repo has no secrets: `out/` is ignored.
2. **Make the two tokens without printing them:**
   ```sh
   umask 077; mkdir -p out/judge
   printf 'SAYSO_ADMIN_TOKEN=%s\n' "$(openssl rand -hex 24)" > out/judge/admin.env
   ```
   `ENFORCER_TOKEN` already exists in `out/phase5/enforcer.env` (the Phala deploy uses the same value).
3. **Create the service:** Render dashboard → New → Blueprint → pick the repo. Render reads
   `render.yaml` and asks for each `sync: false` value. To paste a token without showing it, copy it
   to the clipboard first:
   ```sh
   cut -d= -f2- out/phase5/enforcer.env | tr -d '\n' | clip     # ENFORCER_TOKEN
   cut -d= -f2- out/judge/admin.env | tr -d '\n' | clip         # SAYSO_ADMIN_TOKEN
   ```
   Leave `SAYSO_SAMPLE_RECEIPTS` empty for now.
4. **Add the SHOP key as a Secret File:** service → Environment → Secret Files → name `shop.key`,
   contents: SHOP's key file (the same file you used for `SHOP_KEY_FILE` locally). The log must say
   `shop key loaded and checked against SHOP on chain`.
5. **Check the start line** in the Render log:
   `[app-server] http://0.0.0.0:<port>  hosted  enforcer=https://…  purchases=token set  shop-key=loaded  agent=llm (guard 3/session, 50/day)  judge=on`
   and `agent-card=loaded sha256 …` (must equal the badge's metadata hash).
6. **Sign and upload the judge pool** (next section).
7. **A full judge run from a clean browser profile** (STATUS.md has the exact list).

## Judge pool

Each judge gets their own permission: wine, up to 50 CCD, a 48-hour window from when you sign
(set `--start` to the submission time if you sign earlier). Per permission you approve three
prompts in the Concordium Browser Wallet: the permission, its age proof, and its Stop. The Stop is
signed now and kept by the server, so a judge can press "Stop my agent" without a wallet. It stops
only that judge's permission.

```sh
cd scripts
pnpm exec tsx make-judge-pool.ts --enforcer https://<cvm-url>/ --agent "<SAYSO_AGENT_BADGE>"
# opens nothing itself: open http://127.0.0.1:5174/pool, sign 10 x 3 prompts; it waits and counts
set -a; . ../out/judge/admin.env; set +a
pnpm exec tsx make-judge-pool.ts --upload https://<your-service>.onrender.com
```

The local server checks every signed permission (identity, both signatures, the accounts, and the
Phala enforcer's keys) before it's added to `out/judge/pool.json`. The hosted server checks them all
again on upload. When 3 are left, the server log says
`[judge] 3 judge permissions left in the pool`. The `/judge` page says it plainly to judges and
links to the sample receipts. To add more, run the two commands again.

What a judge can't do, by design: "Allow this once" needs a fresh signature from the owner's
wallet, so in judge mode it explains that. Judges with the Concordium Browser Wallet on testnet can
do every step themselves from `/` ("Bring your own wallet").

## Costs and limits to know

- **Testnet CCD:** a judge run pays 30 CCD from SPENDING to SHOP, both your accounts, plus fees.
  The over-limit Barolo is refused, so nothing more. Ten judges spend about 300 CCD from SPENDING;
  move it back from SHOP if needed. A bring-your-own-wallet judge can spend up to their own cap
  (at most 100 CCD per purchase, the enforcer's hard cap), also from SPENDING to SHOP.
- **Claude:** at most `LLM_RUNS_PER_DAY` runs a day, each at most 8 model turns.
- **An enforcer restart during judging** rebuilds budgets from the chain. Pool permissions share
  one 48-hour window, so after a restart each one counts every payment in that window (it can
  over-count, never under-count). A judge would then see more spent than they did and be refused
  sooner. Nothing extra can be paid.
