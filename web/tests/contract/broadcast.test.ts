// Contract: live broadcast PGN handling. These tests pin behaviour the UI
// relies on. Never weaken them; if one fails, fix the code.

import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/load';
import {
  PgnStreamSplitter,
  parseClock,
  parseGame,
  parseRoundPgn,
  splitPgnGames,
} from '../../src/live';
import type { BroadcastGame } from '../../src/types';

const SCHOLAR_FEN = 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4';
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** Deterministic PRNG (mulberry32) so random split points are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cuts `text` into pieces of 1..maxLen characters at seeded random points. */
function randomPieces(text: string, seed: number, maxLen: number): string[] {
  const next = rng(seed);
  const pieces: string[] = [];
  let i = 0;
  while (i < text.length) {
    const len = 1 + Math.floor(next() * maxLen);
    pieces.push(text.slice(i, i + len));
    i += len;
  }
  return pieces;
}

function feed(pieces: string[]): string[] {
  const splitter = new PgnStreamSplitter();
  const out: string[] = [];
  for (const piece of pieces) out.push(...splitter.push(piece));
  out.push(...splitter.flush());
  return out;
}

const ids = (pgns: string[]): string[] =>
  pgns.map((p) => parseGame(p)).map((g) => (g ? g.id : 'null'));

describe('parseGame: moves and final position', () => {
  const game = parseGame(fixture('single-game-clocks.pgn')) as BroadcastGame;

  it('applies every move in order and reaches the expected FEN', () => {
    expect(game).not.toBeNull();
    expect(game.sanMoves).toEqual(['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']);
    expect(game.uciMoves).toEqual(['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7']);
    expect(game.initialFen).toBe(START_FEN);
    expect(game.fen).toBe(SCHOLAR_FEN);
    expect(game.turn).toBe('black');
    expect(game.lastMove).toBe('h5f7');
  });

  it('reads id, players and result from the headers', () => {
    expect(game.id).toBe('Sch0lar1');
    expect(game.result).toBe('1-0');
    expect(game.white).toEqual({
      name: 'Alpha, Ann',
      title: 'IM',
      rating: 2450,
      fideId: '1234567',
    });
    expect(game.black).toEqual({ name: 'Beta, Bob', rating: 2310, fideId: '7654321' });
    expect(game.headers['Event']).toBe('Kestrel Fixture Open');
  });

  it('starts from a FEN header when present', () => {
    const g = parseGame(fixture('fen-start.pgn')) as BroadcastGame;
    expect(g.initialFen).toBe('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
    expect(g.sanMoves).toEqual(['e4', 'Kd7', 'e5']);
    expect(g.uciMoves).toEqual(['e2e4', 'e8d7', 'e4e5']);
    expect(g.fen).toBe('8/3k4/8/4P3/8/8/8/4K3 b - - 0 2');
    expect(g.turn).toBe('black');
    expect(g.lastMove).toBe('e4e5');
    expect(g.result).toBe('*');
  });

  it('gives a game with no moves the start position and no last move', () => {
    const g = parseGame('[White "A"]\n[Black "B"]\n[Result "*"]\n\n*') as BroadcastGame;
    expect(g.sanMoves).toEqual([]);
    expect(g.uciMoves).toEqual([]);
    expect(g.fen).toBe(START_FEN);
    expect(g.turn).toBe('white');
    expect(g.lastMove).toBeUndefined();
    expect(g.clocks).toEqual({ white: null, black: null });
  });
});

describe('clocks', () => {
  it('parses clock comments to seconds', () => {
    expect(parseClock('[%clk 1:23:45]')).toBe(5025);
    expect(parseClock(' [%eval 0.3] [%clk 0:00:59] ')).toBe(59);
    expect(parseClock('[%clk 0:05:07.3]')).toBeCloseTo(307.3, 6);
    expect(parseClock('[%clk 45:12]')).toBe(2712);
    expect(parseClock('no clock here')).toBeNull();
    expect(parseClock('')).toBeNull();
  });

  it('assigns each clock to the player who made the move', () => {
    const game = parseGame(fixture('single-game-clocks.pgn')) as BroadcastGame;
    // Last white move 4. Qxf7# {1:19:59}, last black move 3... Nf6 {0:05:07.3}.
    expect(game.clocks.white).toBe(4799);
    expect(game.clocks.black).toBeCloseTo(307.3, 6);
  });

  it("puts White's clock on White after White's move and Black's on Black after Black's", () => {
    const base = '[White "A"]\n[Black "B"]\n[Result "*"]\n\n';
    const afterWhite = parseGame(`${base}1. e4 { [%clk 1:23:45] } *`) as BroadcastGame;
    expect(afterWhite.clocks).toEqual({ white: 5025, black: null });
    const afterBlack = parseGame(
      `${base}1. e4 { [%clk 1:23:45] } 1... e5 { [%clk 1:22:00] } *`,
    ) as BroadcastGame;
    expect(afterBlack.clocks).toEqual({ white: 5025, black: 4920 });
  });

  it('keeps the latest clock seen for each colour', () => {
    const g = parseGame(fixture('fen-start.pgn')) as BroadcastGame;
    // 2. e5 has no clock: White keeps 0:10:00 from 1. e4.
    expect(g.clocks).toEqual({ white: 600, black: 2712 });
  });
});

describe('splitting several games', () => {
  const ROUND_IDS = ['gameAAAA', 'gameBBBB', 'gameCCCC', 'gameDDDD'];
  const STREAM_IDS = ['4ytFrOEl', 'HgJfy1Ip', '7cOAkJMu', 'PGil4bgg', 'YEuPjlzX', 'YEuPjlzX'];
  const CHUNK_IDS = ['streamA1', 'streamB2', 'streamA1', 'streamA1', 'streamB2'];

  it('splits a round PGN into its games', () => {
    const text = fixture('multi-game-round.pgn');
    expect(ids(splitPgnGames(text))).toEqual(ROUND_IDS);
    const games = parseRoundPgn(text);
    expect(games.map((g) => g.id)).toEqual(ROUND_IDS);
    expect(games.map((g) => g.result)).toEqual(['1-0', '*', '1/2-1/2', '*']);
    expect(games[0]?.fen).toBe(SCHOLAR_FEN);
    expect(games[3]?.sanMoves).toEqual([]);
  });

  it('splits a recorded Lichess round export', () => {
    const games = parseRoundPgn(fixture('round-finished.pgn'));
    expect(games.map((g) => g.id)).toEqual(['Li920VxI', '8CuIks3V', 'GY9qmQO5', 'qDAR1KPp']);
    expect(games[0]?.sanMoves.length).toBe(70);
    expect(games[0]?.lastMove).toBe('d3e4');
    expect(games[0]?.clocks).toEqual({ white: 129, black: 511 });
  });

  it('splits one chunk holding several games', () => {
    const splitter = new PgnStreamSplitter();
    const text = fixture('stream-round.pgn');
    const first = splitter.push(text);
    expect(ids([...first, ...splitter.flush()])).toEqual(STREAM_IDS);
    // Every game in the recorded stream ends with "*" and a blank line,
    // so all of them are complete before flush.
    expect(ids(first)).toEqual(STREAM_IDS);
  });

  it('gives the same games whatever the chunk boundaries', () => {
    const text = fixture('stream-round.pgn');
    const whole = feed([text]);
    for (const [seed, maxLen] of [
      [1, 7],
      [2, 64],
      [3, 500],
      [42, 3000],
    ] as const) {
      expect(feed(randomPieces(text, seed, maxLen))).toEqual(whole);
    }
    expect(feed(text.split(''))).toEqual(whole);
  });

  it('splits a recorded chunk sequence with mid-header and mid-line cuts', () => {
    const chunks = JSON.parse(fixture('stream-chunks.json')) as string[];
    const splitter = new PgnStreamSplitter();
    const emittedAfter: number[] = [];
    const games: string[] = [];
    for (const chunk of chunks) {
      games.push(...splitter.push(chunk));
      emittedAfter.push(games.length);
    }
    games.push(...splitter.flush());
    expect(ids(games)).toEqual(CHUNK_IDS);
    // No game is emitted before its own text has fully arrived.
    expect(emittedAfter[0]).toBe(0);
    const parsed = games.map((p) => parseGame(p) as BroadcastGame);
    expect(parsed[3]?.fen).toBe(SCHOLAR_FEN);
    expect(parsed[3]?.clocks.white).toBe(4799);
    expect(parsed[3]?.clocks.black).toBeCloseTo(4807.3, 6);
    expect(parsed[4]?.sanMoves).toEqual(['d4', 'Nf6', 'c4']);
  });

  it('completes a game on result plus blank line without waiting for the next header', () => {
    const splitter = new PgnStreamSplitter();
    expect(splitter.push('[White "A"]\n[Black "B"]\n\n1. e4 e5 *\n')).toEqual([]);
    expect(splitter.push('\n')).toHaveLength(1);
    expect(splitter.flush()).toEqual([]);
  });

  it('does not end a game at a blank line when no result token was seen', () => {
    const splitter = new PgnStreamSplitter();
    expect(splitter.push('[White "A"]\n[Black "B"]\n\n1. e4 e5\n\n')).toEqual([]);
    const done = splitter.push('[White "C"]\n');
    expect(done).toHaveLength(1);
    expect(parseGame(done[0] ?? '')?.sanMoves).toEqual(['e4', 'e5']);
  });
});

describe('malformed input', () => {
  it('never throws and keeps the legal prefix of a broken game', () => {
    const text = fixture('malformed.pgn');
    let pgns: string[] = [];
    expect(() => {
      pgns = splitPgnGames(text);
    }).not.toThrow();
    const games = pgns.map((p) => parseGame(p));
    const found = games.filter((g): g is BroadcastGame => g !== null);
    expect(found.map((g) => g.id)).toEqual(['illegal1', 'trunc002', 'valid003']);

    const illegal = found[0] as BroadcastGame;
    expect(illegal.sanMoves).toEqual(['e4', 'e5']);
    expect(illegal.fen).toBe('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
    expect(illegal.clocks.white).toBe(5400);
    expect(illegal.clocks.black).toBe(5398);

    const truncated = found[1] as BroadcastGame;
    expect(truncated.sanMoves).toEqual(['d4', 'd5']);
    expect(truncated.clocks.white).toBe(5400);

    const valid = found[2] as BroadcastGame;
    expect(valid.sanMoves).toEqual(['c4', 'e5', 'Nc3']);
    expect(valid.headers['Black']).toBe('Theta, Tom');
    expect(valid.lastMove).toBe('b1c3');
  });

  it('yields no game for garbage', () => {
    for (const junk of ['', '   \n\n', 'hello world', '}}} {{ ]]] [[', '1. Zz9 Qq0', '\u0000￿']) {
      expect(() => parseGame(junk)).not.toThrow();
      expect(parseGame(junk)).toBeNull();
      expect(() => parseRoundPgn(junk)).not.toThrow();
      expect(parseRoundPgn(junk)).toEqual([]);
    }
  });

  it('survives every truncation of a valid game and parses the next one', () => {
    const one = fixture('single-game-clocks.pgn');
    const next = fixture('fen-start.pgn');
    for (let cut = 0; cut <= one.length; cut += 7) {
      const splitter = new PgnStreamSplitter();
      let out: string[] = [];
      expect(() => {
        out = [...splitter.push(one.slice(0, cut)), ...splitter.push('\n' + next)];
        out.push(...splitter.flush());
        out.forEach((p) => parseGame(p));
      }).not.toThrow();
      const last = parseGame(out[out.length - 1] ?? '');
      expect(last?.fen).toBe('8/3k4/8/4P3/8/8/8/4K3 b - - 0 2');
      expect(last?.id).toBe('2.3-Gamma, Gil-Delta, Dee');
      expect(last?.headers['GameURL']).toBeUndefined();
    }
  });

  it('starts a new game at a header even inside an unclosed comment', () => {
    const text = '[White "A"]\n\n1. e4 { never closed\n[White "B"]\n[Result "*"]\n\n1. d4 *\n\n';
    const games = parseRoundPgn(text);
    expect(games.map((g) => g.white.name)).toEqual(['A', 'B']);
    expect(games[0]?.sanMoves).toEqual(['e4']);
    expect(games[1]?.sanMoves).toEqual(['d4']);
  });
});
