// Copies the Stockfish worker script, its .wasm and the GPL licence text from
// node_modules/stockfish into public/engine/ (gitignored). Run by predev and
// prebuild. Single-threaded lite build: works without COOP/COEP headers.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'stockfish');
const out = join(root, 'public', 'engine');
const files = [
  ['bin/stockfish-19-lite-single.js', 'stockfish-19-lite-single.js'],
  ['bin/stockfish-19-lite-single.wasm', 'stockfish-19-lite-single.wasm'],
  ['Copying.txt', 'COPYING.txt'],
];

mkdirSync(out, { recursive: true });
for (const [from, to] of files) {
  const path = join(src, from);
  if (!existsSync(path)) {
    console.error(`copy-engine: missing ${path}; run npm install`);
    process.exit(1);
  }
  copyFileSync(path, join(out, to));
}
console.log(`copy-engine: copied ${files.length} files to public/engine/`);
