// Contract: themes, colour mode and verdict text. Never weaken these tests (see AGENTS.md).
import { describe, expect, it } from 'vitest';
import {
  COLOR_MODE_STORAGE_KEY,
  THEMES,
  loadColorMode,
  resolveTheme,
  themeForScore,
  verdict,
  type StorageLike,
} from '../../src/lib/theme';
import type { EngineScore, ThemeName } from '../../src/types';

const cp = (value: number): EngineScore => ({ kind: 'cp', value });
const mate = (value: number): EngineScore => ({ kind: 'mate', value });

const SAMPLE_SCORES: EngineScore[] = [
  ...[
    -100000, -3000, -500, -300, -150, -51, -50, -49, -1, 0, 1, 49, 50, 51, 150, 300, 500, 3000,
  ].map(cp),
  ...[-30, -5, -1, 1, 5, 30].map(mate),
];

describe('theme thresholds', () => {
  it('is level inside +/-49 cp', () => {
    for (const v of [0, 49, -49]) expect(themeForScore(cp(v))).toBe('level');
  });

  it('is white from +50 cp', () => {
    for (const v of [50, 51, 500]) expect(themeForScore(cp(v))).toBe('white');
  });

  it('is black from -50 cp', () => {
    for (const v of [-50, -500]) expect(themeForScore(cp(v))).toBe('black');
  });

  it('follows the mating side', () => {
    for (const n of [1, 5, 30]) {
      expect(themeForScore(mate(n))).toBe('white');
      expect(themeForScore(mate(-n))).toBe('black');
    }
  });
});

describe('colour modes', () => {
  it('light mode is always the white theme', () => {
    for (const s of SAMPLE_SCORES) expect(resolveTheme('light', s)).toBe('white');
    expect(resolveTheme('light', null)).toBe('white');
  });

  it('dark mode is always the black theme', () => {
    for (const s of SAMPLE_SCORES) expect(resolveTheme('dark', s)).toBe('black');
    expect(resolveTheme('dark', null)).toBe('black');
  });

  it('winning mode follows the thresholds', () => {
    for (const s of SAMPLE_SCORES) expect(resolveTheme('winning', s)).toBe(themeForScore(s));
    expect(resolveTheme('winning', cp(49))).toBe('level');
    expect(resolveTheme('winning', cp(50))).toBe('white');
    expect(resolveTheme('winning', cp(-50))).toBe('black');
    expect(resolveTheme('winning', null)).toBe('level');
  });
});

function memoryStorage(initial: Record<string, string> = {}): StorageLike {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe('loadColorMode', () => {
  it('defaults to winning when nothing is stored', () => {
    expect(loadColorMode(memoryStorage())).toBe('winning');
  });

  it('restores a stored mode', () => {
    expect(loadColorMode(memoryStorage({ [COLOR_MODE_STORAGE_KEY]: 'dark' }))).toBe('dark');
    expect(loadColorMode(memoryStorage({ [COLOR_MODE_STORAGE_KEY]: 'light' }))).toBe('light');
  });

  it('falls back to winning when storage throws', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadColorMode(throwing)).toBe('winning');
  });

  it('falls back to winning for a garbage value', () => {
    expect(loadColorMode(memoryStorage({ [COLOR_MODE_STORAGE_KEY]: 'purple' }))).toBe('winning');
    expect(loadColorMode(memoryStorage({ [COLOR_MODE_STORAGE_KEY]: '' }))).toBe('winning');
  });

  it('falls back to winning without storage', () => {
    expect(loadColorMode(null)).toBe('winning');
    expect(loadColorMode(undefined)).toBe('winning');
  });
});

describe('verdict', () => {
  const cases: [number, string][] = [
    [0, 'Roughly level.'],
    [49, 'Roughly level.'],
    [-49, 'Roughly level.'],
    [50, 'Slight edge to White.'],
    [-50, 'Slight edge to Black.'],
    [149, 'Slight edge to White.'],
    [-149, 'Slight edge to Black.'],
    [150, 'Clear advantage to White.'],
    [-150, 'Clear advantage to Black.'],
    [299, 'Clear advantage to White.'],
    [-299, 'Clear advantage to Black.'],
    [300, 'Winning for White.'],
    [-300, 'Winning for Black.'],
    [2000, 'Winning for White.'],
    [-2000, 'Winning for Black.'],
  ];

  it.each(cases)('cp %i reads "%s"', (value, text) => {
    expect(verdict(cp(value))).toBe(text);
  });

  it('calls mates winning for the mating side', () => {
    for (const n of [1, 5, 30]) {
      expect(verdict(mate(n))).toBe('Winning for White.');
      expect(verdict(mate(-n))).toBe('Winning for Black.');
    }
  });
});

// Own WCAG implementation on purpose: do not import the one from lib/theme.
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`bad colour ${hex}`);
  const lin = (h: string): number => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(m[1]!) + 0.7152 * lin(m[2]!) + 0.0722 * lin(m[3]!);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('text contrast', () => {
  const names: ThemeName[] = ['white', 'level', 'black'];
  for (const name of names) {
    for (const role of ['ink', 'muted', 'accent'] as const) {
      it(`${name} theme: ${role} on bg is at least 4.5:1`, () => {
        const t = THEMES[name];
        expect(contrast(t[role], t.bg)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
