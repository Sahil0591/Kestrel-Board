import { describe, expect, it } from 'vitest';
import { ChessGame, INITIAL_FEN, isThreefold, repetitionKey } from '../../../src/lib/game';
import { parseGame } from '../../../src/live/pgn';

function play(game: ChessGame, moves: string): void {
  for (const m of moves.split(' ')) if (!game.play(m)) throw new Error(`illegal ${m}`);
}

describe('repetition detection', () => {
  it('ignores the move counters', () => {
    expect(repetitionKey('8/8/8/8/8/8/8/K6k w - - 12 40')).toBe('8/8/8/8/8/8/8/K6k w - -');
    expect(isThreefold([])).toBe(false);
  });

  it('needs the last position three times', () => {
    const a = 'k7/8/8/8/8/8/8/7K w - - 0 1';
    const b = 'k7/8/8/8/8/8/8/6K1 b - - 1 1';
    expect(isThreefold([a, b, a.replace('0 1', '2 2')])).toBe(false);
    expect(isThreefold([a, b, a.replace('0 1', '2 2'), b, a.replace('0 1', '4 3')])).toBe(true);
    // The repeated position must be the current one.
    const c = 'k7/8/8/8/8/8/8/5K2 b - - 1 3';
    expect(isThreefold([a, b, a, b, a, c])).toBe(false);
  });

  it('ends a game by threefold repetition after knight shuffles', () => {
    const game = new ChessGame();
    play(game, 'g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1');
    expect(game.end()).toBeNull();
    play(game, 'f6g8');
    expect(game.end()).toEqual({ result: '1/2-1/2', reason: 'threefold repetition' });
  });

  it('treats different side to move or castling rights as different positions', () => {
    const game = new ChessGame();
    // King steps lose castling rights, so the start position never repeats.
    play(game, 'e2e4 e7e5 e1e2 e8e7 e2e1 e7e8 e1e2 e8e7 e2e1 e7e8');
    expect(repetitionKey(game.fen)).not.toBe(repetitionKey(game.fenAt(2)));
    expect(game.end()).toBeNull();
  });
});

describe('ChessGame', () => {
  it('plays legal moves with SAN and refuses illegal ones', () => {
    const game = new ChessGame();
    expect(game.play('e2e5')).toBe(false);
    play(game, 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6');
    expect(game.play('e1g1')).toBe(true);
    expect(game.sanMoves.at(-1)).toBe('O-O');
    expect(game.uciMoves.at(-1)).toBe('e1g1');
    expect(game.turn).toBe('black');
    expect(game.lastMove).toBe('e1g1');
  });

  it('writes castling as the king move when played onto the rook', () => {
    const game = new ChessGame();
    play(game, 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6');
    expect(game.play('e1h1')).toBe(true);
    expect(game.uciMoves.at(-1)).toBe('e1g1');
  });

  it('detects promotions and plays them', () => {
    const game = new ChessGame('8/P6k/8/8/8/8/8/K7 w - - 0 1');
    expect(game.isPromotion('a7', 'a8')).toBe(true);
    expect(game.isPromotion('a1', 'a2')).toBe(false);
    expect(game.play('a7a8')).toBe(false);
    expect(game.play('a7a8n')).toBe(true);
    expect(game.sanMoves).toEqual(['a8=N']);
  });

  it('undoes moves', () => {
    const game = new ChessGame();
    play(game, 'e2e4 e7e5');
    expect(game.undo()).toBe(true);
    expect(game.sanMoves).toEqual(['e4']);
    expect(game.undo()).toBe(true);
    expect(game.fen).toBe(INITIAL_FEN);
    expect(game.undo()).toBe(false);
  });

  it('gives legal destinations, also for earlier plies', () => {
    const game = new ChessGame();
    play(game, 'e2e4');
    expect(game.dests(0).get('g1')?.sort()).toEqual(['f3', 'h3']);
    expect(game.dests().has('g1')).toBe(false);
    expect(game.turnAt(0)).toBe('white');
    expect(game.turnAt(1)).toBe('black');
  });

  it('tries a move without changing the game', () => {
    const game = new ChessGame();
    play(game, 'e2e4 e7e5');
    const tried = game.tryMove(1, 'c7c5');
    expect(tried?.san).toBe('c5');
    expect(tried?.fen.split(' ')[0]).toBe('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR');
    expect(game.ply).toBe(2);
    expect(game.tryMove(1, 'e2e4')).toBeNull();
    expect(game.sanOf('g1f3')).toBe('Nf3');
    expect(game.sanOf('g1g3')).toBeNull();
  });

  it('detects checkmate, stalemate, insufficient material and the fifty-move rule', () => {
    const mate = new ChessGame();
    play(mate, 'f2f3 e7e5 g2g4 d8h4');
    expect(mate.end()).toEqual({ result: '0-1', reason: 'checkmate' });
    expect(new ChessGame('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').end()).toEqual({
      result: '1/2-1/2',
      reason: 'stalemate',
    });
    expect(new ChessGame('7k/8/6K1/8/8/8/8/8 w - - 0 1').end()?.reason).toBe(
      'insufficient material',
    );
    expect(new ChessGame('7k/8/6K1/8/8/8/8/R7 w - - 100 80').end()?.reason).toBe('fifty-move rule');
    expect(new ChessGame('7k/8/6K1/8/8/8/8/R7 w - - 99 80').end()).toBeNull();
  });

  it('exports a PGN that parses back to the same game', () => {
    const game = new ChessGame();
    play(game, 'f2f3 e7e5 g2g4 d8h4');
    const pgn = game.toPgn({ White: 'You', Black: 'Kestrel', Result: '0-1' });
    expect(pgn).toContain('[White "You"]');
    expect(pgn).toContain('1. f3 e5 2. g4 Qh4# 0-1');
    const parsed = parseGame(pgn);
    expect(parsed?.sanMoves).toEqual(['f3', 'e5', 'g4', 'Qh4#']);
    expect(parsed?.result).toBe('0-1');
  });

  it('exports the start position of a game that does not start from the initial one', () => {
    const start = '8/P6k/8/8/8/8/8/K7 b - - 0 30';
    const game = new ChessGame(start);
    play(game, 'h7g6 a7a8q');
    const pgn = game.toPgn({ Result: '*' });
    expect(pgn).toContain('[SetUp "1"]');
    expect(pgn).toContain('30... Kg6 31. a8=Q *');
    expect(parseGame(pgn)?.sanMoves).toEqual(['Kg6', 'a8=Q']);
  });
});
