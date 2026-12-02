// Which engine does what. Play's bot and evaluator and Review's analysis pick
// their engine and settings here, so swapping Stockfish for Kestrel WASM is a
// change to this file only.

import type { WorkerLike } from './adapter';
import { createStockfishWorker } from './stockfish';

export type EngineKind = 'stockfish' | 'kestrel';

/** Bot strength levels shown in Play (1 to 8). */
export const BOT_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export type BotLevel = (typeof BOT_LEVELS)[number];

/** Engine used for Play's bot. */
export const PLAY_BOT_ENGINE: EngineKind = 'stockfish';

/** Engine used for Play's evaluator and for Review's analysis. */
export const ANALYSIS_ENGINE_DEFAULT: EngineKind = 'stockfish';

/** Fixed search depth per position for Play's evaluator and for Review. */
export const ANALYSIS_DEPTH: Record<EngineKind, number> = {
  stockfish: 14,
  kestrel: 8,
};

/** Human-readable engine names (footer, status text). */
export const ENGINE_NAMES: Record<EngineKind, string> = {
  stockfish: 'Stockfish',
  kestrel: 'Kestrel',
};

/** Starts a worker for `kind`. Kestrel throws until its WASM build ships. */
export function createEngineWorker(kind: EngineKind): WorkerLike {
  if (kind === 'stockfish') return createStockfishWorker();
  throw new Error('Kestrel engine is not available yet.');
}

export interface BotSettings {
  options: Record<string, string | number>;
  limits: { depth?: number; movetime?: number };
}

const STOCKFISH_SKILL = [0, 2, 5, 8, 11, 14, 17, 20] as const;

function clampLevel(level: number): BotLevel {
  const n = Math.round(Number.isFinite(level) ? level : 1);
  return Math.max(1, Math.min(8, n)) as BotLevel;
}

/**
 * UCI options and search limits for the bot at `level` (1 to 8).
 * Stockfish: `Skill Level` 0, 2, 5, 8, 11, 14, 17, 20 with a movetime from
 * 200 ms (level 1) rising evenly to 1000 ms (level 8).
 * Kestrel: `Skill Level` = level, depth = level, movetime 1000 ms.
 */
export function botSettings(kind: EngineKind, level: number): BotSettings {
  const l = clampLevel(level);
  if (kind === 'kestrel') {
    return { options: { 'Skill Level': l }, limits: { depth: l, movetime: 1000 } };
  }
  return {
    options: { 'Skill Level': STOCKFISH_SKILL[l - 1] ?? 0 },
    limits: { movetime: Math.round(200 + ((l - 1) * 800) / 7) },
  };
}
