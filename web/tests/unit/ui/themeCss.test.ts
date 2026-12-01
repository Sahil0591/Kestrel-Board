// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import mainCss from '../../../src/styles/main.css?raw';
import piecesCss from '../../../src/styles/pieces.css?raw';
import { BAR_COLORS, BOARD_COLORS, THEMES } from '../../../src/lib/theme';
import { THEME_VARS, injectThemeCss, themeCss } from '../../../src/ui/themeCss';
import type { ThemeColors, ThemeName } from '../../../src/types';

/** Custom properties declared in the first rule for exactly `selector` in `css`. */
function varsOf(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no rule for ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    if (m[1] && m[2]) out[m[1]] = m[2].trim();
  }
  return out;
}

describe('generated theme CSS', () => {
  it('declares every THEMES colour as a custom property per data-theme', () => {
    const css = themeCss();
    for (const name of Object.keys(THEMES) as ThemeName[]) {
      const expected = Object.fromEntries(
        (Object.keys(THEME_VARS) as Array<keyof ThemeColors>).map((k) => [
          THEME_VARS[k],
          THEMES[name][k],
        ]),
      );
      expect(varsOf(css, `:root[data-theme='${name}']`)).toEqual(expected);
    }
  });

  it('uses the spec variable names', () => {
    expect(Object.values(THEME_VARS).sort()).toEqual(
      ['--accent', '--bg', '--chip-edge', '--draw', '--hair', '--ink', '--muted', '--track'].sort(),
    );
  });

  it('declares board and bar colours', () => {
    expect(varsOf(themeCss(), ':root')).toEqual({
      '--board-light': BOARD_COLORS.light,
      '--board-dark': BOARD_COLORS.dark,
      '--board-last-light': BOARD_COLORS.lastMoveLight,
      '--board-last-dark': BOARD_COLORS.lastMoveDark,
      '--bar-black': BAR_COLORS.black,
      '--bar-white': BAR_COLORS.white,
    });
  });

  it('injects a single style element', () => {
    injectThemeCss(document);
    injectThemeCss(document);
    const styles = document.querySelectorAll('#kb-theme-vars');
    expect(styles).toHaveLength(1);
    expect(styles[0]?.textContent).toBe(themeCss());
  });
});

describe('main stylesheet', () => {
  it('does not hard-code theme colours', () => {
    const themeHexes = new Set(
      Object.values(THEMES).flatMap((t) => Object.values(t).map((v) => v.toLowerCase())),
    );
    // Fixed colours the spec names explicitly (colour squares, bars, native select options).
    const allowed = new Set(['#111318', '#ffffff']);
    const used = [...mainCss.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toLowerCase());
    expect(used.filter((h) => themeHexes.has(h) && !allowed.has(h))).toEqual([]);
  });

  it('keeps the title gap larger than every section gap', () => {
    const root = varsOf(mainCss, ':root');
    const title = Number.parseFloat(root['--gap-title'] ?? '');
    const sectionGap = Number.parseFloat(root['--gap-section'] ?? '');
    expect(title).toBe(56);
    expect(sectionGap).toBe(32);
    expect(title).toBeGreaterThan(sectionGap);
    // Never redefined, for example in the phone media query.
    expect(mainCss.match(/--gap-title\s*:/g)).toHaveLength(1);
    expect(mainCss.match(/--gap-section\s*:/g)).toHaveLength(1);
    expect(mainCss).toMatch(/\.info-column\s*{[^}]*gap:\s*var\(--gap-section\)/);
    expect(mainCss).toMatch(/\.content\s*{[^}]*margin-top:\s*var\(--gap-title\)/);
  });

  it('fades colours over 3 s, keeps the board instant and honours reduced motion', () => {
    expect(mainCss).toContain('--fade: 3s ease;');
    expect(mainCss).toMatch(
      /background-color var\(--fade\),\s*color var\(--fade\),\s*border-color var\(--fade\)/,
    );
    expect(mainCss).toMatch(/\.cg-wrap \*\s*{\s*transition: none !important;/);
    expect(mainCss).toMatch(
      /prefers-reduced-motion: reduce\)\s*{[^}]*{\s*transition: none !important;/,
    );
  });

  it('points every chessground piece at the Chessnut SVGs', () => {
    const roles: Array<[string, string]> = [
      ['pawn', 'P'],
      ['knight', 'N'],
      ['bishop', 'B'],
      ['rook', 'R'],
      ['queen', 'Q'],
      ['king', 'K'],
    ];
    for (const [color, c] of [
      ['white', 'w'],
      ['black', 'b'],
    ] as const) {
      for (const [role, r] of roles) {
        expect(piecesCss).toContain(
          `.cg-wrap piece.${role}.${color} {\n  background-image: url('/pieces/${c}${r}.svg');`,
        );
      }
    }
  });
});
