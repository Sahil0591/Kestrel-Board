// Latest known state of each game in a round, keyed by game id.

import type { BroadcastGame } from '../types';

export interface UpsertResult {
  /** Anything about the game differs from what was stored (or it is new). */
  changed: boolean;
  /** The move list differs from what was stored (or the game is new and has moves). */
  newMoves: boolean;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameHeaders(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

export class GameStore {
  private readonly games = new Map<string, BroadcastGame>();

  /** Stores `game` as the latest state for its id and reports what changed. */
  upsert(game: BroadcastGame): UpsertResult {
    const prev = this.games.get(game.id);
    this.games.set(game.id, game);
    if (!prev) return { changed: true, newMoves: game.uciMoves.length > 0 };
    const newMoves = prev.initialFen !== game.initialFen || !sameList(prev.uciMoves, game.uciMoves);
    const changed =
      newMoves ||
      prev.result !== game.result ||
      prev.clocks.white !== game.clocks.white ||
      prev.clocks.black !== game.clocks.black ||
      !sameHeaders(prev.headers, game.headers);
    return { changed, newMoves };
  }

  get(id: string): BroadcastGame | undefined {
    return this.games.get(id);
  }

  /** All games, in the order they were first seen. */
  list(): BroadcastGame[] {
    return [...this.games.values()];
  }

  clear(): void {
    this.games.clear();
  }
}
