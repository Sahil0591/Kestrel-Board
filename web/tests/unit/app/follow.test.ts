import { describe, expect, it, vi } from 'vitest';
import {
  BASE_RETRY_MS,
  END_RECONNECT_MS,
  MAX_RETRY_MS,
  RATE_LIMIT_MS,
  followRound,
  isRateLimited,
  retryDelay,
  withRetry,
  type FollowStatus,
  type StreamFn,
} from '../../../src/app/follow';
import type { BroadcastGame } from '../../../src/types';

const game = { id: 'g1' } as BroadcastGame;

describe('retryDelay', () => {
  it('backs off exponentially up to a cap', () => {
    const err = new Error('network down');
    expect(retryDelay(1, err)).toBe(BASE_RETRY_MS);
    expect(retryDelay(2, err)).toBe(BASE_RETRY_MS * 2);
    expect(retryDelay(3, err)).toBe(BASE_RETRY_MS * 4);
    expect(retryDelay(50, err)).toBe(MAX_RETRY_MS);
  });

  it('waits at least a minute after HTTP 429', () => {
    const err = new Error('Lichess request /api/stream/x failed: HTTP 429');
    expect(isRateLimited(err)).toBe(true);
    expect(isRateLimited(new Error('HTTP 500'))).toBe(false);
    expect(retryDelay(1, err)).toBe(RATE_LIMIT_MS);
    expect(retryDelay(2, err)).toBe(RATE_LIMIT_MS * 2);
    expect(retryDelay(9, err)).toBe(RATE_LIMIT_MS * 4);
  });
});

describe('followRound', () => {
  it('retries after errors with backoff and resets after data arrives', async () => {
    const controller = new AbortController();
    const statuses: FollowStatus[] = [];
    const sleeps: number[] = [];
    let call = 0;
    const stream: StreamFn = (onGame) => {
      call += 1;
      if (call === 1) return Promise.reject(new Error('HTTP 429'));
      if (call === 2) return Promise.reject(new Error('HTTP 502'));
      if (call === 3) {
        onGame(game);
        return Promise.reject(new Error('reset by peer'));
      }
      controller.abort();
      return Promise.resolve();
    };
    const onGame = vi.fn();
    await followRound(
      {
        stream,
        onGame,
        onStatus: (s) => statuses.push(s),
        reconnectOnEnd: () => true,
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      },
      controller.signal,
    );
    expect(onGame).toHaveBeenCalledWith(game);
    // 429 -> a minute; 502 -> second attempt; after data the count restarts at 1.
    expect(sleeps).toEqual([RATE_LIMIT_MS, BASE_RETRY_MS * 2, BASE_RETRY_MS]);
    expect(statuses.map((s) => s.kind)).toEqual([
      'connecting',
      'retrying',
      'connecting',
      'retrying',
      'connecting',
      'live',
      'retrying',
      'connecting',
    ]);
    expect(statuses[1]).toMatchObject({ rateLimited: true });
  });

  it('stops when a finished round ends and reconnects a live one', async () => {
    const statuses: string[] = [];
    let calls = 0;
    await followRound(
      {
        stream: () => {
          calls += 1;
          return Promise.resolve();
        },
        onGame: vi.fn(),
        onStatus: (s) => statuses.push(s.kind),
        reconnectOnEnd: () => false,
      },
      new AbortController().signal,
    );
    expect(calls).toBe(1);
    expect(statuses).toEqual(['connecting', 'ended']);

    const controller = new AbortController();
    const sleeps: number[] = [];
    calls = 0;
    await followRound(
      {
        stream: () => {
          calls += 1;
          if (calls === 2) controller.abort();
          return Promise.resolve();
        },
        onGame: vi.fn(),
        onStatus: vi.fn(),
        reconnectOnEnd: () => true,
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      },
      controller.signal,
    );
    expect(calls).toBe(2);
    expect(sleeps).toEqual([END_RECONNECT_MS]);
  });
});

describe('withRetry', () => {
  it('retries until the task succeeds', async () => {
    const task = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockResolvedValueOnce('ok');
    const onRetry = vi.fn();
    const result = await withRetry(task, new AbortController().signal, onRetry, () =>
      Promise.resolve(),
    );
    expect(result).toBe('ok');
    expect(onRetry).toHaveBeenCalledWith(BASE_RETRY_MS, expect.any(Error));
  });

  it('gives up when aborted', async () => {
    const controller = new AbortController();
    const result = await withRetry(
      () => Promise.reject(new Error('HTTP 500')),
      controller.signal,
      () => controller.abort(),
      () => Promise.resolve(),
    );
    expect(result).toBeUndefined();
  });
});

describe('withRetry: permanent errors', () => {
  it('does not retry a 404 (or other 4xx except 429) and rethrows it', async () => {
    for (const status of [400, 403, 404, 410]) {
      const err = new Error(`Lichess request /api/broadcast/round/x.pgn failed: HTTP ${status}`);
      const task = vi.fn(() => Promise.reject(err));
      const onRetry = vi.fn();
      // Stop after a few sleeps so a regression fails instead of looping forever.
      const controller = new AbortController();
      let sleeps = 0;
      const sleep = (): Promise<void> => {
        if (++sleeps >= 3) controller.abort();
        return Promise.resolve();
      };
      await expect(withRetry(task, controller.signal, onRetry, sleep)).rejects.toBe(err);
      expect(task).toHaveBeenCalledTimes(1);
      expect(onRetry).not.toHaveBeenCalled();
    }
  });

  it('still retries 429 and 5xx', async () => {
    for (const status of [429, 500, 503]) {
      const task = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(new Error(`HTTP ${status}`))
        .mockResolvedValueOnce('ok');
      await expect(
        withRetry(
          task,
          new AbortController().signal,
          () => undefined,
          () => Promise.resolve(),
        ),
      ).resolves.toBe('ok');
    }
  });
});
