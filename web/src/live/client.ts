// Lichess broadcast client for the browser. No auth, no custom headers (so no
// CORS preflight); Lichess answers these GETs with Access-Control-Allow-Origin.
//
// Endpoints (https://lichess.org/api#tag/broadcasts):
// - GET /api/broadcast/top                          JSON { active[], upcoming[], past{} },
//   each entry { tour, round, group? }. Only page 1 has `active`.
// - GET /api/broadcast/round/{roundId}.pgn          all games of a round as PGN.
// - GET /api/broadcast/-/-/{roundId}               JSON { round, tour, games[] }; each
//   ongoing game has `thinkTime`, the seconds the side to move has been thinking.
// - GET /api/stream/broadcast/round/{roundId}.pgn   sends every game of the round, then
//   the full PGN of a game again each time it changes. Never ends while the round is live.
//   When nothing changes for 60 s Lichess sends a single "\n" as a keep-alive
//   (observed on a live round), so a healthy stream is never silent for long.
//
// The docs list these as `study:read` OAuth endpoints and warn that anonymous
// use is heavily rate limited and might stop working. They work anonymously
// today; a token would need a backend, which this static app does not have.

import type { BroadcastGame, BroadcastRound } from '../types';
import { parseGame, parseRoundPgn } from './pgn';
import { PgnStreamSplitter } from './stream';

export interface BroadcastClientOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
  /**
   * `streamRound` rejects when no bytes arrive for this long (0 turns it off).
   * Default `DEFAULT_STREAM_IDLE_TIMEOUT_MS`.
   */
  streamIdleTimeoutMs?: number;
}

/**
 * 90 s: Lichess sends a keep-alive newline after 60 s without changes, so a
 * live stream that is quiet between moves still sends bytes at least once a
 * minute. 30 s of margin on top of that; any received byte resets the timer.
 */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;

/** Active rounds (ongoing first) and the latest past rounds, from one request. */
export interface TopRounds {
  active: BroadcastRound[];
  past: BroadcastRound[];
}

interface TopRound {
  id?: unknown;
  name?: unknown;
  ongoing?: unknown;
  finished?: unknown;
  finishedAt?: unknown;
  startsAt?: unknown;
  url?: unknown;
}

interface TopEntry {
  tour?: { id?: unknown; name?: unknown };
  round?: TopRound;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

function toRound(entry: TopEntry): BroadcastRound | null {
  const round = entry.round;
  const id = str(round?.id);
  const tourId = str(entry.tour?.id);
  if (!round || !id || !tourId) return null;
  const out: BroadcastRound = {
    id,
    name: str(round.name) ?? id,
    tourId,
    tourName: str(entry.tour?.name) ?? tourId,
    ongoing: round.ongoing === true,
    finished: round.finished === true || num(round.finishedAt) !== undefined,
  };
  const startsAt = num(round.startsAt);
  if (startsAt !== undefined) out.startsAt = startsAt;
  const url = str(round.url);
  if (url !== undefined) out.url = url;
  return out;
}

function toRounds(list: unknown): BroadcastRound[] {
  const entries = Array.isArray(list) ? (list as TopEntry[]) : [];
  return entries
    .map((entry) => (entry && typeof entry === 'object' ? toRound(entry) : null))
    .filter((r): r is BroadcastRound => r !== null);
}

/** How long the side to move has been thinking, and in which position. */
export interface ThinkTime {
  /** Board and side to move: the first two FEN fields. */
  position: string;
  seconds: number;
}

/** The first two FEN fields, which name the position a think time belongs to. */
export function positionKey(fen: string): string {
  return fen.split(' ').slice(0, 2).join(' ');
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export class BroadcastClient {
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly idleTimeoutMs: number;

  constructor(options: BroadcastClientOptions = {}) {
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.baseUrl = (options.baseUrl ?? 'https://lichess.org').replace(/\/+$/, '');
    this.idleTimeoutMs = options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  }

  /**
   * One /api/broadcast/top request. `active`: rounds of the currently active
   * broadcasts, ongoing rounds first (Lichess order kept within each group).
   * `past`: latest rounds of recently finished broadcasts (page 1 of `past`),
   * newest first, a fallback for when nothing is live.
   */
  async listRounds(): Promise<TopRounds> {
    const res = await this.get('/api/broadcast/top');
    const body = (await res.json()) as {
      active?: unknown;
      past?: { currentPageResults?: unknown };
    };
    const active = toRounds(body.active);
    return {
      active: [...active.filter((r) => r.ongoing), ...active.filter((r) => !r.ongoing)],
      past: toRounds(body.past?.currentPageResults),
    };
  }

  /** `listRounds().active`; use `listRounds` when both lists are needed. */
  async listActiveRounds(): Promise<BroadcastRound[]> {
    return (await this.listRounds()).active;
  }

  /** `listRounds().past`; use `listRounds` when both lists are needed. */
  async listPastRounds(): Promise<BroadcastRound[]> {
    return (await this.listRounds()).past;
  }

  /** Every game of a round as it stands now. */
  async fetchRoundGames(roundId: string): Promise<BroadcastGame[]> {
    const res = await this.get(`/api/broadcast/round/${encodeURIComponent(roundId)}.pgn`);
    return parseRoundPgn(await res.text());
  }

  /**
   * Think time of each ongoing game, by game id. The PGN `%clk` is the time
   * left after a player's last move, so this is what lets a page opened
   * mid-move show the clock as it really stands.
   */
  async fetchThinkTimes(roundId: string): Promise<Map<string, ThinkTime>> {
    const res = await this.get(`/api/broadcast/-/-/${encodeURIComponent(roundId)}`);
    const body = (await res.json()) as { games?: unknown };
    const out = new Map<string, ThinkTime>();
    if (!Array.isArray(body.games)) return out;
    for (const g of body.games as Array<{ id?: unknown; fen?: unknown; thinkTime?: unknown }>) {
      const id = str(g?.id);
      const fen = str(g?.fen);
      const seconds = num(g?.thinkTime);
      if (id && fen && seconds !== undefined && seconds >= 0) {
        out.set(id, { position: positionKey(fen), seconds });
      }
    }
    return out;
  }

  /**
   * Follows a round live, calling `onGame` with each game PGN the stream sends
   * (first all games, then each game again when it changes). Resolves when
   * the stream ends or `signal` aborts; rejects on HTTP or network errors, and
   * when no bytes arrive for the idle timeout (the connection is then dropped
   * so the caller can reconnect).
   */
  async streamRound(
    roundId: string,
    onGame: (game: BroadcastGame) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) return;
    const splitter = new PgnStreamSplitter();
    const deliver = (pgns: string[]): void => {
      for (const pgn of pgns) {
        const game = parseGame(pgn);
        if (game) onGame(game);
      }
    };

    // Aborted by the caller's signal or by the idle timer; cancels the request
    // and the body reader.
    const conn = new AbortController();
    const onAbort = (): void => conn.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    conn.signal.addEventListener('abort', () => void reader?.cancel().catch(() => undefined), {
      once: true,
    });
    const ms = this.idleTimeoutMs;
    let idle = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (): void => {
      if (!(ms > 0) || !Number.isFinite(ms)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        idle = true;
        conn.abort();
      }, ms);
    };
    const idleError = (): Error =>
      new Error(`Lichess stream for round ${roundId} idle for ${Math.round(ms / 1000)}s`);

    try {
      arm();
      const res = await this.get(
        `/api/stream/broadcast/round/${encodeURIComponent(roundId)}.pgn`,
        conn.signal,
      );
      if (!res.body) {
        const text = await res.text();
        if (idle) throw idleError();
        if (signal?.aborted) return;
        deliver(splitter.push(text));
        deliver(splitter.flush());
        return;
      }
      const r = res.body.getReader();
      reader = r;
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await r.read();
        if (idle) throw idleError();
        if (signal?.aborted) return;
        if (done) break;
        arm();
        deliver(splitter.push(decoder.decode(value, { stream: true })));
      }
      deliver(splitter.push(decoder.decode()));
      deliver(splitter.flush());
    } catch (err) {
      if (idle) throw idleError();
      if (signal?.aborted || isAbortError(err)) return;
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async get(path: string, signal?: AbortSignal): Promise<Response> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, signal ? { signal } : undefined);
    if (!res.ok) {
      throw new Error(`Lichess request ${path} failed: HTTP ${res.status}`);
    }
    return res;
  }
}
