import { describe, expect, it } from 'vitest';
import { linePath, plyToX, winToY, xToPly } from '../../../src/lib/graph';

describe('graph geometry', () => {
  it('spreads plies across the width', () => {
    expect(plyToX(0, 40, 400)).toBe(0);
    expect(plyToX(40, 40, 400)).toBe(400);
    expect(plyToX(10, 40, 400)).toBe(100);
    expect(plyToX(-3, 40, 400)).toBe(0);
    expect(plyToX(99, 40, 400)).toBe(400);
    // A game without moves sits in the middle.
    expect(plyToX(0, 0, 400)).toBe(200);
  });

  it('maps a click to the nearest ply', () => {
    expect(xToPly(0, 40, 400)).toBe(0);
    expect(xToPly(400, 40, 400)).toBe(40);
    expect(xToPly(104, 40, 400)).toBe(10);
    expect(xToPly(106, 40, 400)).toBe(11);
    expect(xToPly(-20, 40, 400)).toBe(0);
    expect(xToPly(900, 40, 400)).toBe(40);
    expect(xToPly(50, 0, 400)).toBe(0);
    expect(xToPly(50, 10, 0)).toBe(0);
  });

  it('inverts ply to x for every ply', () => {
    for (let ply = 0; ply <= 57; ply += 1) expect(xToPly(plyToX(ply, 57, 333), 57, 333)).toBe(ply);
  });

  it('puts 100% at the top and 0% at the bottom', () => {
    expect(winToY(100, 160)).toBe(0);
    expect(winToY(0, 160)).toBe(160);
    expect(winToY(50, 160)).toBe(80);
    expect(winToY(150, 160)).toBe(0);
    expect(winToY(Number.NaN, 160)).toBe(80);
  });

  it('draws a path through the known values only', () => {
    expect(linePath([undefined, undefined], 100, 100)).toBe('');
    expect(linePath([50, undefined, 100], 100, 100)).toBe('M0 50 L100 0');
    expect(linePath([50, 75, 25], 200, 100)).toBe('M0 50 L100 25 L200 75');
  });
});
