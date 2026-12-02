// Review's evaluation graph: White's win% across the game as an inline SVG
// line with a 50% midline, turning point dots and a current move marker.
// Clicking maps x to the nearest ply. Colours come from the theme variables
// through CSS classes.

import { linePath, plyToX, winToY, xToPly } from '../lib/graph';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const GRAPH_HEIGHT = 160;
const FALLBACK_WIDTH = 400;

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

export interface GraphData {
  /** White win% per ply (0 is the start), undefined while not analysed. */
  values: ReadonlyArray<number | undefined>;
  /** Plies (after the move) of the turning points. */
  turningPoints: readonly number[];
  current: number;
}

export class EvalGraph {
  readonly el: HTMLElement;
  private readonly root: SVGSVGElement;
  private data: GraphData = { values: [undefined], turningPoints: [], current: 0 };
  private readonly observer: ResizeObserver | null = null;

  constructor(onSelect: (ply: number) => void) {
    this.el = document.createElement('div');
    this.el.className = 'graph';
    this.root = svg('svg', { class: 'graph__svg', height: GRAPH_HEIGHT, role: 'img' });
    this.root.setAttribute(
      'aria-label',
      "Evaluation graph: White's winning chances across the game. Use the turning points list or the arrow keys to move through the game.",
    );
    this.root.addEventListener('click', (event) => {
      const rect = this.root.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : this.width();
      onSelect(xToPly(event.clientX - rect.left, this.data.values.length - 1, width));
    });
    this.el.append(this.root);
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.draw());
      this.observer.observe(this.el);
    }
    this.draw();
  }

  render(data: GraphData): void {
    this.data = data;
    this.draw();
  }

  private width(): number {
    const w = this.el.clientWidth;
    return w > 0 ? w : FALLBACK_WIDTH;
  }

  private draw(): void {
    const width = this.width();
    const height = GRAPH_HEIGHT;
    const { values, turningPoints, current } = this.data;
    const lastPly = values.length - 1;
    this.root.setAttribute('viewBox', `0 0 ${width} ${height}`);
    this.root.setAttribute('width', String(width));
    const mid = winToY(50, height);
    const children: SVGElement[] = [
      svg('rect', { class: 'graph__hit', x: 0, y: 0, width, height }),
      svg('line', { class: 'graph__mid', x1: 0, y1: mid, x2: width, y2: mid }),
    ];
    const cx = plyToX(current, lastPly, width);
    children.push(svg('line', { class: 'graph__current', x1: cx, y1: 0, x2: cx, y2: height }));
    const d = linePath(values, width, height);
    if (d !== '') children.push(svg('path', { class: 'graph__line', d }));
    for (const ply of turningPoints) {
      const v = values[ply];
      if (v === undefined) continue;
      children.push(
        svg('circle', {
          class: 'graph__dot',
          cx: plyToX(ply, lastPly, width),
          cy: winToY(v, height),
          r: 4,
        }),
      );
    }
    this.root.replaceChildren(...children);
  }
}
