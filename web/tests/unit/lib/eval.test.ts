import { describe, expect, it } from 'vitest';
import { estimateWdl, formatScore, toWhitePov, winPercentFromCp } from '../../../src/lib/eval';

describe('eval details', () => {
  it('returns 50 for NaN and saturates at infinities', () => {
    expect(winPercentFromCp(Number.NaN)).toBe(50);
    expect(winPercentFromCp(Infinity)).toBe(100);
    expect(winPercentFromCp(-Infinity)).toBe(0);
  });

  it('does not produce -0 when flipping a zero score', () => {
    expect(Object.is(toWhitePov({ kind: 'cp', value: 0 }, 'black').value, 0)).toBe(true);
  });

  it('does not show a sign for scores that round to zero', () => {
    expect(formatScore({ kind: 'cp', value: 0.2 })).toBe('0.00');
    expect(formatScore({ kind: 'cp', value: -0.2 })).toBe('0.00');
    expect(formatScore({ kind: 'cp', value: 1000 })).toBe('+10.00');
  });

  it('shrinks the draw share as the advantage grows', () => {
    const level = estimateWdl({ kind: 'cp', value: 0 });
    const ahead = estimateWdl({ kind: 'cp', value: 300 });
    const crushing = estimateWdl({ kind: 'cp', value: 2000 });
    expect(ahead.draw).toBeLessThan(level.draw);
    expect(crushing.draw).toBeLessThan(ahead.draw);
    expect(ahead.white).toBeGreaterThan(ahead.black);
  });
});
