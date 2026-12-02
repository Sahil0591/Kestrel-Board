// UCI protocol helpers: a forgiving line parser (engine -> app) and simple
// command builders (app -> engine). Pure functions only.

import type { EngineScore, ScoreBound, UciInfo, UciMessage } from '../types';

interface Token {
  text: string;
  /** Offset of the token in the trimmed line. */
  start: number;
}

function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  const re = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line)) !== null) {
    tokens.push({ text: match[0], start: match.index });
  }
  return tokens;
}

function parseIntToken(text: string | undefined): number | undefined {
  if (text === undefined || !/^[+-]?\d+$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** Text after token `index`, or '' when there is none. */
function restAfter(line: string, tokens: Token[], index: number): string {
  const next = tokens[index + 1];
  return next === undefined ? '' : line.slice(next.start);
}

const NUMERIC_FIELDS = [
  'depth',
  'seldepth',
  'multipv',
  'nodes',
  'nps',
  'time',
  'hashfull',
] as const;
type NumericField = (typeof NUMERIC_FIELDS)[number];

function isNumericField(text: string): text is NumericField {
  return (NUMERIC_FIELDS as readonly string[]).includes(text);
}

/** Known `info` keywords that carry one value the app ignores. */
const SKIPPED_WITH_VALUE = new Set(['currmove', 'currmovenumber', 'tbhits', 'sbhits', 'cpuload']);

function parseInfo(line: string, tokens: Token[]): UciInfo {
  const info: UciInfo = { bound: 'exact', pv: [] };
  let i = 1;
  while (i < tokens.length) {
    const key = tokens[i]?.text ?? '';
    if (key === 'string') {
      info.string = restAfter(line, tokens, i);
      info.pv = [];
      break;
    }
    if (key === 'pv') {
      info.pv = tokens.slice(i + 1).map((t) => t.text);
      break;
    }
    if (isNumericField(key)) {
      const value = parseIntToken(tokens[i + 1]?.text);
      if (value !== undefined) {
        info[key] = value;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (key === 'score') {
      const kind = tokens[i + 1]?.text;
      const value = parseIntToken(tokens[i + 2]?.text);
      if ((kind === 'cp' || kind === 'mate') && value !== undefined) {
        const score: EngineScore = { kind, value };
        info.score = score;
        i += 3;
        const boundToken = tokens[i]?.text;
        if (boundToken === 'lowerbound' || boundToken === 'upperbound') {
          info.bound = boundToken satisfies ScoreBound;
          i += 1;
        }
      } else {
        i += 1;
      }
      continue;
    }
    if (key === 'lowerbound' || key === 'upperbound') {
      // A bound token separated from its score; still flag it.
      info.bound = key;
      i += 1;
      continue;
    }
    if (SKIPPED_WITH_VALUE.has(key)) {
      i += 2;
      continue;
    }
    // Unknown token (or a move of `refutation` / `currline`): skip it.
    i += 1;
  }
  return info;
}

function parseBestmove(tokens: Token[]): UciMessage {
  const move = tokens[1]?.text;
  const message: { type: 'bestmove'; move: string | null; ponder?: string } = {
    type: 'bestmove',
    move: move === undefined || move === '(none)' ? null : move,
  };
  if (tokens[2]?.text === 'ponder') {
    const ponder = tokens[3]?.text;
    if (ponder !== undefined && ponder !== '(none)') message.ponder = ponder;
  }
  return message;
}

function parseId(line: string, tokens: Token[]): UciMessage {
  const field = tokens[1]?.text;
  const value = restAfter(line, tokens, 1);
  if (field === 'name') return { type: 'id', name: value };
  if (field === 'author') return { type: 'id', author: value };
  return { type: 'id' };
}

/**
 * Parse one line of engine output. Never throws: empty, garbage or unknown
 * lines give `{ type: 'unknown', raw }`. `raw` is the trimmed line.
 */
export function parseUciLine(line: string): UciMessage {
  let trimmed = '';
  try {
    trimmed = String(line ?? '').trim();
    const tokens = tokenize(trimmed);
    switch (tokens[0]?.text) {
      case 'info':
        return { type: 'info', info: parseInfo(trimmed, tokens) };
      case 'bestmove':
        return parseBestmove(tokens);
      case 'id':
        return parseId(trimmed, tokens);
      case 'uciok':
        return { type: 'uciok' };
      case 'readyok':
        return { type: 'readyok' };
      case 'option':
        return { type: 'option', raw: trimmed };
      default:
        return { type: 'unknown', raw: trimmed };
    }
  } catch {
    return { type: 'unknown', raw: trimmed };
  }
}

// ---------------------------------------------------------------------------
// Commands (app -> engine)
// ---------------------------------------------------------------------------

export function uci(): string {
  return 'uci';
}

export function isReady(): string {
  return 'isready';
}

export function uciNewGame(): string {
  return 'ucinewgame';
}

export function setOption(name: string, value?: string | number | boolean): string {
  return value === undefined
    ? `setoption name ${name}`
    : `setoption name ${name} value ${String(value)}`;
}

export function positionFen(fen: string, moves: string[] = []): string {
  const base = `position fen ${fen.trim()}`;
  return moves.length > 0 ? `${base} moves ${moves.join(' ')}` : base;
}

export function positionStartpos(moves: string[] = []): string {
  return moves.length > 0 ? `position startpos moves ${moves.join(' ')}` : 'position startpos';
}

export function goInfinite(): string {
  return 'go infinite';
}

export function goDepth(depth: number): string {
  return `go depth ${Math.max(1, Math.floor(depth))}`;
}

export function goMovetime(ms: number): string {
  return `go movetime ${Math.max(1, Math.floor(ms))}`;
}

export function goNodes(nodes: number): string {
  return `go nodes ${Math.max(1, Math.floor(nodes))}`;
}

/** Search limits for a bounded `go`. */
export interface SearchLimits {
  depth?: number;
  movetime?: number;
  nodes?: number;
}

/**
 * `go` with every given limit, e.g. `go depth 8 movetime 1000` (the engine
 * stops at whichever comes first). No limits gives `go infinite`.
 */
export function goLimits(limits: SearchLimits): string {
  const parts: string[] = [];
  if (limits.depth !== undefined) parts.push(`depth ${Math.max(1, Math.floor(limits.depth))}`);
  if (limits.movetime !== undefined) {
    parts.push(`movetime ${Math.max(1, Math.floor(limits.movetime))}`);
  }
  if (limits.nodes !== undefined) parts.push(`nodes ${Math.max(1, Math.floor(limits.nodes))}`);
  return parts.length === 0 ? goInfinite() : `go ${parts.join(' ')}`;
}

export function stop(): string {
  return 'stop';
}

export function quit(): string {
  return 'quit';
}

/** All command builders in one object. */
export const uciCommands = {
  uci,
  isReady,
  uciNewGame,
  setOption,
  positionFen,
  positionStartpos,
  goInfinite,
  goDepth,
  goMovetime,
  goNodes,
  goLimits,
  stop,
  quit,
} as const;
