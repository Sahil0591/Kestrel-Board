// Worker factory for the Kestrel engine (Rust compiled to WebAssembly, see
// engine/src/wasm.rs). Vite bundles kestrel.worker.ts as a module worker; the
// worker fetches the .wasm from public/engine/. Plugs into EngineAdapter just
// like the Stockfish worker.

import type { WorkerFactory } from './adapter';

export { KESTREL_WASM_FILE, kestrelWasmUrl } from './kestrelUrl';

export const createKestrelWorker: WorkerFactory = () =>
  new Worker(new URL('./kestrel.worker.ts', import.meta.url), { type: 'module' });
