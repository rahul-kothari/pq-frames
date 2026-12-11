# POC 1: Permit2 with a post-quantum account

**Frame-by-frame page:** [`docs/poc1-pq-permit2.html`](poc1-pq-permit2.html). Download it and open it in a browser:
both transactions' frames, then the transaction, receipt and trace JSON from one run, lined up per frame.

**Script:** [`scripts/poc1_pq_permit2.ts`](../scripts/poc1_pq_permit2.ts) ·
**Contracts:** [`contracts/PQAccount.sol`](../contracts/PQAccount.sol),
Permit2 unchanged ([`contracts/vendor/Permit2.json`](../contracts/vendor/Permit2.json))

## The story

The user holds a smart account, `PQAccount`, whose owner key is leanSPHINCS. They want to:

- send 100 token A to Bob,
- send 250 token B to Bob,
- send 0.01 ETH to Charles.
- have Alice pay gas and actually broadcast the tx

So they sign two messages off-chain and hand them to Alice:

- a **Permit2 batch permit** for the two tokens. Permit2 moves tokens only.
- an **ETH transfer** for the ETH.

Alice, who also has a `PQAccount`, sends the transaction.

**Note: Only 3 ways to send the user's ETH:**
* Have the user be the tx.sender: a SENDER frame then carries the user's ETH as its value. Alice can still pay the gas.
* Create a `transferEth` function in the wallet (this POC).
* Permit2 but use WETH. Charles then gets WETH, not ETH.

Even before frames, a relayer couldn't move an EOA's ETH. A smart wallet's ETH could move only through the wallet's
own code (for example Safe's `execTransaction`), which is the second way.

All three signatures (two from the user, one from Alice) are leanSPHINCS. None of them ever reaches contract code. The
protocol checks each PROOF frame with the verifier at `0x…81a3` before any other frame runs. If a proof is invalid,
the transaction is invalid and never gets into a block. Later frames only ask "was this claim proven?" with
`HASCLAIM`, a 3-gas lookup.

## User approves Permit2 once, in their own transaction (not Alice's)

Once per token, as with Permit2 today. The user pays the gas for this one.

```
sender = user's PQAccount

frame 0  PROOF   → LEANSPHINCS_VERIFIER
         data = claim key of the user ‖ 0x00…00 ‖ user's public key ‖ user's signature
         A zero message means "this transaction's signature hash".

frame 1  VERIFY  → user's PQAccount, flags = execution and payment
         verify(): HASCLAIM(0x…81a3, user's key, TXPARAM(sig hash)) → APPROVE(execution and payment)

frame 2  SENDER  → token A   approve(Permit2, max)     ┐ atomic batch
frame 3  SENDER  → token B   approve(Permit2, max)     ┘
```

## The transaction that Alice Sends, frame by frame

```
sender = Alice's PQAccount

frame 0  PROOF   → LEANSPHINCS_VERIFIER (0x…81a3)
         data = claim key of the user ‖ permit digest ‖ user's public key (36 B) ‖ user's signature (5,646 B)

         The protocol verifies it. Claim: "the user signed the permit".

frame 1  PROOF   → LEANSPHINCS_VERIFIER
         data = claim key of the user ‖ ETH transfer digest ‖ user's public key ‖ user's signature

         Claim: "the user signed the ETH transfer".

frame 2  PROOF   → LEANSPHINCS_VERIFIER
         data = claim key of Alice ‖ 0x00…00 ‖ Alice's public key ‖ Alice's signature

         Claim: "Alice signed this transaction".

frame 3  VERIFY  → Alice's PQAccount, flags = execution and payment
         verify(): HASCLAIM(0x…81a3, Alice's key, TXPARAM(sig hash)) → APPROVE(execution and payment)

         Alice's account agrees to send the transaction and pay for it. VERIFY runs read-only.

frame 4  SENDER  → Permit2, flags = atomic batch      (msg.sender = Alice's PQAccount)
         permitTransferFrom(permit, [Bob 100 A, Bob 250 B], owner = user's PQAccount, signature = "")
           the owner has code, so Permit2 asks it:
             user's PQAccount.isValidSignature(permit digest, "")
               HASCLAIM(0x…81a3, user's key, permit digest) → 1 → 0x1626ba7e
           Permit2 marks the nonce used, then token A and token B transferFrom(user, Bob)

frame 5  SENDER  → user's PQAccount                   (msg.sender = Alice's PQAccount)
         transferEth(Charles, 0.01 ETH, nonce, deadline):
           HASCLAIM(0x…81a3, user's key, ETH transfer digest) must be 1
           Charles receives 0.01 ETH
```

Frames 4 and 5 form an atomic batch: if either fails, both revert.

### Permit2 accepts a post-quantum signature, unchanged. But wallet needs an `isValidSignature`

Permit2 checks a signature in one of two ways. If the owner has no code, it runs `ecrecover`, which cannot work for a
leanSPHINCS key. If the owner has code, it calls ERC-1271 `isValidSignature(hash, signature)` and accepts
`0x1626ba7e`. `PQAccount` answers with `HASCLAIM`: "does this transaction prove that my owner signed `hash`?" The
signature bytes Permit2 passes are empty, because the signature is already in frame 0.

**So Permit2 needs no change, but the wallet must implement ERC-1271 `isValidSignature`, as most smart wallets already
do (Safe, most ERC-4337 accounts). Only its body changes: it answers with `HASCLAIM`.**

### What cannot go wrong

Each case was run on a local node from the devnet's client image.

| Misuse | What happens |
|---|---|
| A proof's signature is tampered with | The node rejects the transaction: "the claim of a proof frame does not hold" |
| The permit's claim is used to approve a transaction from the user's account | The node rejects it: `verify()` accepts only a claim over the signature hash, and an EIP-712 digest starts with `0x1901` |
| Mallory copies both of the user's proofs into her own transaction | Frame 4 fails: Permit2 puts `msg.sender` into the digest as the spender, and the user named Alice. Frame 5 is skipped. Nothing moves |
| Alice asks for 999 A, where the user signed 100 | Frame 4 fails: the digest differs, so `HASCLAIM` returns 0. Frame 5 is skipped |
| Alice leaves out the ETH proof | Frame 5 fails, and the batch undoes frame 4's token transfers |
| Alice sends the same permit and transfer again | Frame 4 fails: Permit2's nonce is used. Frame 5 is skipped |

In the last four cases the transaction is still included, but its transfer frames fail and nothing moves. Its sender
still pays: Mallory in the copy case, Alice in the others. That is about 1.2M gas, or 0.8M when a proof is left out.

## Lessons for app and wallet developers

- **Wallets must implement ERC-1271 `isValidSignature`, answering with `HASCLAIM`.** Permit2 calls it whenever the
  owner has code, and `ecrecover` cannot check a post-quantum signature. With it, Permit2 works unchanged, and so does
  any app that already accepts ERC-1271 signatures.
- **Wallets need their own function, such as `transferEth`, to let someone else send their ETH.** Permit2 moves
  ERC-20s only. When another account is `tx.sender`, the wallet's ETH can leave only through the wallet's own code.
  Without such a function, the user must be `tx.sender`, or use WETH.
- **`isValidSignature` is true only inside the transaction that carries the proof.** `HASCLAIM` and the other frame
  instructions halt outside a frame transaction (EIP-8141, "Introspection"). So `eth_call` cannot check a
  post-quantum account's signature: it halts and does not return "invalid". An app that checks signatures off-chain,
  such as an order book, must verify leanSPHINCS off-chain itself. A relayer cannot simulate the transaction with
  `eth_call` either, and a failed permit costs it the full proof floor.
- **Permit2's digest does not name the owner.** If one key controls two accounts, a permit signed for one also works
  for the other. Use one key per account, or have the account bind the digest to its own address (as ERC-7739 does).
- **Signatures dominate the cost.** Each extra message is another 5.7 KB proof. A wallet that signs one digest over
  several messages would need one proof for all of them.
- **The user's two signatures are independent.** Alice could run the permit without the ETH transfer, in a separate
  transaction. Signing one digest over both messages would also tie them together.

## Compared with today

With ECDSA, the user's EOA signs the permit and Permit2 runs `ecrecover`. That breaks with post-quantum keys: a
leanSPHINCS signature does not fit `(v, r, s)`, and contracts cannot call the leanSPHINCS verifier. Frames move
verification out of contract code: the signature rides in a PROOF frame, and the account keeps only its policy ("is
this my owner's key, over this message?").
