// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewPage, clearAnalysisCache } from '../../../src/app/review';
import { EngineAdapter, type EngineKind } from '../../../src/engine';
import { ThemeController } from '../../../src/ui/theme';
import { LAST_GAME_STORAGE_KEY, type SavedGame } from '../../../src/lib/savedGame';
import { moveLabel } from '../../../src/ui/reviewView';
import { ScriptedWorker, type Responder } from '../../fixtures/fakeUci';
import {
  realDelay,
  hideAll,
  memoryStorage,
  startReview,
  text,
  titleRecorder,
} from '../../fixtures/pages';

const PGN = `[White "Ann"]
[Black "Bob"]
[Result "0-1"]

1. f3 e5 2. g4 Qh4# 0-1
`;

/** Every position scores 0 except after 2. g4 (White to blunder into mate). */
const responder: Responder = (fen) => {
  const afterG4 = fen.startsWith('rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b');
  const mated = fen.startsWith('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w');
  if (mated) return ['info depth 0 score mate 0', 'bestmove (none)'];
  if (afterG4) return ['info depth 14 score mate 1 pv d8h4', 'bestmove d8h4'];
  return ['info depth 14 score cp 0 pv e2e4', 'bestmove e2e4'];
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

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(20);
};

describe('moveLabel', () => {
  it('numbers White and Black moves from the start FEN', () => {
    const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    expect(moveLabel(1, 'e4', start)).toBe('1. e4');
    expect(moveLabel(2, 'e5', start)).toBe('1... e5');
    expect(moveLabel(3, 'Nf3', start)).toBe('2. Nf3');
    expect(moveLabel(1, 'Kg6', '8/8/8/8/8/8/8/K6k b - - 0 30')).toBe('30... Kg6');
  });
});

describe('Review page', () => {
  it('starts empty and explains how to load a game', () => {
    const { title } = startReview(responder);
    expect(title.kicker).toBe('Review');
    expect(title.title).toBe('No game loaded');
    expect(text('.graph-status')).toMatch(/No game loaded/);
  });

  it('analyses every position with a progress line and finds the turning point', async () => {
    const { page, worker, title } = startReview(responder);
    page.loadPgn(PGN);
    expect(title.title).toBe('Ann v Bob');
    expect(text('.graph-status')).toBe('Analysing 1 / 5');
    await flush();
    expect(page.analysisComplete).toBe(true);
    expect(text('.graph-status')).toBe('Analysis complete at depth 14.');
    expect(worker.commands('go')).toEqual(Array(5).fill('go depth 14'));
    expect(
      [...document.querySelectorAll('.history__move--flagged .history__san')].map(
        (e) => e.textContent,
      ),
    ).toEqual(['g4']);
    expect(document.querySelectorAll('.graph__dot')).toHaveLength(1);
    expect(document.querySelector('.graph__svg')?.getAttribute('role')).toBe('img');
  });

  it('switches the analysis engine, re-analyses at its depth and keeps both results', async () => {
    const stockfish = new ScriptedWorker(responder);
    const kestrel = new ScriptedWorker(responder);
    const kinds: EngineKind[] = [];
    const page = new ReviewPage({
      title: titleRecorder(),
      theme: new ThemeController(document.documentElement, null, () => 0),
      storage: null,
      analysisEngine: 'stockfish',
      createEngine: (kind) => {
        kinds.push(kind);
        return new EngineAdapter(() => (kind === 'kestrel' ? kestrel : stockfish));
      },
    });
    document.body.replaceChildren(page.body);
    page.show();
    page.loadPgn(PGN);
    await flush();
    expect(text('.graph-status')).toBe('Analysis complete at depth 14.');
    page.setAnalysisEngine('kestrel');
    expect(page.analysisEngine).toBe('kestrel');
    expect(stockfish.terminated).toBe(true);
    await flush();
    expect(kestrel.commands('go')).toEqual(Array(5).fill('go depth 10'));
    expect(text('.graph-status')).toBe('Analysis complete at depth 10.');
    // Back to Stockfish: served from the cache, no new searches.
    page.setAnalysisEngine('stockfish');
    await flush();
    expect(kinds).toEqual(['stockfish', 'kestrel', 'stockfish']);
    expect(page.analysisComplete).toBe(true);
    page.hide();
  });

  it('draws the engine move as an arrow when it differs from the move played', async () => {
    const { page } = startReview(responder);
    page.loadPgn(PGN);
    await flush();
    // Chessground draws shapes on the next animation frame.
    const arrows = async () => {
      await realDelay(40);
      return page.view.board.el.querySelectorAll('svg line').length;
    };
    // Off by default (practice mode): no arrows.
    page.selectPly(1);
    expect(page.engineMoves).toBe(false);
    expect(page.arrowMove()).toBeNull();
    page.setEngineMoves(true);
    page.selectPly(0);
    // Start position: no move to compare with.
    expect(page.arrowMove()).toBeNull();
    expect(await arrows()).toBe(0);
    // After 1. f3 the engine wanted e2e4.
    page.selectPly(1);
    expect(page.arrowMove()).toBe('e2e4');
    expect(await arrows()).toBe(1);
    // After 2... Qh4# Black played the engine move d8h4: no arrow.
    page.selectPly(4);
    expect(page.arrowMove()).toBeNull();
    expect(await arrows()).toBe(0);
  });

  it('says who played each move and who is to move', async () => {
    const { page } = startReview(responder);
    page.loadPgn(PGN);
    await flush();
    const rows = () =>
      [...document.querySelectorAll('.info-section--players .player')].map((r) => r.textContent);
    expect(rows()).toEqual(['AnnWHITE · TO MOVE', 'BobBLACK']);
    page.selectPly(3);
    expect(rows()).toEqual(['AnnWHITE', 'BobBLACK · TO MOVE']);
    expect(text('.verdict')).toMatch(/^After 2\. g4 \(Ann\) · /);
    page.selectPly(4);
    expect(text('.verdict')).toMatch(/^After 2\.\.\. Qh4# \(Bob\) · /);

    // The history names both players in its header and each move's player.
    expect([...document.querySelectorAll('.history thead th')].map((e) => e.textContent)).toEqual([
      '',
      'Ann',
      'Bob',
    ]);
    expect([...document.querySelectorAll('.history tbody tr')].map((r) => r.textContent)).toEqual([
      '1.f3Goode5Good',
      '2.g4BlunderQh4#Good',
    ]);
    const point = document.querySelector<HTMLElement>('.history__move--flagged');
    expect(point?.getAttribute('aria-label')).toBe('2. g4 by Ann, Blunder');
    // Clicking a blunder shows the position after it, like any other move.
    point?.click();
    expect(page.ply).toBe(3);
    expect(document.querySelector('[aria-current="true"]')?.textContent).toBe('g4Blunder');
    expect(text('.finder .feedback__label')).toBe('Blunder');
    expect(text('.finder .feedback__text')).toBe('Ann played 2. g4. Can you find a better move?');
    // "Find a better move" goes back to the position before it.
    const retry = [
      ...document.querySelectorAll<HTMLButtonElement>('.info-section--finder .button'),
    ].find((b) => b.textContent === 'Find a better move');
    expect(retry?.hidden).toBe(false);
    retry?.click();
    expect(page.ply).toBe(2);
    expect(retry?.hidden).toBe(true);
    expect(text('.finder .feedback__text')).toBe(
      'Ann played 2. g4. Find a better move and play it on the board.',
    );
  });

  it('turns the engine arrows off and on with the Engine moves switch, and remembers it', async () => {
    const storage = memoryStorage();
    const { page } = startReview(responder, storage);
    page.loadPgn(PGN);
    await flush();
    page.selectPly(1);
    const control = (value: 'on' | 'off') =>
      document.querySelector<HTMLButtonElement>(
        `.info-section--engine-moves .segmented__button[data-value="${value}"]`,
      );
    // Off by default.
    expect(control('off')?.getAttribute('aria-pressed')).toBe('true');
    expect(page.arrowMove()).toBeNull();
    control('on')?.click();
    expect(page.engineMoves).toBe(true);
    expect(page.arrowMove()).toBe('e2e4');
    hideAll();
    const again = startReview(responder, storage);
    expect(again.page.engineMoves).toBe(true);
    expect(control('on')?.getAttribute('aria-pressed')).toBe('true');
    again.page.setEngineMoves(false);
    again.page.loadPgn(PGN);
    await flush();
    again.page.selectPly(1);
    expect(again.page.arrowMove()).toBeNull();
  });

  it('turns "Find a better move" off while Engine moves are on', async () => {
    const { page } = startReview(responder);
    page.loadPgn(PGN);
    await flush();
    page.setEngineMoves(true);
    page.selectPly(3);
    expect(text('.finder .feedback__label')).toBe('Blunder');
    expect(text('.finder .feedback__text')).toBe(
      "Ann played 2. g4. The arrow shows the engine's best move. Turn Engine moves off to practise finding better moves yourself.",
    );
    const retry = [
      ...document.querySelectorAll<HTMLButtonElement>('.info-section--finder .button'),
    ].find((b) => b.textContent === 'Find a better move');
    expect(retry?.hidden).toBe(true);
    page.selectTurningPoint(3);
    expect(page.ply).toBe(3);
    // Turning them on during an exercise goes back to the mistake, with its arrow.
    page.setEngineMoves(false);
    page.selectTurningPoint(3);
    expect(page.ply).toBe(2);
    page.setEngineMoves(true);
    expect(page.ply).toBe(3);
    expect(page.arrowMove()).toBe('e2e4');
  });

  it('serves a game it analysed before from the cache', async () => {
    const first = startReview(responder);
    first.page.loadPgn(PGN);
    await flush();
    hideAll();
    const second = startReview(responder);
    second.page.loadPgn(PGN);
    await flush();
    expect(second.page.analysisComplete).toBe(true);
    expect(second.worker.commands('go')).toEqual([]);
  });

  it('steps through the game with the arrow keys and the moves list', async () => {
    const { page } = startReview(responder);
    page.loadPgn(PGN);
    await flush();
    const key = (k: string): void => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: k }));
    };
    expect(page.ply).toBe(0);
    key('ArrowRight');
    key('ArrowRight');
    expect(page.ply).toBe(2);
    key('ArrowLeft');
    expect(page.ply).toBe(1);
    key('End');
    expect(page.ply).toBe(4);
    key('ArrowRight');
    expect(page.ply).toBe(4);
    key('Home');
    expect(page.ply).toBe(0);
    const moves = [...document.querySelectorAll<HTMLButtonElement>('button.history__move')];
    expect(moves.map((m) => m.querySelector('.history__san')?.textContent)).toEqual([
      'f3',
      'e5',
      'g4',
      'Qh4#',
    ]);
    // A move that is not a mistake jumps to the position after it.
    moves[1]?.click();
    expect(page.ply).toBe(2);
    expect(document.querySelector('[aria-current="true"] .history__san')?.textContent).toBe('e5');
    // Typing in the PGN box does not move through the game.
    const box = document.querySelector('textarea');
    box?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(page.ply).toBe(2);
  });

  it('jumps to the ply under a click on the graph', async () => {
    const { page } = startReview(responder);
    page.loadPgn(PGN);
    await flush();
    const svg = document.querySelector<SVGSVGElement>('.graph__svg');
    if (!svg) throw new Error('no graph');
    svg.getBoundingClientRect = () => ({ left: 10, top: 0, width: 400, height: 160 }) as DOMRect;
    svg.dispatchEvent(new MouseEvent('click', { clientX: 10 + 300, bubbles: true }));
    expect(page.ply).toBe(3);
    svg.dispatchEvent(new MouseEvent('click', { clientX: 0, bubbles: true }));
    expect(page.ply).toBe(0);
  });

  it('follows the evaluation of the shown position in Winning mode', async () => {
    const { page } = startReview(responder);
    page.loadPgn(PGN);
    await flush();
    page.selectPly(3);
    expect(document.documentElement.dataset.theme).toBe('black');
    page.selectPly(1);
    expect(document.documentElement.dataset.theme).toBe('level');
  });

  it('rejects a PGN it cannot read', () => {
    const { page } = startReview(responder);
    expect(page.loadPgn('hello')).toBe(false);
    expect(text('.info-section--load .notice')).toMatch(/could not be read/);
    expect(page.game).toBeNull();
  });

  it('loads the last finished Play game, and a newer one over a pasted game', async () => {
    const saved: SavedGame = {
      pgn: PGN,
      white: 'You',
      black: 'Kestrel',
      result: '0-1',
      playerColor: 'black',
      level: 2,
      finishedAt: 1000,
    };
    const storage = memoryStorage({ [LAST_GAME_STORAGE_KEY]: JSON.stringify(saved) });
    vi.setSystemTime(5000);
    const { page, title } = startReview(responder, storage);
    expect(title.title).toBe('You v Kestrel');
    expect(page.view.board.el.classList.contains('orientation-black')).toBe(true);
    page.loadPgn(PGN.replace('Ann', 'Cat'));
    expect(title.title).toBe('Cat v Bob');
    // Showing Review again keeps the pasted game: the saved one is older.
    page.hide();
    page.show();
    expect(title.title).toBe('Cat v Bob');
    // A game finished after the paste wins.
    storage.setItem(LAST_GAME_STORAGE_KEY, JSON.stringify({ ...saved, finishedAt: 9000 }));
    page.hide();
    page.show();
    expect(title.title).toBe('You v Kestrel');
    await flush();
  });

  it('stops analysing while hidden and continues when shown again', async () => {
    const { page, worker } = startReview(responder);
    page.loadPgn(PGN);
    page.hide();
    await flush();
    expect(page.analysisComplete).toBe(false);
    page.show();
    await flush();
    expect(page.analysisComplete).toBe(true);
    expect(worker.commands('go').length).toBeLessThanOrEqual(6);
  });
});
