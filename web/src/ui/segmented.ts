// Segmented control: real buttons with aria-pressed in a labelled group,
// styled like the colour mode control. Used for side, strength and promotion.

import { el } from './dom';

export interface Segmented<T> {
  el: HTMLElement;
  set: (value: T) => void;
  setDisabled: (disabled: boolean) => void;
}

export function createSegmented<T extends string | number>(
  label: string,
  items: ReadonlyArray<readonly [T, string]>,
  initial: T | undefined,
  onChange: (value: T) => void,
  className = '',
): Segmented<T> {
  const group = el('div', `segmented ${className}`.trim());
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  const buttons = new Map<T, HTMLButtonElement>();
  const set = (value: T): void => {
    for (const [v, b] of buttons) b.setAttribute('aria-pressed', String(v === value));
  };
  for (const [value, text] of items) {
    const b = el('button', 'segmented__button', text);
    b.type = 'button';
    b.dataset.value = String(value);
    b.addEventListener('click', () => {
      set(value);
      onChange(value);
    });
    buttons.set(value, b);
    group.append(b);
  }
  if (initial !== undefined) set(initial);
  else for (const b of buttons.values()) b.setAttribute('aria-pressed', 'false');
  const setDisabled = (disabled: boolean): void => {
    for (const b of buttons.values()) b.disabled = disabled;
  };
  return { el: group, set, setDisabled };
}
