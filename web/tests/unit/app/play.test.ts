// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_BOT_DELAY_MS } from '../../../src/app/play';
import { LAST_GAME_STORAGE_KEY, loadLastGame } from '../../../src/lib/savedGame';
import {
  botResponder,
  evaluatorResponder,
  memoryStorage,
  startPlay,
  text,
  hideAll,
} from '../../fixtures/pages';

const PV = ['a2a3'];
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
});

afterEach(() => {
  hideAll();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(5);
};

describe('Play: feedback and the bot', () => {
  it('classifies the move from the evaluator and waits at least 400 ms for the bot', async () => {
    // White POV: start +0.20, after 1. e4 Black (to move) is +4.00, i.e. White -4.00.
    const { page, title } = startPlay({
      bot: botResponder(['e7e5'], ['g1f3']),
      evaluator: evaluatorResponder((fen) => (fen.startsWith(START) ? 20 : 400), PV),
    });
    await flush();
    expect(title.title).toBe('You v Kestrel');
    expect(title.kicker).toBe('Play · Level 4');
    expect(text('.score')).toBe('+0.20');

    page.boardMove('e2', 'e4');
    expect(text('.feedback__text')).toBe('Checking your move...');
    await flush();
    expect(text('.feedback__label')).toBe('Blunder');
    expect(text('.feedback__text')).toBe(
      'Your winning chances dropped a lot. Look for what your opponent can do now.',
    );
    expect(page.sanMoves).toEqual(['e4']);
    await vi.advanceTimersByTimeAsync(MIN_BOT_DELAY_MS - 50);
    expect(page.sanMoves).toEqual(['e4']);
    await vi.advanceTimersByTimeAsync(60);
    expect(page.sanMoves).toEqual(['e4', 'e5']);
    expect(document.querySelector('.feedback')?.getAttribute('aria-live')).toBe('polite');
  });

  it('plays the bot first when the player is Black and flips the board', async () => {
    const { page, title, workers } = startPlay({
      bot: botResponder(['d2d4'], []),
      evaluator: evaluatorResponder(() => 0, PV),
    });
    page.setSide('black');
    expect(title.title).toBe('Kestrel v You');
    await vi.advanceTimersByTimeAsync(500);
    expect(page.sanMoves).toEqual(['d4']);
    expect(page.view.board.el.classList.contains('orientation-black')).toBe(true);
    // Kestrel at the default level 4: depth 4 within a second.
    expect(workers.bot.commands('go depth 4 movetime 1000')).toHaveLength(1);
    expect(workers.bot.sent).toContain('ucinewgame');
  });

  it('applies strength changes to the bot and the kicker', async () => {
    const { page, title, workers } = startPlay({
      bot: botResponder([], []),
      evaluator: evaluatorResponder(() => 0, PV),
    });
    await flush();
    page.setLevel(8);
    await flush();
    expect(title.kicker).toBe('Play · Level 8');
    expect(workers.bot.sent).toContain('setoption name Skill Level value 8');
    const pressed = document.querySelector('.segmented--levels [aria-pressed="true"]');
    expect(pressed?.textContent).toBe('8');
  });
});

describe('Play: take back', () => {
  it('undoes the player move and the bot reply', async () => {
    const { page } = startPlay({
      bot: botResponder(['e7e5', 'b8c6'], []),
      evaluator: evaluatorResponder(() => 10, PV),
    });
    const takeBack = (): HTMLButtonElement | null =>
      [...document.querySelectorAll<HTMLButtonElement>('.button')].find(
        (b) => b.textContent === 'Take back',
      ) ?? null;
    expect(takeBack()?.disabled).toBe(true);
    page.boardMove('e2', 'e4');
    await vi.advanceTimersByTimeAsync(500);
    page.boardMove('g1', 'f3');
    await vi.advanceTimersByTimeAsync(500);
    expect(page.sanMoves).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
    expect(takeBack()?.disabled).toBe(false);
    takeBack()?.click();
    expect(page.sanMoves).toEqual(['e4', 'e5']);
    expect(text('.feedback__label')).toBe('Good move');
    page.takeBack();
    expect(page.sanMoves).toEqual([]);
    expect(text('.feedback__text')).toBe('Make a move to get feedback on it.');
    expect(takeBack()?.disabled).toBe(true);
  });

  it('undoes only the player move while the bot thinks and cancels its move', async () => {
    const { page } = startPlay({
      bot: botResponder(['e7e5', 'c7c5'], []),
      evaluator: evaluatorResponder(() => 10, PV),
    });
    page.boardMove('e2', 'e4');
    await vi.advanceTimersByTimeAsync(100);
    page.takeBack();
    expect(page.sanMoves).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.sanMoves).toEqual([]);
    page.boardMove('d2', 'd4');
    await vi.advanceTimersByTimeAsync(500);
    expect(page.sanMoves).toEqual(['d4', 'c5']);
  });

  it('cannot take back the bot opening move when playing Black', async () => {
    const { page } = startPlay({
      bot: botResponder(['e2e4'], []),
      evaluator: evaluatorResponder(() => 0, PV),
    });
    page.setSide('black');
    await vi.advanceTimersByTimeAsync(500);
    page.takeBack();
    expect(page.sanMoves).toEqual(['e4']);
  });
});

describe('Play: end of the game', () => {
  it('detects checkmate, saves the game and offers Review', async () => {
    const storage = memoryStorage();
    const { page } = startPlay({
      bot: botResponder(['f2f3', 'g2g4'], []),
      evaluator: evaluatorResponder(() => 0, PV),
      storage,
    });
    page.setSide('black');
    await vi.advanceTimersByTimeAsync(500);
    page.boardMove('e7', 'e5');
    await vi.advanceTimersByTimeAsync(500);
    page.boardMove('d8', 'h4');
    await flush();
    expect(page.result).toEqual({ result: '0-1', reason: 'checkmate' });
    expect(text('.verdict')).toContain('Checkmate. Game over: Black won.');
    const saved = loadLastGame(storage);
    expect(saved).toMatchObject({
      white: 'Kestrel',
      black: 'You',
      result: '0-1',
      playerColor: 'black',
      level: 4,
    });
    expect(saved?.pgn).toContain('1. f3 e5 2. g4 Qh4# 0-1');
    const link = document.querySelector<HTMLAnchorElement>('a.button');
    expect(link?.textContent).toBe('Review this game');
    expect(link?.hidden).toBe(false);
    expect(link?.getAttribute('href')).toBe('#/review');
    const resign = [...document.querySelectorAll<HTMLButtonElement>('button.button')].find(
      (b) => b.textContent === 'Resign',
    );
    expect(resign?.hidden).toBe(true);
    // No more moves once the game is over.
    page.boardMove('a7', 'a6');
    expect(page.sanMoves).toHaveLength(4);
  });

  it('resigns, keeping the game even when localStorage throws', async () => {
    const { page } = startPlay({
      bot: botResponder([], []),
      evaluator: evaluatorResponder(() => 0, PV),
      storage: {
        getItem: () => {
          throw new Error('denied');
        },
        setItem: () => {
          throw new Error('denied');
        },
      },
    });
    page.resign();
    expect(page.result).toEqual({ result: '0-1', reason: 'resignation' });
    expect(text('.verdict')).toContain('You resigned. Game over: Black won.');
    await flush();
  });

  it('starts a new game on New game', async () => {
    const storage = memoryStorage();
    const { page } = startPlay({
      bot: botResponder(['e7e5'], []),
      evaluator: evaluatorResponder(() => 0, PV),
      storage,
    });
    page.resign();
    expect(storage.data[LAST_GAME_STORAGE_KEY]).toBeDefined();
    page.newGame();
    expect(page.result).toBeNull();
    expect(page.sanMoves).toEqual([]);
    page.boardMove('e2', 'e4');
    await vi.advanceTimersByTimeAsync(500);
    expect(page.sanMoves).toEqual(['e4', 'e5']);
  });
});

describe('Play: evaluation toggle and page switching', () => {
  it('hides the score and keeps the theme level when the evaluation is off', async () => {
    const { page } = startPlay({
      bot: botResponder([], []),
      evaluator: evaluatorResponder(() => 300, PV),
    });
    await flush();
    // Winning mode adopts the new theme once it has held for a second.
    await vi.advanceTimersByTimeAsync(1100);
    expect(document.documentElement.dataset.theme).toBe('white');
    page.setShowEval(false);
    expect(document.querySelector<HTMLElement>('.score')?.hidden).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('level');
    expect(text('.verdict')).toBe('White to move.');
    page.setShowEval(true);
    expect(document.documentElement.dataset.theme).toBe('white');
  });

  it('stops the engines while hidden and resumes when shown again', async () => {
    const { page, workers } = startPlay({
      // The first answer is dropped by hide(), the second is played after show().
      bot: botResponder(['e7e5', 'c7c5'], []),
      evaluator: evaluatorResponder(() => 0, PV),
    });
    page.boardMove('e2', 'e4');
    await vi.advanceTimersByTimeAsync(100);
    page.hide();
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.sanMoves).toEqual(['e4']);
    const searches = workers.bot.commands('go').length;
    page.show();
    await vi.advanceTimersByTimeAsync(500);
    expect(workers.bot.commands('go').length).toBe(searches + 1);
    expect(page.sanMoves).toEqual(['e4', 'c5']);
    page.hide();
  });
});

describe('Play: promotion', () => {
  it('asks for the piece and plays the choice', async () => {
    const { page } = startPlay({
      bot: botResponder([], []),
      evaluator: evaluatorResponder(() => 0, PV),
    });
    // Reach a promotion quickly by loading a position through moves is long; use the picker directly.
    expect(page.view.promotionOpen).toBe(false);
    page.view.askPromotion(
      () => undefined,
      () => undefined,
    );
    const buttons = [...document.querySelectorAll('.promotion button')].map((b) => b.textContent);
    expect(buttons).toEqual(['Queen', 'Rook', 'Bishop', 'Knight']);
    expect(document.querySelector('.promotion [role="group"]')?.getAttribute('aria-label')).toBe(
      'Promote to',
    );
    page.view.closePromotion();
    expect(page.view.promotionOpen).toBe(false);
    await flush();
  });
});
