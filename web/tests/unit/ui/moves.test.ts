// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderMoves } from '../../../src/ui/moves';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function texts(el: HTMLElement, selector: string): string[] {
  return [...el.querySelectorAll(selector)].map((n) => n.textContent ?? '');
}

describe('renderMoves', () => {
  it('numbers moves and marks only the latest one', () => {
    const el = document.createElement('p');
    renderMoves(el, ['e4', 'e5', 'Nf3'], START);
    expect(texts(el, '.moves__num')).toEqual(['1.', '2.']);
    expect(texts(el, '.moves__san')).toEqual(['e4', 'e5', 'Nf3']);
    const latest = el.querySelectorAll('.moves__san--latest');
    expect(latest).toHaveLength(1);
    expect(latest[0]?.textContent).toBe('Nf3');
    expect(latest[0]?.getAttribute('aria-current')).toBe('true');
    expect(el.textContent?.trim()).toBe('1. e4 e5 2. Nf3');
  });

  it('starts from the FEN move number and side to move', () => {
    const el = document.createElement('p');
    renderMoves(el, ['Kd7', 'Ke2'], '8/3k4/8/8/8/8/8/4K3 b - - 0 41');
    expect(el.textContent?.trim()).toBe('41... Kd7 42. Ke2');
  });

  it('replaces old content and shows a placeholder with no moves', () => {
    const el = document.createElement('p');
    renderMoves(el, ['d4'], START);
    renderMoves(el, [], START);
    expect(el.querySelectorAll('.moves__san')).toHaveLength(0);
    expect(el.textContent).toBe('No moves yet.');
  });
});
