// Render enforcer/docker-compose.phala.yml with the image digest and the four account addresses.
//   tsx render-phala-compose.ts --image ghcr.io/<you>/mandate-enforcer --digest sha256:... \
//       --spending <addr> --control <addr> --shop <addr> --principal <addr> [--out ../out/phase5/docker-compose.yml]
//   --digest-later instead of --digest leaves __ENFORCER_DIGEST__ as the one placeholder (the digest
//   is known only after the push); fill it with the sed line this prints.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AccountAddress } from '@concordium/web-sdk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const { values } = parseArgs({ options: { image: { type: 'string' }, digest: { type: 'string' }, 'digest-later': { type: 'boolean', default: false }, spending: { type: 'string' }, control: { type: 'string' }, shop: { type: 'string' }, principal: { type: 'string' }, out: { type: 'string', default: '../out/phase5/docker-compose.yml' } } });
const later = values['digest-later'];
for (const k of ['image', 'spending', 'control', 'shop', 'principal'] as const) if (!values[k]) throw new Error(`missing --${k}`);
if (!later && !values.digest) throw new Error('missing --digest (or --digest-later)');
if (!later && !/^sha256:[0-9a-f]{64}$/.test(values.digest!)) throw new Error('--digest must be sha256:<64 hex>');
for (const k of ['spending', 'control', 'shop', 'principal'] as const) AccountAddress.fromBase58(values[k]!);
const tpl = readFileSync(new URL('../enforcer/docker-compose.phala.yml', import.meta.url), 'utf8');
const out = tpl
  .replace('__ENFORCER_IMAGE__', values.image!)
  .replace('__ENFORCER_DIGEST__', later ? '__ENFORCER_DIGEST__' : values.digest!)
  .replace('__SPENDING__', values.spending!)
  .replace('__CONTROL__', values.control!)
  .replace('__SHOP__', values.shop!)
  .replace('__PRINCIPAL__', values.principal!);
if (out.replace('__ENFORCER_DIGEST__', later ? '' : '__ENFORCER_DIGEST__').includes('__')) throw new Error('unfilled placeholder');
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, out);
console.log(`wrote ${values.out}`);
if (later) console.log(`digest left as __ENFORCER_DIGEST__; after the push: sed -i "s/__ENFORCER_DIGEST__/sha256:<digest>/" ${values.out}`);
