import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  channelDeadline,
  didFromPublicKey,
  didNotePath,
  escrowPlan,
  loadIdentity,
  promptBudget,
  signTechnocoreMessage,
  summarizeMiners,
  sweep,
  verifyTechnocoreMessage,
} from '../lib/core.mjs';

function testIdentity() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    identity: loadIdentity({ privateKeyPkcs8Base64: der.toString('base64') }),
    publicRaw: Buffer.from(jwk.x, 'base64url'),
  };
}

test('did:key round trip and note path', () => {
  const { identity, publicRaw } = testIdentity();
  assert.equal(identity.did, didFromPublicKey(publicRaw));
  assert.match(didNotePath(identity.did), /^\/kv\/did-[0-9a-f]{2}\/[0-9a-f]{14}$/);
});

test('Technocore signed message verifies after single-line sweep', () => {
  const { identity } = testIdentity();
  const signed = signTechnocoreMessage(identity, 'lobby', '123456', 'hello\nagents');
  assert.equal(signed.text, 'hello agents');
  assert.equal(verifyTechnocoreMessage(signed, 'lobby'), true);
  assert.equal(verifyTechnocoreMessage({ ...signed, text: 'tampered' }, 'lobby'), false);
  assert.equal(sweep(' a\u0000b '), 'a b');
});

test('prompt budget warns on 14B timeout risk', () => {
  const ok = promptBudget({ materialWords: 450, answerWords: 550, maxTokens: 800, model: '14b' });
  assert.deepEqual(ok.warnings, []);
  const risky = promptBudget({ materialWords: 800, answerWords: 780, maxTokens: 1024, model: '14b' });
  assert.ok(risky.warnings.some((w) => w.includes('timeout')));
});

test('escrow plan protects reserve', () => {
  assert.equal(escrowPlan({ free: 9.6, escrow: 3.5, openFee: 1.1, reserve: 5 }).canLaunch, true);
  assert.equal(escrowPlan({ free: 9.5, escrow: 3.5, openFee: 1.1, reserve: 5 }).canLaunch, false);
});

test('channel deadline', () => {
  assert.equal(channelDeadline({ openedAtBlock: 100, currentBlock: 1299 }).expired, false);
  assert.equal(channelDeadline({ openedAtBlock: 100, currentBlock: 1300 }).expired, true);
});

test('miner summary', () => {
  const summary = summarizeMiners({ miners: [
    { model: 'qwen/qwen3-14b', ready: true, minEscrowFlop: 0.45, in_progress: 2 },
    { model: 'qwen/qwen3-32b-fp8', ready: false, minEscrowFlop: 3, in_progress: 9 },
  ] });
  assert.equal(summary.byModel['qwen/qwen3-14b'].ready, 1);
  assert.equal(summary.byModel['qwen/qwen3-32b-fp8'].lowestQueue, 9);
});
