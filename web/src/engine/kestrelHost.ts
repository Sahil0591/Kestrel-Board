// Runs the Kestrel WebAssembly module (engine/src/wasm.rs) and speaks UCI with
// it one line at a time. Used by the Kestrel Web Worker and by the Node smoke
// test. The module has no threads: a `go` is searched in short steps, each
// scheduled as a new task, so commands such as `stop` are handled in between.

export interface KestrelExports {
  memory: WebAssembly.Memory;
  kestrel_input_ptr(): number;
  kestrel_input_capacity(): number;
  kestrel_command(len: number): number;
  kestrel_step(): number;
}

export interface KestrelHost {
  /** Sends one UCI command line (without a newline). */
  send(line: string): void;
}

export interface KestrelHostOptions {
  /** Runs `fn` in a later task. Default: `setTimeout(fn, 0)`. */
  schedule?: (fn: () => void) => void;
  /** Milliseconds clock for the engine. Default: `performance.now()`. */
  now?: () => number;
}

/** Instantiates the module from its bytes; `onLine` receives every output line. */
export async function createKestrelHost(
  wasm: BufferSource,
  onLine: (line: string) => void,
  options: KestrelHostOptions = {},
): Promise<KestrelHost> {
  const schedule = options.schedule ?? ((fn: () => void) => void setTimeout(fn, 0));
  const now = options.now ?? (() => performance.now());
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let exports: KestrelExports | null = null;

  const imports = {
    env: {
      kestrel_now_ms: (): number => now(),
      kestrel_output: (ptr: number, len: number): void => {
        if (!exports) return;
        onLine(decoder.decode(new Uint8Array(exports.memory.buffer, ptr, len)));
      },
    },
  };
  const { instance } = await WebAssembly.instantiate(wasm, imports);
  const ex = instance.exports as unknown as KestrelExports;
  exports = ex;
  const capacity = ex.kestrel_input_capacity();

  let stepping = false;
  let quit = false;
  const step = (): void => {
    if (quit) return;
    if (ex.kestrel_step() === 1) {
      schedule(step);
    } else {
      stepping = false;
    }
  };

  return {
    send(line: string): void {
      if (quit) return;
      const bytes = encoder.encode(line.trim()).subarray(0, capacity);
      // Get the pointer first: the call may grow the memory, which detaches any
      // earlier view of `memory.buffer`.
      const ptr = ex.kestrel_input_ptr();
      new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
      const status = ex.kestrel_command(bytes.length);
      if (status === -1) {
        quit = true;
        return;
      }
      if (status === 1 && !stepping) {
        stepping = true;
        schedule(step);
      }
    },
  };
}
