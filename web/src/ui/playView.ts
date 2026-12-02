// Play page layout: the board with the eval bar on the left; Game,
// Evaluation, Feedback and Moves on the right. The view only renders what
// app/play.ts gives it. It has no way to receive an engine line: scores and
// feedback labels are all it ever shows.

import { formatScore } from '../lib/eval';
import { MOVE_CLASS_LABELS, MOVE_CLASS_SENTENCES, type MoveClass } from '../lib/classify';
import { verdict } from '../lib/theme';
import { BOT_LEVELS } from '../engine/profiles';
import type { Color, EngineScore } from '../types';
import { Board } from './board';
import { button, el, section } from './dom';
import { EvalBar } from './evalBar';
import { renderMoves } from './moves';
import { PromotionPicker, type PromotionRole } from './promotion';
import { createSegmented, type Segmented } from './segmented';
import { whiteWinPercent } from '../lib/eval';

export type SideChoice = Color | 'random';

export type { PromotionRole };

export interface PlayHandlers {
  onSide: (side: SideChoice) => void;
  onLevel: (level: number) => void;
  onNewGame: () => void;
  onTakeBack: () => void;
  onResign: () => void;
  onShowEval: (show: boolean) => void;
  onMove: (orig: string, dest: string) => void;
}

export type FeedbackState =
  { kind: 'idle' } | { kind: 'checking' } | { kind: 'result'; classification: MoveClass };

export class PlayView {
  readonly body: HTMLElement;
  readonly board: Board;
  readonly evalBar: EvalBar;
  private readonly notice: HTMLElement;
  private readonly side: Segmented<SideChoice>;
  private readonly level: Segmented<number>;
  private readonly takeBack: HTMLButtonElement;
  private readonly resign: HTMLButtonElement;
  private readonly reviewLink: HTMLAnchorElement;
  private readonly showEval: HTMLInputElement;
  private readonly score: HTMLElement;
  private readonly verdictText: HTMLElement;
  private readonly feedback: HTMLElement;
  private readonly feedbackLabel: HTMLElement;
  private readonly feedbackText: HTMLElement;
  private readonly moves: HTMLElement;
  private readonly promotion = new PromotionPicker();

  constructor(handlers: PlayHandlers, initial: { side: SideChoice; level: number }) {
    this.body = el('div', 'page-body');
    this.notice = el('p', 'notice');
    this.notice.hidden = true;

    const content = el('main', 'content');
    const boardCol = el('div', 'board-column');
    this.evalBar = new EvalBar();
    this.board = new Board({ onMove: handlers.onMove });
    const boardWrap = el('div', 'board-wrap');
    boardWrap.append(this.board.el, this.promotion.el);
    boardCol.append(this.evalBar.el, boardWrap);

    const info = el('div', 'info-column');

    // 1. Game
    const game = section('Game', 'game');
    const sideRow = el('div', 'control-row');
    const sideLabel = el('span', 'control-label', 'Side');
    this.side = createSegmented<SideChoice>(
      'Side',
      [
        ['white', 'White'],
        ['black', 'Black'],
        ['random', 'Random'],
      ],
      initial.side,
      handlers.onSide,
    );
    sideRow.append(sideLabel, this.side.el);
    const levelRow = el('div', 'control-row');
    const levelLabel = el('span', 'control-label', 'Strength');
    this.level = createSegmented<number>(
      'Strength',
      BOT_LEVELS.map((l) => [l, String(l)] as const),
      initial.level,
      handlers.onLevel,
      'segmented--levels',
    );
    levelRow.append(levelLabel, this.level.el);
    const actions = el('div', 'control-row control-row--actions');
    const newGame = button('New game', handlers.onNewGame);
    this.takeBack = button('Take back', handlers.onTakeBack);
    this.resign = button('Resign', handlers.onResign);
    this.reviewLink = el('a', 'button button--link', 'Review this game');
    this.reviewLink.href = '#/review';
    this.reviewLink.hidden = true;
    actions.append(newGame, this.takeBack, this.resign, this.reviewLink);
    game.body.append(sideRow, levelRow, actions);

    // 2. Evaluation
    const evaluation = section('Evaluation', 'eval');
    const toggle = el('label', 'toggle');
    this.showEval = el('input');
    this.showEval.type = 'checkbox';
    this.showEval.checked = true;
    this.showEval.addEventListener('change', () => handlers.onShowEval(this.showEval.checked));
    toggle.append(this.showEval, ' Show evaluation');
    this.score = el('p', 'score score--pending', '0.00');
    this.verdictText = el('p', 'verdict', 'Waiting for the engine.');
    evaluation.body.append(toggle, this.score, this.verdictText);

    // 3. Feedback
    const fb = section('Feedback', 'feedback');
    this.feedback = el('div', 'feedback');
    this.feedback.setAttribute('aria-live', 'polite');
    this.feedbackLabel = el('p', 'feedback__label');
    this.feedbackText = el('p', 'feedback__text');
    this.feedback.append(this.feedbackLabel, this.feedbackText);
    fb.body.append(this.feedback);
    this.setFeedback({ kind: 'idle' });

    // 4. Moves
    const movesSection = section('Moves', 'moves');
    this.moves = el('p', 'moves');
    movesSection.body.append(this.moves);
    renderMoves(this.moves, [], '');

    info.append(game.root, evaluation.root, fb.root, movesSection.root);
    content.append(boardCol, info);
    this.body.append(this.notice, content);
  }

  setNotice(text: string | null): void {
    this.notice.hidden = text === null;
    this.notice.textContent = text ?? '';
  }

  setSide(side: SideChoice): void {
    this.side.set(side);
  }

  setLevel(level: number): void {
    this.level.set(level);
  }

  /** Buttons for a running game (Take back, Resign) or a finished one (Review this game). */
  setControls(state: { canTakeBack: boolean; over: boolean }): void {
    this.takeBack.disabled = !state.canTakeBack;
    this.resign.hidden = state.over;
    this.reviewLink.hidden = !state.over;
  }

  setMoves(sanMoves: readonly string[], initialFen: string): void {
    renderMoves(this.moves, sanMoves, initialFen);
  }

  /** Shows or hides the score, verdict and eval bar (the result sentence stays). */
  setEvalVisible(visible: boolean): void {
    this.showEval.checked = visible;
    this.score.hidden = !visible;
    this.evalBar.el.style.visibility = visible ? '' : 'hidden';
  }

  /**
   * Score of the shown position (White POV) and the sentence after the
   * verdict (side to move or the result). Null score: waiting for the engine.
   */
  setEvaluation(score: EngineScore | null, tail: string, evalVisible: boolean): void {
    if (!score) {
      this.score.textContent = '0.00';
      this.score.classList.add('score--pending');
      this.verdictText.textContent = evalVisible ? `Waiting for the engine. ${tail}`.trim() : tail;
      this.evalBar.set(50);
      return;
    }
    this.score.classList.remove('score--pending');
    this.score.textContent = formatScore(score);
    this.verdictText.textContent = evalVisible ? `${verdict(score)} ${tail}`.trim() : tail;
    this.evalBar.set(whiteWinPercent(score));
  }

  setFeedback(state: FeedbackState): void {
    this.feedback.dataset.state = state.kind === 'result' ? state.classification : state.kind;
    if (state.kind === 'idle') {
      this.feedbackLabel.textContent = '';
      this.feedbackLabel.hidden = true;
      this.feedbackText.textContent = 'Make a move to get feedback on it.';
      return;
    }
    if (state.kind === 'checking') {
      this.feedbackLabel.textContent = '';
      this.feedbackLabel.hidden = true;
      this.feedbackText.textContent = 'Checking your move...';
      return;
    }
    this.feedbackLabel.hidden = false;
    this.feedbackLabel.textContent = MOVE_CLASS_LABELS[state.classification];
    this.feedbackText.textContent = MOVE_CLASS_SENTENCES[state.classification];
  }

  /** Asks which piece a pawn promotes to; Escape cancels. */
  askPromotion(onPick: (role: PromotionRole) => void, onCancel: () => void): void {
    this.promotion.ask(onPick, onCancel);
  }

  closePromotion(): void {
    this.promotion.close();
  }

  get promotionOpen(): boolean {
    return this.promotion.open;
  }
}
