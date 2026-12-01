// Applies the theme to <html data-theme> from the colour mode and the eval.
// Winning mode goes through ThemeStabilizer so the page does not flicker when
// the eval hovers near a threshold; Light, Dark and new games switch at once.

import { ThemeStabilizer, loadColorMode, resolveTheme, saveColorMode } from '../lib/theme';
import type { StorageLike } from '../lib/theme';
import type { ColorMode, EngineScore, ThemeName } from '../types';

/** `window.localStorage`, or null where reading it throws (privacy modes, sandboxes). */
export function safeLocalStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export class ThemeController {
  private modeValue: ColorMode;
  private readonly stabilizer: ThemeStabilizer;
  private lastScore: EngineScore | null = null;
  private lastDepth = 0;
  private readonly root: HTMLElement;
  private readonly storage: StorageLike | null;
  private readonly now: () => number;

  constructor(
    root: HTMLElement,
    storage: StorageLike | null,
    now: () => number = () => performance.now(),
  ) {
    this.root = root;
    this.storage = storage;
    this.now = now;
    this.modeValue = loadColorMode(storage);
    this.stabilizer = new ThemeStabilizer(resolveTheme(this.modeValue, null));
    this.apply();
  }

  get mode(): ColorMode {
    return this.modeValue;
  }

  get theme(): ThemeName {
    return this.stabilizer.current;
  }

  setMode(mode: ColorMode): void {
    this.modeValue = mode;
    saveColorMode(mode, this.storage);
    this.stabilizer.force(resolveTheme(mode, this.lastScore));
    this.apply();
  }

  /** A new game (or no eval yet): drop history and switch straight away. */
  resetScore(score: EngineScore | null = null): void {
    this.lastScore = score;
    this.lastDepth = 0;
    this.stabilizer.force(resolveTheme(this.modeValue, score));
    this.apply();
  }

  /** An exact engine eval (White POV) at `depth`. */
  onEval(score: EngineScore, depth: number): void {
    this.lastScore = score;
    this.lastDepth = depth;
    this.check();
  }

  /** Re-check with the last candidate so the time-based hold works when output stops. */
  tick(): void {
    if (this.lastScore) this.check();
  }

  private check(): void {
    if (this.modeValue !== 'winning' || !this.lastScore) return;
    this.stabilizer.update(resolveTheme('winning', this.lastScore), this.lastDepth, this.now());
    this.apply();
  }

  private apply(): void {
    const theme = this.stabilizer.current;
    if (this.root.dataset.theme !== theme) this.root.dataset.theme = theme;
    this.root.dataset.mode = this.modeValue;
  }
}
