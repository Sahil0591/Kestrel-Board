import { describe, expect, it, vi } from 'vitest';
import { EngineAdapter, turnFromFen, type WorkerLike } from '../../../src/engine';
import { stockfishWorkerUrl } from '../../../src/engine/stockfish';
import type { Evaluation } from '../../../src/types';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

/** A fake worker: records commands; `emit` plays engine output back. */
class FakeWorker implements WorkerLike {
  sent: string[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(message: string): void {
    this.sent.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(...lines: string[]): void {
    for (const line of lines) this.onmessage?.({ data: line } as MessageEvent);
  }

  /** Answers the handshake the way a UCI engine does. */
  handshake(): void {
    this.emit('id name FakeFish 1', 'id author Test', 'uciok');
    this.emit('readyok');
  }
}

function setup(options: ConstructorParameters<typeof EngineAdapter>[1] = {}) {
  const worker = new FakeWorker();
  const factory = vi.fn(() => worker);
  const engine = new EngineAdapter(factory, options);
  return { worker, factory, engine };
}

describe('turnFromFen', () => {
  it('reads the side to move', () => {
    expect(turnFromFen(START)).toBe('white');
    expect(turnFromFen(AFTER_E4)).toBe('black');
    expect(turnFromFen('garbage')).toBe('white');
  });
});

describe('stockfishWorkerUrl', () => {
  it('lives under the base path', () => {
    expect(stockfishWorkerUrl('/')).toBe('/engine/stockfish-19-lite-single.js');
    expect(stockfishWorkerUrl('/app')).toBe('/app/engine/stockfish-19-lite-single.js');
  });
});

describe('EngineAdapter handshake', () => {
  it('sends uci, options, isready and resolves on readyok', async () => {
    const { worker, engine, factory } = setup({ options: { Hash: 32 } });
    const ready = engine.init();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(worker.sent).toEqual(['uci']);
    worker.emit('id name FakeFish 1', 'option name Hash type spin default 16', 'uciok');
    expect(worker.sent).toEqual(['uci', 'setoption name Hash value 32', 'isready']);
    expect(engine.isReady).toBe(false);
    worker.emit('readyok');
    await expect(ready).resolves.toBeUndefined();
    expect(engine.isReady).toBe(true);
    expect(engine.name).toBe('FakeFish 1');
    // A second init does not start another worker.
    await engine.init();
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('queues analyse until the engine is ready', () => {
    const { worker, engine } = setup();
    const onInfo = vi.fn();
    engine.analyse(START, onInfo);
    expect(worker.sent).toEqual(['uci']);
    worker.handshake();
    expect(worker.sent).toEqual(['uci', 'isready', `position fen ${START}`, 'go infinite']);
  });

  it('rejects init and reports when the worker errors', async () => {
    const onError = vi.fn();
    const { worker, engine } = setup({ onError });
    const ready = engine.init();
    worker.onerror?.(new Event('error') as ErrorEvent);
    await expect(ready).rejects.toThrow(/failed to load/);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('reports a factory that throws', async () => {
    const onError = vi.fn();
    const engine = new EngineAdapter(
      () => {
        throw new Error('no workers here');
      },
      { onError },
    );
    await expect(engine.init()).rejects.toThrow(/no workers here/);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('no workers here'));
  });
});

describe('EngineAdapter search', () => {
  it('normalises scores to White POV and ignores bounds, strings and other PVs', async () => {
    const { worker, engine } = setup();
    const ready = engine.init();
    worker.handshake();
    await ready;
    const seen: Evaluation[] = [];
    engine.analyse(AFTER_E4, (e) => seen.push(e));
    worker.emit(
      'info depth 10 score cp 30 pv e7e5',
      'info depth 11 score cp 40 lowerbound pv e7e5',
      'info string NNUE evaluation using nn.bin',
      'info depth 11 multipv 2 score cp -10 pv c7c5',
      'info depth 11 multipv 1 score cp 25 pv e7e5 g1f3',
    );
    expect(seen.map((e) => [e.depth, e.score])).toEqual([
      [10, { kind: 'cp', value: -30 }],
      [11, { kind: 'cp', value: -25 }],
    ]);
    expect(seen[1]?.pv).toEqual(['e7e5', 'g1f3']);
  });

  it('handles several lines in one message', () => {
    const { worker, engine } = setup();
    const onInfo = vi.fn();
    engine.analyse(START, onInfo);
    worker.emit('uciok\nreadyok');
    worker.emit('info depth 1 score cp 10 pv e2e4\ninfo depth 2 score cp 12 pv e2e4');
    expect(onInfo).toHaveBeenCalledTimes(2);
  });

  it('stops, waits for bestmove, then starts the new position and drops stale info', () => {
    const { worker, engine } = setup();
    const first = vi.fn();
    const firstBest = vi.fn();
    const second = vi.fn();
    engine.analyse(START, first, firstBest);
    worker.handshake();
    worker.emit('info depth 5 score cp 20 pv e2e4');
    expect(first).toHaveBeenCalledTimes(1);

    worker.sent = [];
    engine.analyse(AFTER_E4, second);
    expect(worker.sent).toEqual(['stop']);
    expect(engine.isSearching).toBe(false);

    // Output still coming from the old search must not reach either listener.
    worker.emit('info depth 6 score cp 22 pv e2e4');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();

    worker.emit('bestmove e2e4 ponder e7e5');
    expect(firstBest).not.toHaveBeenCalled();
    expect(worker.sent).toEqual(['stop', `position fen ${AFTER_E4}`, 'go infinite']);
    expect(engine.isSearching).toBe(true);

    worker.emit('info depth 1 score cp -15 pv e7e5');
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0]?.[0]).toMatchObject({ score: { kind: 'cp', value: 15 } });
  });

  it('only searches the latest of several quick positions and sends stop once', () => {
    const { worker, engine } = setup();
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    engine.analyse(START, a);
    worker.handshake();
    worker.sent = [];
    engine.analyse(AFTER_E4, b);
    engine.analyse(START, c);
    expect(worker.sent).toEqual(['stop']);
    worker.emit('bestmove e2e4');
    expect(worker.sent).toEqual(['stop', `position fen ${START}`, 'go infinite']);
    worker.emit('info depth 3 score cp 5 pv d2d4');
    expect(b).not.toHaveBeenCalled();
    expect(c).toHaveBeenCalledTimes(1);
  });

  it('reports bestmove (none) for a finished position and goes idle', () => {
    const { worker, engine } = setup();
    const onInfo = vi.fn();
    const onBest = vi.fn();
    // Fool's mate: White is checkmated.
    const mated = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    engine.analyse(mated, onInfo, onBest);
    worker.handshake();
    worker.emit('info depth 0 score mate 0', 'bestmove (none)');
    expect(onInfo.mock.calls[0]?.[0]).toMatchObject({ score: { kind: 'mate', value: -1 } });
    expect(onBest).toHaveBeenCalledWith(null);
    expect(engine.isSearching).toBe(false);

    // The next position starts straight away, no stop needed.
    worker.sent = [];
    engine.analyse(START, vi.fn());
    expect(worker.sent).toEqual([`position fen ${START}`, 'go infinite']);
  });

  it('stop() halts the search and ignores its remaining output', () => {
    const { worker, engine } = setup();
    const onInfo = vi.fn();
    engine.analyse(START, onInfo);
    worker.handshake();
    worker.sent = [];
    engine.stop();
    engine.stop();
    expect(worker.sent).toEqual(['stop']);
    worker.emit('info depth 9 score cp 1 pv e2e4', 'bestmove e2e4');
    expect(onInfo).not.toHaveBeenCalled();
    expect(worker.sent).toEqual(['stop']);
  });

  it('destroy terminates the worker', () => {
    const { worker, engine } = setup();
    engine.init().catch(() => undefined);
    engine.destroy();
    expect(worker.terminated).toBe(true);
    engine.analyse(START, vi.fn());
    expect(worker.sent).toEqual(['uci']);
  });
});

describe('EngineAdapter limited search', () => {
  it('sends go with the limits and reports bestmove', () => {
    const { worker, engine } = setup();
    const onInfo = vi.fn();
    const onBest = vi.fn();
    engine.search(START, { depth: 8, movetime: 1000 }, onInfo, onBest);
    worker.handshake();
    expect(worker.sent.slice(-2)).toEqual([`position fen ${START}`, 'go depth 8 movetime 1000']);
    worker.emit('info depth 8 score cp 25 pv e2e4 e7e5', 'bestmove e2e4 ponder e7e5');
    expect(onInfo).toHaveBeenCalledTimes(1);
    expect(onBest).toHaveBeenCalledWith('e2e4');
    expect(engine.isSearching).toBe(false);
  });

  it('builds go nodes and go movetime alone', () => {
    const { worker, engine } = setup();
    engine.search(START, { nodes: 5000 }, vi.fn());
    worker.handshake();
    expect(worker.sent.at(-1)).toBe('go nodes 5000');
    worker.emit('bestmove e2e4');
    engine.search(AFTER_E4, { movetime: 200 }, vi.fn());
    expect(worker.sent.at(-1)).toBe('go movetime 200');
  });

  it('replaces a running search with stop and drops its bestmove and info', () => {
    const { worker, engine } = setup();
    const firstBest = vi.fn();
    const secondInfo = vi.fn();
    const secondBest = vi.fn();
    engine.search(START, { depth: 20 }, vi.fn(), firstBest);
    worker.handshake();
    worker.sent = [];
    engine.search(AFTER_E4, { depth: 5 }, secondInfo, secondBest);
    expect(worker.sent).toEqual(['stop']);
    worker.emit('info depth 9 score cp 30 pv e2e4', 'bestmove e2e4');
    expect(firstBest).not.toHaveBeenCalled();
    expect(secondInfo).not.toHaveBeenCalled();
    expect(worker.sent).toEqual(['stop', `position fen ${AFTER_E4}`, 'go depth 5']);
    worker.emit('info depth 5 score cp -20 pv e7e5', 'bestmove e7e5');
    expect(secondInfo).toHaveBeenCalledTimes(1);
    expect(secondBest).toHaveBeenCalledWith('e7e5');
  });

  it('can start the next search from the bestmove callback', () => {
    const { worker, engine } = setup();
    const second = vi.fn();
    engine.search(START, { depth: 1 }, vi.fn(), () =>
      engine.search(AFTER_E4, { depth: 1 }, second),
    );
    worker.handshake();
    worker.sent = [];
    worker.emit('bestmove e2e4');
    expect(worker.sent).toEqual([`position fen ${AFTER_E4}`, 'go depth 1']);
  });
});

describe('EngineAdapter options and new games', () => {
  it('sends options set before the handshake with the constructor options', () => {
    const { worker, engine } = setup({ options: { Hash: 16 } });
    engine.setOption('Skill Level', 5);
    expect(worker.sent).toEqual(['uci']);
    worker.emit('uciok');
    expect(worker.sent).toEqual([
      'uci',
      'setoption name Hash value 16',
      'setoption name Skill Level value 5',
      'isready',
    ]);
  });

  it('sends an option at once when idle and waits for readyok before the next go', () => {
    const { worker, engine } = setup();
    engine.init().catch(() => undefined);
    worker.handshake();
    worker.sent = [];
    engine.setOption('Skill Level', 2);
    expect(worker.sent).toEqual(['setoption name Skill Level value 2', 'isready']);
    engine.search(START, { movetime: 200 }, vi.fn());
    expect(worker.sent).toHaveLength(2);
    worker.emit('readyok');
    expect(worker.sent.slice(2)).toEqual([`position fen ${START}`, 'go movetime 200']);
  });

  it('queues an option behind a running search without stopping it', () => {
    const { worker, engine } = setup();
    const onBest = vi.fn();
    engine.search(START, { movetime: 500 }, vi.fn(), onBest);
    worker.handshake();
    worker.sent = [];
    engine.setOption('Skill Level', 20);
    engine.newGame();
    expect(worker.sent).toEqual([]);
    engine.search(AFTER_E4, { movetime: 500 }, vi.fn());
    expect(worker.sent).toEqual(['stop']);
    worker.emit('bestmove e2e4');
    expect(onBest).not.toHaveBeenCalled();
    expect(worker.sent).toEqual([
      'stop',
      'setoption name Skill Level value 20',
      'ucinewgame',
      'isready',
    ]);
    worker.emit('readyok');
    expect(worker.sent.slice(4)).toEqual([`position fen ${AFTER_E4}`, 'go movetime 500']);
  });

  it('flushes options after a search that finished by itself', () => {
    const { worker, engine } = setup();
    engine.search(START, { depth: 3 }, vi.fn());
    worker.handshake();
    engine.setOption('Skill Level', 0);
    worker.sent = [];
    worker.emit('bestmove e2e4');
    expect(worker.sent).toEqual(['setoption name Skill Level value 0', 'isready']);
    worker.emit('readyok');
    // A stray readyok while nothing waits changes nothing.
    worker.emit('readyok');
    engine.analyse(START, vi.fn());
    expect(worker.sent.slice(2)).toEqual([`position fen ${START}`, 'go infinite']);
  });

  it('newGame sends ucinewgame and isready when idle', () => {
    const { worker, engine } = setup();
    engine.init().catch(() => undefined);
    worker.handshake();
    worker.sent = [];
    engine.newGame();
    expect(worker.sent).toEqual(['ucinewgame', 'isready']);
  });

  it('sends commands that arrive between uciok and readyok', () => {
    const { worker, engine } = setup();
    engine.init().catch(() => undefined);
    worker.emit('uciok');
    engine.setOption('Skill Level', 3);
    worker.emit('readyok');
    expect(worker.sent).toEqual([
      'uci',
      'isready',
      'setoption name Skill Level value 3',
      'isready',
    ]);
  });
});
