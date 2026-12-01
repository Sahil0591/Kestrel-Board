import { describe, expect, it } from 'vitest';
import { parseUciLine, uciCommands } from '../../../src/lib/uci';

describe('uci details', () => {
  it('keeps the inner spacing of info string text', () => {
    const msg = parseUciLine('info string a  b   c');
    expect(msg.type === 'info' && msg.info.string).toBe('a  b   c');
  });

  it('gives an empty string for a bare info string', () => {
    const msg = parseUciLine('info string');
    expect(msg.type === 'info' && msg.info.string).toBe('');
  });

  it('skips a score with an invalid value but keeps parsing', () => {
    const msg = parseUciLine('info score cp x depth 4');
    expect(msg.type).toBe('info');
    if (msg.type === 'info') {
      expect(msg.info.score).toBeUndefined();
      expect(msg.info.depth).toBe(4);
    }
  });

  it('handles bestmove without ponder and with no move', () => {
    expect(parseUciLine('bestmove g1f3')).toEqual({ type: 'bestmove', move: 'g1f3' });
    expect(parseUciLine('bestmove')).toEqual({ type: 'bestmove', move: null });
  });

  it('survives non-string input at runtime', () => {
    expect(parseUciLine(undefined as unknown as string)).toEqual({ type: 'unknown', raw: '' });
  });

  it('builds the remaining commands', () => {
    expect(uciCommands.uci()).toBe('uci');
    expect(uciCommands.isReady()).toBe('isready');
    expect(uciCommands.uciNewGame()).toBe('ucinewgame');
    expect(uciCommands.setOption('Hash', 64)).toBe('setoption name Hash value 64');
    expect(uciCommands.setOption('Clear Hash')).toBe('setoption name Clear Hash');
    expect(uciCommands.positionStartpos()).toBe('position startpos');
    expect(uciCommands.positionStartpos(['e2e4'])).toBe('position startpos moves e2e4');
    expect(uciCommands.goMovetime(500)).toBe('go movetime 500');
    expect(uciCommands.quit()).toBe('quit');
  });
});
