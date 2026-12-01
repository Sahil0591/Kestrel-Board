// Evaluation maths: win% curve, point-of-view normalisation, score text and
// a rough win / draw / loss estimate. Pure functions only.

import type { Color, EngineScore, Evaluation, UciInfo, WdlEstimate } from '../types';

/** Slope of the logistic win% curve (Lichess model), per centipawn. */
export const WIN_K = 0.00368208;

/**
 * White's win chance in percent for a White-POV centipawn score.
 *
 * Equal to `50 + 50 * (2 / (1 + exp(-WIN_K * cp)) - 1)`, computed as
 * `50 + 50 * tanh(WIN_K * cp / 2)`, which is the same curve but exactly
 * symmetric and free of `exp` overflow. Always in [0, 100]; exactly 50 at 0.
 * Non-finite input that is not +/-Infinity (NaN) gives 50.
 */
export function winPercentFromCp(cp: number): number {
  if (Number.isNaN(cp)) return 50;
  const value = 50 + 50 * Math.tanh((WIN_K * cp) / 2);
  return Math.min(100, Math.max(0, value));
}

/**
 * Turn a score relative to the side to move into White's point of view.
 *
 * The value is negated when Black is to move. A relative `mate 0` means the
 * side to move is already mated; it becomes `mate -1` when White is to move
 * (Black has won, so negative for White) and `mate 1` when Black is to move
 * (White has won), so the result never carries an ambiguous `mate 0`.
 */
export function toWhitePov(score: EngineScore, turn: Color): EngineScore {
  if (score.kind === 'mate' && score.value === 0) {
    return { kind: 'mate', value: turn === 'white' ? -1 : 1 };
  }
  if (turn === 'white') return { kind: score.kind, value: score.value };
  // Avoid producing -0.
  return { kind: score.kind, value: score.value === 0 ? 0 : -score.value };
}

/**
 * White's win chance in percent for a White-POV score. Mates are 100 (White
 * mates) or 0 (Black mates) whatever the distance.
 */
export function whiteWinPercent(scoreWhite: EngineScore): number {
  if (scoreWhite.kind === 'mate') {
    if (scoreWhite.value > 0) return 100;
    if (scoreWhite.value < 0) return 0;
    return 50;
  }
  return winPercentFromCp(scoreWhite.value);
}

/**
 * Build the UI evaluation from a parsed UCI info line. Returns null when the
 * line has no score, no depth, or only a search bound.
 */
export function evaluationFromInfo(info: UciInfo, turn: Color): Evaluation | null {
  if (info.score === undefined || info.depth === undefined || info.bound !== 'exact') {
    return null;
  }
  const score = toWhitePov(info.score, turn);
  return {
    score,
    depth: info.depth,
    whiteWinPercent: whiteWinPercent(score),
    pv: [...info.pv],
  };
}

/**
 * Score text for a White-POV score: `+0.32`, `-1.50`, `0.00` in pawns, or
 * `#3` (White mates) / `#-3` (Black mates).
 */
export function formatScore(scoreWhite: EngineScore): string {
  if (scoreWhite.kind === 'mate') return `#${scoreWhite.value}`;
  const text = Math.abs(scoreWhite.value / 100).toFixed(2);
  if (text === '0.00') return '0.00';
  return `${scoreWhite.value > 0 ? '+' : '-'}${text}`;
}

/**
 * Rough win / draw / loss chances from the win% curve, until the v4 model
 * exists. Draw share peaks at 60 when level and shrinks linearly to 0 as one
 * side's win chance approaches certainty. Rounded to integers summing to 100.
 */
export function estimateWdl(scoreWhite: EngineScore): WdlEstimate {
  if (scoreWhite.kind === 'mate' && scoreWhite.value !== 0) {
    return scoreWhite.value > 0
      ? { white: 100, draw: 0, black: 0, isEstimate: true }
      : { white: 0, draw: 0, black: 100, isEstimate: true };
  }
  const w = whiteWinPercent(scoreWhite) / 100;
  const draw = 60 * (1 - Math.abs(2 * w - 1));
  const white = 100 * w - draw / 2;
  const black = 100 * (1 - w) - draw / 2;
  const [rw, rd, rb] = roundToHundred([white, draw, black]);
  return { white: rw, draw: rd, black: rb, isEstimate: true };
}

const TIE_EPSILON = 1e-9;

/**
 * Largest remainder rounding of [white, draw, black] to integers summing to
 * 100. When White and Black tie for the last unit it goes to the draw so the
 * result stays symmetric.
 */
function roundToHundred(parts: [number, number, number]): [number, number, number] {
  const clamped = parts.map((p) => Math.max(0, p));
  const floors = clamped.map((p) => Math.floor(p));
  const rems = clamped.map((p, i) => p - (floors[i] ?? 0));
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = [0, 1, 2].sort((a, b) => {
    const diff = (rems[b] ?? 0) - (rems[a] ?? 0);
    if (Math.abs(diff) > TIE_EPSILON) return diff;
    // Ties: draw first, then White, then Black.
    if (a === 1) return -1;
    if (b === 1) return 1;
    return a - b;
  });
  const result = [...floors];
  if (left === 1 && Math.abs((rems[0] ?? 0) - (rems[2] ?? 0)) <= TIE_EPSILON) {
    const top = order[0];
    if (top === 0 || top === 2) {
      result[1] = (result[1] ?? 0) + 1;
      left = 0;
    }
  }
  for (let i = 0; left > 0 && i < order.length * 100; i += 1) {
    const idx = order[i % order.length] ?? 1;
    result[idx] = (result[idx] ?? 0) + 1;
    left -= 1;
  }
  for (let i = 0; left < 0 && i < 300; i += 1) {
    // Only reachable with degenerate input; take from the largest part.
    const idx = result.indexOf(Math.max(...result));
    result[idx] = (result[idx] ?? 0) - 1;
    left += 1;
  }
  return [result[0] ?? 0, result[1] ?? 0, result[2] ?? 0];
}
