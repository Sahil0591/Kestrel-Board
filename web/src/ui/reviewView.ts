// Review page layout: the board with the eval bar on the left; Evaluation
// (graph), Turning points, Find a better move, Moves and Load a game on the
// right. The view only renders what app/review.ts gives it.

import { formatScore, whiteWinPercent } from '../lib/eval';
import { MOVE_CLASS_LABELS, type MoveClass } from '../lib/classify';
import { verdict } from '../lib/theme';
import type { EngineScore } from '../types';
import { Board } from './board';
import { button, el, section } from './dom';
import { EvalBar } from './evalBar';
import { EvalGraph, type GraphData } from './evalGraph';
import { renderMoves } from './moves';
import { PromotionPicker, type PromotionRole } from './promotion';

export interface ReviewHandlers {
  onSelectPly: (ply: number) => void;
  onSelectTurningPoint: (ply: number) => void;
  onMove: (orig: string, dest: string) => void;
  onShowEngineMove: () => void;
  onLoadPgn: (text: string) => void;
}

export interface TurningPointItem {
  /** Ply after the move. */
  ply: number;
  /** Move number and SAN, e.g. `12... Qxd5`. */
  move: string;
  classification: MoveClass;
  selected: boolean;
}

export type FinderState =
  | { kind: 'none' }
  | { kind: 'no-game' }
  | { kind: 'no-turning-points' }
  | { kind: 'waiting' }
  | { kind: 'ready'; move: string }
  | { kind: 'checking' }
  | { kind: 'found'; san: string }
  | { kind: 'missed'; san: string };

/** Move label like `12. e4` or `12... Qxd5` for the move that leads to `ply`. */
export function moveLabel(ply: number, san: string, initialFen: string): string {
  const parts = initialFen.trim().split(/\s+/);
  const start = Number.parseInt(parts[5] ?? '', 10);
  const first = Number.isFinite(start) && start > 0 ? start : 1;
  const offset = parts[1] === 'b' ? 1 : 0;
  const index = ply - 1 + offset;
  const number = first + Math.floor(index / 2);
  return index % 2 === 0 ? `${number}. ${san}` : `${number}... ${san}`;
}

export class ReviewView {
  readonly body: HTMLElement;
  /** Information column (sections stacked 32px apart). */
  readonly info: HTMLElement;
  readonly board: Board;
  readonly evalBar: EvalBar;
  private readonly handlers: ReviewHandlers;
  private readonly status: HTMLElement;
  private readonly graph: EvalGraph;
  private readonly position: HTMLElement;
  private readonly turning: HTMLElement;
  private readonly finderLabel: HTMLElement;
  private readonly finderText: HTMLElement;
  private readonly reveal: HTMLButtonElement;
  private readonly engineMove: HTMLElement;
  private readonly moves: HTMLElement;
  private readonly pgnInput: HTMLTextAreaElement;
  private readonly loadError: HTMLElement;
  private readonly promotion = new PromotionPicker();

  constructor(handlers: ReviewHandlers) {
    this.handlers = handlers;
    this.body = el('div', 'page-body');
    const content = el('main', 'content');
    const boardCol = el('div', 'board-column');
    this.evalBar = new EvalBar();
    this.board = new Board({ onMove: handlers.onMove });
    const boardWrap = el('div', 'board-wrap');
    boardWrap.append(this.board.el, this.promotion.el);
    boardCol.append(this.evalBar.el, boardWrap);

    const info = el('div', 'info-column');
    this.info = info;

    // 1. Evaluation graph
    const evaluation = section('Evaluation', 'graph');
    this.status = el('p', 'graph-status', 'No game loaded.');
    this.status.setAttribute('role', 'status');
    this.graph = new EvalGraph(handlers.onSelectPly);
    this.position = el('p', 'verdict', '');
    evaluation.body.append(this.status, this.graph.el, this.position);

    // 2. Turning points
    const turning = section('Turning points', 'turning');
    this.turning = el('div', 'turning-points');
    turning.body.append(this.turning);

    // 3. Find a better move
    const finder = section('Find a better move', 'finder');
    const live = el('div', 'finder');
    live.setAttribute('aria-live', 'polite');
    this.finderLabel = el('p', 'feedback__label');
    this.finderText = el('p', 'feedback__text');
    live.append(this.finderLabel, this.finderText);
    const actions = el('div', 'control-row control-row--actions');
    this.reveal = button('Show engine move', handlers.onShowEngineMove);
    actions.append(this.reveal);
    this.engineMove = el('p', 'engine-move');
    this.engineMove.hidden = true;
    finder.body.append(live, actions, this.engineMove);

    // 4. Moves
    const movesSection = section('Moves', 'moves');
    this.moves = el('p', 'moves');
    movesSection.body.append(this.moves);

    // 5. Load a game
    const load = section('Load a game', 'load');
    this.pgnInput = el('textarea', 'pgn-input');
    this.pgnInput.rows = 4;
    this.pgnInput.placeholder = 'Paste a PGN here';
    this.pgnInput.setAttribute('aria-label', 'PGN');
    const loadActions = el('div', 'control-row control-row--actions');
    loadActions.append(button('Load PGN', () => handlers.onLoadPgn(this.pgnInput.value)));
    this.loadError = el('p', 'notice');
    this.loadError.hidden = true;
    load.body.append(this.pgnInput, loadActions, this.loadError);

    info.append(evaluation.root, turning.root, finder.root, movesSection.root, load.root);
    content.append(boardCol, info);
    this.body.append(content);

    this.setTurningPoints([], 'No game loaded.');
    this.setFinder({ kind: 'no-game' }, false);
    this.setMoves([], '', -1);
  }

  setStatus(text: string): void {
    this.status.textContent = text;
  }

  setGraph(data: GraphData): void {
    this.graph.render(data);
  }

  /** Line under the graph for the shown position, and the eval bar. */
  setPosition(label: string, score: EngineScore | null): void {
    if (!score) {
      this.position.textContent = label;
      this.evalBar.set(50);
      return;
    }
    this.position.textContent = `${label} · ${formatScore(score)} · ${verdict(score)}`;
    this.evalBar.set(whiteWinPercent(score));
  }

  setTurningPoints(items: readonly TurningPointItem[], emptyText: string): void {
    if (items.length === 0) {
      this.turning.replaceChildren(el('p', 'moves__empty', emptyText));
      return;
    }
    const list = el('ol', 'turning-list');
    for (const item of items) {
      const li = el('li');
      const b = el('button', 'turning-point');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(item.selected));
      b.append(
        el('span', 'turning-point__move', item.move),
        el(
          'span',
          `turning-point__class turning-point__class--${item.classification}`,
          MOVE_CLASS_LABELS[item.classification],
        ),
      );
      b.addEventListener('click', () => this.handlers.onSelectTurningPoint(item.ply));
      li.append(b);
      list.append(li);
    }
    this.turning.replaceChildren(list);
  }

  /** Finder text; `canReveal` enables "Show engine move". */
  setFinder(state: FinderState, canReveal: boolean): void {
    let label = '';
    let text = '';
    switch (state.kind) {
      case 'no-game':
        text = 'Load a game to look for better moves.';
        break;
      case 'none':
        text = 'Choose a turning point, then play a better move on the board.';
        break;
      case 'no-turning-points':
        text = 'No mistakes or blunders in this game.';
        break;
      case 'waiting':
        text = 'Waiting for the analysis of this position.';
        break;
      case 'ready':
        text = `Find a better move than ${state.move}. Play it on the board.`;
        break;
      case 'checking':
        text = 'Checking your move...';
        break;
      case 'found':
        label = 'Found it';
        text = `${state.san} is as good as the engine's choice.`;
        break;
      case 'missed':
        label = 'Not quite, try again';
        text = `${state.san} is not good enough here.`;
        break;
    }
    this.finderLabel.textContent = label;
    this.finderLabel.hidden = label === '';
    this.finderText.textContent = text;
    this.reveal.disabled = !canReveal;
  }

  /** Reveals the engine's move (SAN); null hides it. */
  setEngineMove(san: string | null): void {
    this.engineMove.hidden = san === null;
    this.engineMove.textContent = san === null ? '' : `Engine move: ${san}`;
  }

  /** `current` is the index of the move leading to the shown position (-1 at the start). */
  setMoves(sanMoves: readonly string[], initialFen: string, current: number): void {
    renderMoves(this.moves, sanMoves, initialFen, {
      current,
      onSelect: (i) => this.handlers.onSelectPly(i + 1),
    });
  }

  setLoadError(text: string | null): void {
    this.loadError.hidden = text === null;
    this.loadError.textContent = text ?? '';
  }

  clearPgnInput(): void {
    this.pgnInput.value = '';
  }

  askPromotion(onPick: (role: PromotionRole) => void, onCancel: () => void): void {
    this.promotion.ask(onPick, onCancel);
  }

  closePromotion(): void {
    this.promotion.close();
  }
}
