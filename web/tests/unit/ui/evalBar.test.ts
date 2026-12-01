// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { whiteWinPercent } from '../../../src/lib/eval';
import { EvalBar, barShares } from '../../../src/ui/evalBar';

describe('barShares', () => {
  it('splits the bar by the win% formula, White at the bottom', () => {
    expect(barShares(50)).toEqual({ white: 50, black: 50 });
    expect(barShares(whiteWinPercent({ kind: 'mate', value: 3 }))).toEqual({
      white: 100,
      black: 0,
    });
    const p = whiteWinPercent({ kind: 'cp', value: 100 });
    const s = barShares(p);
    expect(s.white).toBeCloseTo(p, 1);
    expect(s.white + s.black).toBeCloseTo(100, 6);
  });

  it('clamps out-of-range and invalid input', () => {
    expect(barShares(140).white).toBe(100);
    expect(barShares(-5).white).toBe(0);
    expect(barShares(Number.NaN).white).toBe(50);
  });
});

describe('EvalBar', () => {
  it('sets the white fill height and colours from the bar palette', () => {
    const bar = new EvalBar();
    const fill = bar.el.querySelector<HTMLElement>('.eval-bar__white');
    expect(fill?.style.height).toBe('50%');
    bar.set(whiteWinPercent({ kind: 'cp', value: -300 }));
    expect(Number.parseFloat(fill?.style.height ?? '')).toBeCloseTo(
      whiteWinPercent({ kind: 'cp', value: -300 }),
      1,
    );
    expect(bar.el.style.backgroundColor).toBe('rgb(17, 19, 24)');
    expect(fill?.style.backgroundColor).toBe('rgb(228, 232, 238)');
  });
});
