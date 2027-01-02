# Deploying the enforcer on Phala, Onchain KMS on Base

Runbook for spec v1.2 "Public record of allowed code". Written 18 Nov 2026 against `phala@1.2.7`,
**re-checked 2 Dec 2026 against `phala@1.2.8` and dstack v0.6.6** (see "Re-check, 2 Dec" below).
**Nothing here has been run yet.** Commands that sign an EVM transaction or deploy are for you to
run (with the `!` prefix in the Claude session), so no key ever passes through Claude.

`<...>` marks a placeholder. Shell: Git Bash, from the repo root.

## What was checked on Base before writing this (read-only, 18 Nov 2026)

- Phala's `KmsAuth` on Base is `0x2f83172A49584C017F2B256F0FB2Dca14126Ba9C` (a proxy; implementation
  `0x1228e5ec…961a`, owner `0x3926658a…a663`, i.e. Phala).
- New apps get a proxy to `DstackApp` implementation `0x257ff5b0…b0d9`, **`version() = 2`**. It
  supports the epoch-less interface (`0x8fd37527`) and **not** the app-epoch one (`0x8c0524c4`).
  So the setters are `addComposeHash(bytes32)`, `removeComposeHash(bytes32)`, `addDevice(bytes32)`,
  `disableUpgrades()`, `transferOwnership(address)`. There is no `advanceAppEpoch`, and
  `app_epoch` stays 0.
- Its bytecode emits `ComposeHashAdded`, `ComposeHashRemoved`, `DeviceAdded`, `AllowAnyDeviceSet`,
  `UpgradesDisabled`, `OwnershipTransferred`, `Upgraded`. It does **not** emit `PolicyChanged`
  or `EpochPolicyChanged` (those are in dstack master, not in what Phala deploys).
- `KmsAuth.kmsInfo()` publishes the KMS root key (secp256k1, compressed):
  `02a335aea3df11d46ae0a373d3f26fbd1d208572ecc87e630e618dac693b7af721`, with the KMS's own TDX quote
  and event log. This is the anchor the `/keys` signature chain must recover to.
- `scripts/check-dstack-app.ts` rebuilt the full history of a real third-party app
  (`0x2bf132cc…ec69`, 7 events from its deploy block) and the allow-list rebuilt from events matched
  the live contract state.

## Re-check, 2 Dec 2026

- **Use `phala@1.2.8`.** `1.2.9` (26 Nov, the npm `latest`) fails at start on a fresh install:
  `ERR_PACKAGE_PATH_NOT_EXPORTED: Package subpath './ed25519' is not defined by "exports"` (it pins
  `@noble/curves` 2.4.0 but imports the 1.x path). `1.2.8` and `1.2.7` start fine. Every flag this runbook
  uses is unchanged in `1.2.8` (`deploy --kms base -n -c -e --image --public-* --wait --json --cvm-id
  --prepare-only --commit --token --transaction-hash --no-pre-launch-script`, `PRIVATE_KEY`, `ETH_RPC_URL`).
- Phala's current page "Deploying with Onchain KMS" (read with `phala docs read
  phala-cloud/key-management/deploying-with-onchain-kms`) describes the same flow: one
  `deployAndRegisterApp` on Base for the first deploy, `addComposeHash` (+ `addDevice`) for updates, at least
  0.001 ETH, the default viem RPC for Base unless `ETH_RPC_URL` is set, env values encrypted to the app's key.
- **dstack:** latest release v0.6.6 (20 Nov). `docs/guest-api-v1.md` is byte-identical to v0.6.4's, so the
  enforcer's v1 calls (`Version`, `Info`, `GetKey`, `Attest`) are unchanged. 0.6.6's changes are v0 key
  epochs and SEV-SNP. Any OS image 0.6.3 or newer still works.
- `--secure-time` (default off) isn't needed: the enforcer takes "now" from the last finalized Concordium
  block, never the CVM clock.
- The enforcer now rebuilds budget and Stop state from the chain at start and answers 503 on purchases,
  Stop and status until its log says `caught up with the chain` (`/keys` and `/health` answer at once).

## 0. Once: tools and wallet

1. A **fresh** EVM wallet (you said you'd make one). Fund it with about **0.002 ETH on Base
   mainnet**. The CLI refuses to deploy below 0.001 ETH; each transaction costs a fraction of a cent.
2. Foundry's `cast`, for `disableUpgrades()` (step 7, after the final build) and manual `addComposeHash` (Windows: install Foundry
   in WSL, or use `foundryup` from Git Bash; `cast --version` must work). `cast send --interactive`
   asks for the key without echoing it.
3. `npx phala@1.2.8 login`.

## 1. Image (needs your OK to push; not done tonight)

```sh
docker build -f enforcer/Dockerfile -t ghcr.io/<you>/mandate-enforcer:run1 .
docker push ghcr.io/<you>/mandate-enforcer:run1        # GHCR package must be public
docker buildx imagetools inspect ghcr.io/<you>/mandate-enforcer:run1 --format '{{json .Manifest.Digest}}'
```

Record the digest (`sha256:…`). The compose file pins the image by digest, never by tag.

## 2. Compose with literal config

```sh
cd scripts
pnpm exec tsx render-phala-compose.ts --image ghcr.io/<you>/mandate-enforcer --digest sha256:<digest> \
  --spending <SPENDING> --control <CONTROL> --shop <SHOP> --principal <PRINCIPAL> --out ../out/phase5/docker-compose.yml
cd ..
```

Done 4 Dec with `--digest-later` (image `ghcr.io/kkoci/mandate-enforcer`, real SPENDING, CONTROL and
SHOP, before `--principal` existed): `__ENFORCER_DIGEST__` is the one placeholder left. Fill it after the push with
`sed -i "s/__ENFORCER_DIGEST__/sha256:<digest>/" out/phase5/docker-compose.yml`.

Everything that is policy is literal in that file: the four accounts (SPENDING, CONTROL, SHOP and
the one PRINCIPAL whose signed mandates it pays for), `ENFORCER_ALLOW_BROADCAST`,
the node address. The per-purchase hard cap (100 CCD) and "pay_to = SHOP" are in the code, so the image
digest covers them. Only `ENFORCER_TOKEN` comes from the encrypted env. Its **name** is measured (it is in
`allowed_envs`), its value is not, and the value is an access secret, not policy.

Bearer token, kept out of the chat and out of shell history:

```sh
printf 'ENFORCER_TOKEN=%s\n' "$(openssl rand -hex 24)" > out/phase5/enforcer.env
```

## 3. OS image

```sh
npx phala@1.2.8 os-images
```

Pick a dstack image **0.6.3 or newer** (the v1 guest API needs it). Note its name for `--image`.

**Picked 4 Dec: `dstack-0.6.6`** (prod, `os_image_hash 5aa762ee…0250ec`, published 20 Nov), the release
re-checked on 2 Dec. `dstack-0.6.7` appeared on 1 Dec and hasn't been checked against the guest API yet;
0.6.6 is the safe choice for the hackathon.

## 4. Deploy (you run this)

The private key comes from `~/sayso-base.key` (made by `scripts/new-base-wallet.ts`, outside the
repo, never printed) into this shell's environment only. The CLI reads `PRIVATE_KEY` when
`--private-key` is omitted, so the key is never on a command line.

```sh
export PRIVATE_KEY=$(cat ~/sayso-base.key)
npx phala@1.2.8 deploy --kms base \
  -n mandate-enforcer \
  -c out/phase5/docker-compose.yml \
  -e out/phase5/enforcer.env \
  --image dstack-0.6.6 \
  --public-logs --public-sysinfo --public-tcbinfo \
  --wait --json | tee out/phase5/deploy.json
unset PRIVATE_KEY
```

The three `--public-*` flags are part of the compose hash, so they're set explicitly rather than
left to defaults that could change. They keep logs, system info and attestation data public,
which verification needs. The enforcer logs only public values.

The CLI calls `KmsAuth.deployAndRegisterApp(deployer, disableUpgrades=false, allowAnyDevice=false,
deviceId, composeHash)`: one Base transaction that deploys our `DstackApp` and allow-lists the first
compose hash and device. `app_id` in the output **is** the `DstackApp` address (the JSON drops the
`0x`).

Untested option: `--no-pre-launch-script` would keep Phala's default pre-launch script out of
`app-compose.json`, leaving less code to review. Phala's docs don't say what that script does for
a public-image app. Try it only if the default deploy works and you want the smaller measurement.

## 5. Check what was deployed (read-only; Claude can run these)

```sh
curl -s https://<enforcer-url>/keys > out/phase5/keys-1.json
node -e 'const k=require("./out/phase5/keys-1.json");const h=require("crypto").createHash("sha256").update(k.app_compose).digest("hex");console.log(h===k.compose_hash?"compose hash OK":"MISMATCH",k.compose_hash)'
cd scripts && pnpm exec tsx check-dstack-app.ts --app 0x<app_id> --compose-hash <compose_hash> \
  --from-block <block of the deploy tx> --out ../out/phase5/dstack-app.json; cd ..
```

Also wait for `caught up with the chain` in the public logs (`npx phala@1.2.8 logs <cvm-id>`) before
any purchase. Then expect from `check-dstack-app.ts`: `compose_hash_allowed_now: true`, `owner` = your fresh wallet, `implementation_version: 2`,
and the events `Upgraded`, `DeviceAdded`, `ComposeHashAdded`, `OwnershipTransferred`, `Initialized`.
Also check that the `/keys` signature chain recovers `kms_root_k256` from that report
(`verifier/src/keychain.ts`).

## 6. Later updates (STOP 5): a new compose hash

Simplest: the CLI does `addComposeHash` (and `addDevice` if the node changed) for you:

```sh
read -rs PRIVATE_KEY && export PRIVATE_KEY
npx phala@1.2.8 deploy --cvm-id <cvm-id> -c out/phase5/docker-compose-v2.yml --wait --json
unset PRIVATE_KEY
```

The same thing done by hand, so you see the exact transaction first:

```sh
npx phala@1.2.8 deploy --cvm-id <cvm-id> -c out/phase5/docker-compose-v2.yml --prepare-only --json   # prints compose_hash + commit token
cast send 0x<app_id> "addComposeHash(bytes32)" 0x<new compose_hash> --rpc-url https://mainnet.base.org --interactive
npx phala@1.2.8 deploy --cvm-id <cvm-id> --commit --token <commit token> --transaction-hash 0x<addComposeHash tx>
```

To block rollback to the old code afterwards: `cast send 0x<app_id> "removeComposeHash(bytes32)"
0x<old compose_hash> --rpc-url https://mainnet.base.org --interactive`.

Phala's docs say keys derive from `app_id`, not from the compose hash, so the spend and control keys
should be the same after the update. STOP 5 checks that.

## 7. CHANGED (2 Dec): lock after the final build: `disableUpgrades()` (you run this)

Moved out of the deploy steps. Don't lock on deploy day: the code will still change this week, and
each new build goes through step 6. Run this once, **after the final build** is
deployed and checked.

Until this is called, the owner can replace the `DstackApp` logic itself, not just the list. Every
change, to the list or to the logic, is a public event on Base. After it, the owner can still add
and remove compose hashes (each one a public event), but not change the rules.

```sh
cast call 0x<app_id> "owner()(address)" --rpc-url https://mainnet.base.org     # must be your wallet
cast send 0x<app_id> "disableUpgrades()" --rpc-url https://mainnet.base.org --interactive
```

Then rerun the `check-dstack-app.ts` command from step 5: expect `upgrades_disabled: true` and a
`UpgradesDisabled()` event. **Irreversible**, which is the point.

Production answer (not for the hackathon): `transferOwnership(<Safe or timelock>)` after this, and
updates through Phala's `--prepare-only` / `--commit` flow.

## Trust assumptions this adds (for the README)

- **DstackApp owner** (your fresh wallet) can allow new code. Every change is a public Base event.
  Until `disableUpgrades()` (step 7, after the final build) it can also change the contract's rules; after it, it can't.
- **Phala's KmsAuth owner** (`0x3926…a663`) can upgrade `KmsAuth`, the contract the KMS asks at
  boot. `disableUpgrades()` on our app doesn't constrain that.
- **Phala's KMS** (attested; quote published in `kmsInfo()`) derives the keys.
- No app epochs on this `DstackApp` version, so `app_epoch` is always 0 and there is no on-chain
  way to rotate the app keys short of a new app.
