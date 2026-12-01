import { describe, expect, it } from 'vitest';
import { isDarkSquare, lastMoveClasses, lastMoveSquares } from '../../../src/ui/board';

describe('board squares', () => {
  it('knows which squares are dark', () => {
    expect(isDarkSquare('a1')).toBe(true);
    expect(isDarkSquare('h1')).toBe(false);
    expect(isDarkSquare('a8')).toBe(false);
    expect(isDarkSquare('h8')).toBe(true);
    expect(isDarkSquare('e4')).toBe(false);
    expect(isDarkSquare('d4')).toBe(true);
  });

  it('reads the squares of UCI moves', () => {
    expect(lastMoveSquares('e2e4')).toEqual(['e2', 'e4']);
    expect(lastMoveSquares('e7e8q')).toEqual(['e7', 'e8']);
    expect(lastMoveSquares(undefined)).toEqual([]);
    expect(lastMoveSquares('P@e4')).toEqual([]);
  });

  it('gives each last-move square a light or dark highlight class', () => {
    expect([...lastMoveClasses('g1f3')]).toEqual([
      ['g1', 'kb-last kb-last--dark'],
      ['f3', 'kb-last kb-last--light'],
    ]);
    expect(lastMoveClasses(undefined).size).toBe(0);
  });
});
