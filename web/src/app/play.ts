// Play mode: the player against the bot, with an eval bar and feedback on
// each of the player's moves. Two engines: the bot (strength limited, only
// its `bestmove` is used) and the evaluator (full strength, fixed depth),
// which feeds the eval bar, the Evaluation block and the feedback.
//
// Never shown: the best move, the engine line, arrows or hints. The bot's
// info lines are ignored outright and the evaluator keeps only scores.

import {
  ANALYSIS_DEPTH,
  ANALYSIS_ENGINE_DEFAULT,
  PLAY_BOT_ENGINE,
  PositionEvaluator,
  botSettings,
  type EngineAdapter,
  type EngineKind,
} from '../engine';
import { classifyMove, type MoveClass } from '../lib/classify';
import { ChessGame, pgnDate, resignationResult, type GameEnd } from '../lib/game';
import { saveLastGame } from '../lib/savedGame';
import { toMoveSentence, type StorageLike } from '../lib/theme';
import type { Color, EngineScore } from '../types';
import { PlayView, type FeedbackState, type PromotionRole, type SideChoice } from '../ui/playView';
import { resultSentence } from '../ui/view';
import type { Page, PageContext } from './shell';

/** The bot never answers sooner than this after it starts thinking. */
export const MIN_BOT_DELAY_MS = 400;

export const PLAYER_NAME = 'You';
export const BOT_NAME = 'Kestrel';

export type PlayEngine = Pick<EngineAdapter, 'init' | 'search' | 'stop' | 'setOption' | 'newGame'>;

export type EngineRole = 'bot' | 'evaluator';

export interface PlayDeps extends PageContext {
  /** Creates the bot or the evaluator engine (called once each, on first show). */
  createEngine: (role: EngineRole) => PlayEngine;
  storage: StorageLike | null;
  botEngine?: EngineKind;
  analysisEngine?: EngineKind;
  now?: () => number;
  random?: () => number;
  initialLevel?: number;
}

const END_SENTENCES: Record<GameEnd['reason'], string> = {
  checkmate: 'Checkmate.',
  stalemate: 'Stalemate.',
  'insufficient material': 'Insufficient material.',
  'fifty-move rule': 'Fifty-move rule.',
  'threefold repetition': 'Threefold repetition.',
  resignation: 'You resigned.',
};

export class PlayPage implements Page {
  readonly body: HTMLElement;
  readonly view: PlayView;
  private readonly d: PlayDeps;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly botKind: EngineKind;
  private readonly analysisKind: EngineKind;

  private game = new ChessGame();
  private sideChoice: SideChoice = 'white';
  private playerColorValue: Color = 'white';
  private levelValue: number;
  private over: GameEnd | null = null;
  private showEval = true;
  private active = false;
  /** Bumped on new game, take back and hide: async results from before are dropped. */
  private generation = 0;

  private bot: PlayEngine | null = null;
  private evaluator: PositionEvaluator | null = null;
  private engineFailed = false;
  private botThinking = false;
  private botTimer: ReturnType<typeof setTimeout> | undefined;
  /** Re-checks the theme once a second so its time-based hold works (as in Live). */
  private themeTimer: ReturnType<typeof setInterval> | undefined;
  /** Feedback per ply of the player's moves. */
  private readonly feedback = new Map<number, MoveClass>();
  /** Score (White POV) shown for the current position, if known. */
  private shown: { fen: string; score: EngineScore; depth: number } | null = null;

  constructor(deps: PlayDeps) {
    this.d = deps;
    this.now = deps.now ?? (() => performance.now());
    this.random = deps.random ?? Math.random;
    this.botKind = deps.botEngine ?? PLAY_BOT_ENGINE;
    this.analysisKind = deps.analysisEngine ?? ANALYSIS_ENGINE_DEFAULT;
    this.levelValue = deps.initialLevel ?? 4;
    this.view = new PlayView(
      {
        onSide: (side) => this.setSide(side),
        onLevel: (level) => this.setLevel(level),
        onNewGame: () => this.newGame(),
        onTakeBack: () => this.takeBack(),
        onResign: () => this.resign(),
        onShowEval: (show) => this.setShowEval(show),
        onMove: (orig, dest) => this.boardMove(orig, dest),
      },
      { side: this.sideChoice, level: this.levelValue },
    );
    this.body = this.view.body;
    this.render();
  }

  get playerColor(): Color {
    return this.playerColorValue;
  }

  get level(): number {
    return this.levelValue;
  }

  get fen(): string {
    return this.game.fen;
  }

  get sanMoves(): readonly string[] {
    return this.game.sanMoves;
  }

  get result(): GameEnd | null {
    return this.over;
  }

  // ------------------------------------------------------------------ page

  show(): void {
    this.active = true;
    if (this.themeTimer === undefined) {
      this.themeTimer = setInterval(() => this.d.theme.tick(), 1000);
    }
    this.ensureEngines();
    this.updateHeadline();
    this.d.theme.resetScore(this.showEval && this.shown ? this.shown.score : null);
    this.render();
    this.resume();
  }

  hide(): void {
    this.active = false;
    if (this.themeTimer !== undefined) clearInterval(this.themeTimer);
    this.themeTimer = undefined;
    this.generation += 1;
    this.cancelBot();
    this.evaluator?.clear();
    this.view.closePromotion();
  }

  // ------------------------------------------------------------- controls

  setSide(side: SideChoice): void {
    this.sideChoice = side;
    this.view.setSide(side);
    // Before the player's first move the new side applies at once.
    if (this.playerMoveCount() === 0) this.newGame();
  }

  setLevel(level: number): void {
    this.levelValue = level;
    this.view.setLevel(level);
    if (this.bot) this.applyBotOptions(this.bot);
    this.updateHeadline();
  }

  newGame(): void {
    this.generation += 1;
    this.cancelBot();
    this.evaluator?.clear();
    this.view.closePromotion();
    this.game = new ChessGame();
    this.over = null;
    this.feedback.clear();
    this.shown = null;
    this.playerColorValue =
      this.sideChoice === 'random' ? (this.random() < 0.5 ? 'white' : 'black') : this.sideChoice;
    if (this.bot) {
      this.bot.newGame();
      this.applyBotOptions(this.bot);
    }
    this.d.theme.resetScore(null);
    this.updateHeadline();
    this.render();
    this.resume();
  }

  /** Undoes the player's last move and the bot's reply (or only the player's move while the bot thinks). */
  takeBack(): void {
    if (!this.canTakeBack()) return;
    this.generation += 1;
    this.cancelBot();
    this.evaluator?.clear();
    this.view.closePromotion();
    if (this.game.turn === this.playerColorValue) this.game.undo();
    this.game.undo();
    for (const ply of [...this.feedback.keys()]) if (ply > this.game.ply) this.feedback.delete(ply);
    const cached = this.evaluator?.cached(this.game.fen);
    this.shown = cached ? { fen: this.game.fen, score: cached.score, depth: cached.depth } : null;
    this.d.theme.resetScore(this.showEval && this.shown ? this.shown.score : null);
    this.render();
    this.resume();
  }

  resign(): void {
    if (this.over) return;
    this.finish({ result: resignationResult(this.playerColorValue), reason: 'resignation' });
  }

  setShowEval(show: boolean): void {
    this.showEval = show;
    this.view.setEvalVisible(show);
    this.d.theme.resetScore(show && this.shown ? this.shown.score : null);
    this.renderEvaluation();
  }

  /** A move made on the board (also the entry point for tests). */
  boardMove(orig: string, dest: string, promotion?: PromotionRole): void {
    if (!this.canPlayerMove()) {
      this.renderBoard();
      return;
    }
    if (!promotion && this.game.isPromotion(orig, dest)) {
      this.renderBoard(false);
      this.view.askPromotion(
        (role) => this.boardMove(orig, dest, role),
        () => this.renderBoard(),
      );
      return;
    }
    if (!this.game.play(`${orig}${dest}${promotion ?? ''}`)) {
      this.renderBoard();
      return;
    }
    const ply = this.game.ply;
    this.view.setFeedback({ kind: 'checking' });
    this.render();
    this.requestFeedback(ply);
    const end = this.game.end();
    if (end) {
      this.finish(end);
      return;
    }
    this.evaluateCurrent();
    this.startBot();
  }

  // ---------------------------------------------------------------- flow

  private ensureEngines(): void {
    if (this.bot && this.evaluator) return;
    const bot = this.d.createEngine('bot');
    const evaluatorEngine = this.d.createEngine('evaluator');
    const failed = (): void => {
      this.engineFailed = true;
      this.view.setNotice('The engine could not be started, so the bot cannot play.');
      this.renderBoard();
    };
    bot.init().catch(failed);
    evaluatorEngine.init().catch(failed);
    this.applyBotOptions(bot);
    this.bot = bot;
    this.evaluator = new PositionEvaluator(
      evaluatorEngine,
      ANALYSIS_DEPTH[this.analysisKind],
      (fen, evaluation) => {
        if (!this.active || fen !== this.game.fen) return;
        this.shown = { fen, score: evaluation.score, depth: evaluation.depth };
        this.renderEvaluation();
        if (this.showEval) this.d.theme.onEval(evaluation.score, evaluation.depth);
      },
    );
  }

  private applyBotOptions(bot: PlayEngine): void {
    const { options } = botSettings(this.botKind, this.levelValue);
    for (const [name, value] of Object.entries(options)) bot.setOption(name, value);
  }

  /** Picks the game up after show, new game or take back. */
  private resume(): void {
    if (!this.active) return;
    this.evaluateCurrent();
    // Feedback that was cut short (page hidden, take back) is worked out again.
    const lastPlayerPly = this.lastPlayerPly();
    if (lastPlayerPly > 0 && !this.feedback.has(lastPlayerPly)) this.requestFeedback(lastPlayerPly);
    if (!this.over && this.game.turn !== this.playerColorValue) this.startBot();
    this.renderBoard();
  }

  private evaluateCurrent(): void {
    const evaluator = this.evaluator;
    if (!evaluator || !this.active) return;
    const fen = this.game.fen;
    const generation = this.generation;
    void evaluator.evaluate(fen).then((result) => {
      if (!result || generation !== this.generation || fen !== this.game.fen) return;
      this.shown = { fen, score: result.score, depth: result.depth };
      this.renderEvaluation();
      if (this.showEval) this.d.theme.onEval(result.score, result.depth);
    });
  }

  /** Classifies the player's move `ply` once the positions before and after it are evaluated. */
  private requestFeedback(ply: number): void {
    const evaluator = this.evaluator;
    if (!evaluator || !this.active) return;
    const generation = this.generation;
    const mover = this.game.turnAt(ply - 1);
    const before = evaluator.evaluate(this.game.fenAt(ply - 1));
    const after = evaluator.evaluate(this.game.fenAt(ply));
    void Promise.all([before, after]).then(([b, a]) => {
      if (!b || !a || generation !== this.generation) return;
      const { classification } = classifyMove(b.score, a.score, mover);
      this.feedback.set(ply, classification);
      if (ply === this.lastPlayerPly()) {
        this.view.setFeedback({ kind: 'result', classification });
      }
    });
  }

  private startBot(): void {
    const bot = this.bot;
    if (!bot || !this.active || this.over || this.engineFailed) return;
    this.botThinking = true;
    this.renderControls();
    const generation = this.generation;
    const started = this.now();
    const fen = this.game.fen;
    const { limits } = botSettings(this.botKind, this.levelValue);
    // Info lines (and their pv) are ignored: the bot only produces moves.
    bot.search(
      fen,
      limits,
      () => undefined,
      (move) => {
        if (generation !== this.generation || fen !== this.game.fen) return;
        const wait = Math.max(0, MIN_BOT_DELAY_MS - (this.now() - started));
        this.botTimer = setTimeout(() => {
          this.botTimer = undefined;
          if (generation !== this.generation) return;
          this.playBotMove(move);
        }, wait);
      },
    );
  }

  private playBotMove(move: string | null): void {
    this.botThinking = false;
    if (!move || !this.game.play(move)) {
      this.view.setNotice('The bot could not find a move.');
      this.render();
      return;
    }
    this.render();
    const end = this.game.end();
    if (end) {
      this.finish(end);
      return;
    }
    this.evaluateCurrent();
  }

  private cancelBot(): void {
    if (this.botTimer !== undefined) clearTimeout(this.botTimer);
    this.botTimer = undefined;
    if (this.botThinking) this.bot?.stop();
    this.botThinking = false;
  }

  private finish(end: GameEnd): void {
    this.over = end;
    this.cancelBot();
    this.view.closePromotion();
    const you = this.playerColorValue;
    const white = you === 'white' ? PLAYER_NAME : BOT_NAME;
    const black = you === 'white' ? BOT_NAME : PLAYER_NAME;
    const finishedAt = Date.now();
    const pgn = this.game.toPgn({
      Event: 'Kestrel Board game',
      Site: 'Kestrel Board',
      Date: pgnDate(new Date(finishedAt)),
      White: white,
      Black: black,
      Result: end.result,
      Termination: END_SENTENCES[end.reason].replace(/\.$/, ''),
    });
    saveLastGame(
      {
        pgn,
        white,
        black,
        result: end.result,
        playerColor: you,
        level: this.levelValue,
        finishedAt,
      },
      this.d.storage,
    );
    if (end.reason !== 'resignation') this.evaluateCurrent();
    this.render();
  }

  // -------------------------------------------------------------- helpers

  private playerMoveCount(): number {
    let count = 0;
    for (let ply = 1; ply <= this.game.ply; ply += 1) {
      if (this.game.turnAt(ply - 1) === this.playerColorValue) count += 1;
    }
    return count;
  }

  /** Ply of the player's latest move, or 0 when there is none. */
  private lastPlayerPly(): number {
    for (let ply = this.game.ply; ply >= 1; ply -= 1) {
      if (this.game.turnAt(ply - 1) === this.playerColorValue) return ply;
    }
    return 0;
  }

  private canTakeBack(): boolean {
    return !this.over && this.playerMoveCount() > 0;
  }

  private canPlayerMove(): boolean {
    return (
      this.active &&
      !this.over &&
      !this.botThinking &&
      !this.engineFailed &&
      this.game.turn === this.playerColorValue &&
      !this.view.promotionOpen
    );
  }

  private updateHeadline(): void {
    const title =
      this.playerColorValue === 'white'
        ? `${PLAYER_NAME} v ${BOT_NAME}`
        : `${BOT_NAME} v ${PLAYER_NAME}`;
    this.d.title.setHeadline(`Play · Level ${this.levelValue}`, title);
  }

  // ------------------------------------------------------------- render

  private render(): void {
    this.renderBoard();
    this.view.setMoves(this.game.sanMoves, this.game.initialFen);
    this.renderControls();
    this.renderEvaluation();
    this.renderFeedback();
  }

  private renderBoard(movable = true): void {
    const board = this.view.board;
    board.setOrientation(this.playerColorValue);
    board.set(this.game.fen, this.game.lastMove);
    if (movable && this.canPlayerMove()) board.setMovable(this.playerColorValue, this.game.dests());
    else board.setMovable(undefined);
  }

  private renderControls(): void {
    this.view.setControls({ canTakeBack: this.canTakeBack(), over: this.over !== null });
  }

  private renderEvaluation(): void {
    const tail = this.over
      ? `${END_SENTENCES[this.over.reason]} ${resultSentence(this.over.result)}`
      : toMoveSentence(this.game.turn);
    // Like Live, the previous score stays until the engine reports on the new position.
    const score = this.shown?.score ?? null;
    this.view.setEvaluation(score, tail, this.showEval);
  }

  private renderFeedback(): void {
    const ply = this.lastPlayerPly();
    let state: FeedbackState = { kind: 'idle' };
    if (ply > 0) {
      const known = this.feedback.get(ply);
      state = known ? { kind: 'result', classification: known } : { kind: 'checking' };
    }
    this.view.setFeedback(state);
  }
}
