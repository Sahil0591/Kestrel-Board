// CSS custom properties generated from THEMES and BOARD_COLORS, so the
// stylesheet can never drift from lib/theme.ts. Injected once at startup.

import { BAR_COLORS, BOARD_COLORS, THEMES } from '../lib/theme';
import type { ThemeColors, ThemeName } from '../types';

/** CSS variable name for each theme colour key. */
export const THEME_VARS: Record<keyof ThemeColors, string> = {
  bg: '--bg',
  ink: '--ink',
  muted: '--muted',
  hair: '--hair',
  track: '--track',
  chipEdge: '--chip-edge',
  accent: '--accent',
  draw: '--draw',
};

function block(selector: string, vars: Array<[string, string]>): string {
  return `${selector} {\n${vars.map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`;
}

function themeVars(colors: ThemeColors): Array<[string, string]> {
  return (Object.keys(THEME_VARS) as Array<keyof ThemeColors>).map((k) => [
    THEME_VARS[k],
    colors[k],
  ]);
}

/** The full generated stylesheet text. */
export function themeCss(): string {
  const fixed = block(':root', [
    ['--board-light', BOARD_COLORS.light],
    ['--board-dark', BOARD_COLORS.dark],
    ['--board-last-light', BOARD_COLORS.lastMoveLight],
    ['--board-last-dark', BOARD_COLORS.lastMoveDark],
    ['--bar-black', BAR_COLORS.black],
    ['--bar-white', BAR_COLORS.white],
  ]);
  const themes = (Object.keys(THEMES) as ThemeName[]).map((name) =>
    block(`:root[data-theme='${name}']`, themeVars(THEMES[name])),
  );
  return [fixed, ...themes].join('\n');
}

/** Adds (or refreshes) the generated `<style id="kb-theme-vars">` in `doc`. */
export function injectThemeCss(doc: Document = document): HTMLStyleElement {
  let style = doc.getElementById('kb-theme-vars') as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = 'kb-theme-vars';
    doc.head.prepend(style);
  }
  style.textContent = themeCss();
  return style;
}
