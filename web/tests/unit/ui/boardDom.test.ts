// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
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
