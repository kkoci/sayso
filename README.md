# Mandate

A shop can check for itself that an AI agent was allowed to make one exact purchase.
The receipt ties together the human's identity proof, the signed mandate, the shop's
signed quote, an on-chain reservation, the payment, and a per-purchase attestation from
an enforcer running in Intel TDX on Phala (dstack).

Design: [`docs/spec-v1.1.md`](docs/spec-v1.1.md) (frozen). Spike results: [`SPIKES.md`](SPIKES.md).

**Status: run 1, foundations and spikes.** Testnet only. No mandate contract, agent or UI yet.

## Layout

| Path | What |
|---|---|
| `packages/receipt` | Spec types, RFC 8785 JCS, domain-separated hashes, ids, report data |
| `enforcer` | HTTP service that runs in TDX (dstack v1 guest API) |
| `verifier` | Standalone CLI. Never imports enforcer code, never touches the dstack socket |
| `web/proof-test` | One local page for the identity-proof spike |
| `scripts` | update-keys JSON makers, shop quote signer, fixtures |

## Develop

```sh
pnpm install
pnpm test
pnpm lint
pnpm typecheck
```

Node 20+ (tested on 24), pnpm 11.

## Pre-existing vs new code

Everything in this repository was written during the hackathon build, starting 17 Nov 2026,
except third-party dependencies listed in the `package.json` files and `docs/spec-v1.1.md`,
which is the design written before build week.
