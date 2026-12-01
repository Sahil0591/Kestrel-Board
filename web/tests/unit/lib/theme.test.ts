import { describe, expect, it } from 'vitest';
import {
  BAR_COLORS,
  BOARD_COLORS,
  COLOR_MODE_STORAGE_KEY,
  THEMES,
  ThemeStabilizer,
  contrastRatio,
  relativeLuminance,
  saveColorMode,
  loadColorMode,
  toMoveSentence,
  type StorageLike,
} from '../../../src/lib/theme';

describe('palette', () => {
  it('matches the design spec', () => {
    expect(THEMES.white).toEqual({
      bg: '#FFFFFF',
      ink: '#111318',
      muted: '#5B6270',
      hair: '#D5DBE3',
      track: '#EEF1F5',
      chipEdge: '#111318',
      accent: '#2457FF',
      draw: '#ADB2BA',
    });
    expect(THEMES.level).toEqual({
      bg: '#C2C6CC',
      ink: '#111318',
      muted: '#3A3F47',
      hair: '#A6ABB3',
      track: '#ADB2BA',
      chipEdge: '#111318',
      accent: '#1238C4',
      draw: '#7C818A',
    });
    expect(THEMES.black).toEqual({
      bg: '#0B0C0F',
      ink: '#F4F5F7',
      muted: '#A3AAB6',
      hair: '#2E323A',
      track: '#1E2128',
      chipEdge: '#F4F5F7',
      accent: '#7FA2FF',
      draw: '#C2C6CC',
    });
    expect(BAR_COLORS).toEqual({ black: '#111318', white: '#E4E8EE' });
    expect(BOARD_COLORS).toEqual({
      light: '#E9EDF2',
      dark: '#8FA0B5',
      lastMoveLight: '#BFD0FF',
      lastMoveDark: '#7D9BF0',
    });
  });
});

describe('WCAG helpers', () => {
  it('computes luminance and contrast', () => {
    expect(relativeLuminance('#FFFFFF')).toBeCloseTo(1, 10);
    expect(relativeLuminance('#000')).toBe(0);
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 10);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 10);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
  });

  it('rejects malformed colours', () => {
    expect(() => relativeLuminance('red')).toThrow();
  });
});

describe('saveColorMode', () => {
  it('stores the mode under the storage key', () => {
    const data = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => {
        data.set(k, v);
      },
    };
    saveColorMode('light', storage);
    expect(data.get(COLOR_MODE_STORAGE_KEY)).toBe('light');
    expect(loadColorMode(storage)).toBe('light');
  });

  it('swallows storage errors and missing storage', () => {
    const throwing: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(() => saveColorMode('dark', throwing)).not.toThrow();
    expect(() => saveColorMode('dark', null)).not.toThrow();
  });
});

describe('toMoveSentence', () => {
  it('names the side to move', () => {
    expect(toMoveSentence('white')).toBe('White to move.');
    expect(toMoveSentence('black')).toBe('Black to move.');
  });
});

describe('ThemeStabilizer', () => {
  it('starts on the initial theme', () => {
    expect(new ThemeStabilizer('level').current).toBe('level');
  });

  it('does not switch on the first sighting of a new theme', () => {
    const s = new ThemeStabilizer('level');
    expect(s.update('white', 10, 0)).toBe('level');
    expect(s.update('white', 10, 500)).toBe('level');
  });

  it('switches once the candidate holds for one more depth', () => {
    const s = new ThemeStabilizer('level');
    s.update('white', 10, 0);
    expect(s.update('white', 11, 100)).toBe('white');
    expect(s.current).toBe('white');
  });

  it('switches once the candidate holds for holdMs', () => {
    const s = new ThemeStabilizer('level', 1000);
    s.update('black', 10, 0);
    expect(s.update('black', 10, 999)).toBe('level');
    expect(s.update('black', 10, 1000)).toBe('black');
  });

  it('respects a custom hold time', () => {
    const s = new ThemeStabilizer('level', 200);
    s.update('white', 5, 0);
    expect(s.update('white', 5, 200)).toBe('white');
  });

  it('drops the pending theme when the current one comes back', () => {
    const s = new ThemeStabilizer('level');
    s.update('white', 10, 0);
    expect(s.update('level', 10, 100)).toBe('level');
    // Pending was cleared: a new sighting restarts the hold.
    expect(s.update('white', 11, 1500)).toBe('level');
    expect(s.update('white', 11, 2000)).toBe('level');
    expect(s.update('white', 12, 2100)).toBe('white');
  });

  it('restarts the hold when the candidate changes', () => {
    const s = new ThemeStabilizer('level');
    s.update('white', 10, 0);
    expect(s.update('black', 11, 100)).toBe('level');
    expect(s.update('black', 11, 600)).toBe('level');
    expect(s.update('black', 12, 700)).toBe('black');
  });

  it('force switches immediately and clears pending', () => {
    const s = new ThemeStabilizer('level');
    s.update('white', 10, 0);
    s.force('black');
    expect(s.current).toBe('black');
    // The earlier pending white must not carry over.
    expect(s.update('white', 11, 100)).toBe('black');
  });
});
