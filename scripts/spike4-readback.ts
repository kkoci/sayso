// Spike 4, read-only: confirm the testnet CIS-8004 Agent Registry on our own node and read what a
// real `register` transaction cost. No keys, no transactions.
//   tsx spike4-readback.ts [--contract 12802] [--tx <register tx hash> ...]
import { parseArgs } from 'node:util';
import { ContractAddress, TransactionHash, ModuleReference } from '@concordium/web-sdk';
import { grpc, writeJson } from './lib.js';

const { values } = parseArgs({ options: { contract: { type: 'string', default: '12802' }, tx: { type: 'string', multiple: true, default: [] } } });
const client = grpc();
const addr = ContractAddress.create(BigInt(values.contract!), 0n);
const inst = await client.getInstanceInfo(addr);
const out: Record<string, unknown> = {
  contract: `<${values.contract},0>`,
  name: inst.name.value,
  module_ref: ModuleReference.toHexString(inst.sourceModule),
  owner: inst.owner.address,
  entrypoints: inst.methods.map((m) => m.value),
  txs: [] as unknown[],
};
console.log(JSON.stringify({ ...out, entrypoints: (out.entrypoints as string[]).length + ' entrypoints' }, null, 2));
console.log('entrypoints:', (out.entrypoints as string[]).join(', '));
for (const h of values.tx!) {
  const st = await client.getBlockItemStatus(TransactionHash.fromHexString(h));
  const fin = st.status === 'finalized' ? st.outcome : null;
  // Shape as web-sdk 12.0.2 returns it (checked by dumping a real register transaction).
  // Normalised through JSON: SDK value objects (amounts, events, addresses) serialise to plain strings.
  const s = (fin ? JSON.parse(JSON.stringify(fin.summary, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))) : null) as { cost?: string; energyCost?: { value: string }; sender?: string; transactionType?: string; events?: { tag?: string; amount?: string; receiveName?: string; address?: { index: string }; events?: string[] }[] } | null;
  const ev = s?.events?.[0];
  // CIS-2 Mint event (tag 0xfe) carries the new token id: 0x08 length prefix + u64 little-endian.
  const mint = ev?.events?.find((e) => e.startsWith('fe08'));
  const mintedTokenId = mint ? Buffer.from(mint.slice(4, 20), 'hex').readBigUInt64LE().toString() : undefined;
  const row = {
    tx: h,
    status: st.status,
    type: s?.transactionType,
    sender: s?.sender,
    fee_micro_ccd: s?.cost,
    energy: s?.energyCost?.value,
    amount_sent_micro_ccd: ev?.amount,
    minted_token_id: mintedTokenId,
    receive_name: ev?.receiveName,
    contract_index: ev?.address?.index,
  };
  (out.txs as unknown[]).push(row);
  console.log(JSON.stringify(row));
}
writeJson('../out/spikes/spike4-readback.json', JSON.parse(JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))));
