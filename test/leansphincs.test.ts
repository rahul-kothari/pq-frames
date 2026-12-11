// Checks bin/leansphincs against the leanSPHINCS known answer that ethrex tests its verifier with
// (crates/common/crypto/testdata/leansphincs_verify.txt on branch hegota-devnet-0, from leanVM c61a17c4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { keccak256, toHex, type Hex } from 'viem';
import { generateKey, sign, verify } from '../scripts/lib/leansphincs.ts';

const bin = new URL('../bin/leansphincs', import.meta.url).pathname;
const skip = existsSync(bin) ? false : 'bin/leansphincs not built: run tools/leansphincs/build.sh';

// Known answer: secret key byte i = 37i + 11, message byte i = 7i + 3.
const kat = {
  secretKey: toHex(Uint8Array.from({ length: 32 }, (_, i) => (37 * i + 11) & 0xff)),
  message: toHex(Uint8Array.from({ length: 36 }, (_, i) => (7 * i + 3) & 0xff)),
  publicKey: '0x171ba8066467a8204feed591aff77d156f2b0867cc9189896e627205a7d7c8aa9320b83b',
  signatureHash: '0xc54577ed4b46a3acdb5b5c460f6e208de06299e1b72968baa6d6add89e902244',
};

const cli = (args: string[], stdin?: string) => execFileSync(bin, args, { input: stdin, encoding: 'utf8' }).trim();

test('known answer: public key and (deterministic) signature', { skip }, () => {
  assert.equal(cli(['pubkey'], kat.secretKey), kat.publicKey);
  const signature = cli(['sign', kat.message], kat.secretKey) as Hex;
  assert.equal((signature.length - 2) / 2, 5646);
  assert.equal(keccak256(signature), kat.signatureHash);
  assert.equal(cli(['verify', kat.publicKey, kat.message, signature]), 'true');
});

test('a signature over one digest does not verify for another', { skip }, () => {
  const key = generateKey();
  const digest = keccak256('0x01');
  const signature = sign(key, digest);
  assert.ok(verify(key.publicKey, digest, signature));
  assert.ok(!verify(key.publicKey, keccak256('0x02'), signature));
  assert.ok(!verify(generateKey().publicKey, digest, signature));
});
