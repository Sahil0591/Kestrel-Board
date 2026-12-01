// Stockfish 19 "lite single-threaded" WASM build from the `stockfish` npm
// package (nmrugg/stockfish.js, GPL-3.0). `scripts/copy-engine.mjs` copies the
// worker script and its .wasm into `public/engine/` before dev and build; the
// worker finds the .wasm next to itself. Single-threaded means no
// SharedArrayBuffer, so no COOP/COEP headers are needed on the host.

import type { WorkerFactory } from './adapter';

export const STOCKFISH_WORKER_FILE = 'stockfish-19-lite-single.js';

/** URL of the Stockfish worker script under the app's base path. */
export function stockfishWorkerUrl(base: string = import.meta.env.BASE_URL): string {
  return `${base.replace(/\/?$/, '/')}engine/${STOCKFISH_WORKER_FILE}`;
}

export const createStockfishWorker: WorkerFactory = () => new Worker(stockfishWorkerUrl());
