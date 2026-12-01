import { describe, expect, it } from 'vitest';
import { fixture } from '../../fixtures/load';
import { BroadcastClient } from '../../../src/live';
import type { BroadcastGame } from '../../../src/types';

interface Call {
  url: string;
  init?: RequestInit;
}

/** A fake fetch that records calls and answers with `respond(url, init)`. */
function fakeFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fn = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, init });
    return Promise.resolve(respond(url, init));
  };
  return { fetch: fn as typeof fetch, calls };
}

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[i++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
}

/** Encodes `text` and cuts the bytes at fixed sizes, splitting multi-byte characters too. */
function byteChunks(text: string, size: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) out.push(bytes.slice(i, i + size));
  return out;
}

describe('BroadcastClient.listActiveRounds', () => {
  it('maps /api/broadcast/top active entries, ongoing rounds first', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(fixture('broadcast-top.json')));
    const rounds = await new BroadcastClient({ fetch }).listActiveRounds();
    expect(calls.map((c) => c.url)).toEqual(['https://lichess.org/api/broadcast/top']);
    expect(rounds.map((r) => r.id)).toEqual(['na19cidE', 'fljlzd0L', 'OZYNuhhF', 'sJNJAOge']);
    expect(rounds.map((r) => r.ongoing)).toEqual([true, true, false, false]);
    expect(rounds[0]).toEqual({
      id: 'na19cidE',
      name: 'Round 6',
      tourId: 'wCiCBmw1',
      tourName: 'London Chess Classic 2026: Masters',
      ongoing: true,
      finished: false,
      startsAt: 1796140800000,
      url: 'https://lichess.org/broadcast/london-chess-classic-2026-masters/round-6/na19cidE',
    });
  });

  it('uses the base URL and tolerates odd entries', async () => {
    const body = JSON.stringify({
      active: [
        null,
        { tour: { id: 't1' } },
        { tour: { id: 't2', name: 'T2' }, round: { id: 'r2', finishedAt: 5 } },
      ],
    });
    const { fetch, calls } = fakeFetch(() => new Response(body));
    const rounds = await new BroadcastClient({
      fetch,
      baseUrl: 'http://x.test/',
    }).listActiveRounds();
    expect(calls[0]?.url).toBe('http://x.test/api/broadcast/top');
    expect(rounds).toEqual([
      { id: 'r2', name: 'r2', tourId: 't2', tourName: 'T2', ongoing: false, finished: true },
    ]);
  });

  it('rejects with the HTTP status', async () => {
    const { fetch } = fakeFetch(() => new Response('slow down', { status: 429 }));
    await expect(new BroadcastClient({ fetch }).listActiveRounds()).rejects.toThrow(/429/);
  });
});

describe('BroadcastClient.listPastRounds', () => {
  it('maps the first page of past broadcasts', async () => {
    const { fetch } = fakeFetch(() => new Response(fixture('broadcast-top.json')));
    const rounds = await new BroadcastClient({ fetch }).listPastRounds();
    expect(rounds.map((r) => [r.id, r.finished])).toEqual([
      ['9mD7sdMr', true],
      ['DINzOJrP', true],
    ]);
    expect(rounds[0]?.tourName).toBe("Bulgarian Women's Individual Championship 2026");
  });

  it('gives [] when past is missing', async () => {
    const { fetch } = fakeFetch(() => new Response('{"active":[]}'));
    await expect(new BroadcastClient({ fetch }).listPastRounds()).resolves.toEqual([]);
  });
});

describe('BroadcastClient.fetchRoundGames', () => {
  it('fetches the round PGN and parses every game', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(fixture('round-finished.pgn')));
    const games = await new BroadcastClient({ fetch }).fetchRoundGames('9mD7sdMr');
    expect(calls[0]?.url).toBe('https://lichess.org/api/broadcast/round/9mD7sdMr.pgn');
    expect(games.map((g) => g.id)).toEqual(['Li920VxI', '8CuIks3V', 'GY9qmQO5', 'qDAR1KPp']);
    expect(games[0]?.white).toEqual({
      name: 'Raeva, Elitsa',
      title: 'WIM',
      rating: 2176,
      fideId: '2906660',
    });
  });

  it('rejects with the HTTP status', async () => {
    const { fetch } = fakeFetch(() => new Response('', { status: 404 }));
    await expect(new BroadcastClient({ fetch }).fetchRoundGames('nope')).rejects.toThrow(
      /HTTP 404/,
    );
  });
});

describe('BroadcastClient.streamRound', () => {
  it('reads the body stream and reports each game as it completes', async () => {
    const text = fixture('stream-round.pgn');
    const { fetch, calls } = fakeFetch(
      () => new Response(streamOf(byteChunks(text, 333)), { status: 200 }),
    );
    const seen: BroadcastGame[] = [];
    await new BroadcastClient({ fetch }).streamRound('na19cidE', (g) => seen.push(g));
    expect(calls[0]?.url).toBe('https://lichess.org/api/stream/broadcast/round/na19cidE.pgn');
    expect(seen.map((g) => g.id)).toEqual([
      '4ytFrOEl',
      'HgJfy1Ip',
      '7cOAkJMu',
      'PGil4bgg',
      'YEuPjlzX',
      'YEuPjlzX',
    ]);
  });

  it('decodes UTF-8 split across chunks', async () => {
    const text = fixture('round-finished.pgn');
    const { fetch } = fakeFetch(() => new Response(streamOf(byteChunks(text, 5))));
    const seen: BroadcastGame[] = [];
    await new BroadcastClient({ fetch }).streamRound('9mD7sdMr', (g) => seen.push(g));
    expect(seen).toHaveLength(4);
    expect(seen[0]?.headers['Site']).toBe('Град Етрополе, Bulgaria');
  });

  it('delivers a last game that has no trailing blank line when the stream ends', async () => {
    const pgn = '[White "A"]\n[Black "B"]\n[Result "*"]\n\n1. e4 *';
    const { fetch } = fakeFetch(() => new Response(streamOf(byteChunks(pgn, 4))));
    const seen: BroadcastGame[] = [];
    await new BroadcastClient({ fetch }).streamRound('abcdefgh', (g) => seen.push(g));
    expect(seen.map((g) => g.sanMoves)).toEqual([['e4']]);
  });

  it('rejects with the HTTP status', async () => {
    const { fetch } = fakeFetch(() => new Response('', { status: 503 }));
    await expect(new BroadcastClient({ fetch }).streamRound('x', () => undefined)).rejects.toThrow(
      /HTTP 503/,
    );
  });

  it('resolves when aborted mid-stream and stops reporting games', async () => {
    const first = '[White "A"]\n[Black "B"]\n[Result "*"]\n\n1. e4 *\n\n';
    let enqueue: ((s: string) => void) | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        enqueue = (s) => controller.enqueue(new TextEncoder().encode(s));
      },
    });
    const controller = new AbortController();
    const { fetch, calls } = fakeFetch(() => new Response(body));
    const seen: BroadcastGame[] = [];
    const done = new BroadcastClient({ fetch }).streamRound(
      'x',
      (g) => {
        seen.push(g);
        controller.abort();
      },
      controller.signal,
    );
    await Promise.resolve();
    await Promise.resolve();
    enqueue?.(first);
    await expect(done).resolves.toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(calls[0]?.init?.signal).toBe(controller.signal);
  });

  it('resolves when fetch itself rejects because of an abort', async () => {
    const controller = new AbortController();
    const fetch = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      })) as typeof globalThis.fetch;
    const done = new BroadcastClient({ fetch }).streamRound(
      'x',
      () => undefined,
      controller.signal,
    );
    controller.abort();
    await expect(done).resolves.toBeUndefined();
  });

  it('does nothing when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetch, calls } = fakeFetch(() => new Response(''));
    await new BroadcastClient({ fetch }).streamRound('x', () => undefined, controller.signal);
    expect(calls).toHaveLength(0);
  });

  it('rejects on network errors that are not aborts', async () => {
    const fetch = (() =>
      Promise.reject(new TypeError('Failed to fetch'))) as typeof globalThis.fetch;
    await expect(new BroadcastClient({ fetch }).streamRound('x', () => undefined)).rejects.toThrow(
      'Failed to fetch',
    );
  });
});
