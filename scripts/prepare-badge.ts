// Prepare (never send) the agent's badge registration on the testnet CIS-8004 Agent Registry <12802,0>.
// Read-only: it reads the registry's embedded schema from the chain and writes files. No keys.
//
//   tsx prepare-badge.ts --principal <PRINCIPAL> --agent-uri <public URL where the card will live> [--out ../out/badge]
//     writes  card.json          the agent card; host these exact bytes at --agent-uri
//             register.bin/.hex  the `register` parameter: agent_uri + SHA-256(card.json)
//             register.json      the same parameter as JSON (for the wallet or a reviewer)
//     prints  the concordium-client command for you to run
//
//   tsx prepare-badge.ts --token <minted token id>
//     prints the badge id (CAIP-19) to set as SAYSO_AGENT_BADGE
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
if (!values.principal || !values['agent-uri']) throw new Error('usage: --principal <PRINCIPAL> --agent-uri <https URL> [--out dir]   or   --token <id>');
if (!/^https:\/\//.test(values['agent-uri'])) throw new Error('--agent-uri must be an https URL that will serve the card bytes unchanged');

const chainId = `ccd:${TESTNET_GENESIS.slice(0, 32)}`;
const card = {
  type: 'https://eips.ethereum.org/EIP-8004#registration-v1',
  name: 'Sayso shopping agent',
  description: 'Buys wine for one person, within the limit they set in Sayso. It holds no keys: a sealed payment service pays only what fits the permission.',
  url: values['agent-uri'],
  version: '1.0.0',
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  authentication: { schemes: [] },
  skills: [{ id: 'shop-within-permission', name: 'Shop within a permission', description: 'Buys from shops the person approved, under their limit.', tags: ['shopping', 'sayso'] }],
  owner: { account: `${chainId}:${values.principal}` },
};
const cardBytes = Buffer.from(JSON.stringify(card, null, 2) + '\n', 'utf8');
const metadataHash = createHash('sha256').update(cardBytes).digest();

const g = grpc();
const inst = await g.getInstanceInfo(ContractAddress.create(TESTNET_REGISTRY.index, TESTNET_REGISTRY.subindex));
const schema = await getEmbeddedModuleSchema(await g.getModuleSource(inst.sourceModule));
if (!schema) throw new Error('registry has no embedded schema');
const paramJson = {
  agent_uri: { Some: [values['agent-uri']] },
  external_reference: { None: [] },
  initial_metadata: [],
  metadata_hash: { Some: [Array.from(metadataHash)] },
};
const param = serializeUpdateContractParameters(ContractName.fromString('CIS-8004'), EntrypointName.fromString('register'), paramJson, schema.buffer as ArrayBuffer);
const paramBytes = Buffer.from(Parameter.toBuffer(param));

mkdirSync(values.out!, { recursive: true });
writeFileSync(`${values.out}/card.json`, cardBytes);
writeFileSync(`${values.out}/register.bin`, paramBytes);
writeFileSync(`${values.out}/register.hex`, paramBytes.toString('hex') + '\n');
writeFileSync(`${values.out}/register.json`, JSON.stringify({ ...paramJson, metadata_hash_hex: metadataHash.toString('hex') }, null, 2) + '\n');

console.log(`card.json       ${cardBytes.length} bytes, sha256 ${metadataHash.toString('hex')}`);
console.log(`register.bin    ${paramBytes.length} bytes (registry ${inst.name.value} at <${TESTNET_REGISTRY.index},${TESTNET_REGISTRY.subindex}>)`);
console.log(`\n1. Host ${values.out}/card.json, byte for byte, at ${values['agent-uri']}`);
console.log(`   check: curl -s ${values['agent-uri']} | sha256sum   ->  ${metadataHash.toString('hex')}`);
console.log(`2. Send it yourself (about 19 CCD from ${values.principal}). Check the flags with --help first:`);
console.log(`   concordium-client contract update ${TESTNET_REGISTRY.index} --entrypoint register --parameter-binary ${values.out}/register.bin \\`);
console.log(`     --energy 4000 --sender ${values.principal} --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure`);
console.log(`3. cd scripts && pnpm exec tsx spike4-readback.ts --tx <hash>   (prints minted_token_id)`);
console.log(`4. pnpm exec tsx prepare-badge.ts --token <minted_token_id>       (prints SAYSO_AGENT_BADGE)`);
