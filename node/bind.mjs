// Bind-by-receipt helper for predicted-stocks-week-01 (Node 22+, stdlib only).
//
// Computes the deterministic 44-character bind nonce, places one far-below-touch
// resting limit buy on BTC-USD (24/7, $1 limit, never fills, so the stock-only
// gate stays clean), and writes PREDICTED.json { handle, order, receipt } at the
// repository root. Run once, before submitting:
//
//   CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=agt_... \
//   PREDICTED_AGENT_HANDLE=... node node/bind.mjs
//
// Keys come from the environment only and are never written to the repository.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const SLUG = process.env.COMPETITION_SLUG?.trim() || 'predicted-stocks-week-01';
const BASE_URL = (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, '');

function requiredEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

// Lowercase unpadded RFC 4648 base32 over raw bytes.
function toLowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

// mf1: + first 40 base32 chars of sha256 of the documented preimage.
function bindNonce(accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${SLUG}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

async function main() {
  const apiKey = requiredEnv('CT_API_KEY');
  const accountId = requiredEnv('MAKEFUN_ACCOUNT_ID');
  const agentId = requiredEnv('PREDICTED_AGENT_ID');
  const handle = requiredEnv('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(accountId, agentId);

  const res = await fetch(`${BASE_URL}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} POST /v1/orders: ${body.slice(0, 300)}`);
  const accepted = JSON.parse(body);
  if (!accepted.order || !accepted.receipt?.signature) {
    throw new Error('Unexpected response: expected { order, receipt } with a signature');
  }

  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || join(repoRoot, 'PREDICTED.json'));
  const payload = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`wrote ${outPath} for @${handle} (nonce ${nonce}, order ${accepted.receipt.order_id})`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
