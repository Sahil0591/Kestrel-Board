// Lichess broadcast client for the browser. No auth, no custom headers (so no
// CORS preflight); Lichess answers these GETs with Access-Control-Allow-Origin.
//
// Endpoints (https://lichess.org/api#tag/broadcasts):
// - GET /api/broadcast/top                          JSON { active[], upcoming[], past{} },
//   each entry { tour, round, group? }. Only page 1 has `active`.
// - GET /api/broadcast/round/{roundId}.pgn          all games of a round as PGN.
// - GET /api/stream/broadcast/round/{roundId}.pgn   sends every game of the round, then
//   the full PGN of a game again each time it changes. Never ends while the round is live.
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

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export class BroadcastClient {
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: BroadcastClientOptions = {}) {
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.baseUrl = (options.baseUrl ?? 'https://lichess.org').replace(/\/+$/, '');
  }

  /** Rounds of the currently active broadcasts, ongoing rounds first (Lichess order kept within each group). */
  async listActiveRounds(): Promise<BroadcastRound[]> {
    const res = await this.get('/api/broadcast/top');
    const body = (await res.json()) as { active?: unknown };
    const active = Array.isArray(body.active) ? (body.active as TopEntry[]) : [];
    const rounds = active
      .map((entry) => (entry && typeof entry === 'object' ? toRound(entry) : null))
      .filter((r): r is BroadcastRound => r !== null);
    return [...rounds.filter((r) => r.ongoing), ...rounds.filter((r) => !r.ongoing)];
  }

  /**
   * Latest rounds of recently finished broadcasts (page 1 of `past` in
   * /api/broadcast/top), newest first. A fallback for when nothing is live.
   */
  async listPastRounds(): Promise<BroadcastRound[]> {
    const res = await this.get('/api/broadcast/top');
    const body = (await res.json()) as { past?: { currentPageResults?: unknown } };
    const list = body.past?.currentPageResults;
    const entries = Array.isArray(list) ? (list as TopEntry[]) : [];
    return entries
      .map((entry) => (entry && typeof entry === 'object' ? toRound(entry) : null))
      .filter((r): r is BroadcastRound => r !== null);
  }

  /** Every game of a round as it stands now. */
  async fetchRoundGames(roundId: string): Promise<BroadcastGame[]> {
    const res = await this.get(`/api/broadcast/round/${encodeURIComponent(roundId)}.pgn`);
    return parseRoundPgn(await res.text());
  }

  /**
   * Follows a round live, calling `onGame` with each game PGN the stream sends
   * (first all games, then each game again when it changes). Resolves when
   * the stream ends or `signal` aborts; rejects on HTTP or network errors.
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

    let res: Response;
    try {
      res = await this.get(
        `/api/stream/broadcast/round/${encodeURIComponent(roundId)}.pgn`,
        signal,
      );
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return;
      throw err;
    }

    if (!res.body) {
      const text = await res.text();
      if (signal?.aborted) return;
      deliver(splitter.push(text));
      deliver(splitter.flush());
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const onAbort = (): void => {
      reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (signal?.aborted) return;
        if (done) break;
        deliver(splitter.push(decoder.decode(value, { stream: true })));
      }
      deliver(splitter.push(decoder.decode()));
      deliver(splitter.flush());
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return;
      throw err;
    } finally {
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
