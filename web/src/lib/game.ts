// A chess game being played or reviewed: legal moves, SAN, undo, end of game
// detection (including threefold repetition) and PGN export, on chessops.

import { Chess, castlingSide } from 'chessops/chess';
import { chessgroundDests } from 'chessops/compat';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { Move, NormalMove } from 'chessops/types';
import { makeSquare, makeUci, parseUci, squareRank } from 'chessops/util';
import type { Color, GameResult } from '../types';

export { INITIAL_FEN };

export type GameEndReason =
  | 'checkmate'
  | 'stalemate'
  | 'insufficient material'
  | 'fifty-move rule'
  | 'threefold repetition'
  | 'resignation';

export interface GameEnd {
  result: Exclude<GameResult, '*'>;
  reason: GameEndReason;
}

/** A FEN without the halfmove and fullmove counters, for repetition counting. */
export function repetitionKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

/** True when the last position of `fens` has occurred at least three times. */
export function isThreefold(fens: readonly string[]): boolean {
  const last = fens[fens.length - 1];
  if (last === undefined) return false;
  const key = repetitionKey(last);
  let count = 0;
  for (const fen of fens) if (repetitionKey(fen) === key) count += 1;
  return count >= 3;
}

/** UCI with castling written as the king's two-square move (e1g1), as engines expect. */
function canonicalUci(pos: Chess, move: NormalMove): string {
  const side = castlingSide(pos, move);
  if (side) {
    const to = (side === 'h' ? 6 : 2) + squareRank(move.from) * 8;
    return makeSquare(move.from) + makeSquare(to);
  }
  return makeUci(move);
}

function winner(color: Color): Exclude<GameResult, '*' | '1/2-1/2'> {
  return color === 'white' ? '1-0' : '0-1';
}

/** PGN date `YYYY.MM.DD`. */
export function pgnDate(date: Date): string {
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}.${mm}.${dd}`;
}

function quote(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export class ChessGame {
  readonly initialFen: string;
  private readonly positions: Chess[];
  private readonly sans: string[] = [];
  private readonly ucis: string[] = [];

  /** Throws when `initialFen` is not a legal position. */
  constructor(initialFen: string = INITIAL_FEN) {
    const pos = Chess.fromSetup(parseFen(initialFen).unwrap()).unwrap();
    this.initialFen = makeFen(pos.toSetup());
    this.positions = [pos];
  }

  private get pos(): Chess {
    const pos = this.positions[this.positions.length - 1];
    if (!pos) throw new Error('game has no position');
    return pos;
  }

  /** Number of moves played. */
  get ply(): number {
    return this.sans.length;
  }

  get fen(): string {
    return makeFen(this.pos.toSetup());
  }

  get turn(): Color {
    return this.pos.turn;
  }

  get sanMoves(): readonly string[] {
    return this.sans;
  }

  get uciMoves(): readonly string[] {
    return this.ucis;
  }

  get lastMove(): string | undefined {
    return this.ucis[this.ucis.length - 1];
  }

  /** FEN after `ply` moves (0 is the start). */
  fenAt(ply: number): string {
    return makeFen(this.at(ply).toSetup());
  }

  /** Every FEN from the start to now. */
  fens(): string[] {
    return this.positions.map((p) => makeFen(p.toSetup()));
  }

  private at(ply: number): Chess {
    return this.positions[Math.max(0, Math.min(ply, this.positions.length - 1))] ?? this.pos;
  }

  /** Side to move after `ply` moves. */
  turnAt(ply: number): Color {
    return this.at(ply).turn;
  }

  /** Legal destinations in chessground's format (both castling forms), after `ply` moves. */
  dests(ply: number = this.ply): Map<string, string[]> {
    return chessgroundDests(this.at(ply));
  }

  /** True when moving `from` to `to` (after `ply` moves) is a pawn reaching the last rank. */
  isPromotion(from: string, to: string, ply: number = this.ply): boolean {
    const uci = parseUci(`${from}${to}`);
    if (!uci || !('from' in uci)) return false;
    const piece = this.at(ply).board.get(uci.from);
    const rank = squareRank(uci.to);
    return piece?.role === 'pawn' && (rank === 0 || rank === 7);
  }

  /** SAN of a UCI move in the current position, or null when it is illegal. */
  sanOf(uci: string, ply: number = this.ply): string | null {
    const pos = this.positions[ply];
    const move = parseUci(uci);
    if (!pos || !move || !pos.isLegal(move)) return null;
    return makeSan(pos, move);
  }

  /**
   * A move tried after `ply` moves without changing the game: its canonical
   * UCI, SAN and the FEN it leads to, or null when it is illegal.
   */
  tryMove(ply: number, uci: string): { uci: string; san: string; fen: string } | null {
    const pos = this.at(ply);
    const move = parseUci(uci);
    if (!move || !('from' in move) || !pos.isLegal(move)) return null;
    const next = pos.clone();
    next.play(move);
    return { uci: canonicalUci(pos, move), san: makeSan(pos, move), fen: makeFen(next.toSetup()) };
  }

  /** Plays a UCI move (castling as e1g1 or e1h1). Returns false when it is illegal. */
  play(uci: string): boolean {
    const move: Move | undefined = parseUci(uci);
    if (!move || !('from' in move)) return false;
    const pos = this.pos;
    if (!pos.isLegal(move)) return false;
    const san = makeSan(pos, move);
    const canonical = canonicalUci(pos, move);
    const next = pos.clone();
    next.play(move);
    this.positions.push(next);
    this.sans.push(san);
    this.ucis.push(canonical);
    return true;
  }

  /** Takes back the last move. Returns false at the start. */
  undo(): boolean {
    if (this.positions.length <= 1) return false;
    this.positions.pop();
    this.sans.pop();
    this.ucis.pop();
    return true;
  }

  /** How the game ended by the rules, or null while it goes on. */
  end(): GameEnd | null {
    const pos = this.pos;
    if (pos.isCheckmate())
      return { result: winner(pos.turn === 'white' ? 'black' : 'white'), reason: 'checkmate' };
    if (pos.isStalemate()) return { result: '1/2-1/2', reason: 'stalemate' };
    if (pos.isInsufficientMaterial()) return { result: '1/2-1/2', reason: 'insufficient material' };
    if (pos.halfmoves >= 100) return { result: '1/2-1/2', reason: 'fifty-move rule' };
    if (isThreefold(this.fens())) return { result: '1/2-1/2', reason: 'threefold repetition' };
    return null;
  }

  /** PGN text of the game with the given headers (White, Black, Result, ...). */
  toPgn(headers: Record<string, string>): string {
    const all: Record<string, string> = { ...headers };
    if (this.initialFen !== INITIAL_FEN) {
      all.SetUp = '1';
      all.FEN = this.initialFen;
    }
    const lines = Object.entries(all).map(([k, v]) => `[${k} "${quote(v)}"]`);
    const parts = this.initialFen.split(/\s+/);
    let number = Number.parseInt(parts[5] ?? '1', 10) || 1;
    let white = parts[1] !== 'b';
    const tokens: string[] = [];
    this.sans.forEach((san, i) => {
      if (white) tokens.push(`${number}.`);
      else if (i === 0) tokens.push(`${number}...`);
      tokens.push(san);
      if (!white) number += 1;
      white = !white;
    });
    tokens.push(all.Result ?? '*');
    return `${lines.join('\n')}\n\n${tokens.join(' ')}\n`;
  }
}

/** Result text for the side that resigned. */
export function resignationResult(resigning: Color): Exclude<GameResult, '*' | '1/2-1/2'> {
  return resigning === 'white' ? '0-1' : '1-0';
}
