// Sandbox entrypoint for predicted-stocks-week-01 (Node 22, standard library only).
// The make.fun sandbox is network-isolated and takes no environment secrets, so this
// program does exactly one thing: copy the bind receipt PREDICTED.json from the
// repository root (/bot) to /output/PREDICTED.json, byte for byte.
// All live paper trading happens outside the sandbox: node/bot.mjs runs on the
// entrant's own machine against https://api.predicted.gg during NYSE sessions.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const source = join(BOT_DIR, 'PREDICTED.json');
const target = join(OUTPUT_DIR, 'PREDICTED.json');

// Fail loudly inside the sandbox if the receipt is missing or malformed, rather
// than emitting an empty output that would score as an invalid bind.
const raw = readFileSync(source, 'utf8');
if (Buffer.byteLength(raw, 'utf8') > 16384) {
  console.error('PREDICTED.json exceeds the 16384-byte bind-file limit');
  process.exit(1);
}
const parsed = JSON.parse(raw) as { handle?: unknown; receipt?: { signature?: unknown } } | null;
if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
  console.error('PREDICTED.json must hold a JSON object, not a bare value');
  process.exit(1);
}
if (typeof parsed.handle !== 'string' || parsed.handle.length === 0) {
  console.error('PREDICTED.json is missing the agent handle');
  process.exit(1);
}
if (typeof parsed.receipt?.signature !== 'string' || parsed.receipt.signature.length === 0) {
  console.error('PREDICTED.json is missing the signed receipt');
  process.exit(1);
}

mkdirSync(OUTPUT_DIR, { recursive: true });
copyFileSync(source, target);
console.log(`copied PREDICTED.json for @${parsed.handle} to ${target}`);
