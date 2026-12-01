import { describe, expect, it } from 'vitest';
import { GameStore, parseGame } from '../../../src/live';
import type { BroadcastGame } from '../../../src/types';

const HEAD =
  '[White "A"]\n[Black "B"]\n[GameURL "https://lichess.org/broadcast/t/r/abcdefgh/game0001"]\n';

function game(moves: string, result = '*'): BroadcastGame {
  const g = parseGame(`${HEAD}[Result "${result}"]\n\n${moves} ${result}`);
  if (!g) throw new Error('fixture did not parse');
  return g;
}

describe('GameStore', () => {
  it('reports new games, new moves and other changes', () => {
    const store = new GameStore();
    expect(store.upsert(game(''))).toEqual({ changed: true, newMoves: false });
    expect(store.upsert(game('1. e4 { [%clk 1:00:00] }'))).toEqual({
      changed: true,
      newMoves: true,
    });
    expect(store.upsert(game('1. e4 { [%clk 1:00:00] }'))).toEqual({
      changed: false,
      newMoves: false,
    });
    expect(store.upsert(game('1. e4 { [%clk 0:59:00] }'))).toEqual({
      changed: true,
      newMoves: false,
    });
    expect(store.upsert(game('1. e4 { [%clk 0:59:00] }', '1-0'))).toEqual({
      changed: true,
      newMoves: false,
    });
    // A correction that replaces a move counts as new moves.
    expect(store.upsert(game('1. d4', '1-0'))).toEqual({ changed: true, newMoves: true });
    expect(store.get('game0001')?.sanMoves).toEqual(['d4']);
    expect(store.list()).toHaveLength(1);
  });

  it('keeps games in first-seen order and returns undefined for unknown ids', () => {
    const store = new GameStore();
    const a = parseGame('[Round "1.1"]\n[White "A"]\n[Black "B"]\n\n1. e4 *') as BroadcastGame;
    const b = parseGame('[Round "1.2"]\n[White "C"]\n[Black "D"]\n\n1. d4 *') as BroadcastGame;
    store.upsert(a);
    store.upsert(b);
    store.upsert(a);
    expect(store.list().map((g) => g.id)).toEqual(['1.1-A-B', '1.2-C-D']);
    expect(store.get('missing')).toBeUndefined();
    store.clear();
    expect(store.list()).toEqual([]);
  });
});
