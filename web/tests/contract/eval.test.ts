// Contract: evaluation maths. Never weaken these tests (see AGENTS.md).
import { describe, expect, it } from 'vitest';
import {
  estimateWdl,
  evaluationFromInfo,
  formatScore,
  toWhitePov,
  whiteWinPercent,
  winPercentFromCp,
} from '../../src/lib/eval';
import type { EngineScore, UciInfo } from '../../src/types';

const cp = (value: number): EngineScore => ({ kind: 'cp', value });
const mate = (value: number): EngineScore => ({ kind: 'mate', value });

function range(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let x = from; x <= to; x += step) out.push(x);
  return out;
}

describe('win% curve', () => {
  it('is exactly 50 at cp 0', () => {
    expect(winPercentFromCp(0)).toBe(50);
    expect(whiteWinPercent(cp(0))).toBe(50);
  });

  it('is symmetric: win(cp) + win(-cp) = 100', () => {
    for (const x of [...range(-3000, 3000, 7), 10000, 1e6]) {
      expect(winPercentFromCp(x) + winPercentFromCp(-x)).toBeCloseTo(100, 9);
    }
  });

  it('is strictly increasing on -3000..3000', () => {
    const xs = range(-3000, 3000, 10);
    for (let i = 1; i < xs.length; i += 1) {
      expect(winPercentFromCp(xs[i]!)).toBeGreaterThan(winPercentFromCp(xs[i - 1]!));
    }
  });

  it('is non-decreasing out to the extremes', () => {
    const xs = [-1e6, -1e5, -10000, -5000, -3000, 0, 3000, 5000, 10000, 1e5, 1e6];
    for (let i = 1; i < xs.length; i += 1) {
      expect(winPercentFromCp(xs[i]!)).toBeGreaterThanOrEqual(winPercentFromCp(xs[i - 1]!));
    }
  });

  it('stays within [0, 100], including extreme scores', () => {
    for (const x of [...range(-3000, 3000, 10), 10000, -10000, 1e6, -1e6, 1e300, -1e300]) {
      const w = winPercentFromCp(x);
      expect(Number.isFinite(w)).toBe(true);
      expect(w).toBeGreaterThanOrEqual(0);
      expect(w).toBeLessThanOrEqual(100);
    }
  });

  it('follows the reference formula in the normal range', () => {
    for (const x of range(-1500, 1500, 50)) {
      const reference = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * x)) - 1);
      expect(winPercentFromCp(x)).toBeCloseTo(reference, 9);
    }
  });

  it('gives 100 for White mating and 0 for Black mating, whatever the distance', () => {
    for (const n of [1, 5, 30]) {
      expect(whiteWinPercent(mate(n))).toBe(100);
      expect(whiteWinPercent(mate(-n))).toBe(0);
    }
  });
});

describe('point of view', () => {
  it('keeps scores when White is to move', () => {
    expect(toWhitePov(cp(100), 'white')).toEqual(cp(100));
    expect(toWhitePov(mate(3), 'white')).toEqual(mate(3));
  });

  it('flips scores when Black is to move', () => {
    expect(toWhitePov(cp(100), 'black')).toEqual(cp(-100));
    expect(toWhitePov(mate(-3), 'black')).toEqual(mate(3));
  });

  it('treats relative mate 0 as the side to move being mated', () => {
    expect(toWhitePov(mate(0), 'white')).toEqual(mate(-1));
    expect(toWhitePov(mate(0), 'black')).toEqual(mate(1));
  });

  it('converts Black-to-move scores to White POV before the win% curve', () => {
    const info: UciInfo = { depth: 20, score: cp(100), bound: 'exact', pv: ['e7e5'] };
    const ev = evaluationFromInfo(info, 'black');
    expect(ev).not.toBeNull();
    expect(ev!.score).toEqual(cp(-100));
    expect(ev!.whiteWinPercent).toBeLessThan(50);
    expect(ev!.whiteWinPercent).toBe(winPercentFromCp(-100));
    expect(ev!.depth).toBe(20);
    expect(ev!.pv).toEqual(['e7e5']);
  });

  it('converts a mate for Black to move into a White loss', () => {
    const ev = evaluationFromInfo({ depth: 9, score: mate(2), bound: 'exact', pv: [] }, 'black');
    expect(ev!.whiteWinPercent).toBe(0);
  });

  it('ignores info lines without score, without depth, or with a bound', () => {
    expect(evaluationFromInfo({ depth: 10, bound: 'exact', pv: [] }, 'white')).toBeNull();
    expect(evaluationFromInfo({ score: cp(10), bound: 'exact', pv: [] }, 'white')).toBeNull();
    for (const bound of ['lowerbound', 'upperbound'] as const) {
      expect(evaluationFromInfo({ depth: 10, score: cp(10), bound, pv: [] }, 'white')).toBeNull();
    }
  });
});

describe('formatScore', () => {
  it('formats centipawns as signed pawns with two decimals', () => {
    expect(formatScore(cp(32))).toBe('+0.32');
    expect(formatScore(cp(-150))).toBe('-1.50');
    expect(formatScore(cp(0))).toBe('0.00');
  });

  it('formats mates', () => {
    expect(formatScore(mate(3))).toBe('#3');
    expect(formatScore(mate(-3))).toBe('#-3');
  });
});

describe('estimateWdl', () => {
  it('sums to exactly 100 and is flagged as an estimate', () => {
    for (const x of range(-2000, 2000, 13)) {
      const wdl = estimateWdl(cp(x));
      expect(wdl.white + wdl.draw + wdl.black).toBe(100);
      expect(wdl.isEstimate).toBe(true);
      for (const v of [wdl.white, wdl.draw, wdl.black]) {
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('is symmetric between the sides', () => {
    for (const x of range(0, 2000, 13)) {
      const a = estimateWdl(cp(x));
      const b = estimateWdl(cp(-x));
      expect(a.white).toBe(b.black);
      expect(a.black).toBe(b.white);
      expect(a.draw).toBe(b.draw);
    }
  });

  it('is 20 / 60 / 20 when level', () => {
    expect(estimateWdl(cp(0))).toEqual({ white: 20, draw: 60, black: 20, isEstimate: true });
  });

  it('gives mates as certain results', () => {
    expect(estimateWdl(mate(4))).toEqual({ white: 100, draw: 0, black: 0, isEstimate: true });
    expect(estimateWdl(mate(-4))).toEqual({ white: 0, draw: 0, black: 100, isEstimate: true });
  });
});
