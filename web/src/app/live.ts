// Live mode: picks a broadcast round and game, follows the round's stream and
// re-analyses every new position of the selected game with the engine.

import type { EngineAdapter } from '../engine';
import type { BroadcastClient, ThinkTime, TopRounds } from '../live';
import { GameStore, positionKey } from '../live';
import type { BroadcastGame, BroadcastRound, ColorMode, Evaluation } from '../types';
import { ClockTicker } from '../ui/clock';
import type { ThemeController } from '../ui/theme';
import type { LiveView } from '../ui/view';
import { playerName } from '../ui/view';
import { followRound, withRetry, type FollowStatus } from './follow';

/** One-line notice when a round cannot be loaded and another is shown instead. */
export function missingRoundText(roundId: string, err: unknown, next?: BroadcastRound): string {
  const status = err instanceof Error ? /\bHTTP (\d{3})\b/.exec(err.message)?.[1] : undefined;
  const what =
    status === '404'
      ? `Round "${roundId}" was not found on Lichess`
      : `Round "${roundId}" could not be loaded from Lichess${status ? ` (HTTP ${status})` : ''}`;
  return next
    ? `${what}, showing ${next.tourName}: ${next.name} instead.`
    : `${what}, and no other broadcasts are available right now.`;
}

export type LiveClient = Pick<
  BroadcastClient,
  'listRounds' | 'fetchRoundGames' | 'fetchThinkTimes' | 'streamRound'
>;
export type LiveEngine = Pick<EngineAdapter, 'analyse' | 'stop' | 'init' | 'name'>;

export interface LiveAppDeps {
  client: LiveClient;
  engine: LiveEngine;
  view: LiveView;
  theme: ThemeController;
  /** Query string parameters (`round`, `game`). */
  params: URLSearchParams;
  /** Called with the new query string when the selection changes. */
  onSelection?: (params: URLSearchParams) => void;
  now?: () => number;
}

/** Location text from a PGN Site header, unless it is empty, unknown or a URL. */
export function siteText(site: string | undefined): string | null {
  const s = (site ?? '').trim();
  if (s === '' || s === '?' || /^https?:\/\//i.test(s)) return null;
  return s;
}

/** Kicker line, e.g. "World Championship 2026 · Geneva · Live". */
export function kickerText(round: BroadcastRound | undefined, game: BroadcastGame): string {
  const parts: string[] = [];
  const tour = round?.tourName ?? game.headers.Event;
  if (tour && tour.trim() !== '' && tour !== '?') parts.push(tour.trim());
  const site = siteText(game.headers.Site);
  if (site && !parts.some((p) => p.includes(site))) parts.push(site);
  const live = (round?.ongoing ?? true) && game.result === '*';
  parts.push(live ? 'Live' : (round?.name ?? 'Final position'));
  return parts.join(' · ');
}

/** First game that is still being played, else the first game. */
export function pickGame(
  games: readonly BroadcastGame[],
  wanted: string | null,
): BroadcastGame | undefined {
  return (
    (wanted ? games.find((g) => g.id === wanted) : undefined) ??
    games.find((g) => g.result === '*') ??
    games[0]
  );
}

function followText(status: FollowStatus, round: BroadcastRound | undefined): string {
  switch (status.kind) {
    case 'connecting':
      return 'Connecting to Lichess...';
    case 'live':
      return round?.ongoing === false ? 'Lichess broadcast · round finished' : 'Live from Lichess';
    case 'ended':
      return round?.ongoing
        ? 'Stream closed, reconnecting...'
        : 'Lichess broadcast · round finished';
    case 'retrying': {
      const s = Math.round(status.delayMs / 1000);
      return status.rateLimited
        ? `Lichess rate limit reached, retrying in ${s}s`
        : `Connection problem, retrying in ${s}s`;
    }
  }
}

export class LiveApp {
  private readonly d: LiveAppDeps;
  private readonly now: () => number;
  private readonly store = new GameStore();
  private readonly ticker = new ClockTicker();
  /**
   * Per game: when the side to move's clock started running, i.e. when the
   * last move was played. The PGN `%clk` is the time left at that moment, so
   * the shown clock is that minus the time since.
   */
  private readonly clockSince = new Map<string, number>();
  private rounds: BroadcastRound[] = [];
  private round: BroadcastRound | undefined;
  private gameId: string | undefined;
  private analysedFen: string | undefined;
  private engine: LiveEngine;
  private lastEval: Evaluation | null = null;
  private streamAbort: AbortController | null = null;
  private readonly lifetime = new AbortController();
  private timer: ReturnType<typeof setInterval> | undefined;
  private streamStatus = 'Loading broadcasts...';
  private engineStatus = 'Engine loading';
  /** False while another page is shown: the stream stays open, the engine idles. */
  private active = true;

  constructor(deps: LiveAppDeps) {
    this.d = deps;
    this.engine = deps.engine;
    this.now = deps.now ?? (() => Date.now());
  }

  get selectedRound(): BroadcastRound | undefined {
    return this.round;
  }

  get selectedGameId(): string | undefined {
    return this.gameId;
  }

  async start(): Promise<void> {
    this.timer = setInterval(() => this.tick(), 1000);
    this.initEngine();
    this.renderStatus();

    const signal = this.lifetime.signal;
    const onRetry = (ms: number): void => {
      this.streamStatus = `Lichess unavailable, retrying in ${Math.round(ms / 1000)}s`;
      this.renderStatus();
    };
    let top: TopRounds = { active: [], past: [] };
    try {
      top = (await withRetry(() => this.d.client.listRounds(), signal, onRetry)) ?? top;
    } catch {
      // A permanent HTTP error: treated as no broadcasts.
    }
    const { active, past } = top;
    let rounds = active;
    const wanted = this.d.params.get('round');
    let notice: string | null = null;
    if (!rounds.some((r) => r.ongoing) && !(wanted && rounds.some((r) => r.id === wanted))) {
      rounds = [...rounds, ...past.filter((p) => !rounds.some((r) => r.id === p.id))];
      notice = 'No broadcast is live right now, showing the latest round available.';
    }
    if (wanted && !rounds.some((r) => r.id === wanted)) {
      rounds = [
        { id: wanted, name: wanted, tourId: '', tourName: 'Round', ongoing: true, finished: false },
        ...rounds,
      ];
      notice = null;
    }
    this.rounds = rounds;
    const round = (wanted ? rounds.find((r) => r.id === wanted) : undefined) ?? rounds[0];
    if (!round) {
      this.d.view.setNotice('No Lichess broadcasts could be found right now. Try again later.');
      this.streamStatus = 'No broadcasts';
      this.renderStatus();
      return;
    }
    this.d.view.setNotice(notice);
    await this.selectRound(round.id, this.d.params.get('game'));
  }

  private initEngine(): void {
    const engine = this.engine;
    this.engineStatus = 'Engine loading';
    engine
      .init()
      .then(() => {
        if (engine !== this.engine) return;
        this.engineStatus = engine.name ?? 'Engine ready';
        this.renderStatus();
      })
      .catch(() => {
        if (engine !== this.engine) return;
        this.engineStatus = 'Engine unavailable';
        this.renderStatus();
      });
  }

  /**
   * Switches to another analysis engine (the "Analysis engine" setting). The
   * old engine is stopped (the caller destroys it) and the current game is
   * analysed again with the new one.
   */
  setEngine(engine: LiveEngine): void {
    if (engine === this.engine) return;
    this.engine.stop();
    this.engine = engine;
    this.analysedFen = undefined;
    this.initEngine();
    this.renderStatus();
    const game = this.gameId === undefined ? undefined : this.store.get(this.gameId);
    if (game) this.show(game);
  }

  stopAll(): void {
    this.lifetime.abort();
    this.streamAbort?.abort();
    if (this.timer !== undefined) clearInterval(this.timer);
    this.engine.stop();
  }

  /**
   * Called by the app shell when Live is shown or hidden. Hidden: the stream
   * keeps the games up to date but the engine stops and the theme is left
   * alone. Shown again: the current game is analysed afresh.
   */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.engine.stop();
      this.analysedFen = undefined;
      return;
    }
    this.d.theme.resetScore(this.lastEval?.score ?? null);
    const game = this.gameId === undefined ? undefined : this.store.get(this.gameId);
    if (game) this.show(game);
  }

  setMode(mode: ColorMode): void {
    this.d.theme.setMode(mode);
    this.d.view.setMode(mode);
  }

  async selectRound(roundId: string, wantedGame: string | null = null): Promise<void> {
    const round = this.rounds.find((r) => r.id === roundId);
    if (!round) return;
    this.streamAbort?.abort();
    const abort = new AbortController();
    this.streamAbort = abort;
    this.round = round;
    this.d.view.setRounds(this.rounds, round.id);
    this.store.clear();
    this.clockSince.clear();
    this.gameId = undefined;
    this.streamStatus = 'Loading games...';
    this.renderStatus();

    // Best effort: without think times, clocks count from when the page loaded.
    const thinkTimes = this.d.client
      .fetchThinkTimes(round.id)
      .catch(() => new Map<string, ThinkTime>());
    let games: BroadcastGame[];
    try {
      games =
        (await withRetry(
          () => this.d.client.fetchRoundGames(round.id),
          abort.signal,
          (ms) => {
            this.streamStatus = `Could not load games, retrying in ${Math.round(ms / 1000)}s`;
            this.renderStatus();
          },
        )) ?? [];
    } catch (err) {
      // A permanent error (e.g. 404 for an unknown ?round=): drop the round and
      // fall back to the normal choice (first active round, else latest past).
      if (abort.signal.aborted) return;
      this.rounds = this.rounds.filter((r) => r.id !== round.id);
      const next = this.rounds[0];
      this.d.view.setNotice(missingRoundText(round.id, err, next));
      if (next) {
        await this.selectRound(next.id);
        return;
      }
      this.round = undefined;
      this.d.view.setRounds(this.rounds, undefined);
      this.streamStatus = 'No broadcasts';
      this.renderStatus();
      return;
    }
    const think = await thinkTimes;
    if (abort.signal.aborted) return;
    const now = this.now();
    for (const g of games) {
      this.store.upsert(g);
      // Only trust a think time taken in the same position as the PGN.
      const t = think.get(g.id);
      const seconds = t && t.position === positionKey(g.fen) ? t.seconds : 0;
      this.clockSince.set(g.id, now - seconds * 1000);
    }
    const game = pickGame(this.store.list(), wantedGame);
    this.d.view.setGames(this.store.list(), game?.id);
    if (game) this.selectGame(game.id);
    else this.d.view.setNotice('This round has no games yet.');

    void followRound(
      {
        stream: (onGame, signal) => this.d.client.streamRound(round.id, onGame, signal),
        onGame: (g) => this.onStreamGame(g),
        onStatus: (s) => {
          this.streamStatus = followText(s, round);
          this.renderStatus();
        },
        reconnectOnEnd: () => round.ongoing,
      },
      abort.signal,
    );
  }

  selectGame(gameId: string): void {
    const game = this.store.get(gameId);
    if (!game) return;
    this.gameId = game.id;
    this.analysedFen = undefined;
    this.lastEval = null;
    if (this.active) this.d.theme.resetScore(null);
    this.d.view.setGames(this.store.list(), game.id);
    this.show(game);
    const params = new URLSearchParams(this.d.params);
    if (this.round) params.set('round', this.round.id);
    params.set('game', game.id);
    this.d.onSelection?.(params);
  }

  private onStreamGame(game: BroadcastGame): void {
    const prev = this.store.get(game.id);
    const { changed, newMoves } = this.store.upsert(game);
    // A new move starts the other side's clock now. A re-sent game (stream
    // start, reconnect) keeps counting from when its last move was played.
    if (newMoves || !this.clockSince.has(game.id)) this.clockSince.set(game.id, this.now());
    if (!changed) return;
    // Rebuild the game list only when an entry's label changes.
    if (!prev || prev.result !== game.result) {
      this.d.view.setGames(this.store.list(), this.gameId);
    }
    if (this.gameId === undefined) {
      this.d.view.setNotice(null);
      this.selectGame(game.id);
      return;
    }
    if (game.id === this.gameId) this.show(game);
  }

  private show(game: BroadcastGame): void {
    const { view } = this.d;
    view.setHeadline(kickerText(this.round, game), playerName(game.white), playerName(game.black));
    view.setGame(game);
    // Clocks only tick in a live round (not in a finished or past fallback one).
    const roundLive = this.round?.ongoing ?? true;
    const since = this.clockSince.get(game.id) ?? this.now();
    this.ticker.reset(game.clocks, game.turn, game.result, since, roundLive);
    view.setClocks(this.ticker.at(this.now()));
    view.setEvaluation(this.lastEval, game.turn, game.result);
    if (!this.active || this.analysedFen === game.fen) return;
    this.analysedFen = game.fen;
    const id = game.id;
    const engine = this.engine;
    engine.analyse(game.fen, (evaluation) => {
      if (this.gameId !== id || !this.active || engine !== this.engine) return;
      const current = this.store.get(id) ?? game;
      this.lastEval = evaluation;
      view.setEvaluation(evaluation, current.turn, current.result);
      this.d.theme.onEval(evaluation.score, evaluation.depth);
      this.engineStatus = `${engine.name ?? 'Engine'} · depth ${evaluation.depth}`;
      this.renderStatus();
    });
  }

  private tick(): void {
    this.d.view.setClocks(this.ticker.at(this.now()));
    if (this.active) this.d.theme.tick();
  }

  private renderStatus(): void {
    this.d.view.setStatus(`${this.streamStatus} · ${this.engineStatus}`);
  }
}
