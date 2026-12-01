// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { COLOR_MODE_STORAGE_KEY, type StorageLike } from '../../../src/lib/theme';
import { createModeControl } from '../../../src/ui/modeControl';
import { ThemeController, safeLocalStorage } from '../../../src/ui/theme';
import type { ColorMode } from '../../../src/types';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

/** Wires the control to a ThemeController the way the view and app do. */
function setup(storage: StorageLike | null) {
  const root = document.documentElement;
  const theme = new ThemeController(root, storage, () => 0);
  const control = createModeControl(theme.mode, (m) => theme.setMode(m));
  document.body.replaceChildren(control.el);
  const button = (mode: ColorMode): HTMLButtonElement => {
    const b = control.el.querySelector<HTMLButtonElement>(`button[data-mode='${mode}']`);
    if (!b) throw new Error(`no ${mode} button`);
    return b;
  };
  return { root, theme, control, button };
}

beforeEach(() => {
  delete document.documentElement.dataset.theme;
});

describe('colour mode control', () => {
  it('is a labelled group of real buttons', () => {
    const { control } = setup(memoryStorage());
    expect(control.el.getAttribute('role')).toBe('group');
    expect(control.el.getAttribute('aria-label')).toBe('Colour mode');
    const buttons = [...control.el.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Light', 'Dark', 'Winning']);
    expect(buttons.every((b) => b.type === 'button')).toBe(true);
  });

  it('defaults to Winning with the level theme before any eval', () => {
    const { button, root } = setup(memoryStorage());
    expect(button('winning').getAttribute('aria-pressed')).toBe('true');
    expect(button('light').getAttribute('aria-pressed')).toBe('false');
    expect(button('dark').getAttribute('aria-pressed')).toBe('false');
    expect(root.dataset.theme).toBe('level');
  });

  it('sets data-theme on html for each mode and stores the choice', () => {
    const storage = memoryStorage();
    const { button, root, theme } = setup(storage);
    theme.onEval({ kind: 'cp', value: -400 }, 20);
    theme.onEval({ kind: 'cp', value: -400 }, 21);
    expect(root.dataset.theme).toBe('black');

    button('light').click();
    expect(root.dataset.theme).toBe('white');
    expect(button('light').getAttribute('aria-pressed')).toBe('true');
    expect(button('winning').getAttribute('aria-pressed')).toBe('false');
    expect(storage.data[COLOR_MODE_STORAGE_KEY]).toBe('light');

    button('dark').click();
    expect(root.dataset.theme).toBe('black');
    expect(storage.data[COLOR_MODE_STORAGE_KEY]).toBe('dark');

    // Evals do not change the theme outside Winning mode.
    theme.onEval({ kind: 'cp', value: 300 }, 22);
    theme.onEval({ kind: 'cp', value: 300 }, 23);
    expect(root.dataset.theme).toBe('black');

    // Back to Winning: follows the last eval straight away.
    button('winning').click();
    expect(root.dataset.theme).toBe('white');
    expect(storage.data[COLOR_MODE_STORAGE_KEY]).toBe('winning');
  });

  it('restores a stored mode', () => {
    const { button, root } = setup(memoryStorage({ [COLOR_MODE_STORAGE_KEY]: 'dark' }));
    expect(button('dark').getAttribute('aria-pressed')).toBe('true');
    expect(root.dataset.theme).toBe('black');
  });

  it('falls back to Winning when storage is missing, invalid or throws', () => {
    expect(setup(null).theme.mode).toBe('winning');
    expect(setup(memoryStorage({ [COLOR_MODE_STORAGE_KEY]: 'neon' })).theme.mode).toBe('winning');
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    const { theme, button } = setup(throwing);
    expect(theme.mode).toBe('winning');
    expect(() => button('dark').click()).not.toThrow();
    expect(theme.mode).toBe('dark');
  });

  it('safeLocalStorage returns null when localStorage access throws', () => {
    const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    try {
      expect(safeLocalStorage()).toBeNull();
    } finally {
      if (desc) Object.defineProperty(window, 'localStorage', desc);
    }
  });
});

describe('ThemeController in Winning mode', () => {
  it('holds a new theme until one more depth completes', () => {
    const { root, theme } = setup(memoryStorage());
    theme.onEval({ kind: 'cp', value: 120 }, 10);
    expect(root.dataset.theme).toBe('level');
    theme.onEval({ kind: 'cp', value: 130 }, 10);
    expect(root.dataset.theme).toBe('level');
    theme.onEval({ kind: 'cp', value: 130 }, 11);
    expect(root.dataset.theme).toBe('white');
  });

  it('switches after about a second via tick() when output stops', () => {
    let now = 0;
    const root = document.documentElement;
    const theme = new ThemeController(root, memoryStorage(), () => now);
    theme.onEval({ kind: 'mate', value: -4 }, 30);
    expect(root.dataset.theme).toBe('level');
    now = 999;
    theme.tick();
    expect(root.dataset.theme).toBe('level');
    now = 1000;
    theme.tick();
    expect(root.dataset.theme).toBe('black');
  });

  it('resetScore forces the theme for a new game', () => {
    const { root, theme } = setup(memoryStorage());
    theme.resetScore({ kind: 'cp', value: 500 });
    expect(root.dataset.theme).toBe('white');
    theme.resetScore(null);
    expect(root.dataset.theme).toBe('level');
  });
});
