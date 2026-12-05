import { describe, expect, it, vi } from 'vitest';
import {
  ANALYSIS_DEPTH,
  ANALYSIS_ENGINE_DEFAULT,
  EngineAdapter,
  PLAY_BOT_ENGINE,
  PLAY_EVALUATOR_ENGINE,
  PositionEvaluator,
  botSettings,
  createEngineWorker,
} from '../../../src/engine';
import { ScriptedWorker } from '../../fixtures/fakeUci';

describe('engine profiles', () => {
  it('plays on Kestrel and analyses on Stockfish by default', () => {
    expect(PLAY_BOT_ENGINE).toBe('kestrel');
    expect(PLAY_EVALUATOR_ENGINE).toBe('kestrel');
    expect(ANALYSIS_ENGINE_DEFAULT).toBe('stockfish');
    expect(ANALYSIS_DEPTH).toEqual({ stockfish: 14, kestrel: 12 });
  });

  it('maps Stockfish levels to Skill Level and a rising movetime', () => {
    const skill = [1, 2, 3, 4, 5, 6, 7, 8].map(
      (l) => botSettings('stockfish', l).options['Skill Level'],
    );
    expect(skill).toEqual([0, 2, 5, 8, 11, 14, 17, 20]);
    const times = [1, 2, 3, 4, 5, 6, 7, 8].map(
      (l) => botSettings('stockfish', l).limits.movetime ?? 0,
    );
    expect(times[0]).toBe(200);
    expect(times[7]).toBe(1000);
    for (let i = 1; i < times.length; i += 1) expect(times[i]).toBeGreaterThan(times[i - 1] ?? 0);
    expect(botSettings('stockfish', 3).limits.depth).toBeUndefined();
  });

  it('maps Kestrel levels to Skill Level and depth with about a second', () => {
    expect(botSettings('kestrel', 5)).toEqual({
      options: { 'Skill Level': 5 },
      limits: { depth: 5, movetime: 1000 },
    });
    // Level 8 is full strength: only the time limits it.
    expect(botSettings('kestrel', 8)).toEqual({
      options: { 'Skill Level': 8 },
      limits: { movetime: 1000 },
    });
  });

  it('clamps levels into 1 to 8', () => {
    expect(botSettings('stockfish', 0)).toEqual(botSettings('stockfish', 1));
    expect(botSettings('stockfish', 12)).toEqual(botSettings('stockfish', 8));
  });

  it('starts a module worker for Kestrel and the Stockfish worker for Stockfish', () => {
    const made: Array<{ url: string; type: string | undefined }> = [];
    class FakeWorker {
      constructor(url: string | URL, options?: { type?: string }) {
        made.push({ url: String(url), type: options?.type });
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    try {
      createEngineWorker('kestrel');
      createEngineWorker('stockfish');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(made[0]?.url).toMatch(/kestrel\.worker/);
    expect(made[0]?.type).toBe('module');
    expect(made[1]?.url).toMatch(/engine\/stockfish-19-lite-single\.js$/);
  });
});

describe('PositionEvaluator', () => {
  function setup(scoreFor: (fen: string) => number = () => 15) {
    const worker = new ScriptedWorker((fen) => [
      `info depth 3 score cp ${scoreFor(fen)} pv e2e4`,
      'bestmove e2e4',
    ]);
    const engine = new EngineAdapter(() => worker);
    const seen: string[] = [];
    const evaluator = new PositionEvaluator(engine, 3, (fen) => seen.push(fen));
    return { worker, evaluator, seen };
  }
  const A = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const B = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

  it('searches each position to the fixed depth, one at a time, and caches it', async () => {
    const { worker, evaluator, seen } = setup();
    const [a, b, again] = await Promise.all([
      evaluator.evaluate(A),
      evaluator.evaluate(B),
      evaluator.evaluate(A),
    ]);
    expect(a).toEqual({ score: { kind: 'cp', value: 15 }, depth: 3, best: 'e2e4' });
    // Black to move: White POV flips the sign.
    expect(b?.score).toEqual({ kind: 'cp', value: -15 });
    expect(again).toBe(a);
    expect(worker.commands('go')).toEqual(['go depth 3', 'go depth 3']);
    expect(seen).toEqual([A, B]);
    await evaluator.evaluate(A);
    expect(worker.commands('go')).toHaveLength(2);
    expect(evaluator.cached(B)).toBe(b);
    expect(evaluator.busy).toBe(false);
  });

  it('clear resolves waiting evaluations with null and stops the search', async () => {
    const { evaluator } = setup();
    const a = evaluator.evaluate(A);
    const b = evaluator.evaluate(B);
    evaluator.clear();
    expect(evaluator.busy).toBe(false);
    expect(await a).toBeNull();
    expect(await b).toBeNull();
    expect(evaluator.cached(A)).toBeUndefined();
  });
});
