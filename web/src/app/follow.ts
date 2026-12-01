// Keeps a round's live stream open: reconnects with exponential backoff on
// HTTP and network errors, and waits a full minute after HTTP 429 (Lichess
// asks clients to back off for at least that long when rate limited).

import type { BroadcastGame } from '../types';

export type StreamFn = (
  onGame: (game: BroadcastGame) => void,
  signal: AbortSignal,
) => Promise<void>;

export type FollowStatus =
  | { kind: 'connecting' }
  | { kind: 'live' }
  | { kind: 'ended' }
  | { kind: 'retrying'; delayMs: number; rateLimited: boolean; message: string };

export interface FollowOptions {
  stream: StreamFn;
  onGame: (game: BroadcastGame) => void;
  onStatus: (status: FollowStatus) => void;
  /** Reconnect when the stream ends cleanly (true while the round is live). */
  reconnectOnEnd: () => boolean;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export const BASE_RETRY_MS = 2000;
export const MAX_RETRY_MS = 60_000;
export const RATE_LIMIT_MS = 60_000;
export const END_RECONNECT_MS = 10_000;

export function isRateLimited(err: unknown): boolean {
  return err instanceof Error && /\b429\b/.test(err.message);
}

/**
 * True for HTTP 4xx errors other than 429 (e.g. 404 for an unknown round):
 * asking again gives the same answer, so they are not retried.
 */
export function isPermanentError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const m = /\bHTTP (4\d\d)\b/.exec(err.message);
  return m !== null && m[1] !== '429';
}

/** Delay before retry number `attempt` (1-based) after `err`. */
export function retryDelay(attempt: number, err: unknown): number {
  if (isRateLimited(err)) return RATE_LIMIT_MS * Math.min(4, Math.max(1, attempt));
  return Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** Math.max(0, attempt - 1));
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Follows the stream until `signal` aborts (or it ends and should not reconnect). */
export async function followRound(options: FollowOptions, signal: AbortSignal): Promise<void> {
  const sleep = options.sleep ?? abortableSleep;
  let attempt = 0;
  while (!signal.aborted) {
    let received = false;
    options.onStatus({ kind: 'connecting' });
    try {
      await options.stream((game) => {
        if (!received) {
          received = true;
          attempt = 0;
          options.onStatus({ kind: 'live' });
        }
        options.onGame(game);
      }, signal);
      if (signal.aborted) return;
      options.onStatus({ kind: 'ended' });
      if (!options.reconnectOnEnd()) return;
      await sleep(END_RECONNECT_MS, signal);
    } catch (err) {
      if (signal.aborted) return;
      attempt += 1;
      const delayMs = retryDelay(attempt, err);
      options.onStatus({
        kind: 'retrying',
        delayMs,
        rateLimited: isRateLimited(err),
        message: err instanceof Error ? err.message : String(err),
      });
      await sleep(delayMs, signal);
    }
  }
}

/**
 * Runs `task`, retrying with the same backoff until it succeeds or `signal`
 * aborts. Permanent errors (see `isPermanentError`) are rethrown at once.
 */
export async function withRetry<T>(
  task: () => Promise<T>,
  signal: AbortSignal,
  onRetry: (delayMs: number, err: unknown) => void,
  sleep: (ms: number, signal: AbortSignal) => Promise<void> = abortableSleep,
): Promise<T | undefined> {
  for (let attempt = 1; !signal.aborted; attempt++) {
    try {
      return await task();
    } catch (err) {
      if (signal.aborted) return undefined;
      if (isPermanentError(err)) throw err;
      const delayMs = retryDelay(attempt, err);
      onRetry(delayMs, err);
      await sleep(delayMs, signal);
    }
  }
  return undefined;
}
