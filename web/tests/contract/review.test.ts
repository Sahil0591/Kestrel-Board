// @vitest-environment jsdom
// Contract: Review turning points (the moves flagged in the game history) are
// exactly the moves classified Mistake or Blunder, and "Found it" triggers within 5 win% of the engine's best move
// and not outside it. Never weaken these tests.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAnalysisCache, turningPoints, type GameAnalysis } from '../../src/app/review';
import { classifyMove, isTurningPoint } from '../../src/lib/classify';
import { ChessGame } from '../../src/lib/game';
import type { EngineScore } from '../../src/types';
import type { Responder } from '../fixtures/fakeUci';
import { realDelay, hideAll, startReview, text } from '../fixtures/pages';

const cp = (value: number): EngineScore => ({ kind: 'cp', value });

/** White-POV centipawns giving White exactly `win` percent. */
function cpForWhiteWin(win: number): number {
  return (2 / 0.00368208) * Math.atanh((win - 50) / 50);
}

function gameOf(sans: string): ChessGame {
  const game = new ChessGame();
  for (const uci of sans.split(' ')) if (!game.play(uci)) throw new Error(`illegal ${uci}`);
  return game;
}

describe('turningPoints', () => {
  // 1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+
  const game = gameOf('e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d4 e5d4 c3d4 c5b4');
  // White's win% after each ply, chosen so the movers' drops are:
  // ply 1 W 0, 2 B 25 (blunder), 3 W 15 (mistake), 4 B 7 (inaccuracy),
  // 5 W 10.01 (mistake), 6 B 9.99 (inaccuracy), 7 W 20.01 (blunder),
  // 8 B -10 (good), 9 W 4.99 (good), 10 B 19.99 (mistake), 11 W -30 (good), 12 B 2 (good).
  const whiteWin = [50, 50, 75, 60, 67, 56.99, 66.98, 46.97, 36.97, 31.98, 51.97, 81.97, 83.97];
  const analysis: GameAnalysis = whiteWin.map((w) => ({
    score: cp(cpForWhiteWin(w)),
    depth: 14,
    best: null,
  }));

  it('lists exactly the mistakes and blunders, in order', () => {
    const points = turningPoints(game, analysis);
    expect(points.map((p) => [p.ply, p.classification])).toEqual([
      [2, 'blunder'],
      [3, 'mistake'],
      [5, 'mistake'],
      [7, 'blunder'],
      [10, 'mistake'],
    ]);
    // Cross-check against the classifier for every move.
    const expected: number[] = [];
    for (let ply = 1; ply <= game.ply; ply += 1) {
      const before = analysis[ply - 1];
      const after = analysis[ply];
      if (!before || !after) throw new Error('missing analysis');
      const mover = game.turnAt(ply - 1);
      if (isTurningPoint(classifyMove(before.score, after.score, mover).classification)) {
        expected.push(ply);
      }
    }
    expect(points.map((p) => p.ply)).toEqual(expected);
    expect(points.map((p) => p.mover)).toEqual(['black', 'white', 'white', 'white', 'black']);
  });

  it('skips moves whose positions are not analysed yet', () => {
    const partial: GameAnalysis = [...analysis];
    partial[2] = undefined;
    expect(turningPoints(game, partial).map((p) => p.ply)).toEqual([5, 7, 10]);
  });
});

describe('Review: find a better move', () => {
  // 1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6?? 4. Qxf7#
  const PGN = `[White "Ann"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0
`;
  const main = gameOf('e2e4 e7e5 d1h5 b8c6 f1c4 g8f6 h5f7');
  const beforeBlunder = main.fenAt(5);
  const board = (fen: string): string => fen.split(' ').slice(0, 2).join(' ');

  /** White-POV centipawns per position (by board and side to move). */
  const whiteCp = new Map<string, number>();
  const set = (fen: string, w: number): void => {
    whiteCp.set(board(fen), w);
  };
  [20, 30, 30, 0, 0, 30, 2000, 2000].forEach((w, ply) => set(main.fenAt(ply), w));
  // Candidates after 3. Bc4: g6 holds (White 40, Black within 5 win%), a6 loses to mate.
  const g6 = main.tryMove(5, 'g7g6');
  const a6 = main.tryMove(5, 'a7a6');
  const qe7 = main.tryMove(5, 'd8e7');
  if (!g6 || !a6 || !qe7) throw new Error('bad candidates');
  set(g6.fen, 40);
  set(a6.fen, 2000);
  // Qe7: exactly on the edge, Black loses a little over 5 win%.
  const bestBlackWin = 100 - (50 + 50 * Math.tanh((0.00368208 * 30) / 2));
  set(qe7.fen, Math.round(cpForWhiteWin(100 - (bestBlackWin - 5.2))));

  const responder: Responder = (fen) => {
    const w = whiteCp.get(board(fen)) ?? 0;
    const stm = fen.split(' ')[1] === 'b' ? -w : w;
    const best = board(fen) === board(beforeBlunder) ? 'g7g6' : null;
    return best
      ? [`info depth 14 score cp ${stm} pv ${best} e4e5`, `bestmove ${best}`]
      : [`info depth 14 score cp ${stm}`, 'bestmove (none)'];
  };

  beforeEach(() => {
    clearAnalysisCache();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });

  afterEach(() => {
    hideAll();
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  async function loaded() {
    const setup = startReview(responder);
    expect(setup.page.loadPgn(PGN)).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(setup.page.analysisComplete).toBe(true);
    return setup;
  }

  it('lists every move in the game history and flags the blunder as the only turning point', async () => {
    await loaded();
    const sans = [...document.querySelectorAll('.history__move .history__san')].map(
      (e) => e.textContent,
    );
    expect(sans).toEqual(['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#']);
    const flagged = [...document.querySelectorAll('.history__move--flagged')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(flagged).toEqual(['3... Nf6 by Bob, Blunder']);
    const labels = [...document.querySelectorAll('.history__class')].map((e) => e.textContent);
    expect(labels.filter((l) => l === 'Mistake' || l === 'Blunder')).toEqual(['Blunder']);
  });

  it('says "Found it" within 5 win% of the best and "Not quite" outside it', async () => {
    const { page } = await loaded();
    page.selectTurningPoint(6);
    expect(page.ply).toBe(5);
    expect(text('.engine-move')).toBe('');

    page.boardMove('a7', 'a6');
    await vi.advanceTimersByTimeAsync(20);
    expect(text('.finder .feedback__label')).toBe('Not quite, try again');
    expect(page.ply).toBe(5);

    page.boardMove('d8', 'e7');
    await vi.advanceTimersByTimeAsync(20);
    expect(text('.finder .feedback__label')).toBe('Not quite, try again');

    // Replaying the blunder itself is not found either.
    page.boardMove('g8', 'f6');
    await vi.advanceTimersByTimeAsync(20);
    expect(text('.finder .feedback__label')).toBe('Not quite, try again');

    page.boardMove('g7', 'g6');
    await vi.advanceTimersByTimeAsync(20);
    expect(text('.finder .feedback__label')).toBe('Found it');
  });

  it('reveals the engine move only when asked', async () => {
    const { page } = await loaded();
    page.selectTurningPoint(6);
    const engineMove = document.querySelector<HTMLElement>('.engine-move');
    expect(engineMove?.hidden).toBe(true);
    expect(document.body.innerHTML).not.toContain('g7g6');
    document.querySelector<HTMLButtonElement>('.info-section--finder .button')?.click();
    expect(engineMove?.hidden).toBe(false);
    expect(engineMove?.textContent).toBe('Engine move: g6');
  });

  it('hides the best-move arrow while finding a better move until found or revealed', async () => {
    const { page } = await loaded();
    // Chessground draws shapes on the next animation frame.
    const arrows = async () => {
      await realDelay(40);
      return page.view.board.el.querySelectorAll('svg line').length;
    };
    page.selectTurningPoint(6);
    expect(page.arrowMove()).toBeNull();
    expect(await arrows()).toBe(0);
    // A miss keeps it hidden so the user can try again.
    page.boardMove('a7', 'a6');
    await vi.advanceTimersByTimeAsync(20);
    expect(text('.finder .feedback__label')).toBe('Not quite, try again');
    expect(await arrows()).toBe(0);
    document.querySelector<HTMLButtonElement>('.info-section--finder .button')?.click();
    expect(page.arrowMove()).toBe('g7g6');
    expect(await arrows()).toBe(1);
    // Practice mode keeps the blunder itself free of arrows; with Engine
    // moves on it shows what should have been played.
    page.selectPly(6);
    expect(page.arrowMove()).toBeNull();
    page.setEngineMoves(true);
    expect(page.arrowMove()).toBe('g7g6');
  });
});
