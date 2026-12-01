// Themes that follow the evaluation (see docs/DESIGN.md), colour-mode
// persistence, verdict text and an anti-flicker stabiliser. Pure module: no
// DOM or storage access at import time; storage is passed in.

import type { Color, ColorMode, EngineScore, ThemeColors, ThemeName } from '../types';

export const THEMES: Record<ThemeName, ThemeColors> = {
  white: {
    bg: '#FFFFFF',
    ink: '#111318',
    muted: '#5B6270',
    hair: '#D5DBE3',
    track: '#EEF1F5',
    chipEdge: '#111318',
    accent: '#2457FF',
    draw: '#ADB2BA',
  },
  level: {
    bg: '#C2C6CC',
    ink: '#111318',
    muted: '#3A3F47',
    hair: '#A6ABB3',
    track: '#ADB2BA',
    chipEdge: '#111318',
    accent: '#1238C4',
    draw: '#7C818A',
  },
  black: {
    bg: '#0B0C0F',
    ink: '#F4F5F7',
    muted: '#A3AAB6',
    hair: '#2E323A',
    track: '#1E2128',
    chipEdge: '#F4F5F7',
    accent: '#7FA2FF',
    draw: '#C2C6CC',
  },
};

/** Eval bar fill colours for each side. */
export const BAR_COLORS = { black: '#111318', white: '#E4E8EE' } as const;

/** Board square colours. */
export const BOARD_COLORS = {
  light: '#E9EDF2',
  dark: '#8FA0B5',
  lastMoveLight: '#BFD0FF',
  lastMoveDark: '#7D9BF0',
} as const;

/** |cp| below this (White POV) counts as level. */
export const LEVEL_THRESHOLD_CP = 50;

/** Theme for a White-POV score in `winning` mode. */
export function themeForScore(scoreWhite: EngineScore): ThemeName {
  if (scoreWhite.kind === 'mate') {
    if (scoreWhite.value > 0) return 'white';
    if (scoreWhite.value < 0) return 'black';
    return 'level';
  }
  if (scoreWhite.value >= LEVEL_THRESHOLD_CP) return 'white';
  if (scoreWhite.value <= -LEVEL_THRESHOLD_CP) return 'black';
  return 'level';
}

/** Theme to show for a colour mode and the current White-POV score (if any). */
export function resolveTheme(mode: ColorMode, scoreWhite: EngineScore | null): ThemeName {
  if (mode === 'light') return 'white';
  if (mode === 'dark') return 'black';
  return scoreWhite === null ? 'level' : themeForScore(scoreWhite);
}

// ---------------------------------------------------------------------------
// Colour mode persistence
// ---------------------------------------------------------------------------

export const COLOR_MODE_STORAGE_KEY = 'kestrel-board:color-mode';

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const COLOR_MODES: readonly ColorMode[] = ['light', 'dark', 'winning'];

function isColorMode(value: unknown): value is ColorMode {
  return typeof value === 'string' && (COLOR_MODES as readonly string[]).includes(value);
}

/** Stored colour mode, or `winning` when missing, invalid or unreadable. */
export function loadColorMode(storage: StorageLike | null | undefined): ColorMode {
  if (!storage) return 'winning';
  try {
    const value = storage.getItem(COLOR_MODE_STORAGE_KEY);
    return isColorMode(value) ? value : 'winning';
  } catch {
    return 'winning';
  }
}

/** Store the colour mode; storage errors (quota, privacy mode) are ignored. */
export function saveColorMode(mode: ColorMode, storage: StorageLike | null | undefined): void {
  if (!storage) return;
  try {
    storage.setItem(COLOR_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignored on purpose.
  }
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

function sideName(color: Color): string {
  return color === 'white' ? 'White' : 'Black';
}

/** One-sentence verdict for a White-POV score. */
export function verdict(scoreWhite: EngineScore): string {
  if (scoreWhite.kind === 'mate') {
    if (scoreWhite.value === 0) return 'Roughly level.';
    return `Winning for ${sideName(scoreWhite.value > 0 ? 'white' : 'black')}.`;
  }
  const cp = scoreWhite.value;
  const abs = Math.abs(cp);
  if (!(abs >= LEVEL_THRESHOLD_CP)) return 'Roughly level.';
  const side = sideName(cp > 0 ? 'white' : 'black');
  if (abs < 150) return `Slight edge to ${side}.`;
  if (abs < 300) return `Clear advantage to ${side}.`;
  return `Winning for ${side}.`;
}

export function toMoveSentence(turn: Color): string {
  return `${sideName(turn)} to move.`;
}

// ---------------------------------------------------------------------------
// Contrast (WCAG 2.x)
// ---------------------------------------------------------------------------

function parseHex(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) {
    h = h
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new Error(`Invalid hex colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function channel(c8: number): number {
  const c = c8 / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a `#RRGGBB` or `#RGB` colour. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio between two colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// ---------------------------------------------------------------------------
// Anti-flicker
// ---------------------------------------------------------------------------

interface PendingTheme {
  theme: ThemeName;
  firstDepth: number;
  since: number;
}

/**
 * Keeps the theme from flickering while the eval hovers near a threshold.
 * A new theme is adopted only once it has held for one more completed depth
 * than when it first appeared, or for `holdMs` milliseconds.
 */
export class ThemeStabilizer {
  private currentTheme: ThemeName;
  private pending: PendingTheme | null = null;
  private readonly holdMs: number;

  constructor(initial: ThemeName, holdMs = 1000) {
    this.currentTheme = initial;
    this.holdMs = holdMs;
  }

  get current(): ThemeName {
    return this.currentTheme;
  }

  update(candidate: ThemeName, depth: number, nowMs: number): ThemeName {
    if (candidate === this.currentTheme) {
      this.pending = null;
      return this.currentTheme;
    }
    if (this.pending === null || this.pending.theme !== candidate) {
      this.pending = { theme: candidate, firstDepth: depth, since: nowMs };
      return this.currentTheme;
    }
    if (depth > this.pending.firstDepth || nowMs - this.pending.since >= this.holdMs) {
      this.currentTheme = candidate;
      this.pending = null;
    }
    return this.currentTheme;
  }

  /** Switch immediately (mode changes, new games) and drop any pending theme. */
  force(theme: ThemeName): void {
    this.currentTheme = theme;
    this.pending = null;
  }
}
