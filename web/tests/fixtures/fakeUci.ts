// A scripted UCI engine behind the WorkerLike interface. It answers `uci`
// and `isready`, remembers the last `position fen`, and answers every `go`
// with the lines from `respond` (which must end with exactly one bestmove).
// Replies arrive on a microtask, like a real worker's messages.

import type { WorkerLike } from '../../src/engine';

export type Responder = (fen: string, go: string) => string[];

export class ScriptedWorker implements WorkerLike {
  sent: string[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  private fen = '';
  private readonly respond: Responder;

  constructor(respond: Responder) {
    this.respond = respond;
  }

  postMessage(command: string): void {
    this.sent.push(command);
    if (command === 'uci') this.reply(['id name ScriptFish', 'uciok']);
    else if (command === 'isready') this.reply(['readyok']);
    else if (command.startsWith('position fen ')) this.fen = command.slice('position fen '.length);
    else if (command.startsWith('go')) this.reply(this.respond(this.fen, command));
    // `stop` needs no answer: every `go` already gets its bestmove.
  }

  terminate(): void {
    this.terminated = true;
  }

  /** Commands of a kind, e.g. all `go` lines. */
  commands(prefix: string): string[] {
    return this.sent.filter((c) => c.startsWith(prefix));
  }

  private reply(lines: string[]): void {
    queueMicrotask(() => {
      for (const data of lines) this.onmessage?.({ data } as MessageEvent);
    });
  }
}
