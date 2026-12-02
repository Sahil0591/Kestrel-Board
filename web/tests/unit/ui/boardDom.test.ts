// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from '../../../src/ui/board';

const nextFrame = (): Promise<void> => new Promise((r) => setTimeout(r, 100));

describe('Board (chessground)', () => {
  it('renders pieces and opaque light/dark last-move squares, not chessground last-move', async () => {
    const board = new Board();
    document.body.replaceChildren(board.el);
    board.set('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'e2e4');
    await nextFrame();
    expect(board.el.querySelectorAll('cg-board piece:not(.ghost)')).toHaveLength(32);
    expect(board.el.querySelectorAll('piece.pawn.white')).toHaveLength(8);
    expect([...board.el.querySelectorAll('square')].map((s) => s.className)).toEqual([
      'kb-last kb-last--light',
      'kb-last kb-last--light',
    ]);
    board.set('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'e7e5');
    await nextFrame();
    expect(board.el.querySelectorAll('square.kb-last--dark')).toHaveLength(2);
    expect(board.el.querySelectorAll('square.last-move')).toHaveLength(0);
    expect(board.el.classList.contains('cg-wrap')).toBe(true);
    expect(board.el.classList.contains('manipulable')).toBe(false);
  });
});

describe('Board coordinates', () => {
  const coords = (board: Board, kind: 'ranks' | 'files') =>
    [...board.el.querySelectorAll(`coords.${kind} coord`)].map((c) => c.textContent).join('');

  it('shows files and ranks, with ranks on the right', () => {
    const board = new Board();
    document.body.replaceChildren(board.el);
    expect(coords(board, 'files')).toBe('abcdefgh');
    expect(coords(board, 'ranks')).toBe('12345678');
    expect(board.el.querySelector('coords.ranks')?.classList.contains('left')).toBe(false);
    expect(board.el.querySelector('coords.ranks')?.classList.contains('black')).toBe(false);
  });

  it('flips them with the board when turned to Black', () => {
    const board = new Board();
    document.body.replaceChildren(board.el);
    board.setOrientation('black');
    expect(board.el.querySelector('coords.ranks')?.classList.contains('black')).toBe(true);
    expect(board.el.querySelector('coords.files')?.classList.contains('black')).toBe(true);
  });
});

describe('Board animation and reduced motion', () => {
  const original = window.matchMedia;
  afterEach(() => {
    window.matchMedia = original;
  });

  function mockReducedMotion(reduce: boolean): void {
    window.matchMedia = ((query: string) => ({
      matches: reduce && query.includes('prefers-reduced-motion: reduce'),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }

  it('disables piece animation when reduced motion is preferred', () => {
    mockReducedMotion(true);
    const board = new Board();
    expect(board['cg'].state.animation.enabled).toBe(false);
  });

  it('animates pieces otherwise', () => {
    mockReducedMotion(false);
    const board = new Board();
    expect(board['cg'].state.animation.enabled).toBe(true);
    expect(board['cg'].state.animation.duration).toBe(150);
  });

  it('animates when matchMedia is missing', () => {
    // jsdom has no matchMedia by default.
    (window as { matchMedia?: unknown }).matchMedia = undefined;
    const board = new Board();
    expect(board['cg'].state.animation.enabled).toBe(true);
  });
});
