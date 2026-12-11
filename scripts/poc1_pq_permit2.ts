/**
 * POC 1: Permit2 with a post-quantum account. The user signs; Alice sends the transaction and pays the gas.
 *
 * The user owns a PQAccount whose key is leanSPHINCS. They sign two messages off-chain:
 * - a Permit2 batch permit: 100 token A and 250 token B, for Alice's account to spend;
 * - an ETH transfer of 0.01 ETH to Charles, for Alice's account to run. Permit2 moves tokens only.
 * Alice sends one frame transaction. It carries both signatures as PROOF frames. Then it calls Permit2, which asks
 * the user's account through ERC-1271 (isValidSignature → HASCLAIM), and the user's account's transferEth.
 * The two calls form an atomic batch: both succeed or both revert. Permit2 is the mainnet bytecode, unchanged.
 *
 *   node scripts/poc1_pq_permit2.ts             set up, then build, sign and send (NETWORK=local by default)
 *   node scripts/poc1_pq_permit2.ts --dry-run   set up, then build and sign the POC transaction, but do not send it
 *
 * See docs/poc1-pq-permit2.md for a frame-by-frame walk through.
 */
import {
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  formatUnits,
  getContract,
  hashTypedData,
  keccak256,
  maxUint256,
  parseEther,
  parseUnits,
  toHex,
  type Abi,
  type Hex,
  type PublicClient,
} from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import {
  ATOMIC_BATCH_FLAG,
  Mode,
  SIG_HASH_MSG,
  Scope,
  encodeFrameTx,
  maxGas,
  sigHash,
  txHash,
  type Frame,
  type FrameTx,
} from './lib/frametx.ts';
import { PROOF_BYTES, VERIFIER, generateKey, proofFrame, sign, verify, type LeanKey } from './lib/leansphincs.ts';
import { compile, deploy, loadPermit2 } from './lib/contracts.ts';
import { connect, sendRawTransaction, waitForFrameReceipt } from './lib/network.ts';

const dryRun = process.argv.includes('--dry-run');

// What the user wants done.
const TOKEN_A_TO_BOB = parseUnits('100', 18);
const TOKEN_B_TO_BOB = parseUnits('250', 18);
const ETH_TO_CHARLES = parseEther('0.01');
/** Permit2 nonces are unordered: any value not used before. Permit2 marks it used in a bitmap. */
const PERMIT2_NONCE = 0n;

// Frame gas limits. State gas is 1,530 per new state byte: 64 per new storage slot, 120 per new account.
const VERIFY_GAS = 30_000n;
const APPROVE_GAS = 50_000n;
const APPROVE_STATE_GAS = 150_000n; // one new allowance slot: 97,920
const PERMIT2_GAS = 200_000n;
const PERMIT2_STATE_GAS = 400_000n; // Bob's two balances and the nonce bitmap word: 293,760
const ETH_GAS = 100_000n;
const ETH_STATE_GAS = 400_000n; // Charles's account and the ETH transfer nonce: 281,520
const PRIORITY_FEE = 1_000_000_000n;

const step = (n: number, title: string) => console.log(`\n${n}. ${title}`);
const call = (abi: Abi, functionName: string, args: unknown[] = []) => encodeFunctionData({ abi, functionName, args });

async function main() {
  const net = await connect();
  const { client, funder } = net;
  const block = await client.getBlock();
  // Read the base fee and the time from the latest block when they are needed. On a fresh local chain, the latest
  // block at start is the genesis block, whose timestamp can be months old.
  const latest = () => client.getBlock();
  console.log('POC 1: Permit2 with a post-quantum account. The user signs; Alice sends and pays.');
  console.log(`network ${net.name} (chain id ${net.chainId}), block ${block.number}, base fee ${block.baseFeePerGas} wei`);

  step(1, 'Compile and generate keys');
  const artifacts = compile();
  const permit2Artifact = loadPermit2();
  const user = generateKey();
  const alice = generateKey();
  console.log(`   user's leanSPHINCS public key  ${user.publicKey} (36 bytes), claim key ${user.claimKey}`);
  console.log(`   Alice's leanSPHINCS public key ${alice.publicKey} (36 bytes), claim key ${alice.claimKey}`);
  const bob = privateKeyToAddress(generatePrivateKey());
  const charles = privateKeyToAddress(generatePrivateKey());
  console.log(`   Bob ${bob}, Charles ${charles} (fresh addresses)`);

  step(2, `Setup, paid by the funder ${funder.account!.address} (an ordinary ECDSA account)`);
  const permit2 = await deploy(client, funder, permit2Artifact);
  const tokenA = await deploy(client, funder, artifacts.TestToken, ['Token A', 'TKA']);
  const tokenB = await deploy(client, funder, artifacts.TestToken, ['Token B', 'TKB']);
  const userAccount = await deploy(client, funder, artifacts.PQAccount, [user.claimKey], parseEther('0.015'));
  const aliceAccount = await deploy(client, funder, artifacts.PQAccount, [alice.claimKey], parseEther('0.05'));
  for (const token of [tokenA, tokenB]) {
    const hash = await funder.writeContract({
      address: token,
      abi: artifacts.TestToken.abi,
      functionName: 'mint',
      args: [userAccount, parseUnits('1000', 18)],
      account: funder.account!,
      chain: funder.chain,
    });
    await client.waitForTransactionReceipt({ hash });
  }
  console.log(`   Permit2 ${permit2} (mainnet bytecode)`);
  console.log(`   token A ${tokenA}, token B ${tokenB}`);
  console.log(`   user's PQAccount  ${userAccount}: 1,000 A, 1,000 B, 0.015 ETH`);
  console.log(`   Alice's PQAccount ${aliceAccount}: 0.05 ETH for gas`);

  const names: Record<string, string> = {
    [VERIFIER.toLowerCase()]: 'LEANSPHINCS_VERIFIER',
    [permit2.toLowerCase()]: 'Permit2',
    [tokenA.toLowerCase()]: 'token A',
    [tokenB.toLowerCase()]: 'token B',
    [aliceAccount.toLowerCase()]: "Alice's PQAccount",
    [userAccount.toLowerCase()]: "user's PQAccount",
  };
  const verifyFrame = (account: Hex): Frame => ({
    mode: Mode.VERIFY,
    flags: Scope.EXECUTION_AND_PAYMENT,
    target: account,
    gas: VERIFY_GAS,
    stateGas: 0n,
    value: 0n,
    data: call(artifacts.PQAccount.abi, 'verify'),
  });

  step(3, "The user approves Permit2 for both tokens, once. This is the user's own frame transaction.");
  const approveTx: FrameTx = {
    chainId: BigInt(net.chainId),
    nonceKeys: [],
    nonce: BigInt(await client.getTransactionCount({ address: userAccount })),
    sender: userAccount,
    frames: [
      proofFrame(user, SIG_HASH_MSG, null),
      verifyFrame(userAccount),
      ...[tokenA, tokenB].map((token, i): Frame => ({
        mode: Mode.SENDER,
        flags: i === 0 ? ATOMIC_BATCH_FLAG : 0,
        target: token,
        gas: APPROVE_GAS,
        stateGas: APPROVE_STATE_GAS,
        value: 0n,
        data: call(artifacts.TestToken.abi, 'approve', [permit2, maxUint256]),
      })),
    ],
    maxFee: 0n,
    maxPriorityFee: PRIORITY_FEE,
    blobHashes: [],
  };
  const approval = signAsSender(approveTx, user, 0, (await latest()).baseFeePerGas ?? 0n);
  printFrames(approveTx, names, [
    `claim (user, signature hash) + ${PROOF_BYTES}-byte proof`,
    'verify()  → HASCLAIM, APPROVE(execution and payment)',
    'approve(Permit2, max)        ┐ atomic batch',
    'approve(Permit2, max)        ┘',
  ]);
  await send(client, approval.raw, approval.hash);

  step(4, 'The user signs two messages (off-chain, no transaction)');
  const deadline = (await latest()).timestamp + 3600n;
  const permit = {
    permitted: [
      { token: tokenA, amount: TOKEN_A_TO_BOB },
      { token: tokenB, amount: TOKEN_B_TO_BOB },
    ],
    nonce: PERMIT2_NONCE,
    deadline,
  };
  const permit2Domain = { name: 'Permit2', chainId: net.chainId, verifyingContract: permit2 } as const;
  const onchainSeparator = await client.readContract({ address: permit2, abi: permit2Artifact.abi, functionName: 'DOMAIN_SEPARATOR' });
  if (onchainSeparator !== eip712Domain(permit2Domain)) throw new Error('Permit2 domain separator mismatch');
  const permitDigest = hashTypedData({
    domain: permit2Domain,
    types: {
      PermitBatchTransferFrom: [
        { name: 'permitted', type: 'TokenPermissions[]' },
        { name: 'spender', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
      TokenPermissions: [
        { name: 'token', type: 'address' },
        { name: 'amount', type: 'uint256' },
      ],
    },
    primaryType: 'PermitBatchTransferFrom',
    message: { ...permit, spender: aliceAccount },
  });

  const account = getContract({ address: userAccount, abi: artifacts.PQAccount.abi, client });
  const ethNonce = (await account.read.ethTransferNonce()) as bigint;
  const ethDigest = hashTypedData({
    domain: { name: 'PQAccount', version: '1', chainId: net.chainId, verifyingContract: userAccount },
    types: {
      EthTransfer: [
        { name: 'to', type: 'address' },
        { name: 'amount', type: 'uint256' },
        { name: 'spender', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'EthTransfer',
    message: { to: charles, amount: ETH_TO_CHARLES, spender: aliceAccount, nonce: ethNonce, deadline },
  });
  const onchainEthDigest = await account.read.ethTransferDigest([charles, ETH_TO_CHARLES, aliceAccount, ethNonce, deadline]);
  if (onchainEthDigest !== ethDigest) throw new Error(`ETH digest mismatch: off-chain ${ethDigest}, on-chain ${onchainEthDigest}`);

  const permitSignature = sign(user, permitDigest);
  const ethSignature = sign(user, ethDigest);
  if (!verify(user.publicKey, permitDigest, permitSignature)) throw new Error('the permit signature does not verify');
  if (!verify(user.publicKey, ethDigest, ethSignature)) throw new Error('the ETH transfer signature does not verify');
  console.log(`   Permit2 batch permit: 100 A + 250 B, spender Alice's PQAccount, nonce ${PERMIT2_NONCE}, deadline ${deadline}`);
  console.log(`     EIP-712 digest ${permitDigest} (Permit2's domain separator matches)`);
  console.log(`   ETH transfer: ${formatEther(ETH_TO_CHARLES)} ETH to Charles, spender Alice's PQAccount, nonce ${ethNonce}`);
  console.log(`     EIP-712 digest ${ethDigest} (matches PQAccount.ethTransferDigest)`);
  console.log(`   Two leanSPHINCS signatures of ${(permitSignature.length - 2) / 2} bytes. The user hands Alice the messages and signatures.`);

  step(5, 'Alice builds the frame transaction');
  const permitTransferFrom = (permit2Artifact.abi as Abi).filter(
    (item) => item.type === 'function' && item.name === 'permitTransferFrom' && item.inputs[1].type === 'tuple[]',
  );
  const transferDetails = [
    { to: bob, requestedAmount: TOKEN_A_TO_BOB },
    { to: bob, requestedAmount: TOKEN_B_TO_BOB },
  ];
  const tx: FrameTx = {
    chainId: BigInt(net.chainId),
    nonceKeys: [],
    nonce: BigInt(await client.getTransactionCount({ address: aliceAccount })),
    sender: aliceAccount,
    frames: [
      // The user's two signatures. The protocol checks each one before any other frame runs.
      proofFrame(user, permitDigest, permitSignature),
      proofFrame(user, ethDigest, ethSignature),
      // Alice's signature over this transaction (message 0 = the signature hash). Filled in when she signs.
      proofFrame(alice, SIG_HASH_MSG, null),
      // Alice's account checks her claim and approves: it sends the transaction and pays for it.
      verifyFrame(aliceAccount),
      // As Alice: Permit2 moves the tokens. The owner is a contract, so Permit2 asks it: isValidSignature → HASCLAIM.
      {
        mode: Mode.SENDER,
        flags: ATOMIC_BATCH_FLAG,
        target: permit2,
        gas: PERMIT2_GAS,
        stateGas: PERMIT2_STATE_GAS,
        value: 0n,
        data: call(permitTransferFrom, 'permitTransferFrom', [permit, transferDetails, userAccount, '0x']),
      },
      // As Alice: the user's account sends the ETH it signed for.
      {
        mode: Mode.SENDER,
        flags: 0,
        target: userAccount,
        gas: ETH_GAS,
        stateGas: ETH_STATE_GAS,
        value: 0n,
        data: call(artifacts.PQAccount.abi, 'transferEth', [charles, ETH_TO_CHARLES, ethNonce, deadline]),
      },
    ],
    maxFee: 0n,
    maxPriorityFee: PRIORITY_FEE,
    blobHashes: [],
  };
  const pocTx = signAsSender(tx, alice, 2, (await latest()).baseFeePerGas ?? 0n);
  printFrames(tx, names, [
    `claim (user, permit digest) + ${PROOF_BYTES}-byte proof`,
    `claim (user, ETH transfer digest) + ${PROOF_BYTES}-byte proof`,
    `claim (Alice, signature hash) + ${PROOF_BYTES}-byte proof`,
    'verify()  → HASCLAIM, APPROVE(execution and payment)',
    'permitTransferFrom(permit, details, user, "")  ┐ atomic batch',
    'transferEth(Charles, 0.01 ETH, nonce, deadline) ┘',
  ]);

  if (dryRun) {
    console.log('\n--dry-run: not sent.');
    return;
  }

  step(6, 'Alice sends it');
  const aliceBefore = await client.getBalance({ address: aliceAccount });
  await send(client, pocTx.raw, pocTx.hash);
  if (net.explorer) console.log(`   ${net.explorer}/tx/${pocTx.hash}`);

  step(7, 'Result');
  const token = (address: Hex) => getContract({ address, abi: artifacts.TestToken.abi, client });
  const balance = async (address: Hex, owner: Hex) => formatUnits((await token(address).read.balanceOf([owner])) as bigint, 18);
  const bitmap = (await client.readContract({
    address: permit2,
    abi: permit2Artifact.abi,
    functionName: 'nonceBitmap',
    args: [userAccount, PERMIT2_NONCE >> 8n],
  })) as bigint;
  const aliceAfter = await client.getBalance({ address: aliceAccount });
  console.log(`   Bob:     ${await balance(tokenA, bob)} A, ${await balance(tokenB, bob)} B`);
  console.log(`   Charles: ${formatEther(await client.getBalance({ address: charles }))} ETH`);
  console.log(`   user's PQAccount: ${await balance(tokenA, userAccount)} A, ${await balance(tokenB, userAccount)} B, ${formatEther(await client.getBalance({ address: userAccount }))} ETH`);
  console.log(`   Permit2 nonce ${PERMIT2_NONCE} used: ${((bitmap >> (PERMIT2_NONCE & 0xffn)) & 1n) === 1n}; ETH transfer nonce now ${await account.read.ethTransferNonce()}`);
  console.log(`   Alice paid ${formatEther(aliceBefore - aliceAfter)} ETH in gas. The user paid nothing for this transaction.`);
}

/**
 * Fills in the fee, signs the transaction's signature hash as the sender and puts the proof into frame `proofIndex`.
 * The signature hash covers each proof's length, not its bytes, so adding the proof leaves it unchanged.
 */
function signAsSender(tx: FrameTx, key: LeanKey, proofIndex: number, baseFee: bigint) {
  const gasCeiling = maxGas(tx);
  tx.maxFee = gasCeiling * (2n * baseFee + tx.maxPriorityFee);
  const signatureHash = sigHash(tx);
  tx.frames[proofIndex] = proofFrame(key, SIG_HASH_MSG, sign(key, signatureHash));
  if (sigHash(tx) !== signatureHash) throw new Error('attaching the proof changed the signature hash');
  return { raw: encodeFrameTx(tx), hash: txHash(tx), signatureHash, gasCeiling };
}

function printFrames(tx: FrameTx, names: Record<string, string>, what: string[]) {
  const label = (address: Hex | null) => (address === null ? '(sender)' : (names[address.toLowerCase()] ?? address));
  console.log(`   sender ${label(tx.sender)} ${tx.sender}, nonce ${tx.nonce}`);
  console.log('   frame  mode    target                  gas       state gas  what');
  tx.frames.forEach((f, i) => {
    const mode = Object.keys(Mode).find((k) => Mode[k as keyof typeof Mode] === f.mode)!;
    console.log(`   ${i}      ${mode.padEnd(7)} ${label(f.target).padEnd(23)} ${String(f.gas).padEnd(9)} ${String(f.stateGas).padEnd(10)} ${what[i]}`);
  });
  const raw = encodeFrameTx(tx);
  console.log(`   signature hash ${sigHash(tx)}`);
  console.log(`   max gas ${maxGas(tx)}, max fee ${formatEther(tx.maxFee)} ETH, size ${(raw.length - 2) / 2} bytes`);
  console.log(`   tx hash ${txHash(tx)}`);
}

async function send(client: PublicClient, raw: Hex, hash: Hex) {
  const sent = await sendRawTransaction(client, raw);
  if (sent.toLowerCase() !== hash.toLowerCase()) throw new Error(`node returned hash ${sent}, expected ${hash}`);
  const receipt = await waitForFrameReceipt(client, hash);
  const status = ['failed', 'succeeded', 'skipped'];
  console.log(`   sent: block ${BigInt(receipt.blockNumber)}, status ${BigInt(receipt.status) === 1n ? 'success' : 'FAILED'}, gas used ${BigInt(receipt.gasUsed)}, payer ${receipt.payer}`);
  receipt.frameReceipts.forEach((fr, i) =>
    console.log(`   frame ${i}: ${status[Number(BigInt(fr.status))]}, execution gas ${BigInt(fr.executionGasUsed)}, state gas ${BigInt(fr.stateGasUsed)}, ${fr.logs.length} logs`),
  );
  if (BigInt(receipt.status) !== 1n) throw new Error(`transaction ${hash} failed`);
  return receipt;
}

/** EIP-712 domain separator for a domain without a version field, as Permit2 uses. */
function eip712Domain(domain: { name: string; chainId: number; verifyingContract: Hex }): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }],
      [
        keccak256(toHex('EIP712Domain(string name,uint256 chainId,address verifyingContract)')),
        keccak256(toHex(domain.name)),
        BigInt(domain.chainId),
        domain.verifyingContract,
      ],
    ),
  );
}

main().catch((e) => {
  console.error(`\nerror: ${e.shortMessage ?? e.message}`);
  if (e.details) console.error(e.details);
  process.exit(1);
});
