// The board: chessground, view only in Live and movable in Play and Review.
// The user can never draw arrows or circles, and the check highlight is off.
// Only a board created with `arrows` (Review) shows one engine arrow. The last-move
// highlight uses opaque colours, so instead of chessground's translucent
// `last-move` overlay each highlighted square gets a class saying whether it
// is a light or a dark square, and the CSS paints the matching colour.

import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Key } from '@lichess-org/chessground/types';
import type { Color } from '../types';

/** True for dark squares (a1 is dark). */
export function isDarkSquare(key: string): boolean {
  const file = key.charCodeAt(0) - 97;
  const rank = Number.parseInt(key.slice(1), 10);
  return (file + rank) % 2 === 1;
}

/** Squares of a UCI move (`e2e4`, `e7e8q`), or [] when it is not one. */
export function lastMoveSquares(uciMove: string | undefined): Key[] {
  if (!uciMove) return [];
  const m = /^([a-h][1-8])([a-h][1-8])/.exec(uciMove);
  return m ? [m[1] as Key, m[2] as Key] : [];
}

/** Chessground `highlight.custom` classes for the last move. */
export function lastMoveClasses(uciMove: string | undefined): Map<Key, string> {
  const out = new Map<Key, string>();
  for (const key of lastMoveSquares(uciMove)) {
    out.set(key, `kb-last ${isDarkSquare(key) ? 'kb-last--dark' : 'kb-last--light'}`);
  }
  return out;
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** True when the user asks for reduced motion. Safe where matchMedia is missing (jsdom). */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia(REDUCED_MOTION).matches;
  } catch {
    return false;
  }
}

export interface BoardOptions {
  /**
   * Called when the user moves a piece (only on a movable board). The board
   * already shows the move; the caller sets the next position.
   */
  onMove?: (orig: string, dest: string) => void;
  /** Allows `setArrow` (Review only; Play must never show one). */
  arrows?: boolean;
}

export class Board {
  readonly el: HTMLElement;
  private readonly cg: Api;
  private readonly observer: ResizeObserver | null = null;

  /** View only without `onMove`; movable (for the side given to `setMovable`) with it. */
  constructor(options: BoardOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'board';
    const config: Config = {
      orientation: 'white',
      viewOnly: true,
      // Files below the board and ranks to its right (placed by the CSS).
      coordinates: true,
      ranksPosition: 'right',
      // No piece animation under prefers-reduced-motion: reduce.
      animation: { enabled: !prefersReducedMotion(), duration: 150 },
      highlight: { lastMove: false, check: false },
      drawable: { enabled: false, visible: options.arrows === true },
    };
    const onMove = options.onMove;
    if (onMove) {
      config.viewOnly = false;
      // No destination dots and no premoves: the only highlighted squares are the last move.
      config.movable = {
        free: false,
        color: undefined,
        showDests: false,
        events: { after: (orig, dest) => onMove(orig, dest) },
      };
      config.premovable = { enabled: false };
      config.draggable = { showGhost: false };
    }
    this.cg = Chessground(this.el, config);
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.cg.redrawAll());
      this.observer.observe(this.el);
    }
  }

  set(fen: string, lastMove: string | undefined): void {
    this.cg.set({
      fen,
      lastMove: undefined,
      highlight: { lastMove: false, custom: lastMoveClasses(lastMove) },
    });
  }

  /** Shows one arrow for a UCI move, or none. Does nothing on a board without `arrows`. */
  setArrow(uciMove: string | null | undefined): void {
    if (!this.cg.state.drawable.visible) return;
    const [orig, dest] = lastMoveSquares(uciMove ?? undefined);
    this.cg.setAutoShapes(orig && dest ? [{ orig, dest, brush: 'green' }] : []);
  }

  setOrientation(color: Color): void {
    if (this.cg.state.orientation !== color) this.cg.set({ orientation: color });
  }

  /**
   * Lets `color` move with the given legal destinations (chessground format);
   * undefined freezes the board.
   */
  setMovable(color: Color | undefined, dests: Map<string, string[]> = new Map()): void {
    this.cg.set({
      turnColor: color ?? this.cg.state.turnColor,
      movable: { color, dests: color ? (dests as Map<Key, Key[]>) : new Map() },
    });
  }
}
