// @vitest-environment jsdom
// Contract: Play mode never gives hints. Engines that send `pv` lines (and a
// bestmove from the evaluator) must never get any of those moves into the
// DOM: not in text, hidden elements, titles or data- attributes. The board
// shows no arrows and no highlighted squares other than the last move.
// Never weaken these tests.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  botResponder,
  evaluatorResponder,
  realDelay,
  startPlay,
  text,
  hideAll,
} from '../fixtures/pages';

/** Moves the engines put in their PVs; none of them is ever played. */
const EVAL_PV = ['h2h4', 'a7a6', 'b1a3', 'g8h6'];
const BOT_PV_TAIL = ['g1h3', 'b8a6', 'f1a6'];
const PV_UCI = [...EVAL_PV, ...BOT_PV_TAIL];
/** The same moves in SAN as they would read in the start position or after 1. e4 e5. */
const PV_SAN = ['h4', 'a6', 'Na3', 'Nh6', 'Nh3', 'Na6', 'Bxa6', 'Ba6'];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  hideAll();
  vi.useRealTimers();
  document.body.replaceChildren();
});

function expectNoPvInDom(): void {
  const html = document.documentElement.outerHTML;
  for (const uci of PV_UCI) expect(html).not.toContain(uci);
  const words = (document.body.textContent ?? '').split(/[\s.,:;()]+/);
  for (const san of PV_SAN) expect(words).not.toContain(san);
  // Hidden elements, titles and data- attributes are part of outerHTML, but check them by name too.
  for (const node of document.querySelectorAll('*')) {
    for (const attr of node.getAttributeNames()) {
      const value = node.getAttribute(attr) ?? '';
      for (const uci of PV_UCI) expect(value).not.toContain(uci);
      for (const san of PV_SAN) expect(value.split(/[\s.,:;()]+/)).not.toContain(san);
    }
  }
}

function expectOnlyLastMoveHighlighted(boardEl: HTMLElement): void {
  expect(boardEl.querySelectorAll('svg, cg-shapes, .cg-shapes, .cg-custom-svgs')).toHaveLength(0);
  // Chessground keeps unused square elements around, hidden; only visible ones are highlights.
  const squares = [...boardEl.querySelectorAll<HTMLElement>('square')].filter(
    (sq) => sq.style.display !== 'none',
  );
  expect(squares.length).toBeLessThanOrEqual(2);
  for (const sq of squares) {
    expect(sq.classList.contains('kb-last')).toBe(true);
    for (const cls of ['move-dest', 'premove-dest', 'selected', 'check', 'last-move', 'current']) {
      expect(sq.classList.contains(cls)).toBe(false);
    }
  }
}

describe('Play mode gives no hints', () => {
  it('keeps every PV move out of the DOM through a game', async () => {
    const { page, workers } = startPlay({
      bot: botResponder(['e7e5', 'b8c6', 'g8f6'], BOT_PV_TAIL),
      // Sometimes a big drop so feedback shows Blunder too.
      evaluator: evaluatorResponder((fen) => (fen.includes('3P4') ? 400 : 20), EVAL_PV),
    });
    await vi.advanceTimersByTimeAsync(50);
    expectNoPvInDom();

    for (const [from, to] of [
      ['e2', 'e4'],
      ['d2', 'd4'],
      ['g1', 'f3'],
    ] as const) {
      page.boardMove(from, to);
      await vi.advanceTimersByTimeAsync(10);
      expectNoPvInDom();
      await vi.advanceTimersByTimeAsync(600);
      await realDelay(60);
      expectNoPvInDom();
      expectOnlyLastMoveHighlighted(page.view.board.el);
    }

    // The engines really did send PVs and the bot really did play.
    expect(workers.evaluator.commands('go depth')).not.toHaveLength(0);
    expect(page.sanMoves).toEqual(['e4', 'e5', 'd4', 'Nc6', 'Nf3', 'Nf6']);
    expect(['Blunder', 'Mistake', 'Inaccuracy', 'Good move']).toContain(text('.feedback__label'));

    // Take back, resign and the finished game show no PV either.
    page.takeBack();
    await vi.advanceTimersByTimeAsync(600);
    expectNoPvInDom();
    page.resign();
    await vi.advanceTimersByTimeAsync(600);
    await realDelay(60);
    expectNoPvInDom();
    expectOnlyLastMoveHighlighted(page.view.board.el);
  });

  it('shows no PV when playing Black against a bot that moves first', async () => {
    const { page } = startPlay({
      bot: botResponder(['e2e4', 'd2d4'], BOT_PV_TAIL),
      evaluator: evaluatorResponder(() => 0, EVAL_PV),
    });
    page.setSide('black');
    await vi.advanceTimersByTimeAsync(600);
    await realDelay(60);
    expect(page.sanMoves).toEqual(['e4']);
    expectNoPvInDom();
    expectOnlyLastMoveHighlighted(page.view.board.el);
  });
});
