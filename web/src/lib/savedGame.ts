// The last finished Play game, kept in localStorage so Review can load it.
// Every storage access is wrapped in try/catch; bad data reads as no game.

import type { StorageLike } from './theme';
import type { Color, GameResult } from '../types';

export const LAST_GAME_STORAGE_KEY = 'kestrel-board:last-game';

export interface SavedGame {
  pgn: string;
  white: string;
  black: string;
  result: GameResult;
  playerColor: Color;
  level: number;
  /** Unix milliseconds. */
  finishedAt: number;
}

const RESULTS: readonly string[] = ['1-0', '0-1', '1/2-1/2', '*'];

function isSavedGame(value: unknown): value is SavedGame {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.pgn === 'string' &&
    typeof v.white === 'string' &&
    typeof v.black === 'string' &&
    typeof v.result === 'string' &&
    RESULTS.includes(v.result) &&
    (v.playerColor === 'white' || v.playerColor === 'black') &&
    typeof v.level === 'number' &&
    typeof v.finishedAt === 'number'
  );
}

/** Stores the game; storage errors (quota, privacy mode) are ignored. */
export function saveLastGame(game: SavedGame, storage: StorageLike | null | undefined): void {
  if (!storage) return;
  try {
    storage.setItem(LAST_GAME_STORAGE_KEY, JSON.stringify(game));
  } catch {
    // Ignored on purpose.
  }
}

/** The stored game, or null when missing, invalid or unreadable. */
export function loadLastGame(storage: StorageLike | null | undefined): SavedGame | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LAST_GAME_STORAGE_KEY);
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    return isSavedGame(value) ? value : null;
  } catch {
    return null;
  }
}
