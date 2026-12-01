# Test fixtures

- `testnet-txs.json`: Concordium testnet transactions (see the tests that use it).
- `phala-cloud-redpill.json`: a real Intel TDX quote and dstack event log from a Phala Cloud production
  CVM (Redpill's private AI gateway, app `0x89c51ab8…a02a0f`, Onchain KMS on Base), from its public
  endpoint `GET https://api.redpill.ai/v1/attestation/report?model=phala/deepseek-chat-v3-0324`
  (`.attestation.evidence`), fetched 1 Dec 2026. Intel's collateral is pinned as fetched from
  `pccs.phala.network` at the same time (`checked_at_unix`), so the test runs offline.
- `dstack-v1-attest.json`: dstack's own verifier fixture `dstack/verifier/fixtures/tdx-lite-v1-attest.json`
  (real Intel TDX hardware, `POST /v1/Attest`, MessagePack V1, report data `0x42` x 64), with Intel's
  collateral pinned the same way. It is the exact wire shape the enforcer bundles.

Public data only. Neither is our enforcer's quote: ours doesn't exist until the Phala deploy.
