import { describe, expect, it } from 'vitest';
import { fixture } from '../../fixtures/load';
import { parseGame, parseRoundPgn } from '../../../src/live';

describe('parseGame details', () => {
  it('writes castling as the king move in UCI', () => {
    const games = parseRoundPgn(fixture('multi-game-round.pgn'));
    const castled = games[1];
    expect(castled?.sanMoves.at(-1)).toBe('O-O');
    expect(castled?.lastMove).toBe('e1g1');
    expect(castled?.fen).toBe('r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 5 4');
    expect(castled?.clocks).toEqual({ white: 5100, black: 5160 });
  });

  it('writes both castling sides and promotion in UCI', () => {
    const g = parseGame('[FEN "r3k3/7P/8/8/8/8/8/4K2R w Kq - 0 1"]\n\n1. O-O O-O-O 2. h8=Q *');
    expect(g?.uciMoves).toEqual(['e1g1', 'e8c8', 'h7h8q']);
    expect(g?.sanMoves).toEqual(['O-O', 'O-O-O', 'h8=Q']);
  });

  it('takes the id from Site when there is no GameURL', () => {
    const g = parseGame('[Site "https://lichess.org/AbCd1234"]\n[White "A"]\n\n1. e4 *');
    expect(g?.id).toBe('AbCd1234');
  });

  it('falls back to Round-White-Black for the id', () => {
    const g = parseGame('[Site "Moscow RUS"]\n[Round "2.5"]\n[White "A"]\n[Black "B"]\n\n*');
    expect(g?.id).toBe('2.5-A-B');
  });

  it('returns null for an impossible FEN header', () => {
    expect(parseGame('[FEN "not a fen"]\n\n1. e4 *')).toBeNull();
  });

  it('treats an unknown result header as ongoing', () => {
    expect(parseGame('[Result "2-0"]\n\n1. e4')?.result).toBe('*');
  });

  it('normalises SAN (missing check sign, extra annotations)', () => {
    const g = parseGame('[White "A"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7 *');
    expect(g?.sanMoves.at(-1)).toBe('Qxf7#');
  });
});
