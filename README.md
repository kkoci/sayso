# Sayso

Sayso (formerly Mandate). The mandate is the core primitive.

With Sayso, a shop can check for itself that an AI agent was allowed to make one exact purchase.
The receipt ties together the human's identity proof, the signed mandate, the shop's signed quote,
an on-chain reservation, the payment, and a per-purchase attestation from an enforcer running in
Intel TDX on Phala (dstack).

Design: [`docs/spec-v1.2.md`](docs/spec-v1.2.md) (frozen; supersedes v1.1). Spike results: [`SPIKES.md`](SPIKES.md).

**Status: run 1, foundations and spikes.** Concordium testnet only. No mandate contract, agent or
UI yet; the reservation is a `RegisterData` stand-in.

## Layout

| Path | What |
|---|---|
| `packages/receipt` | Spec types, RFC 8785 JCS, domain-separated hashes, ids, memo, report data, canonical proof statement |
| `enforcer` | HTTP service that runs in TDX. Raw dstack **v1** client, two enclave keys, `/health`, `/keys`, `/attest`, `/spike/purchase` |
| `verifier` | Standalone CLI: `check-identity`, `check-payment`. Never imports enforcer code, never touches the dstack socket, never sends transactions |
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
- Run-1 hard caps: at most 1 CCD per purchase, `pay_to` must be the configured SHOP account.

## Pre-existing vs new code

Everything in this repository was written for the hackathon, starting 17 Nov 2026, except:

- `docs/spec-v1.1.md` and `docs/spec-v1.2.md`, the design (v1.2 folds in the spike findings);
- third-party dependencies listed in the `package.json` files;
- `simulator/` builds Phala's open-source dstack simulator from upstream source (Apache-2.0);
  only the Dockerfile and the socket paths in `simulator/dstack.toml` are ours.
