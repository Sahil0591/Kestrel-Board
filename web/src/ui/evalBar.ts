// Vertical eval bar: White's share at the bottom, sized by the win% curve.

import { BAR_COLORS } from '../lib/theme';

/** White and Black shares of the bar height in percent (sum 100). */
export function barShares(whiteWinPercent: number): { white: number; black: number } {
  const w = Number.isFinite(whiteWinPercent) ? Math.min(100, Math.max(0, whiteWinPercent)) : 50;
  const white = Math.round(w * 10) / 10;
  return { white, black: Math.round((100 - white) * 10) / 10 };
}

export class EvalBar {
  readonly el: HTMLElement;
  private readonly whiteFill: HTMLElement;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'eval-bar';
    this.el.style.backgroundColor = BAR_COLORS.black;
    this.el.setAttribute('role', 'img');
    this.whiteFill = document.createElement('div');
    this.whiteFill.className = 'eval-bar__white';
    this.whiteFill.style.backgroundColor = BAR_COLORS.white;
    this.el.append(this.whiteFill);
    this.set(50);
  }

  set(whiteWinPercent: number): void {
    const { white } = barShares(whiteWinPercent);
    this.whiteFill.style.height = `${white}%`;
    this.el.setAttribute('aria-label', `White winning chance ${Math.round(white)} percent`);
  }
}
