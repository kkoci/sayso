# Sayso: submission

## Project description

Sayso gives an AI shopping agent a spending limit it can't break, and lets anyone check afterwards
that it kept to it. You write the permission ("Buy wine, up to 50 CCD, until midnight") and approve
it in your Concordium wallet, along with a zero-knowledge proof that you're over 18. Shops learn
that, but never your name. The agent shops by itself, but it holds no keys. Every payment is signed by a small payment
service built to run in sealed hardware (Intel TDX on Phala). It pays only what fits your
permission. Suppose a shop's listing tells the agent to ignore its limit. Nothing over the limit is
paid, and you're asked instead. You can stop the agent at any time with one wallet signature. Every
purchase comes with a receipt that anyone can check in a browser against the Concordium testnet:
who approved it, that the agent is registered to them, that the price and the payment match, and
that the payment came from the sealed code.

At submission, the payment service runs locally on the dstack simulator. The Phala deploy and the
public hosting are prepared but not run. See "Status at submission" in the README.

## Path to production

Phase one is to deploy the payment service to Phala and lock its code. After that, the owner can't
change which code may pay. The receipt check would also cover the OS image and firmware
measurements, not just the app's compose hash. The same accounts and keys move to mainnet. With a
Concordium PLT stablecoin, prices show in pounds or euros, and the protocol doesn't change. Shops
run the `requireMandate()` check themselves against any Sayso payment service whose code they
trust, so the demo shop is no longer the only one. A mandate smart contract takes over the budget
and Stop bookkeeping from the payment service. That removes the over-count after a restart, and
anyone can read the budget on chain. Concordium's planned protocol-level locks would then stop a
reserved payment at the moment of a revoke.

## Concordium features used

- **Identity proofs (verifiable presentations):** the age proof (over 18) is requested with the
  permission's id as the challenge. It is checked cryptographically and against the account that
  signed the permission.
- **`signMessage`:** signs the permission, Stop, "Allow this once" and the shop's price quotes.
- **Account keys (update-keys):** the payment service's TDX-derived key is added as an extra key on
  the spending and control accounts. It can sign payments, but only from those accounts.
- **Memo transfers:** every payment carries the purchase id as a CBOR memo. Budgets are rebuilt from
  them after a restart.
- **Register data:** CONTROL records the reservation before each payment, and Stop, on chain.
- **CIS-2 agent registry:** the agent holds a badge in the testnet registry. The receipt checks the
  badge's owner at the purchase's block and the hash of its agent card.
- **gRPC-web from the browser:** the receipt check reads blocks and transactions straight from a
  testnet node.
- **An upstream SDK fix:** web-sdk's `getAccountTransactionHash` leaves out the block item kind byte,
  so its hash never matches the node's. We worked around it and prepared an upstream PR with tests.
