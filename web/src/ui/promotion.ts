// Promotion picker shown under the board when a pawn reaches the last rank:
// four buttons (Queen, Rook, Bishop, Knight) styled like the segmented
// controls. Escape cancels and the board goes back to the position.

import { el } from './dom';
import { createSegmented } from './segmented';

export type PromotionRole = 'q' | 'r' | 'b' | 'n';

export class PromotionPicker {
  readonly el: HTMLElement;
  private cancel: (() => void) | null = null;

  constructor() {
    this.el = el('div', 'promotion');
    this.el.hidden = true;
  }

  get open(): boolean {
    return this.cancel !== null;
  }

  ask(onPick: (role: PromotionRole) => void, onCancel: () => void): void {
    this.close();
    const picker = createSegmented<PromotionRole>(
      'Promote to',
      [
        ['q', 'Queen'],
        ['r', 'Rook'],
        ['b', 'Bishop'],
        ['n', 'Knight'],
      ],
      undefined,
      (role) => {
        this.close();
        onPick(role);
      },
    );
    picker.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.close();
        onCancel();
      }
    });
    this.el.replaceChildren(el('span', 'control-label', 'Promote to'), picker.el);
    this.el.hidden = false;
    this.cancel = onCancel;
    picker.el.querySelector('button')?.focus();
  }

  /** Closes the picker without a choice. */
  close(): void {
    this.el.hidden = true;
    this.el.replaceChildren();
    this.cancel = null;
  }
}
