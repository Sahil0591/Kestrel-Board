// Contract: move classification thresholds (Play feedback and Review turning
// points). Drop in the mover's win%: >= 20 blunder, 10 to < 20 mistake,
// 5 to < 10 inaccuracy, < 5 good. Never weaken these tests.

import { describe, expect, it } from 'vitest';
import {
  classifyDrop,
  classifyMove,
  isFoundIt,
  isTurningPoint,
  winPercentFor,
  MOVE_CLASS_LABELS,
} from '../../src/lib/classify';
import { winPercentFromCp } from '../../src/lib/eval';
import type { EngineScore } from '../../src/types';

const cp = (value: number): EngineScore => ({ kind: 'cp', value });
const mate = (value: number): EngineScore => ({ kind: 'mate', value });

/** White-POV centipawns giving White exactly `win` percent. */
function cpForWhiteWin(win: number): number {
  // Inverse of 50 + 50 * tanh(K * cp / 2).
  return (2 / 0.00368208) * Math.atanh((win - 50) / 50);
}

describe('classifyDrop thresholds', () => {
  it('uses the exact boundaries 5, 10 and 20', () => {
    expect(classifyDrop(20)).toBe('blunder');
    expect(classifyDrop(19.999)).toBe('mistake');
    expect(classifyDrop(10)).toBe('mistake');
    expect(classifyDrop(9.999)).toBe('inaccuracy');
    expect(classifyDrop(5)).toBe('inaccuracy');
    expect(classifyDrop(4.999)).toBe('good');
  });

  it('covers the whole range', () => {
    expect(classifyDrop(100)).toBe('blunder');
    expect(classifyDrop(35)).toBe('blunder');
    expect(classifyDrop(15)).toBe('mistake');
    expect(classifyDrop(7)).toBe('inaccuracy');
    expect(classifyDrop(0)).toBe('good');
    expect(classifyDrop(-30)).toBe('good');
  });

  it('labels the classes', () => {
    expect(MOVE_CLASS_LABELS).toEqual({
      blunder: 'Blunder',
      mistake: 'Mistake',
      inaccuracy: 'Inaccuracy',
      good: 'Good move',
    });
  });

  it('only mistakes and blunders are turning points', () => {
    expect(isTurningPoint('blunder')).toBe(true);
    expect(isTurningPoint('mistake')).toBe(true);
    expect(isTurningPoint('inaccuracy')).toBe(false);
    expect(isTurningPoint('good')).toBe(false);
  });
});

describe('winPercentFor', () => {
  it("is the mover's point of view on the existing win% curve", () => {
    expect(winPercentFor(cp(0), 'white')).toBe(50);
    expect(winPercentFor(cp(0), 'black')).toBe(50);
    expect(winPercentFor(cp(300), 'white')).toBeCloseTo(winPercentFromCp(300), 10);
    expect(winPercentFor(cp(300), 'black')).toBeCloseTo(100 - winPercentFromCp(300), 10);
  });

  it('counts mates as 0 or 100', () => {
    expect(winPercentFor(mate(3), 'white')).toBe(100);
    expect(winPercentFor(mate(3), 'black')).toBe(0);
    expect(winPercentFor(mate(-1), 'white')).toBe(0);
    expect(winPercentFor(mate(-1), 'black')).toBe(100);
  });
});

describe('classifyMove', () => {
  it('classifies the drop for White at the exact boundaries', () => {
    const before = cp(cpForWhiteWin(70));
    for (const [after, expected] of [
      [50, 'blunder'],
      [60, 'mistake'],
      [65, 'inaccuracy'],
      [66, 'good'],
    ] as const) {
      const r = classifyMove(before, cp(cpForWhiteWin(after)), 'white');
      expect(r.drop).toBeCloseTo(70 - after, 6);
      expect(r.classification).toBe(expected);
    }
  });

  it("uses Black's point of view for Black's moves", () => {
    // White win 30% -> Black 70%; afterwards White 49.9% -> Black 50.1%: Black dropped 19.9.
    const before = cp(cpForWhiteWin(30));
    const after = cp(cpForWhiteWin(49.9));
    const black = classifyMove(before, after, 'black');
    expect(black.drop).toBeCloseTo(19.9, 6);
    expect(black.classification).toBe('mistake');
    const blunder = classifyMove(before, cp(cpForWhiteWin(55)), 'black');
    expect(blunder.classification).toBe('blunder');
    // The same scores are an improvement from White's side.
    expect(classifyMove(before, after, 'white').classification).toBe('good');
    expect(classifyMove(before, after, 'white').drop).toBeLessThan(0);
  });

  it('treats getting mated as a full drop and delivering mate as good', () => {
    expect(classifyMove(cp(0), mate(-2), 'white')).toEqual({ drop: 50, classification: 'blunder' });
    expect(classifyMove(cp(0), mate(2), 'black')).toEqual({ drop: 50, classification: 'blunder' });
    expect(classifyMove(cp(0), mate(2), 'white').classification).toBe('good');
  });

  it('is exact at a drop of 20 for both colours', () => {
    expect(classifyMove(mate(5), cp(cpForWhiteWin(80)), 'white').drop).toBeCloseTo(20, 6);
    expect(classifyMove(mate(-5), cp(cpForWhiteWin(20)), 'black').drop).toBeCloseTo(20, 6);
    expect(classifyMove(mate(5), mate(5), 'white')).toEqual({ drop: 0, classification: 'good' });
  });
});

describe('isFoundIt', () => {
  it('accepts a candidate within 5 win% of the best, not at 5 or beyond', () => {
    const best = cp(cpForWhiteWin(70));
    expect(isFoundIt(best, best, 'white')).toBe(true);
    expect(isFoundIt(best, cp(cpForWhiteWin(65.01)), 'white')).toBe(true);
    expect(isFoundIt(best, cp(cpForWhiteWin(64.99)), 'white')).toBe(false);
    expect(isFoundIt(best, cp(cpForWhiteWin(40)), 'white')).toBe(false);
  });

  it('accepts a candidate better than the best', () => {
    expect(isFoundIt(cp(0), cp(200), 'white')).toBe(true);
    expect(isFoundIt(cp(0), cp(-200), 'black')).toBe(true);
  });

  it("uses Black's point of view for Black", () => {
    const best = cp(cpForWhiteWin(30)); // Black 70%
    expect(isFoundIt(best, cp(cpForWhiteWin(34)), 'black')).toBe(true);
    expect(isFoundIt(best, cp(cpForWhiteWin(36)), 'black')).toBe(false);
  });
});
