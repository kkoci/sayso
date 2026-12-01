# Sayso

Sayso (formerly Mandate). The mandate is the core primitive.

With Sayso, a shop can check for itself that an AI agent was allowed to make one exact purchase.
The receipt ties together the human's identity proof, the signed mandate, the shop's signed quote,
an on-chain reservation, the payment, and a per-purchase attestation from an enforcer running in
Intel TDX on Phala (dstack).

Design: [`docs/spec-v1.2.md`](docs/spec-v1.2.md) (frozen; supersedes v1.1). Spike results: [`SPIKES.md`](SPIKES.md).

**Status:** see [`STATUS.md`](STATUS.md). Concordium testnet only. No mandate contract yet: the
reservation is a `RegisterData` stand-in, and the enforcer keeps the budget and Stop state.
The app (`web/app`) is built; the agent in it is scripted, not an LLM.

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
# enforcer against the local dstack simulator (simulator keys are fake; broadcasting is off)
docker compose -f enforcer/docker-compose.sim.yml up -d --build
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

## Security notes for run 1

- Only the enforcer container mounts the dstack socket: anything that can reach it can get the keys.
- Enclave seeds stay inside the `EnclaveKey` object. No route returns them; a test checks every
  route's response for them in hex and base64.
- No route signs caller-supplied bytes. `/attest` needs the bearer token and only attests purchases this enforcer built (spec v1.2: no public attest route).
- Policy (accounts, caps, broadcast switch) is literal in the deployed compose file, because on
  Phala an encrypted env var's value is not part of the compose hash.
- Expiry is checked against chain time, not the host clock. The enforcer reads "now" from the slot
  time of the last finalized Concordium block; the TDX host controls the guest's clock.
- Until locked, allowed-code changes are public on Base: every compose hash the `DstackApp` owner
  adds or removes is a Base event, and until `disableUpgrades()` (Mon 7 Dec, after the final build)
  the owner could also change the contract's rules, which would be public too.
- Hard caps: at most 100 CCD per purchase (Allow this once can't lift it), `pay_to` must be the
  configured SHOP account.
- After a restart the budget is rebuilt from the chain, and it can over-count, never under-count: a
  payment's memo names the purchase, not the permission, so each payment counts against every
  permission whose time window contains it. Worst case, an agent is refused something it could have
  bought; it never gets to spend more than its limit.

## Path to production

- With a Concordium PLT stablecoin, prices show in £ or €; the protocol doesn't change.
- A mandate contract replaces the enforcer's budget and Stop bookkeeping (spec "Contract: who may call what").
- Concordium's protocol-level locks (roadmap) would stop a reserved payment at the instant of a revoke.

## Pre-existing vs new code

Everything in this repository was written for the hackathon, starting 17 Nov 2026, except:

- `docs/spec-v1.1.md` and `docs/spec-v1.2.md`, the design (v1.2 folds in the spike findings);
- third-party dependencies listed in the `package.json` files;
- `simulator/` builds Phala's open-source dstack simulator from upstream source (Apache-2.0);
  only the Dockerfile and the socket paths in `simulator/dstack.toml` are ours.
