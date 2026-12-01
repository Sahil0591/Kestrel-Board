// Contract: UCI line parsing. Never weaken these tests (see AGENTS.md).
import { describe, expect, it } from 'vitest';
import { parseUciLine, uciCommands } from '../../src/lib/uci';
import type { UciInfo } from '../../src/types';

function info(line: string): UciInfo {
  const msg = parseUciLine(line);
  if (msg.type !== 'info') throw new Error(`expected info, got ${msg.type}`);
  return msg.info;
}

describe('info lines', () => {
  it('parses a typical search line', () => {
    const i = info('info depth 18 seldepth 24 multipv 1 score cp 45 nodes 123456 pv e2e4 e7e5');
    expect(i.depth).toBe(18);
    expect(i.seldepth).toBe(24);
    expect(i.multipv).toBe(1);
    expect(i.score).toEqual({ kind: 'cp', value: 45 });
    expect(i.nodes).toBe(123456);
    expect(i.pv).toEqual(['e2e4', 'e7e5']);
    expect(i.bound).toBe('exact');
  });

  it('parses nps, time and hashfull', () => {
    const i = info('info depth 5 score cp -12 nps 900000 time 1500 hashfull 42 pv d2d4');
    expect(i.nps).toBe(900000);
    expect(i.time).toBe(1500);
    expect(i.hashfull).toBe(42);
    expect(i.score).toEqual({ kind: 'cp', value: -12 });
  });

  it('parses mate scores relative to the side to move', () => {
    expect(info('info depth 30 score mate -3 pv e1e2').score).toEqual({ kind: 'mate', value: -3 });
    expect(info('info depth 30 score mate 2 pv e1e2').score).toEqual({ kind: 'mate', value: 2 });
  });

  it('flags lowerbound and upperbound scores', () => {
    const lo = info('info depth 12 score cp 80 lowerbound nodes 100 pv g1f3');
    expect(lo.bound).toBe('lowerbound');
    expect(lo.score).toEqual({ kind: 'cp', value: 80 });
    expect(lo.nodes).toBe(100);
    expect(info('info depth 12 score cp 20 upperbound').bound).toBe('upperbound');
  });

  it('reads info string lines as text with an empty pv', () => {
    const i = info('info string NNUE evaluation using nn-abc.nnue enabled');
    expect(i.string).toBe('NNUE evaluation using nn-abc.nnue enabled');
    expect(i.pv).toEqual([]);
    expect(i.score).toBeUndefined();
  });

  it('skips currmove, tbhits, cpuload and unknown tokens', () => {
    const i = info(
      'info depth 7 currmove e2e4 currmovenumber 3 tbhits 0 cpuload 950 wibble score cp 5 pv e2e4',
    );
    expect(i.depth).toBe(7);
    expect(i.score).toEqual({ kind: 'cp', value: 5 });
    expect(i.pv).toEqual(['e2e4']);
  });

  it('tolerates extra whitespace', () => {
    const i = info('   info  depth   3   score cp  7   pv   e2e4   d7d5   ');
    expect(i.depth).toBe(3);
    expect(i.score).toEqual({ kind: 'cp', value: 7 });
    expect(i.pv).toEqual(['e2e4', 'd7d5']);
  });
});

describe('robustness', () => {
  const garbage = [
    '',
    '   ',
    '\t\n',
    'info',
    'info depth',
    'info depth x score',
    'info score cp',
    'info score mate abc pv',
    'info score banana 3',
    'info multipv',
    'info string',
    'bestmove',
    'id',
    'id name',
    'xyzzy 1 2 3',
    '\u0000\u0001 info',
    'info depth 99999999999999999999999 score cp 1e9',
  ];

  it('never throws, whatever the input', () => {
    for (const line of garbage) {
      expect(() => parseUciLine(line)).not.toThrow();
    }
  });

  it('gives unknown for empty and unrecognised lines', () => {
    expect(parseUciLine('').type).toBe('unknown');
    expect(parseUciLine('   ').type).toBe('unknown');
    expect(parseUciLine('xyzzy 1 2 3').type).toBe('unknown');
  });
});

describe('other messages', () => {
  it('parses bestmove with ponder', () => {
    expect(parseUciLine('bestmove e2e4 ponder e7e5')).toEqual({
      type: 'bestmove',
      move: 'e2e4',
      ponder: 'e7e5',
    });
  });

  it('parses bestmove (none) as a null move', () => {
    const msg = parseUciLine('bestmove (none)');
    expect(msg.type).toBe('bestmove');
    if (msg.type === 'bestmove') expect(msg.move).toBeNull();
  });

  it('parses id, uciok, readyok and option', () => {
    expect(parseUciLine('id name Kestrel 0.1')).toEqual({ type: 'id', name: 'Kestrel 0.1' });
    expect(parseUciLine('id author Someone Else')).toEqual({ type: 'id', author: 'Someone Else' });
    expect(parseUciLine('uciok')).toEqual({ type: 'uciok' });
    expect(parseUciLine('readyok')).toEqual({ type: 'readyok' });
    const line = 'option name Hash type spin default 16 min 1 max 1024';
    expect(parseUciLine(line)).toEqual({ type: 'option', raw: line });
  });
});

describe('commands', () => {
  it('builds position and go commands', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    expect(uciCommands.positionFen(fen)).toBe(`position fen ${fen}`);
    expect(uciCommands.positionFen(fen, ['e2e4', 'e7e5'])).toBe(
      `position fen ${fen} moves e2e4 e7e5`,
    );
    expect(uciCommands.goInfinite()).toBe('go infinite');
    expect(uciCommands.goDepth(20)).toBe('go depth 20');
    expect(uciCommands.stop()).toBe('stop');
  });
});
