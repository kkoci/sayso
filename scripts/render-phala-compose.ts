// Render enforcer/docker-compose.phala.yml with the image digest and the three account addresses.
//   tsx render-phala-compose.ts --image ghcr.io/<you>/mandate-enforcer --digest sha256:... \
//       --spending <addr> --control <addr> --shop <addr> [--out ../out/phase5/docker-compose.yml]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AccountAddress } from '@concordium/web-sdk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const { values } = parseArgs({ options: { image: { type: 'string' }, digest: { type: 'string' }, spending: { type: 'string' }, control: { type: 'string' }, shop: { type: 'string' }, out: { type: 'string', default: '../out/phase5/docker-compose.yml' } } });
for (const k of ['image', 'digest', 'spending', 'control', 'shop'] as const) if (!values[k]) throw new Error(`missing --${k}`);
if (!/^sha256:[0-9a-f]{64}$/.test(values.digest!)) throw new Error('--digest must be sha256:<64 hex>');
for (const k of ['spending', 'control', 'shop'] as const) AccountAddress.fromBase58(values[k]!);
const tpl = readFileSync(new URL('../enforcer/docker-compose.phala.yml', import.meta.url), 'utf8');
const out = tpl
  .replace('__ENFORCER_IMAGE__', values.image!)
  .replace('__ENFORCER_DIGEST__', values.digest!)
  .replace('__SPENDING__', values.spending!)
  .replace('__CONTROL__', values.control!)
  .replace('__SHOP__', values.shop!);
if (out.includes('__')) throw new Error('unfilled placeholder');
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, out);
console.log(`wrote ${values.out}`);
