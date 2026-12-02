// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture } from '../../fixtures/load';
import { LiveApp, kickerText, pickGame, siteText, type LiveClient } from '../../../src/app/live';
import {
  BroadcastClient,
  parseGame,
  parseRoundPgn,
  positionKey,
  type ThinkTime,
} from '../../../src/live';
import type { InfoListener } from '../../../src/engine';
import { ThemeController } from '../../../src/ui/theme';
import { LiveView } from '../../../src/ui/view';
import type { BroadcastGame, BroadcastRound, Evaluation } from '../../../src/types';

const ROUND: BroadcastRound = {
  id: 'RoUnD003',
  name: 'Round 3',
  tourId: 't1',
  tourName: 'Kestrel Fixture Open',
  ongoing: true,
  finished: false,
};

const games = parseRoundPgn(fixture('multi-game-round.pgn'));
const gameB = games.find((g) => g.id === 'gameBBBB');
if (!gameB) throw new Error('fixture changed');

/** gameBBBB after one more move (4... Nf6) with fresh clocks. */
const gameBNext = parseGame(`[Event "Kestrel Fixture Open"]
[Site "Geneva"]
[White "Epsilon, Eve"]
[Black "Zeta, Zak"]
[Result "*"]
[GameURL "https://lichess.org/broadcast/kestrel-fixture-open/round-3/RoUnD003/gameBBBB"]

1. e4 { [%clk 1:30:00] } 1... e5 { [%clk 1:29:58] } 2. Nf3 { [%clk 1:29:00] } 2... Nc6 { [%clk 1:28:00] } 3. Bc4 { [%clk 1:27:00] } 3... Bc5 { [%clk 1:26:00] } 4. O-O { [%clk 1:25:00] } 4... Nf6 { [%clk 1:20:00] } *
`);

class FakeEngine {
  name: string | undefined = 'FakeFish';
  calls: Array<{ fen: string; onInfo: (e: Evaluation) => void }> = [];
  init = vi.fn(() => Promise.resolve());
  stop = vi.fn();
  analyse(fen: string, onInfo: InfoListener): void {
    this.calls.push({ fen, onInfo: (e) => onInfo(e, { bound: 'exact', pv: e.pv }) });
  }
  get last() {
    const c = this.calls[this.calls.length - 1];
    if (!c) throw new Error('no search');
    return c;
  }
}

function makeClient(overrides: Partial<LiveClient> = {}) {
  let push: ((g: BroadcastGame) => void) | null = null;
  const client: LiveClient = {
    listRounds: vi.fn(() => Promise.resolve({ active: [ROUND], past: [] })),
    fetchRoundGames: vi.fn(() => Promise.resolve(games)),
    fetchThinkTimes: vi.fn(() => Promise.resolve(new Map<string, ThinkTime>())),
    streamRound: vi.fn(
      (_id: string, onGame: (g: BroadcastGame) => void, signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          push = onGame;
          signal?.addEventListener('abort', () => resolve());
        }),
    ),
    ...overrides,
  };
  return { client, push: (g: BroadcastGame) => push?.(g) };
}

function text(selector: string): string {
  return document.querySelector(selector)?.textContent ?? '';
}

let app: LiveApp | null = null;

function start(client: LiveClient, search = '') {
  const mount = document.createElement('div');
  document.body.replaceChildren(mount);
  const theme = new ThemeController(document.documentElement, null, () => 0);
  const engine = new FakeEngine();
  let currentApp: LiveApp | null = null;
  const view = new LiveView(mount, theme.mode, {
    onMode: (m) => currentApp?.setMode(m),
    onRound: (id) => void currentApp?.selectRound(id),
    onGame: (id) => currentApp?.selectGame(id),
  });
  const onSelection = vi.fn();
  currentApp = new LiveApp({
    client,
    engine,
    view,
    theme,
    params: new URLSearchParams(search),
    onSelection,
    now: () => Date.now(),
  });
  app = currentApp;
  return { app: currentApp, engine, onSelection, view };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(0);
});

afterEach(() => {
  app?.stopAll();
  app = null;
  vi.useRealTimers();
});

describe('helpers', () => {
  it('builds the kicker from tour, site and live state', () => {
    expect(kickerText(ROUND, { ...gameB, headers: { Site: 'Geneva' } })).toBe(
      'Kestrel Fixture Open · Geneva · Live',
    );
    expect(kickerText(ROUND, { ...gameB, headers: { Site: 'https://lichess.org' } })).toBe(
      'Kestrel Fixture Open · Live',
    );
    expect(kickerText({ ...ROUND, ongoing: false }, { ...gameB, result: '1-0' })).toBe(
      'Kestrel Fixture Open · Round 3',
    );
    expect(siteText('?')).toBeNull();
  });

  it('prefers the requested game, then an ongoing one', () => {
    expect(pickGame(games, 'gameCCCC')?.id).toBe('gameCCCC');
    expect(pickGame(games, 'nope')?.id).toBe('gameBBBB');
    expect(pickGame([], null)).toBeUndefined();
  });
});

describe('LiveApp', () => {
  it('shows the first ongoing game and analyses its position', async () => {
    const { client } = makeClient();
    const { app: live, engine, onSelection } = start(client);
    await live.start();

    expect(live.selectedRound?.id).toBe('RoUnD003');
    expect(live.selectedGameId).toBe('gameBBBB');
    expect(text('h1')).toBe('Epsilon, Eve v Zeta, Zak');
    expect(text('.kicker')).toBe('Kestrel Fixture Open · Live');
    expect(text('.moves__san--latest')).toBe('O-O');
    expect(text('.player--black .player__label')).toBe('BLACK · TO MOVE');
    expect(text('.player--white .player__label')).toBe('WHITE');
    expect(text('.player--white .player__clock')).toBe('1:25:00');
    expect(text('.player--black .player__clock')).toBe('1:26:00');
    expect(engine.last.fen).toBe(gameB.fen);
    expect(onSelection.mock.calls.at(-1)?.[0].toString()).toBe('round=RoUnD003&game=gameBBBB');

    // Engine output updates score, verdict, W/D/L and the theme.
    engine.last.onInfo({
      score: { kind: 'cp', value: 80 },
      depth: 12,
      whiteWinPercent: 57,
      pv: [],
    });
    expect(text('.score')).toBe('+0.80');
    expect(text('.verdict')).toBe('Slight edge to White. Black to move.');
    expect(text('.wdl-row--draw .wdl-row__value')).toMatch(/^\d+%$/);
    expect(text('.status')).toContain('FakeFish · depth 12');
    const fill = (k: string) =>
      document.querySelector<HTMLElement>(`.wdl-row--${k} .wdl-row__fill`);
    expect(fill('white')?.hidden).toBe(false);
    engine.last.onInfo({
      score: { kind: 'mate', value: 2 },
      depth: 13,
      whiteWinPercent: 100,
      pv: [],
    });
    expect(text('.score')).toBe('#2');
    expect(text('.wdl-row--white .wdl-row__value')).toBe('100%');
    expect(fill('black')?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('.eval-bar__white')?.style.height).toBe('100%');

    // Only the side to move's clock ticks.
    vi.advanceTimersByTime(3000);
    expect(text('.player--black .player__clock')).toBe('1:25:57');
    expect(text('.player--white .player__clock')).toBe('1:25:00');
  });

  it('switches to another analysis engine and analyses the game again', async () => {
    const { client } = makeClient();
    const { app: live, engine } = start(client);
    await live.start();
    expect(engine.calls).toHaveLength(1);
    const next = new FakeEngine();
    next.name = 'Kestrel';
    live.setEngine(next);
    expect(engine.stop).toHaveBeenCalled();
    expect(next.init).toHaveBeenCalled();
    expect(next.last.fen).toBe(gameB.fen);
    // Late output from the old engine is ignored.
    engine.last.onInfo({
      score: { kind: 'cp', value: 900 },
      depth: 30,
      whiteWinPercent: 95,
      pv: [],
    });
    expect(text('.score')).not.toBe('+9.00');
    next.last.onInfo({ score: { kind: 'cp', value: 40 }, depth: 7, whiteWinPercent: 54, pv: [] });
    expect(text('.score')).toBe('+0.40');
    expect(text('.status')).toContain('Kestrel · depth 7');
  });

  it('follows new moves from the stream', async () => {
    const { client, push } = makeClient();
    const { app: live, engine, view } = start(client);
    const boardSet = vi.spyOn(view.board, 'set');
    await live.start();
    const searches = engine.calls.length;

    if (!gameBNext) throw new Error('bad PGN');
    push(gameBNext);
    expect(text('.moves__san--latest')).toBe('Nf6');
    expect(boardSet).toHaveBeenLastCalledWith(gameBNext.fen, 'g8f6');
    expect(text('.kicker')).toBe('Kestrel Fixture Open · Geneva · Live');
    expect(text('.player--white .player__label')).toBe('WHITE · TO MOVE');
    expect(text('.player--black .player__clock')).toBe('1:20:00');
    expect(engine.calls.length).toBe(searches + 1);
    expect(engine.last.fen).toBe(gameBNext.fen);

    // The same PGN again changes nothing and starts no search.
    push(gameBNext);
    expect(engine.calls.length).toBe(searches + 1);

    // Output for an old game is ignored after switching games.
    const old = engine.last;
    live.selectGame('gameDDDD');
    old.onInfo({ score: { kind: 'cp', value: -900 }, depth: 30, whiteWinPercent: 3, pv: [] });
    expect(text('.score')).toBe('0.00');
    expect(text('h1')).toBe('Iota, Ivy v Kappa, Kim');
  });

  it('honours ?round= and ?game=', async () => {
    const { client } = makeClient();
    const { app: live } = start(client, '?round=RoUnD003&game=gameCCCC');
    await live.start();
    expect(live.selectedGameId).toBe('gameCCCC');
    expect(text('.verdict')).toContain('Game over: draw.');
    expect(text('.kicker')).toBe('Kestrel Fixture Open · Round 3');
  });

  it('falls back to the latest past round with a notice when nothing is live', async () => {
    const past: BroadcastRound = { ...ROUND, id: 'past1', ongoing: false, finished: true };
    const { client } = makeClient({
      listRounds: vi.fn(() => Promise.resolve({ active: [], past: [past] })),
    });
    const { app: live } = start(client);
    await live.start();
    expect(live.selectedRound?.id).toBe('past1');
    expect(text('.notice')).toMatch(/No broadcast is live right now/);
    expect(text('h1')).not.toBe('');
  });

  it('never leaves the page blank when Lichess has nothing', async () => {
    const { client } = makeClient({
      listRounds: vi.fn(() => Promise.resolve({ active: [], past: [] })),
    });
    const { app: live } = start(client);
    await live.start();
    expect(text('.notice')).toMatch(/No Lichess broadcasts/);
    expect(text('h1')).toBe('Kestrel Board');
    expect(document.querySelector('.mode-control')).not.toBeNull();
  });
});

describe('LiveApp: reviewer fixes', () => {
  it('falls back to the normal round when ?round= is unknown (404), without retrying', async () => {
    const fetchRoundGames = vi.fn((id: string) =>
      id === 'bogus'
        ? Promise.reject(
            new Error('Lichess request /api/broadcast/round/bogus.pgn failed: HTTP 404'),
          )
        : Promise.resolve(games),
    );
    const { client } = makeClient({ fetchRoundGames });
    const { app: live, onSelection } = start(client, '?round=bogus');
    await live.start();
    expect(fetchRoundGames.mock.calls.filter(([id]) => id === 'bogus')).toHaveLength(1);
    expect(live.selectedRound?.id).toBe('RoUnD003');
    expect(live.selectedGameId).toBe('gameBBBB');
    expect(text('.notice')).toMatch(/bogus.*not found/i);
    expect(text('.status')).not.toMatch(/retrying/);
    expect([...document.querySelectorAll('option')].map((o) => o.value)).not.toContain('bogus');
    expect(onSelection.mock.calls.at(-1)?.[0].get('round')).toBe('RoUnD003');
  });

  it('falls back to the latest past round when ?round= is unknown and nothing is live', async () => {
    const past: BroadcastRound = { ...ROUND, id: 'past1', ongoing: false, finished: true };
    const { client } = makeClient({
      listRounds: vi.fn(() => Promise.resolve({ active: [], past: [past] })),
      fetchRoundGames: vi.fn((id: string) =>
        id === 'bogus' ? Promise.reject(new Error('HTTP 404')) : Promise.resolve(games),
      ),
    });
    const { app: live } = start(client, '?round=bogus');
    await live.start();
    expect(live.selectedRound?.id).toBe('past1');
    expect(text('.notice')).toMatch(/bogus.*not found/i);
  });

  it('counts a clock from when the move was played, not from when the page opened', async () => {
    // Black has been thinking for 16 minutes when the page is (re)loaded.
    const think = new Map([['gameBBBB', { position: positionKey(gameB.fen), seconds: 16 * 60 }]]);
    const { client } = makeClient({ fetchThinkTimes: vi.fn(() => Promise.resolve(think)) });
    const { app: live } = start(client);
    await live.start();
    expect(text('.player--black .player__clock')).toBe('1:10:00');
    expect(text('.player--white .player__clock')).toBe('1:25:00');
    vi.advanceTimersByTime(2000);
    expect(text('.player--black .player__clock')).toBe('1:09:58');
  });

  it('ignores a think time taken in another position', async () => {
    const think = new Map([['gameBBBB', { position: positionKey(games[0]!.fen), seconds: 600 }]]);
    const { client } = makeClient({ fetchThinkTimes: vi.fn(() => Promise.resolve(think)) });
    const { app: live } = start(client);
    await live.start();
    expect(text('.player--black .player__clock')).toBe('1:26:00');
  });

  it('shows clocks when think times cannot be loaded', async () => {
    const { client } = makeClient({
      fetchThinkTimes: vi.fn(() => Promise.reject(new Error('HTTP 429'))),
    });
    const { app: live } = start(client);
    await live.start();
    expect(live.selectedGameId).toBe('gameBBBB');
    expect(text('.player--black .player__clock')).toBe('1:26:00');
  });

  it('keeps counting down across game switches and re-sent PGNs', async () => {
    const { client, push } = makeClient();
    const { app: live } = start(client);
    await live.start();
    vi.advanceTimersByTime(10_000);
    live.selectGame('gameDDDD');
    live.selectGame('gameBBBB');
    expect(text('.player--black .player__clock')).toBe('1:25:50');
    // The stream re-sends the unchanged game when it (re)connects.
    push({ ...gameB, headers: { ...gameB.headers, Annotator: 'x' } });
    expect(text('.player--black .player__clock')).toBe('1:25:50');
    // A new move starts the other clock from now.
    if (!gameBNext) throw new Error('bad PGN');
    push(gameBNext);
    vi.advanceTimersByTime(3000);
    expect(text('.player--white .player__clock')).toBe('1:24:57');
  });

  it('does not tick clocks of unfinished games in a round that is not live', async () => {
    const past: BroadcastRound = { ...ROUND, id: 'past1', ongoing: false, finished: true };
    const { client } = makeClient({
      listRounds: vi.fn(() => Promise.resolve({ active: [], past: [past] })),
    });
    const { app: live } = start(client);
    await live.start();
    expect(live.selectedGameId).toBe('gameBBBB');
    expect(text('.player--black .player__clock')).toBe('1:26:00');
    vi.advanceTimersByTime(5000);
    expect(text('.player--black .player__clock')).toBe('1:26:00');
  });

  it('requests /api/broadcast/top only once when falling back to past rounds', async () => {
    const top = JSON.parse(fixture('broadcast-top.json')) as { past: unknown };
    const urls: string[] = [];
    const fetchFn = ((input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/api/broadcast/top')) {
        return Promise.resolve(new Response(JSON.stringify({ active: [], past: top.past })));
      }
      return Promise.resolve(new Response(fixture('round-finished.pgn')));
    }) as typeof fetch;
    const { app: live } = start(new BroadcastClient({ fetch: fetchFn }));
    await live.start();
    expect(live.selectedRound?.id).toBe('9mD7sdMr');
    expect(urls.filter((u) => u.endsWith('/api/broadcast/top'))).toHaveLength(1);
  });
});

describe('LiveApp: hidden behind another page', () => {
  it('keeps following the stream but runs no engine search until shown again', async () => {
    const { client, push } = makeClient();
    const { app: live, engine } = start(client);
    await live.start();
    const searches = engine.calls.length;

    live.setActive(false);
    expect(engine.stop).toHaveBeenCalled();
    if (!gameBNext) throw new Error('bad PGN');
    push(gameBNext);
    // The view still follows the game, the engine does not.
    expect(text('.moves__san--latest')).toBe('Nf6');
    expect(engine.calls.length).toBe(searches);
    // Late output from the old search changes nothing.
    engine.last.onInfo({
      score: { kind: 'cp', value: 500 },
      depth: 20,
      whiteWinPercent: 90,
      pv: [],
    });
    expect(text('.score')).toBe('0.00');

    live.setActive(true);
    expect(engine.calls.length).toBe(searches + 1);
    expect(engine.last.fen).toBe(gameBNext.fen);
  });
});
