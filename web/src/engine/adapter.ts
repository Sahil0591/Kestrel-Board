// Engine-agnostic UCI adapter over a Web Worker. The worker is created by an
// injected factory, so Stockfish (v1) and Kestrel WASM (v2) are drop-in
// replacements for each other as long as they speak UCI over postMessage.
//
// Search lifecycle: one search at a time. A new position while a search runs
// sends `stop`, then waits for that search's `bestmove` before sending the
// new `position` + `go`. Info lines that arrive in between belong to the old
// position and are dropped, so the UI never shows a stale evaluation.
//
// `analyse` runs `go infinite`; `search` runs a bounded `go depth / movetime /
// nodes` and reports its `bestmove`. Both follow the same rules. Options and
// `ucinewgame` sent after the handshake wait until no search is running, are
// followed by `isready`, and the next `go` waits for its `readyok`.

import { evaluationFromInfo } from '../lib/eval';
import {
  goInfinite,
  goLimits,
  isReady,
  parseUciLine,
  positionFen,
  setOption,
  stop,
  uci,
  uciNewGame,
  type SearchLimits,
} from '../lib/uci';
import type { Color, Evaluation, UciInfo } from '../types';

/** The part of `Worker` the adapter uses. */
export interface WorkerLike {
  postMessage(message: string): void;
  terminate(): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type WorkerFactory = () => WorkerLike;

export interface EngineAdapterOptions {
  /** UCI options sent after `uciok`, e.g. `{ Hash: 32 }`. */
  options?: Record<string, string | number | boolean>;
  /** Called once when the engine fails to load or the worker errors. */
  onError?: (message: string) => void;
}

export type InfoListener = (evaluation: Evaluation, info: UciInfo) => void;
export type BestmoveListener = (move: string | null) => void;

export type { SearchLimits };

interface SearchRequest {
  fen: string;
  turn: Color;
  /** The `go` command for this search. */
  go: string;
  onInfo: InfoListener;
  onBestmove?: BestmoveListener;
}

type Phase = 'created' | 'handshake' | 'ready' | 'failed' | 'destroyed';

/** Side to move from a FEN's second field (White when missing or invalid). */
export function turnFromFen(fen: string): Color {
  return fen.trim().split(/\s+/)[1] === 'b' ? 'black' : 'white';
}

export class EngineAdapter {
  private readonly factory: WorkerFactory;
  private readonly opts: EngineAdapterOptions;
  private worker: WorkerLike | null = null;
  private phase: Phase = 'created';
  private engineName: string | undefined;
  private readyWaiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];

  /** The search the engine is running now, if any. */
  private current: SearchRequest | null = null;
  /** True after `stop` was sent and before its `bestmove` arrived. */
  private stopping = false;
  /** The search to start once the engine is idle and ready. */
  private pending: SearchRequest | null = null;
  /** Commands (options, ucinewgame) waiting for the engine to be idle. */
  private queued: string[] = [];
  /** `isready` sent after queued commands whose `readyok` has not arrived. */
  private awaitingReady = 0;

  constructor(factory: WorkerFactory, options: EngineAdapterOptions = {}) {
    this.factory = factory;
    this.opts = options;
  }

  /** Engine name from `id name`, once the handshake has finished. */
  get name(): string | undefined {
    return this.engineName;
  }

  get isReady(): boolean {
    return this.phase === 'ready';
  }

  /** True while a search for the latest requested position is running. */
  get isSearching(): boolean {
    return this.current !== null && !this.stopping;
  }

  /**
   * Starts the worker and runs the `uci` / `isready` handshake. Safe to call
   * more than once; resolves when the engine answered `readyok`.
   */
  init(): Promise<void> {
    if (this.phase === 'ready') return Promise.resolve();
    if (this.phase === 'failed' || this.phase === 'destroyed') {
      return Promise.reject(new Error(`engine ${this.phase}`));
    }
    const promise = new Promise<void>((resolve, reject) => {
      this.readyWaiters.push({ resolve, reject });
    });
    if (this.phase === 'created') {
      this.phase = 'handshake';
      try {
        this.worker = this.factory();
      } catch (err) {
        this.fail(`Engine failed to start: ${err instanceof Error ? err.message : String(err)}`);
        return promise;
      }
      this.worker.onmessage = (event: MessageEvent) => this.onLine(event.data);
      this.worker.onerror = () => this.fail('Engine failed to load.');
      this.send(uci());
    }
    return promise;
  }

  /**
   * Analyse `fen` with `go infinite`. Replaces any running or queued search;
   * `onInfo` only ever sees exact, White-POV evaluations of this position.
   */
  analyse(fen: string, onInfo: InfoListener, onBestmove?: BestmoveListener): void {
    this.request(fen, goInfinite(), onInfo, onBestmove);
  }

  /**
   * Bounded search of `fen` (`go depth / movetime / nodes`, whichever limits
   * are given). Replaces any running or queued search like `analyse`;
   * `onBestmove` gets the engine's move when the search finishes by itself.
   */
  search(
    fen: string,
    limits: SearchLimits,
    onInfo: InfoListener,
    onBestmove?: BestmoveListener,
  ): void {
    this.request(fen, goLimits(limits), onInfo, onBestmove);
  }

  /**
   * Sets a UCI option. Before the handshake it is sent with the constructor
   * options; afterwards it waits for any running search to finish (it does
   * not stop it) and the next search waits for the engine's `readyok`.
   */
  setOption(name: string, value: string | number | boolean): void {
    this.command(setOption(name, value));
  }

  /** Sends `ucinewgame`, queued like `setOption`. */
  newGame(): void {
    this.command(uciNewGame());
  }

  private request(
    fen: string,
    go: string,
    onInfo: InfoListener,
    onBestmove: BestmoveListener | undefined,
  ): void {
    if (this.phase === 'failed' || this.phase === 'destroyed') return;
    const request: SearchRequest = { fen, turn: turnFromFen(fen), go, onInfo };
    if (onBestmove) request.onBestmove = onBestmove;
    this.pending = request;
    if (this.phase === 'created') {
      this.init().catch(() => undefined);
      return;
    }
    if (this.phase !== 'ready') return;
    if (this.current) {
      this.requestStop();
      return;
    }
    this.startPending();
  }

  /** Stops the running search (if any) and drops any queued one. */
  stop(): void {
    this.pending = null;
    if (this.current) this.requestStop();
  }

  /** Terminates the worker. The adapter cannot be used afterwards. */
  destroy(): void {
    this.pending = null;
    this.current = null;
    this.queued = [];
    this.awaitingReady = 0;
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    this.rejectWaiters(new Error('engine destroyed'));
    this.phase = 'destroyed';
  }

  private requestStop(): void {
    if (!this.stopping) {
      this.stopping = true;
      this.send(stop());
    }
  }

  private command(cmd: string): void {
    if (this.phase === 'failed' || this.phase === 'destroyed') return;
    this.queued.push(cmd);
    if (this.phase === 'created') {
      this.init().catch(() => undefined);
      return;
    }
    // During the handshake the queue is sent right after `uciok`.
    if (this.phase === 'ready' && !this.current) this.flushQueued();
  }

  /** Sends the queued commands and one `isready`. Only call while idle. */
  private flushQueued(): void {
    if (this.queued.length === 0) return;
    for (const cmd of this.queued) this.send(cmd);
    this.queued = [];
    this.awaitingReady += 1;
    this.send(isReady());
  }

  private startPending(): void {
    const next = this.pending;
    if (!next || this.awaitingReady > 0) return;
    this.pending = null;
    this.current = next;
    this.stopping = false;
    this.send(positionFen(next.fen));
    this.send(next.go);
  }

  private onLine(data: unknown): void {
    if (typeof data !== 'string') return;
    // Some builds batch several lines into one message.
    for (const line of data.split(/\r?\n/)) {
      if (line.trim() !== '') this.onMessage(line);
    }
  }

  private onMessage(line: string): void {
    const msg = parseUciLine(line);
    switch (msg.type) {
      case 'id':
        if (msg.name !== undefined) this.engineName = msg.name;
        return;
      case 'uciok':
        if (this.phase !== 'handshake') return;
        for (const [name, value] of Object.entries(this.opts.options ?? {})) {
          this.send(setOption(name, value));
        }
        for (const cmd of this.queued) this.send(cmd);
        this.queued = [];
        this.send(isReady());
        return;
      case 'readyok':
        if (this.phase === 'ready' && this.awaitingReady > 0) {
          this.awaitingReady -= 1;
          if (!this.current) this.startPending();
          return;
        }
        if (this.phase !== 'handshake') return;
        this.phase = 'ready';
        for (const w of this.readyWaiters) w.resolve();
        this.readyWaiters = [];
        // Commands that arrived between uciok and readyok.
        this.flushQueued();
        this.startPending();
        return;
      case 'info': {
        const search = this.current;
        if (!search || this.stopping) return;
        const info = msg.info;
        if (info.multipv !== undefined && info.multipv !== 1) return;
        const evaluation = evaluationFromInfo(info, search.turn);
        if (evaluation) search.onInfo(evaluation, info);
        return;
      }
      case 'bestmove': {
        const search = this.current;
        if (!search) return;
        const wasStopping = this.stopping;
        this.current = null;
        this.stopping = false;
        // Options queued during the search go first; the next `go` waits for readyok.
        this.flushQueued();
        if (!wasStopping) search.onBestmove?.(msg.move);
        this.startPending();
        return;
      }
      default:
        return;
    }
  }

  private fail(message: string): void {
    if (this.phase === 'failed' || this.phase === 'destroyed') return;
    this.phase = 'failed';
    this.current = null;
    this.pending = null;
    this.queued = [];
    this.awaitingReady = 0;
    this.rejectWaiters(new Error(message));
    this.opts.onError?.(message);
  }

  private rejectWaiters(err: Error): void {
    for (const w of this.readyWaiters) w.reject(err);
    this.readyWaiters = [];
  }

  private send(command: string): void {
    this.worker?.postMessage(command);
  }
}
