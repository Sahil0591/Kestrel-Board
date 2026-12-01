import { describe, expect, it } from 'vitest';
import { ClockTicker, formatClock } from '../../../src/ui/clock';

describe('formatClock', () => {
  it('uses m:ss under an hour and h:mm:ss from an hour', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(9)).toBe('0:09');
    expect(formatClock(65)).toBe('1:05');
    expect(formatClock(3599)).toBe('59:59');
    expect(formatClock(3600)).toBe('1:00:00');
    expect(formatClock(5025)).toBe('1:23:45');
  });

  it('floors fractions, clamps negatives and handles missing clocks', () => {
    expect(formatClock(59.9)).toBe('0:59');
    expect(formatClock(-3)).toBe('0:00');
    expect(formatClock(null)).toBe('-:--');
    expect(formatClock(Number.NaN)).toBe('-:--');
  });
});

describe('ClockTicker', () => {
  it('ticks only the side to move, once per whole second', () => {
    const t = new ClockTicker();
    t.reset({ white: 600, black: 300 }, 'black', '*', 1000);
    expect(t.at(1000)).toEqual({ white: 600, black: 300 });
    expect(t.at(1999)).toEqual({ white: 600, black: 300 });
    expect(t.at(2000)).toEqual({ white: 600, black: 299 });
    expect(t.at(11_500)).toEqual({ white: 600, black: 290 });
  });

  it('restarts from the broadcast value on every update', () => {
    const t = new ClockTicker();
    t.reset({ white: 600, black: 300 }, 'white', '*', 0);
    expect(t.at(5000).white).toBe(595);
    t.reset({ white: 590, black: 300 }, 'black', '*', 5000);
    expect(t.at(7000)).toEqual({ white: 590, black: 298 });
  });

  it('never goes below zero and stops when the game is over', () => {
    const t = new ClockTicker();
    t.reset({ white: 2, black: 10 }, 'white', '*', 0);
    expect(t.at(60_000).white).toBe(0);
    t.reset({ white: 100, black: 10 }, 'white', '1-0', 0);
    expect(t.at(60_000)).toEqual({ white: 100, black: 10 });
  });

  it('keeps a missing clock missing', () => {
    const t = new ClockTicker();
    t.reset({ white: null, black: 50 }, 'white', '*', 0);
    expect(t.at(10_000)).toEqual({ white: null, black: 50 });
  });
});

describe('ClockTicker outside a live round', () => {
  it('does not tick an unfinished game when the round is not ongoing', () => {
    const t = new ClockTicker();
    t.reset({ white: 600, black: 300 }, 'black', '*', 0, false);
    expect(t.at(10_000)).toEqual({ white: 600, black: 300 });
    t.reset({ white: 600, black: 300 }, 'black', '*', 0, true);
    expect(t.at(10_000)).toEqual({ white: 600, black: 290 });
  });
});
