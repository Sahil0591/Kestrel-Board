/// <reference types="node" />
// Runs the real Kestrel WebAssembly module (built into public/engine/ by
// scripts/build-kestrel.mjs, which `pretest` runs) through the same host the
// Web Worker uses, and checks it speaks UCI.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createKestrelHost, type KestrelHost } from '../../../src/engine/kestrelHost';

const WASM = join(__dirname, '..', '..', '..', 'public', 'engine', 'kestrel.wasm');

interface Session {
  host: KestrelHost;
  lines: string[];
  /** Resolves with all lines up to the first that matches. */
  until(match: (line: string) => boolean, timeoutMs?: number): Promise<string[]>;
}

async function start(): Promise<Session> {
  const lines: string[] = [];
  let waiter: (() => void) | null = null;
  const host = await createKestrelHost(new Uint8Array(readFileSync(WASM)), (line) => {
    lines.push(line);
    waiter?.();
  });
  return {
    host,
    lines,
    until(match, timeoutMs = 10_000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`timeout: ${lines.join(' | ')}`)),
          timeoutMs,
        );
        const check = (): void => {
          const i = lines.findIndex(match);
          if (i >= 0) {
            clearTimeout(timer);
            waiter = null;
            resolve(lines.splice(0, i + 1));
          }
        };
        waiter = check;
        check();
      });
    },
  };
}

describe('Kestrel WebAssembly engine', () => {
  it('answers the UCI handshake', async () => {
    const s = await start();
    s.host.send('uci');
    const lines = await s.until((l) => l === 'uciok');
    expect(lines).toContain('id name Kestrel');
    expect(lines.some((l) => l.startsWith('option name Skill Level type spin'))).toBe(true);
    s.host.send('isready');
    await s.until((l) => l === 'readyok');
  });

  it('searches to a fixed depth and returns a legal move', async () => {
    const s = await start();
    s.host.send('position startpos moves e2e4');
    s.host.send('go depth 5');
    const lines = await s.until((l) => l.startsWith('bestmove'));
    expect(lines.filter((l) => l.startsWith('info depth'))).toHaveLength(5);
    expect(lines.at(-1)).toMatch(/^bestmove [a-h][1-8][a-h][1-8]$/);
  });

  it('keeps go infinite running until stop and answers isready meanwhile', async () => {
    const s = await start();
    s.host.send('position startpos');
    s.host.send('go infinite');
    await new Promise((r) => setTimeout(r, 300));
    expect(s.lines.some((l) => l.startsWith('bestmove'))).toBe(false);
    s.host.send('isready');
    expect(s.lines.at(-1)).toBe('readyok');
    const t = performance.now();
    s.host.send('stop');
    await s.until((l) => l.startsWith('bestmove'), 1000);
    expect(performance.now() - t).toBeLessThan(100);
  });

  it('plays weak moves at Skill Level 1 and reports no move when mated', async () => {
    const s = await start();
    s.host.send('setoption name Skill Level value 1');
    s.host.send('position startpos');
    s.host.send('go depth 8 movetime 1000');
    const lines = await s.until((l) => l.startsWith('bestmove'));
    expect(lines.filter((l) => l.startsWith('info depth'))).toHaveLength(1);
    s.host.send('position startpos moves f2f3 e7e5 g2g4 d8h4');
    s.host.send('go depth 3');
    expect(await s.until((l) => l.startsWith('bestmove'))).toEqual([
      'info depth 0 score mate 0',
      'bestmove (none)',
    ]);
  });

  it('gives the same bench count as the native engine', { timeout: 120_000 }, async () => {
    const s = await start();
    s.host.send('bench 4');
    const lines = await s.until((l) => l.startsWith('Bench:'), 30_000);
    const wasmBench = lines.at(-1);
    // The native build (cargo is available: pretest just used it).
    const engineDir = join(__dirname, '..', '..', '..', '..', 'engine');
    const cargoExe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
    const onPath = spawnSync(cargoExe, ['--version']).status === 0;
    const cargo = onPath ? cargoExe : join(homedir(), '.cargo', 'bin', cargoExe);
    const native = spawnSync(cargo, ['run', '--release', '--quiet', '--', 'bench', '4'], {
      cwd: engineDir,
      encoding: 'utf8',
    });
    const nativeBench = native.stdout.split(/\r?\n/).find((l) => l.startsWith('Bench:'));
    expect(wasmBench).toMatch(/^Bench: \d+$/);
    expect(wasmBench).toBe(nativeBench);
  });
});
