// Move classification from the drop in the mover's win% (Play feedback and
// Review turning points). Pure functions only, no DOM.

import type { Color, EngineScore } from '../types';
import { whiteWinPercent } from './eval';

export type MoveClass = 'blunder' | 'mistake' | 'inaccuracy' | 'good';

/** Win% drop thresholds, mover's point of view. */
export const BLUNDER_DROP = 20;
export const MISTAKE_DROP = 10;
export const INACCURACY_DROP = 5;
/** A Review candidate within this many win% of the engine's best counts as found. */
export const FOUND_IT_MARGIN = 5;

/**
 * Class of a move from its win% drop: 20 or more is a blunder, 10 to under 20
 * a mistake, 5 to under 10 an inaccuracy, anything lower (negative too) good.
 */
export function classifyDrop(drop: number): MoveClass {
  if (drop >= BLUNDER_DROP) return 'blunder';
  if (drop >= MISTAKE_DROP) return 'mistake';
  if (drop >= INACCURACY_DROP) return 'inaccuracy';
  return 'good';
}

/** Win% of `color` for a White-POV score (mates count as 0 or 100). */
export function winPercentFor(scoreWhite: EngineScore, color: Color): number {
  const white = whiteWinPercent(scoreWhite);
  return color === 'white' ? white : 100 - white;
}

/** Classifies a move from the White-POV scores before and after it. */
export function classifyMove(
  beforeWhite: EngineScore,
  afterWhite: EngineScore,
  mover: Color,
): { drop: number; classification: MoveClass } {
  const drop = winPercentFor(beforeWhite, mover) - winPercentFor(afterWhite, mover);
  return { drop, classification: classifyDrop(drop) };
}

/**
 * True when a candidate move scores within 5 win% of the engine's best for
 * the mover. A candidate that scores better than the best also counts.
 */
export function isFoundIt(
  bestWhite: EngineScore,
  candidateWhite: EngineScore,
  mover: Color,
): boolean {
  return winPercentFor(bestWhite, mover) - winPercentFor(candidateWhite, mover) < FOUND_IT_MARGIN;
}

/** Mistakes and blunders are the turning points of a game. */
export function isTurningPoint(c: MoveClass): boolean {
  return c === 'mistake' || c === 'blunder';
}

export const MOVE_CLASS_LABELS: Record<MoveClass, string> = {
  blunder: 'Blunder',
  mistake: 'Mistake',
  inaccuracy: 'Inaccuracy',
  good: 'Good move',
};

/** One neutral sentence per class. Never names a move, a piece or a square. */
export const MOVE_CLASS_SENTENCES: Record<MoveClass, string> = {
  blunder: 'Your winning chances dropped a lot. Look for what your opponent can do now.',
  mistake: 'Your winning chances dropped. Check what your opponent is threatening.',
  inaccuracy: 'Your winning chances dropped a little. There was a slightly stronger option.',
  good: 'Your winning chances held up. Keep going.',
};
