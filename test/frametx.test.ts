// Checks the frame-tx encoder against the EIP-8141 transaction-hash vectors at commit 4ac9c0fd,
// the commit hegota-devnet-0 pins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keccak256, type Hex } from 'viem';
import {
  Mode,
  decodeFrameTx,
  encodeFrameTx,
  proofOf,
  sigHash,
  signingPreimage,
  txHash,
  witnessHash,
} from '../scripts/lib/frametx.ts';

type Vector = {
  name: string;
  rawTransaction: Hex;
  sigHash: Hex;
  proofDigests: Hex[];
  witnessHash: Hex;
  txHash: Hex;
  partial?: { signingPreimage: Hex };
};

const vectors: Vector[] = JSON.parse(
  readFileSync(new URL('./vectors/eip8141-tx-hash-4ac9c0fd.json', import.meta.url), 'utf8'),
);

for (const v of vectors) {
  test(`EIP-8141 vector "${v.name}"`, () => {
    const tx = decodeFrameTx(v.rawTransaction);
    assert.equal(encodeFrameTx(tx), v.rawTransaction, 'decode then encode gives the same bytes');
    assert.equal(sigHash(tx), v.sigHash, 'signature hash');
    const digests = tx.frames.filter((f) => f.mode === Mode.PROOF).map((f) => keccak256(proofOf(f)));
    assert.deepEqual(digests, v.proofDigests, 'proof digests');
    assert.equal(witnessHash(tx), v.witnessHash, 'witness hash');
    assert.equal(txHash(tx), v.txHash, 'transaction hash');
    if (v.partial) assert.equal(signingPreimage(tx), v.partial.signingPreimage, 'signing preimage');
  });
}

test('a new proof of the same length keeps the signature hash and changes the transaction hash', () => {
  const tx = decodeFrameTx(vectors.find((v) => v.name === 'mixed')!.rawTransaction);
  const i = tx.frames.findIndex((f) => f.mode === Mode.PROOF);
  const other = structuredClone(tx);
  const d = other.frames[i].data;
  other.frames[i].data = `${d.slice(0, -2)}${d.endsWith('ff') ? '00' : 'ff'}` as Hex;
  assert.equal(sigHash(other), sigHash(tx));
  assert.notEqual(txHash(other), txHash(tx));
});

test('a longer proof changes the signature hash', () => {
  const tx = decodeFrameTx(vectors.find((v) => v.name === 'mixed')!.rawTransaction);
  const i = tx.frames.findIndex((f) => f.mode === Mode.PROOF);
  const other = structuredClone(tx);
  other.frames[i].data = `${other.frames[i].data}00` as Hex;
  assert.notEqual(sigHash(other), sigHash(tx));
});
