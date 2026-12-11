# POC 1: Permit2 with a post-quantum account

**Script:** [`scripts/poc1_pq_permit2.ts`](../scripts/poc1_pq_permit2.ts) ·
**Contracts:** [`contracts/PQAccount.sol`](../contracts/PQAccount.sol),
Permit2 unchanged ([`contracts/vendor/Permit2.json`](../contracts/vendor/Permit2.json))

## The story

The user holds a smart account, `PQAccount`, whose owner key is leanSPHINCS. They want three things done at once:

- send 100 token A to Bob,
- send 250 token B to Bob,
- send 0.01 ETH to Charles.

They sign two messages off-chain and hand them to Alice:

- a **Permit2 batch permit** for the two tokens. Permit2 moves tokens only.
- an **ETH transfer** for the ETH. Only the account's own code can send its ETH, so `PQAccount` has `transferEth`.

Alice sends one frame transaction that does all three transfers and pays the gas. Alice owns a `PQAccount` too.

All three signatures (two from the user, one from Alice) are leanSPHINCS. None of them ever reaches contract code. The
protocol checks each PROOF frame with the verifier at `0x…81a3` before any other frame runs. If a proof is invalid,
the transaction is invalid and never gets into a block. Later frames only ask "was this claim proven?" with
`HASCLAIM`, a 3-gas lookup.

## Once, before: the user approves Permit2

As with Permit2 today, the user approves it once per token. This is the user's own transaction, and they pay for it.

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

## The transaction, frame by frame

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

### How Permit2 accepts a post-quantum signature, unchanged

Permit2 checks a signature in one of two ways. If the owner has no code, it runs `ecrecover`, which cannot work for a
leanSPHINCS key. If the owner has code, it calls ERC-1271 `isValidSignature(hash, signature)` and accepts
`0x1626ba7e`. `PQAccount` answers with `HASCLAIM`: "does this transaction prove that my owner signed `hash`?" The
signature bytes Permit2 passes are empty, because the signature is already in frame 0.

So Permit2 needs no change, and the wallet does the work. The bytecode here is the mainnet deployment's.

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

In the last four cases the transaction is still included, and Alice pays for it (about 1.16M gas).

### Why Alice signs last

The signature hash covers every frame, but for a PROOF frame it keeps only the claim and the proof's length, never
the proof bytes. So Alice builds the whole transaction with an empty 5,682-byte proof in frame 2, signs the signature
hash, and drops her proof in. The signature hash does not change. The transaction hash, which also commits to the
proofs, does.

### What it costs

| Transaction | Gas used | The proofs' share | State gas |
|---|---|---|---|
| The user's Permit2 approval (once) | 593,376 | 1 proof: 367,744 | 195,840 (two allowances) |
| Alice's transaction | 1,749,904 | 3 proofs: 1,103,232 (63%) | 575,280 (Bob's two balances, the Permit2 nonce word, Charles's account, the ETH nonce) |

hegota-devnet-0 prices every frame byte at 64 gas at least (the calldata floor), and a leanSPHINCS PROOF frame is 5,746
bytes. With three of them, the floor exceeds the gas the frames execute, so Alice pays the floor plus state gas. New
state costs 1,530 gas per byte. Alice's account escrows `max_gas × fee` when it approves payment, and gets back what
is unused.

## Lessons for app and wallet developers

- **Permit2 works unchanged.** A post-quantum smart account only needs `isValidSignature` that answers with
  `HASCLAIM`. Any app that already accepts ERC-1271 signatures gets the same benefit.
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
