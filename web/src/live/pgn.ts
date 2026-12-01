// PGN helpers for Lichess broadcasts: clock comments, splitting a text into
// games and turning one game into a BroadcastGame. Nothing here throws on bad
// input; broken games come back partial or as null.

import { castlingSide } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { emptyHeaders, parsePgn, startingPosition } from 'chessops/pgn';
import { parseSan, makeSan } from 'chessops/san';
import { makeSquare, makeUci, squareRank } from 'chessops/util';
import type { Move } from 'chessops/types';
import type { BroadcastGame, Clocks, GameResult, PlayerInfo } from '../types';
import { PgnStreamSplitter } from './stream';

const CLOCK_RE = /\[%clk\s+(\d+):(\d+(?:\.\d+)?)(?::(\d+(?:\.\d+)?))?\s*\]/;

/**
 * Reads the `[%clk ...]` command in a PGN comment and returns the remaining
 * time in seconds. `H:MM:SS` and `H:MM:SS.s` are the usual forms; a two-part
 * `M:SS` (optionally `M:SS.s`) is read as minutes and seconds.
 */
export function parseClock(comment: string): number | null {
  const m = CLOCK_RE.exec(comment);
  if (!m) return null;
  const first = Number(m[1]);
  const second = Number(m[2]);
  if (m[3] === undefined) return first * 60 + second;
  return first * 3600 + second * 60 + Number(m[3]);
}

/** Splits a text holding any number of PGN games into one string per game. */
export function splitPgnGames(text: string): string[] {
  const splitter = new PgnStreamSplitter();
  return [...splitter.push(text), ...splitter.flush()];
}

const RESULTS: readonly GameResult[] = ['1-0', '0-1', '1/2-1/2', '*'];

function toResult(value: string | undefined): GameResult {
  return RESULTS.find((r) => r === value) ?? '*';
}

function player(headers: Map<string, string>, side: 'White' | 'Black'): PlayerInfo {
  const info: PlayerInfo = { name: headers.get(side) ?? '?' };
  const title = headers.get(`${side}Title`);
  if (title && title !== '-') info.title = title;
  const elo = Number.parseInt(headers.get(`${side}Elo`) ?? '', 10);
  if (Number.isFinite(elo) && elo > 0) info.rating = elo;
  const fideId = headers.get(`${side}FideId`);
  if (fideId && fideId !== '0' && fideId !== '-') info.fideId = fideId;
  return info;
}

function lastUrlSegment(value: string | undefined): string | undefined {
  if (!value || !/^https?:\/\//i.test(value)) return undefined;
  const path = value.split(/[?#]/)[0] ?? '';
  const segment = path.split('/').filter((s) => s.length > 0);
  return segment.length > 2 ? segment[segment.length - 1] : undefined;
}

function gameId(headers: Map<string, string>): string {
  return (
    lastUrlSegment(headers.get('GameURL')) ??
    lastUrlSegment(headers.get('Site')) ??
    `${headers.get('Round') ?? '?'}-${headers.get('White') ?? '?'}-${headers.get('Black') ?? '?'}`
  );
}

/** UCI for a move; castling is written as the king's two-square move (e1g1). */
function uciOf(move: Move, side: ReturnType<typeof castlingSide>): string {
  if (side && 'from' in move) {
    const rank = squareRank(move.from);
    const to = (side === 'h' ? 6 : 2) + rank * 8;
    return makeSquare(move.from) + makeSquare(to);
  }
  return makeUci(move);
}

const FULL_HEADER_RE = /^\[[A-Za-z0-9_]+\s+"(?:[^"\\]|\\.)*"\s*\]$/;

/**
 * Drops header lines that were cut off (e.g. `[White "Ann` from a truncated
 * stream). chessops would otherwise end the game at such a line and treat the
 * rest as a new game.
 */
function dropBrokenHeaders(pgn: string): string {
  const kept: string[] = [];
  let inHeaders = true;
  for (const line of pgn.split(/\r?\n/)) {
    const t = line.trim();
    if (inHeaders && t.startsWith('[')) {
      if (FULL_HEADER_RE.test(t)) kept.push(t);
      continue;
    }
    if (t.length > 0) inHeaders = false;
    kept.push(line);
  }
  return kept.join('\n');
}

/**
 * Parses one PGN game. Moves are applied in order and parsing stops at the
 * first illegal or unreadable move, keeping the moves before it. Returns null
 * when the text holds neither headers nor a single legal move, or when the
 * starting position cannot be set up.
 */
export function parseGame(pgn: string): BroadcastGame | null {
  try {
    const game = parsePgn(dropBrokenHeaders(pgn), emptyHeaders)[0];
    if (!game) return null;
    const setup = startingPosition(game.headers);
    if (setup.isErr) return null;
    const pos = setup.value;
    const initialFen = makeFen(pos.toSetup());

    const sanMoves: string[] = [];
    const uciMoves: string[] = [];
    const clocks: Clocks = { white: null, black: null };

    for (const node of game.moves.mainlineNodes()) {
      const move = parseSan(pos, node.data.san);
      if (!move) break;
      const mover = pos.turn;
      const san = makeSan(pos, move);
      const uci = uciOf(move, castlingSide(pos, move));
      pos.play(move);
      sanMoves.push(san);
      uciMoves.push(uci);
      for (const comment of node.data.comments ?? []) {
        const clock = parseClock(comment);
        if (clock !== null) clocks[mover] = clock;
      }
    }

    if (game.headers.size === 0 && sanMoves.length === 0) return null;

    const headers: Record<string, string> = {};
    for (const [key, value] of game.headers) headers[key] = value;

    const result: BroadcastGame = {
      id: gameId(game.headers),
      white: player(game.headers, 'White'),
      black: player(game.headers, 'Black'),
      result: toResult(game.headers.get('Result')),
      headers,
      initialFen,
      sanMoves,
      uciMoves,
      fen: makeFen(pos.toSetup()),
      turn: pos.turn,
      clocks,
    };
    const lastMove = uciMoves[uciMoves.length - 1];
    if (lastMove !== undefined) result.lastMove = lastMove;
    return result;
  } catch {
    return null;
  }
}

/** Parses every game of a round PGN, dropping texts that hold no game. */
export function parseRoundPgn(text: string): BroadcastGame[] {
  const games: BroadcastGame[] = [];
  for (const pgn of splitPgnGames(text)) {
    const game = parseGame(pgn);
    if (game) games.push(game);
  }
  return games;
}
