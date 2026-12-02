// Review page layout: the board with the eval bar on the left and the game
// history under it; Engine moves, Players, Evaluation (graph), Find a better
// move and Load a game on the right. The view only renders what app/review.ts gives it.

import { formatScore, whiteWinPercent } from '../lib/eval';
import { MOVE_CLASS_LABELS, isTurningPoint, type MoveClass } from '../lib/classify';
import { verdict } from '../lib/theme';
import type { Color, EngineScore } from '../types';
import { Board } from './board';
import { button, el, section } from './dom';
import { EvalBar } from './evalBar';
import { EvalGraph, type GraphData } from './evalGraph';
import { fenStart } from './moves';
import { PromotionPicker, type PromotionRole } from './promotion';
import { createSegmented, type Segmented } from './segmented';

export interface ReviewHandlers {
  onSelectPly: (ply: number) => void;
  /** Starts "Find a better move" for the mistake or blunder that leads to `ply`. */
  onSelectTurningPoint: (ply: number) => void;
  onMove: (orig: string, dest: string) => void;
  onShowEngineMove: () => void;
  onLoadPgn: (text: string) => void;
  onEngineMoves: (on: boolean) => void;
}

/** One move of the game history. */
export interface HistoryItem {
  /** Ply after the move. */
  ply: number;
  san: string;
  /** Move number and SAN, e.g. `12... Qxd5`. */
  move: string;
  /** Who played the move. */
  mover: Color;
  /** Null until both positions around the move are analysed. */
  classification: MoveClass | null;
  /** The move shown on the board (or the selected mistake being looked at). */
  current: boolean;
  /** This mistake or blunder is selected in "Find a better move". */
  selected: boolean;
}

/** Names of the two sides, e.g. You and Kestrel for a Play game. */
export interface ReviewPlayers {
  white: string;
  black: string;
}

interface PlayerRow {
  row: HTMLElement;
  name: HTMLElement;
  label: HTMLElement;
}

export type FinderState =
  | { kind: 'none' }
  | { kind: 'no-game' }
  | { kind: 'no-turning-points' }
  /** The shown move is a mistake or blunder that can be tried again. */
  | { kind: 'retry'; ply: number; move: string; by: string; classification: MoveClass }
  /** Engine moves are on: the arrows give the answers, so no practice. */
  | { kind: 'engine-on'; point?: { move: string; by: string; classification: MoveClass } }
  | { kind: 'waiting' }
  | { kind: 'ready'; move: string; by: string }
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
  private readonly players: Record<Color, PlayerRow>;
  private readonly playersSection: HTMLElement;
  private readonly finderLabel: HTMLElement;
  private readonly finderText: HTMLElement;
  private readonly reveal: HTMLButtonElement;
  private readonly retry: HTMLButtonElement;
  private retryPly = 0;
  private readonly engineMove: HTMLElement;
  private readonly history: HTMLElement;
  private readonly engineMoves: Segmented<'on' | 'off'>;
  private readonly pgnInput: HTMLTextAreaElement;
  private readonly loadError: HTMLElement;
  private readonly promotion = new PromotionPicker();

  constructor(handlers: ReviewHandlers) {
    this.handlers = handlers;
    this.body = el('div', 'page-body');
    const content = el('main', 'content content--review');
    const boardCol = el('div', 'board-column');
    this.evalBar = new EvalBar();
    this.board = new Board({ onMove: handlers.onMove, arrows: true });
    const boardWrap = el('div', 'board-wrap');
    boardWrap.append(this.board.el, this.promotion.el);
    boardCol.append(this.evalBar.el, boardWrap);

    // Game history, under the board.
    const historySection = section('Game history', 'history');
    this.history = el('div', 'history-wrap');
    historySection.body.append(this.history);
    // The board row and the history stack in one left column, so the eval
    // bar stays as tall as the board.
    const left = el('div', 'review-left');
    left.append(boardCol, historySection.root);

    const info = el('div', 'info-column');
    this.info = info;

    // Engine moves: the best-move arrows on or off.
    const engineSection = section('Engine moves', 'engine-moves');
    this.engineMoves = createSegmented<'on' | 'off'>(
      'Engine moves',
      [
        ['on', 'On'],
        ['off', 'Off'],
      ],
      'off',
      (value) => handlers.onEngineMoves(value === 'on'),
    );
    engineSection.body.append(
      this.engineMoves.el,
      el(
        'p',
        'section-note',
        "Off: practise your mistakes yourself. On: green arrows show the engine's best move wherever a different move was played.",
      ),
    );

    // Players: who has which colour, and who is to move on the board.
    const playersSection = section('Players', 'players');
    this.playersSection = playersSection.root;
    const table = el('div', 'players');
    const makeRow = (color: Color): PlayerRow => {
      const row = el('div', `player player--${color}`);
      const chip = el('span', `chip chip--16 chip--${color}`);
      chip.setAttribute('aria-hidden', 'true');
      const who = el('div', 'player__who');
      const name = el('span', 'player__name', '?');
      const label = el('span', 'player__label', color === 'white' ? 'WHITE' : 'BLACK');
      who.append(name, label);
      row.append(chip, who);
      table.append(row);
      return { row, name, label };
    };
    this.players = { white: makeRow('white'), black: makeRow('black') };
    playersSection.body.append(table);

    // 1. Evaluation graph
    const evaluation = section('Evaluation', 'graph');
    this.status = el('p', 'graph-status', 'No game loaded.');
    this.status.setAttribute('role', 'status');
    this.graph = new EvalGraph(handlers.onSelectPly);
    this.position = el('p', 'verdict', '');
    evaluation.body.append(this.status, this.graph.el, this.position);

    // 2. Find a better move
    const finder = section('Find a better move', 'finder');
    const live = el('div', 'finder');
    live.setAttribute('aria-live', 'polite');
    this.finderLabel = el('p', 'feedback__label');
    this.finderText = el('p', 'feedback__text');
    live.append(this.finderLabel, this.finderText);
    const actions = el('div', 'control-row control-row--actions');
    this.retry = button('Find a better move', () => handlers.onSelectTurningPoint(this.retryPly));
    this.retry.hidden = true;
    this.reveal = button('Show engine move', handlers.onShowEngineMove);
    actions.append(this.reveal, this.retry);
    this.engineMove = el('p', 'engine-move');
    this.engineMove.hidden = true;
    finder.body.append(live, actions, this.engineMove);

    // 4. Load a game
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

    info.append(engineSection.root, playersSection.root, evaluation.root, finder.root, load.root);
    content.append(left, info);
    this.body.append(content);

    this.setPlayers(null, null);
    this.setHistory([], null, '', 'No game loaded.');
    this.setFinder({ kind: 'no-game' }, false);
  }

  /** Player names (null hides the section) and the side to move in the shown position. */
  setPlayers(players: ReviewPlayers | null, toMove: Color | null): void {
    this.playersSection.hidden = players === null;
    for (const color of ['white', 'black'] as const) {
      const p = this.players[color];
      const moving = players !== null && toMove === color;
      p.name.textContent = players?.[color] ?? '?';
      p.label.textContent = `${color === 'white' ? 'WHITE' : 'BLACK'}${moving ? ' · TO MOVE' : ''}`;
      p.row.classList.toggle('player--to-move', moving);
    }
  }

  /** The Engine moves On/Off switch. */
  setEngineMovesToggle(on: boolean): void {
    this.engineMoves.set(on ? 'on' : 'off');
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

  /**
   * The game history: one row per move number with White's and Black's move,
   * each labelled with its class once analysed. Clicking a move shows the
   * position after it. The list scrolls to keep the current move in view.
   */
  setHistory(
    items: readonly HistoryItem[],
    players: ReviewPlayers | null,
    initialFen: string,
    emptyText: string,
  ): void {
    if (!players || items.length === 0) {
      this.history.replaceChildren(el('p', 'moves__empty', emptyText));
      return;
    }
    const table = el('table', 'history');
    const head = el('tr');
    head.append(el('th', 'history__num'));
    for (const color of ['white', 'black'] as const) {
      const th = el('th', 'history__player');
      th.scope = 'col';
      const chip = el('span', `chip chip--10 chip--${color}`);
      chip.setAttribute('aria-hidden', 'true');
      th.append(chip, players[color]);
      head.append(th);
    }
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    const { moveNumber, blackFirst } = fenStart(initialFen);
    let row: HTMLTableRowElement | null = null;
    for (const item of items) {
      const index = item.ply - 1 + (blackFirst ? 1 : 0);
      const isWhite = index % 2 === 0;
      if (isWhite || !row) {
        row = el('tr');
        const num = el('th', 'history__num', `${moveNumber + Math.floor(index / 2)}.`);
        num.scope = 'row';
        row.append(num);
        if (!isWhite) row.append(el('td'));
        tbody.append(row);
      }
      row.append(this.historyCell(item, players));
    }
    table.append(thead, tbody);
    this.history.replaceChildren(table);
    const current = table.querySelector<HTMLElement>('[aria-current="true"]');
    const currentRow = current?.closest('tr');
    if (currentRow) {
      const top = currentRow.offsetTop;
      const bottom = top + currentRow.offsetHeight;
      if (top < this.history.scrollTop) this.history.scrollTop = top;
      else if (bottom > this.history.scrollTop + this.history.clientHeight) {
        this.history.scrollTop = bottom - this.history.clientHeight;
      }
    }
  }

  private historyCell(item: HistoryItem, players: ReviewPlayers): HTMLTableCellElement {
    const td = el('td');
    const flagged = item.classification !== null && isTurningPoint(item.classification);
    const b = el('button', 'history__move');
    b.type = 'button';
    if (item.classification) b.classList.add(`history__move--${item.classification}`);
    if (flagged) {
      b.classList.add('history__move--flagged');
      b.setAttribute('aria-pressed', String(item.selected));
    }
    if (item.current) b.setAttribute('aria-current', 'true');
    // "Good" instead of "Good move": it repeats on most rows.
    const label =
      item.classification === 'good'
        ? 'Good'
        : item.classification
          ? MOVE_CLASS_LABELS[item.classification]
          : '';
    b.setAttribute(
      'aria-label',
      `${item.move} by ${players[item.mover]}${label ? `, ${label}` : ''}`,
    );
    b.append(el('span', 'history__san', item.san), el('span', 'history__class', label));
    b.addEventListener('click', () => this.handlers.onSelectPly(item.ply));
    td.append(b);
    return td;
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
        text = 'Go to a mistake or blunder in the game history to try it again.';
        break;
      case 'no-turning-points':
        text = 'No mistakes or blunders in this game.';
        break;
      case 'engine-on':
        if (state.point) {
          label = MOVE_CLASS_LABELS[state.point.classification];
          text = `${state.point.by} played ${state.point.move}. The arrow shows the engine's best move. `;
        }
        text += 'Turn Engine moves off to practise finding better moves yourself.';
        break;
      case 'retry':
        label = MOVE_CLASS_LABELS[state.classification];
        text = `${state.by} played ${state.move}. Can you find a better move?`;
        break;
      case 'waiting':
        text = 'Waiting for the analysis of this position.';
        break;
      case 'ready':
        text = `${state.by} played ${state.move}. Find a better move and play it on the board.`;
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
    this.retry.hidden = state.kind !== 'retry';
    if (state.kind === 'retry') this.retryPly = state.ply;
    this.reveal.disabled = !canReveal;
  }

  /** Reveals the engine's move (SAN); null hides it. */
  setEngineMove(san: string | null): void {
    this.engineMove.hidden = san === null;
    this.engineMove.textContent = san === null ? '' : `Engine move: ${san}`;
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
