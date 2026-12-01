// Segmented control for the colour mode: real buttons with aria-pressed in a
// labelled group. It only changes colours.

import type { ColorMode } from '../types';

const MODES: ReadonlyArray<[ColorMode, string]> = [
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['winning', 'Winning'],
];

export function createModeControl(
  initial: ColorMode,
  onChange: (mode: ColorMode) => void,
): { el: HTMLElement; set: (mode: ColorMode) => void } {
  const el = document.createElement('div');
  el.className = 'mode-control';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Colour mode');
  const buttons = new Map<ColorMode, HTMLButtonElement>();
  const set = (mode: ColorMode): void => {
    for (const [m, b] of buttons) b.setAttribute('aria-pressed', String(m === mode));
  };
  for (const [mode, label] of MODES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mode-control__button';
    b.dataset.mode = mode;
    b.textContent = label;
    b.addEventListener('click', () => {
      set(mode);
      onChange(mode);
    });
    buttons.set(mode, b);
    el.append(b);
  }
  set(initial);
  return { el, set };
}
