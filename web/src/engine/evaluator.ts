// Evaluates positions one after another at a fixed depth, each to completion,
// and caches the result per FEN. Play's evaluator (score before and after the
// player's move) and Review's analysis both use it. The principal variation
// is never stored: a result holds only the score and the engine's best move.

import type { EngineScore, Evaluation } from '../types';
import type { EngineAdapter } from './adapter';

export interface PositionAnalysis {
  /** White's point of view. */
  score: EngineScore;
  depth: number;
  /** `bestmove` in UCI, or null in a finished position. */
  best: string | null;
}

export type SearchEngine = Pick<EngineAdapter, 'search' | 'stop'>;

interface Job {
  fen: string;
  waiters: Array<(result: PositionAnalysis | null) => void>;
}

const DRAWN: EngineScore = { kind: 'cp', value: 0 };

export class PositionEvaluator {
  private readonly engine: SearchEngine;
  private readonly depth: number;
  private readonly onInfo: ((fen: string, evaluation: Evaluation) => void) | undefined;
  private readonly cache = new Map<string, PositionAnalysis>();
  private queue: Job[] = [];
  private running: Job | null = null;
  private generation = 0;

  /** `onInfo` sees every exact info of the position being searched (for live display). */
  constructor(
    engine: SearchEngine,
    depth: number,
    onInfo?: (fen: string, evaluation: Evaluation) => void,
  ) {
    this.engine = engine;
    this.depth = depth;
    this.onInfo = onInfo;
  }

  /** The finished analysis of `fen`, if there is one. */
  cached(fen: string): PositionAnalysis | undefined {
    return this.cache.get(fen);
  }

  /** True while a search runs or waits. */
  get busy(): boolean {
    return this.running !== null || this.queue.length > 0;
  }

  /**
   * Analysis of `fen` at the fixed depth. Resolves with null when `clear`
   * cancels it. Asking again for a queued or running FEN joins that search.
   */
  evaluate(fen: string): Promise<PositionAnalysis | null> {
    const hit = this.cache.get(fen);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const job =
        (this.running?.fen === fen ? this.running : undefined) ??
        this.queue.find((j) => j.fen === fen);
      if (job) {
        job.waiters.push(resolve);
        return;
      }
      this.queue.push({ fen, waiters: [resolve] });
      this.pump();
    });
  }

  /** Drops every queued search, stops the running one and resolves their promises with null. */
  clear(): void {
    this.generation += 1;
    const jobs = [...(this.running ? [this.running] : []), ...this.queue];
    const wasRunning = this.running !== null;
    this.running = null;
    this.queue = [];
    if (wasRunning) this.engine.stop();
    for (const job of jobs) for (const w of job.waiters) w(null);
  }

  private pump(): void {
    if (this.running) return;
    const job = this.queue.shift();
    if (!job) return;
    this.running = job;
    const generation = this.generation;
    let last: Evaluation | null = null;
    this.engine.search(
      job.fen,
      { depth: this.depth },
      (evaluation) => {
        if (generation !== this.generation) return;
        last = evaluation;
        this.onInfo?.(job.fen, evaluation);
      },
      (best) => {
        if (generation !== this.generation || this.running !== job) return;
        const result: PositionAnalysis = {
          score: last?.score ?? DRAWN,
          depth: last?.depth ?? 0,
          best,
        };
        this.cache.set(job.fen, result);
        this.running = null;
        for (const w of job.waiters) w(result);
        this.pump();
      },
    );
  }
}
