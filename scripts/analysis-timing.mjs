// Times the Kestrel WebAssembly module at fixed depths the way Review uses it:
// the positions of a few games analysed one after another, one `go depth` each.
// The games are self-play at depth 6 from four book openings, so the numbers are
// repeatable. Used to choose ANALYSIS_DEPTH in web/src/engine/profiles.ts
// (docs/TESTING.md, "Analysis depth timing").
//
// Usage: node scripts/analysis-timing.mjs [depths] [wasm]
//   depths: comma-separated (default 10,11,12,13); wasm: default
//   web/public/engine/kestrel.wasm (built by `npm run dev`, `npm test` or
//   `npm run build` in web/). Needs the book in tools/ (docs/TESTING.md).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const depths = (process.argv[2] ?? '10,11,12,13').split(',').map(Number);
const wasm = readFileSync(process.argv[3] ?? join(root, 'web', 'public', 'engine', 'kestrel.wasm'));
const book = readFileSync(join(root, 'tools', 'UHO_Lichess_4852_v1.epd'), 'utf8')
  .split('\n')
  .filter(Boolean);

const decoder = new TextDecoder();
const encoder = new TextEncoder();
let ex;
let lines = [];
let waiter = null;
const { instance } = await WebAssembly.instantiate(wasm, {
  env: {
    kestrel_now_ms: () => performance.now(),
    kestrel_output: (ptr, len) => {
      lines.push(decoder.decode(new Uint8Array(ex.memory.buffer, ptr, len)));
      waiter?.();
    },
  },
});
ex = instance.exports;

// Same protocol as web/src/engine/kestrelHost.ts, stepping with setImmediate.
const step = () => {
  if (ex.kestrel_step() === 1) setImmediate(step);
};
const send = (line) => {
  const bytes = encoder.encode(line);
  const ptr = ex.kestrel_input_ptr();
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  if (ex.kestrel_command(bytes.length) === 1) setImmediate(step);
};
/** Sends a position and a go command; resolves with the best move. */
const go = (position, command) =>
  new Promise((resolve) => {
    lines = [];
    waiter = () => {
      const last = lines.at(-1);
      if (last.startsWith('bestmove')) {
        waiter = null;
        resolve(last.split(' ')[1]);
      }
    };
    send(position);
    send(command);
  });
const position = (fen, moves) => `position fen ${fen} moves ${moves.join(' ')}`.trim();

const games = [];
for (const i of [0, 1200, 2400, 3600]) {
  const fen = `${book[i].split(' ').slice(0, 4).join(' ')} 0 1`;
  const moves = [];
  send('ucinewgame');
  for (let ply = 0; ply < 70; ply++) {
    const move = await go(position(fen, moves), 'go depth 6');
    if (!move || move === '(none)') break;
    moves.push(move);
  }
  games.push({ fen, moves });
}

for (const depth of depths) {
  const times = [];
  for (const { fen, moves } of games) {
    send('ucinewgame');
    for (let k = 0; k <= moves.length; k++) {
      const start = performance.now();
      await go(position(fen, moves.slice(0, k)), `go depth ${depth}`);
      times.push(performance.now() - start);
    }
  }
  times.sort((a, b) => a - b);
  const at = (q) => times[Math.floor(times.length * q)].toFixed(0);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  console.log(
    `depth ${depth}: ${times.length} positions, average ${avg.toFixed(0)} ms, ` +
      `median ${at(0.5)}, p90 ${at(0.9)}, max ${times.at(-1).toFixed(0)}`,
  );
}
