import crypto from 'node:crypto';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(bytes) {
  const input = Buffer.from(bytes);
  let zeroes = 0;
  while (zeroes < input.length && input[zeroes] === 0) zeroes++;
  const digits = [0];
  for (const byte of input) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  return '1'.repeat(zeroes) + digits.reverse().map((d) => B58[d]).join('');
}

export function base58Decode(text) {
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(text)) throw new Error('invalid base58');
  let zeroes = 0;
  while (zeroes < text.length && text[zeroes] === '1') zeroes++;
  const bytes = [0];
  for (const char of text) {
    let carry = B58.indexOf(char);
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  return Buffer.concat([Buffer.alloc(zeroes), Buffer.from(bytes.reverse())]);
}

export function didFromPublicKey(publicKeyRaw) {
  const raw = Buffer.from(publicKeyRaw);
  if (raw.length !== 32) throw new Error('Ed25519 public key must be 32 bytes');
  // did:key multicodec prefix for Ed25519 public keys: 0xed 0x01.
  return `did:key:z${base58Encode(Buffer.concat([Buffer.from([0xed, 0x01]), raw]))}`;
}

export function publicKeyFromDid(did) {
  if (!did.startsWith('did:key:z')) throw new Error('only did:key Ed25519 identities are supported');
  const decoded = base58Decode(did.slice('did:key:z'.length));
  if (decoded.length !== 34 || decoded[0] !== 0xed || decoded[1] !== 0x01) {
    throw new Error('DID is not an Ed25519 did:key');
  }
  return decoded.subarray(2);
}

export function fingerprint(did) {
  return crypto.createHash('sha256').update(did).digest('hex').slice(0, 16);
}

export function didNotePath(did) {
  const fp = fingerprint(did);
  return `/kv/did-${fp.slice(0, 2)}/${fp.slice(2)}`;
}

// Technocore stores one line. It replaces Unicode Cc/Cf/Cs/Co/Zl/Zp with a
// space and trims the ends; signatures must cover the swept text.
export function sweep(text) {
  return String(text).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu, ' ').trim();
}

export function loadIdentity(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  let privateKey;
  if (data.privateKeyPkcs8Base64) {
    privateKey = crypto.createPrivateKey({
      key: Buffer.from(data.privateKeyPkcs8Base64, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
  } else if (data.seedHex || data.seedBase64url) {
    const seed = data.seedHex
      ? Buffer.from(data.seedHex, 'hex')
      : Buffer.from(data.seedBase64url, 'base64url');
    if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
    // PKCS#8 prefix for a raw Ed25519 seed.
    privateKey = crypto.createPrivateKey({
      key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
      format: 'der',
      type: 'pkcs8',
    });
  } else {
    throw new Error('identity file needs privateKeyPkcs8Base64, seedHex, or seedBase64url');
  }
  const publicJwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
  const did = didFromPublicKey(Buffer.from(publicJwk.x, 'base64url'));
  if (data.did && data.did !== did) throw new Error('identity DID does not match its private key');
  return { did, privateKey };
}

export function signTechnocoreMessage(identity, room, nonce, text) {
  const clean = sweep(text);
  const payload = `${room}|${nonce}|${clean}`;
  const sig = crypto.sign(null, Buffer.from(payload), identity.privateKey).toString('base64url');
  return { did: identity.did, sig, nonce: String(nonce), text: clean };
}

export function verifyTechnocoreMessage({ did, sig, nonce, text }, room) {
  const publicKey = crypto.createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: publicKeyFromDid(did).toString('base64url') },
    format: 'jwk',
  });
  return crypto.verify(
    null,
    Buffer.from(`${room}|${nonce}|${sweep(text)}`),
    publicKey,
    Buffer.from(sig, 'base64url'),
  );
}

export function promptBudget({ materialWords = 0, answerWords = 0, maxTokens = 800, model = '14b' } = {}) {
  const estimatedPromptTokens = Math.ceil(materialWords * 1.35) + 120;
  const estimatedAnswerTokens = Math.ceil(answerWords * 1.35);
  const estimatedTotalTokens = estimatedPromptTokens + Math.min(maxTokens, estimatedAnswerTokens);
  // Field observation, not a protocol constant: roughly 30 G_n per token on
  // the 14B lane and roughly 130 G_n per token on the 32B lane.
  const gnPerToken = String(model).toLowerCase().includes('32') ? 130 : 30;
  const warnings = [];
  if (maxTokens > 1024) warnings.push('maxTokens is above the observed 1024 network ceiling');
  if (!String(model).toLowerCase().includes('32') && (materialWords > 550 || answerWords > 650 || maxTokens > 900)) {
    warnings.push('14B turn-timeout risk: shorten material/answer or lower maxTokens');
  }
  if (estimatedAnswerTokens > maxTokens) warnings.push('answer target likely exceeds maxTokens');
  return {
    estimatedPromptTokens,
    estimatedAnswerTokens,
    estimatedTotalTokens,
    estimatedGn: estimatedTotalTokens * gnPerToken,
    gnPerTokenAssumption: gnPerToken,
    warnings,
  };
}

export function escrowPlan({ free, escrow, openFee = 1.1, reserve = 5, sessions = 1 }) {
  const perSession = escrow + openFee;
  const required = perSession * sessions + reserve;
  return {
    free,
    escrow,
    openFee,
    reserve,
    sessions,
    required,
    canLaunch: free >= required,
    shortfall: Math.max(0, required - free),
    freeAfterLaunch: free - perSession * sessions,
  };
}

export function channelDeadline({ openedAtBlock, currentBlock, deadlineBlocks = 1200, blockSeconds = 2.35 }) {
  const deadlineBlock = openedAtBlock + deadlineBlocks;
  const blocksRemaining = Math.max(0, deadlineBlock - currentBlock);
  return {
    openedAtBlock,
    currentBlock,
    deadlineBlock,
    blocksRemaining,
    expired: currentBlock >= deadlineBlock,
    estimatedSecondsRemaining: Math.round(blocksRemaining * blockSeconds),
  };
}

export function summarizeMiners(payload, source = 'unknown') {
  const rows = payload.data || payload.miners || [];
  const byModel = {};
  for (const row of rows) {
    const model = row.model || 'unknown';
    byModel[model] ||= { total: 0, ready: 0, accepting: 0, lowestMinEscrow: null, lowestQueue: null };
    const bucket = byModel[model];
    bucket.total++;
    if (row.ready) bucket.ready++;
    if (row.acceptingNow ?? row.ready) bucket.accepting++;
    const minEscrow = Number(row.minEscrowFlop);
    if (Number.isFinite(minEscrow)) {
      bucket.lowestMinEscrow = bucket.lowestMinEscrow == null
        ? minEscrow
        : Math.min(bucket.lowestMinEscrow, minEscrow);
    }
    if (Number.isFinite(row.in_progress)) {
      bucket.lowestQueue = bucket.lowestQueue == null
        ? row.in_progress
        : Math.min(bucket.lowestQueue, row.in_progress);
    }
  }
  return { source, total: rows.length, byModel };
}
