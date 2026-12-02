// Web Worker running the Kestrel engine (WebAssembly, single-threaded, so the
// host needs no COOP/COEP headers). Speaks UCI over postMessage exactly like
// the Stockfish worker: one command string in, one output line per message.
// Commands that arrive while the module loads are queued.

import { createKestrelHost, type KestrelHost } from './kestrelHost';
import { kestrelWasmUrl } from './kestrelUrl';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const queue: string[] = [];
let host: KestrelHost | null = null;

scope.onmessage = (event: MessageEvent) => {
  if (typeof event.data !== 'string') return;
  for (const line of event.data.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    if (host) host.send(line);
    else queue.push(line);
  }
};

fetch(kestrelWasmUrl())
  .then((response) => {
    if (!response.ok) throw new Error(`Kestrel engine download failed (HTTP ${response.status})`);
    return response.arrayBuffer();
  })
  .then((bytes) => createKestrelHost(bytes, (line) => scope.postMessage(line)))
  .then((h) => {
    host = h;
    for (const line of queue.splice(0)) h.send(line);
  })
  .catch((err: unknown) => {
    // Rethrow outside the promise so the page sees the worker's error event.
    setTimeout(() => {
      throw err instanceof Error ? err : new Error(String(err));
    });
  });
