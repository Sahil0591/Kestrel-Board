// Shared types for the Kestrel Board web app.
// lib/ (eval maths, UCI parsing, themes), live/ (broadcast client) and the UI
// all agree on these shapes. Change them only together with every user.

export type Color = 'white' | 'black';

// ---------------------------------------------------------------------------
// Engine scores
// ---------------------------------------------------------------------------

/**
 * An engine score.
 * - `cp`: centipawns.
 * - `mate`: moves until mate. Positive means the side the score is relative
 *   to delivers mate, negative means it gets mated. `mate 0` never appears
 *   from a live search; treat it as mated (the side to move has lost).
 *
 * Scores straight from UCI are relative to the side to move. Use
 * `toWhitePov` (lib/eval.ts) to turn them into White's point of view.
 */
export type EngineScore = { kind: 'cp'; value: number } | { kind: 'mate'; value: number };

/** Whether a UCI score is exact or only a search bound. */
export type ScoreBound = 'exact' | 'lowerbound' | 'upperbound';

// ---------------------------------------------------------------------------
// UCI messages (engine -> app)
// ---------------------------------------------------------------------------

/** One parsed `info ...` line. Missing numeric fields are undefined. */
export interface UciInfo {
  depth?: number;
  seldepth?: number;
  multipv?: number;
  /** Relative to the side to move, as sent by the engine. */
  score?: EngineScore;
  /** `lowerbound` / `upperbound` scores should be ignored by the UI. */
  bound: ScoreBound;
  nodes?: number;
  nps?: number;
  /** Milliseconds. */
  time?: number;
  hashfull?: number;
  /** Principal variation in UCI long algebraic notation, e.g. `["e2e4", "e7e5"]`. */
  pv: string[];
  /** Text of an `info string ...` line, if that is what this was. */
  string?: string;
}

export type UciMessage =
  | { type: 'info'; info: UciInfo }
  /** `bestmove (none)` gives `move: null`. */
  | { type: 'bestmove'; move: string | null; ponder?: string }
  | { type: 'id'; name?: string; author?: string }
  | { type: 'uciok' }
  | { type: 'readyok' }
  | { type: 'option'; raw: string }
  | { type: 'unknown'; raw: string };

// ---------------------------------------------------------------------------
// Evaluation shown in the UI
// ---------------------------------------------------------------------------

/** Engine output after normalising to White's point of view. */
export interface Evaluation {
  /** White's point of view. */
  score: EngineScore;
  depth: number;
  /** White's win chance in [0, 100] from the win% curve. */
  whiteWinPercent: number;
  /** Principal variation in UCI notation (from the side to move). */
  pv: string[];
}

/** Win / draw / loss chances in percent, summing to 100. */
export interface WdlEstimate {
  white: number;
  draw: number;
  black: number;
  /** True while this is derived from the eval curve rather than the v4 model. */
  isEstimate: boolean;
}

// ---------------------------------------------------------------------------
// Themes (see docs/DESIGN.md)
// ---------------------------------------------------------------------------

export type ThemeName = 'white' | 'level' | 'black';

/** Colour mode chosen by the visitor. `winning` follows the eval. */
export type ColorMode = 'light' | 'dark' | 'winning';

export interface ThemeColors {
  bg: string;
  ink: string;
  muted: string;
  hair: string;
  track: string;
  chipEdge: string;
  accent: string;
  draw: string;
}

// ---------------------------------------------------------------------------
// Live broadcasts
// ---------------------------------------------------------------------------

/** Remaining time in seconds, or null when the PGN carries no clock. */
export interface Clocks {
  white: number | null;
  black: number | null;
}

export interface PlayerInfo {
  name: string;
  title?: string;
  rating?: number;
  fideId?: string;
}

export type GameResult = '1-0' | '0-1' | '1/2-1/2' | '*';

/** One game of a broadcast round, as of the latest PGN received for it. */
export interface BroadcastGame {
  /** Stable id within a round (from the Lichess game URL header, else derived from headers). */
  id: string;
  white: PlayerInfo;
  black: PlayerInfo;
  result: GameResult;
  /** Raw PGN headers. */
  headers: Record<string, string>;
  /** FEN of the starting position (standard start unless a FEN header says otherwise). */
  initialFen: string;
  /** Moves in SAN, in order. */
  sanMoves: string[];
  /** The same moves in UCI notation. */
  uciMoves: string[];
  /** FEN after the last move. */
  fen: string;
  /** Side to move in `fen`. */
  turn: Color;
  /** Last move in UCI notation, if any. */
  lastMove?: string;
  /** Latest known clock for each player, from `[%clk ...]` comments. */
  clocks: Clocks;
}

/** A broadcast round that can be followed live. */
export interface BroadcastRound {
  id: string;
  name: string;
  tourId: string;
  tourName: string;
  /** True while games are being played. */
  ongoing: boolean;
  finished: boolean;
  /** Unix milliseconds. */
  startsAt?: number;
  url?: string;
}
