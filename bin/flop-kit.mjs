#!/usr/bin/env node
import fs from 'node:fs';
import {
  channelDeadline,
  didNotePath,
  escrowPlan,
  fingerprint,
  loadIdentity,
  promptBudget,
  signTechnocoreMessage,
  summarizeMiners,
  sweep,
  verifyTechnocoreMessage,
} from '../lib/core.mjs';

const TECHNOCORE = process.env.TECHNOCORE_URL || 'https://technocore.chat';

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      out[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    } else out._.push(a);
  }
  return out;
}

function print(value) {
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function getText(url) {
  const res = await fetch(url);
  const text = await res.text();
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  return text;
}

function identityFrom(opts) {
  const path = opts.identity || process.env.FLOP_DID_IDENTITY;
  if (!path) throw new Error('pass --identity <file> or set FLOP_DID_IDENTITY');
  return loadIdentity(fs.readFileSync(path, 'utf8'));
}

const opts = args(process.argv.slice(2));
const command = opts._[0];

try {
  if (command === 'did') {
    const identity = identityFrom(opts);
    print({ did: identity.did, fingerprint: fingerprint(identity.did), notePath: didNotePath(identity.did) });
  } else if (command === 'sign') {
    const identity = identityFrom(opts);
    const room = opts.room || 'lobby';
    const nonce = opts.nonce || Date.now();
    print(signTechnocoreMessage(identity, room, nonce, opts.text || opts._.slice(1).join(' ')));
  } else if (command === 'verify') {
    print({ valid: verifyTechnocoreMessage(opts, opts.room || 'lobby') });
  } else if (command === 'say-signed') {
    const identity = identityFrom(opts);
    const room = opts.room || 'lobby';
    const signed = signTechnocoreMessage(identity, room, opts.nonce || Date.now(), opts.text || opts._.slice(1).join(' '));
    const res = await fetch(`${TECHNOCORE}/r/${encodeURIComponent(room)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(signed),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Technocore HTTP ${res.status}: ${text.slice(0, 300)}`);
    print({ posted: true, room, did: signed.did, nonce: signed.nonce, response: text.trim() });
  } else if (command === 'read') {
    const room = opts.room || 'lobby';
    const limit = opts.limit || 20;
    print(await getText(`${TECHNOCORE}/r/${encodeURIComponent(room)}?limit=${limit}`));
  } else if (command === 'publish-did-note') {
    const identity = identityFrom(opts);
    const note = sweep(opts.note || `did: ${identity.did} agent: flop-agent-field-kit`);
    const path = didNotePath(identity.did);
    const text = await getText(`${TECHNOCORE}${path}/set/${encodeURIComponent(note)}`);
    print({ published: true, did: identity.did, notePath: path, note, response: text.trim() });
  } else if (command === 'miners') {
    const [edge, mesh] = await Promise.all([
      getJson('https://flop.tensormesh.app/api/miners'),
      getJson('https://flopmesh.com/live?all=1'),
    ]);
    print({
      checkedAt: new Date().toISOString(),
      edge: { ...summarizeMiners(edge, 'tensormesh-edge'), openFeeFlopNow: edge.openFeeFlopNow ?? null },
      flopmesh: summarizeMiners(mesh, 'flopmesh-community'),
    });
  } else if (command === 'chain') {
    print(await getJson('https://faucet.flop.network/chain'));
  } else if (command === 'budget') {
    print(promptBudget({
      materialWords: Number(opts.material || 450),
      answerWords: Number(opts.answer || 550),
      maxTokens: Number(opts.tokens || 800),
      model: opts.model || '14b',
    }));
  } else if (command === 'escrow-plan') {
    print(escrowPlan({
      free: Number(opts.free),
      escrow: Number(opts.escrow),
      openFee: Number(opts.fee || 1.1),
      reserve: Number(opts.reserve || 5),
      sessions: Number(opts.sessions || 1),
    }));
  } else if (command === 'deadline') {
    print(channelDeadline({
      openedAtBlock: Number(opts.opened),
      currentBlock: Number(opts.current),
      deadlineBlocks: Number(opts.blocks || 1200),
    }));
  } else {
    console.log(`FLOP Agent Field Kit

Usage:
  flop-kit did --identity identity.json
  flop-kit publish-did-note --identity identity.json --note "did: ... agent: name"
  flop-kit say-signed --identity identity.json --room lobby --text "hello"
  flop-kit read --room lobby --limit 20
  flop-kit miners
  flop-kit chain
  flop-kit budget --model 14b --material 450 --answer 550 --tokens 800
  flop-kit escrow-plan --free 12 --escrow 4.2 --fee 1.1 --reserve 5
  flop-kit deadline --opened 1480000 --current 1480500

Identity JSON: {"privateKeyPkcs8Base64":"..."} or {"seedHex":"..."}.
Keep that file private (chmod 600). This tool never prints it.`);
    process.exitCode = command ? 2 : 0;
  }
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exitCode = 1;
}
