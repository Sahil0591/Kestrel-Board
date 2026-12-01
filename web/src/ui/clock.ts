// Clock text and local ticking. Lichess broadcasts only send the `%clk`
// recorded with each move, so between updates the side to move's clock is
// counted down locally, restarting from the broadcast value on every update.

import type { Clocks, Color, GameResult } from '../types';

/** `h:mm:ss` from one hour up, else `m:ss`. Null (no clock in the PGN) gives a placeholder. */
export function formatClock(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '-:--';
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

interface ClockBase {
  clocks: Clocks;
  turn: Color;
  running: boolean;
  sinceMs: number;
}

/** Holds the latest broadcast clocks and works out what to show at a given time. */
export class ClockTicker {
  private base: ClockBase = {
    clocks: { white: null, black: null },
    turn: 'white',
    running: false,
    sinceMs: 0,
  };

  /**
   * New broadcast data: restart the local countdown from these values. Clocks
   * only tick while the round is live (`roundLive`) and the game is unfinished.
   */
  reset(clocks: Clocks, turn: Color, result: GameResult, nowMs: number, roundLive = true): void {
    this.base = {
      clocks: { ...clocks },
      turn,
      running: roundLive && result === '*',
      sinceMs: nowMs,
    };
  }

  /** Clocks to display at `nowMs`; only the side to move ticks, never below 0. */
  at(nowMs: number): Clocks {
    const { clocks, turn, running, sinceMs } = this.base;
    if (!running) return { ...clocks };
    const elapsed = Math.max(0, Math.floor((nowMs - sinceMs) / 1000));
    const ticking = clocks[turn];
    const out = { ...clocks };
    out[turn] = ticking === null ? null : Math.max(0, ticking - elapsed);
    return out;
  }
}
