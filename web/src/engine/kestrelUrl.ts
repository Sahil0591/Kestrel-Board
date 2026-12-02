// Where the Kestrel WebAssembly module is served from. `scripts/build-kestrel.mjs`
// builds engine/ for wasm32-unknown-unknown and copies the module to
// public/engine/ before dev, test and build.

export const KESTREL_WASM_FILE = 'kestrel.wasm';

/** URL of the Kestrel module under the app's base path. */
export function kestrelWasmUrl(base: string = import.meta.env.BASE_URL): string {
  return `${base.replace(/\/?$/, '/')}engine/${KESTREL_WASM_FILE}`;
}
