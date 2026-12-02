import { describe, expect, it } from 'vitest';
import {
  LAST_GAME_STORAGE_KEY,
  loadLastGame,
  saveLastGame,
  type SavedGame,
} from '../../../src/lib/savedGame';
import type { StorageLike } from '../../../src/lib/theme';
import { memoryStorage } from '../../fixtures/pages';

const GAME: SavedGame = {
  pgn: '[White "You"]\n[Black "Kestrel"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n',
  white: 'You',
  black: 'Kestrel',
  result: '0-1',
  playerColor: 'white',
  level: 3,
  finishedAt: 1_700_000_000_000,
};

const throwing: StorageLike = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
};

describe('saved game', () => {
  it('round-trips under kestrel-board:last-game', () => {
    const storage = memoryStorage();
    saveLastGame(GAME, storage);
    expect(LAST_GAME_STORAGE_KEY).toBe('kestrel-board:last-game');
    expect(JSON.parse(storage.data[LAST_GAME_STORAGE_KEY] ?? '')).toEqual(GAME);
    expect(loadLastGame(storage)).toEqual(GAME);
  });

  it('reads nothing when missing, broken or the wrong shape', () => {
    expect(loadLastGame(memoryStorage())).toBeNull();
    expect(loadLastGame(memoryStorage({ [LAST_GAME_STORAGE_KEY]: '{not json' }))).toBeNull();
    const bad = { ...GAME, playerColor: 'green' };
    expect(
      loadLastGame(memoryStorage({ [LAST_GAME_STORAGE_KEY]: JSON.stringify(bad) })),
    ).toBeNull();
    expect(loadLastGame(null)).toBeNull();
  });

  it('survives a localStorage that throws', () => {
    expect(() => saveLastGame(GAME, throwing)).not.toThrow();
    expect(loadLastGame(throwing)).toBeNull();
    expect(() => saveLastGame(GAME, null)).not.toThrow();
  });
});
