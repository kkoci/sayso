// Prepare (never send) the agent's badge registration on the testnet CIS-8004 Agent Registry <12802,0>.
// Read-only: it reads the registry's embedded schema from the chain, reads the hosted card back over
// HTTPS, and writes files. No keys.
//
// The agent card lives in a public GitHub Gist, and the badge points at the gist's raw URL pinned to
// one revision (https://gist.githubusercontent.com/<user>/<gist id>/raw/<revision sha>/card.json).
// A pinned revision serves the same bytes forever, even if the gist is edited later.
//
//   1. tsx prepare-badge.ts --principal <PRINCIPAL>
//        writes card.json (the bytes to put in the gist) and prints the gist commands
//   2. tsx prepare-badge.ts --principal <PRINCIPAL> --agent-uri <pinned gist raw URL>
//        fetches the URL, checks it serves card.json byte for byte, then writes
//        register.bin/.hex  the `register` parameter: agent_uri + SHA-256(card.json)
//        register.json      the same parameter as JSON (for the wallet or a reviewer)
//        and prints the concordium-client command for you to run
//   3. tsx prepare-badge.ts --token <minted token id>
//        prints the badge id (CAIP-19) to set as SAYSO_AGENT_BADGE
//
// Costs (SPIKES "Spike 4"): about 19 testnet CCD from PRINCIPAL; no registration fee.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  ContractAddress, ContractName, EntrypointName, Parameter, getEmbeddedModuleSchema, serializeUpdateContractParameters,
} from '@concordium/web-sdk';
import { badgeId, TESTNET_REGISTRY } from '@mandate/verifier/badge';
import { grpc } from './lib.js';

const TESTNET_GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const { values } = parseArgs({ options: { principal: { type: 'string' }, 'agent-uri': { type: 'string' }, out: { type: 'string', default: '../out/badge' }, token: { type: 'string' } } });

if (values.token) {
  const id = badgeId(TESTNET_GENESIS, BigInt(values.token));
  console.log(id);
  console.log(`\nSet it for the app server:  SAYSO_AGENT_BADGE='${id}'`);
  process.exit(0);
}
if (!values.principal) throw new Error('usage: --principal <PRINCIPAL> [--agent-uri <pinned gist raw URL>] [--out dir]   or   --token <id>');

/** A public gist's raw URL pinned to one revision: the bytes behind it can't change. */
const PINNED_GIST_RAW = /^https:\/\/gist\.githubusercontent\.com\/[A-Za-z0-9-]+\/[0-9a-f]{20,40}\/raw\/[0-9a-f]{40}\/card\.json$/;

const chainId = `ccd:${TESTNET_GENESIS.slice(0, 32)}`;
const card = {
  type: 'https://eips.ethereum.org/EIP-8004#registration-v1',
  name: 'Sayso shopping agent',
  description: 'Buys wine for one person, within the limit they set in Sayso. It holds no keys: a sealed payment service pays only what fits the permission.',
  version: '1.0.0',
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  authentication: { schemes: [] },
  skills: [{ id: 'shop-within-permission', name: 'Shop within a permission', description: 'Buys from shops the person approved, under their limit.', tags: ['shopping', 'sayso'] }],
  owner: { account: `${chainId}:${values.principal}` },
};
const cardBytes = Buffer.from(JSON.stringify(card, null, 2) + '\n', 'utf8');
const metadataHash = createHash('sha256').update(cardBytes).digest();

mkdirSync(values.out!, { recursive: true });
writeFileSync(`${values.out}/card.json`, cardBytes);
console.log(`card.json       ${cardBytes.length} bytes, sha256 ${metadataHash.toString('hex')}`);

const uri = values['agent-uri'];
if (!uri) {
  console.log(`\nNext: put ${values.out}/card.json in a PUBLIC GitHub Gist, then pin its revision. You run these:`);
  console.log(`  gh gist create --public ${values.out}/card.json            # prints https://gist.github.com/<gist id>`);
  console.log(`  gh api gists/<gist id> --jq '.owner.login + " " + .history[0].version'   # <user> <revision sha>`);
  console.log(`Pinned URL: https://gist.githubusercontent.com/<user>/<gist id>/raw/<revision sha>/card.json`);
  console.log(`Then: pnpm exec tsx prepare-badge.ts --principal ${values.principal} --agent-uri <pinned URL>`);
  process.exit(0);
}
if (!PINNED_GIST_RAW.test(uri)) {
  throw new Error('--agent-uri must be a public gist raw URL pinned to a revision: https://gist.githubusercontent.com/<user>/<gist id>/raw/<40-hex revision>/card.json');
}
const served = Buffer.from(await (await fetch(uri)).arrayBuffer());
const servedHash = createHash('sha256').update(served).digest('hex');
if (servedHash !== metadataHash.toString('hex')) {
  throw new Error(`the URL serves different bytes (sha256 ${servedHash}) than card.json (${metadataHash.toString('hex')}); nothing written`);
}
console.log(`agent-uri       serves card.json byte for byte (sha256 matches)`);

const g = grpc();
const inst = await g.getInstanceInfo(ContractAddress.create(TESTNET_REGISTRY.index, TESTNET_REGISTRY.subindex));
const schema = await getEmbeddedModuleSchema(await g.getModuleSource(inst.sourceModule));
if (!schema) throw new Error('registry has no embedded schema');
const paramJson = {
  agent_uri: { Some: [uri] },
  external_reference: { None: [] },
  initial_metadata: [],
  metadata_hash: { Some: [Array.from(metadataHash)] },
};
const param = serializeUpdateContractParameters(ContractName.fromString('CIS-8004'), EntrypointName.fromString('register'), paramJson, schema.buffer as ArrayBuffer);
const paramBytes = Buffer.from(Parameter.toBuffer(param));

writeFileSync(`${values.out}/register.bin`, paramBytes);
writeFileSync(`${values.out}/register.hex`, paramBytes.toString('hex') + '\n');
writeFileSync(`${values.out}/register.json`, JSON.stringify({ ...paramJson, metadata_hash_hex: metadataHash.toString('hex') }, null, 2) + '\n');

console.log(`register.bin    ${paramBytes.length} bytes (registry ${inst.name.value} at <${TESTNET_REGISTRY.index},${TESTNET_REGISTRY.subindex}>)`);
console.log(`\n1. Send it yourself (about 19 CCD from ${values.principal}). Check the flags with --help first:`);
console.log(`   concordium-client contract update ${TESTNET_REGISTRY.index} --entrypoint register --parameter-binary ${values.out}/register.bin \\`);
console.log(`     --energy 4000 --sender ${values.principal} --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure`);
console.log(`2. cd scripts && pnpm exec tsx spike4-readback.ts --tx <hash>   (prints minted_token_id)`);
console.log(`3. pnpm exec tsx prepare-badge.ts --token <minted_token_id>       (prints SAYSO_AGENT_BADGE)`);
console.log(`4. Start the app server with SAYSO_AGENT_CARD_FILE=${values.out}/card.json (the default path) so receipts bundle it.`);
