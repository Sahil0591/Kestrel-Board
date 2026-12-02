// Review mode: analyses every position of a finished game at a fixed depth,
// draws White's win% as a graph, lists the turning points (mistakes and
// blunders) and lets the user look for a better move at each one. On every
// position a green arrow shows the engine's choice instead of the move that
// led there (none when that move was the engine's). In a turning point's
// "find a better move" position the arrow stays hidden until the user finds a
// good move or presses "Show engine move".

import {
  ANALYSIS_DEPTH,
  ANALYSIS_ENGINE_DEFAULT,
  PositionEvaluator,
  type EngineAdapter,
  type EngineKind,
  type PositionAnalysis,
} from '../engine';
import { classifyMove, isFoundIt, isTurningPoint, type MoveClass } from '../lib/classify';
import { whiteWinPercent } from '../lib/eval';
import { ChessGame } from '../lib/game';
import { loadLastGame } from '../lib/savedGame';
import { loadEngineMoves, saveEngineMoves } from '../lib/settings';
import type { StorageLike } from '../lib/theme';
import { parseGame } from '../live/pgn';
import type { Color, GameResult } from '../types';
import type { PromotionRole } from '../ui/promotion';
import { ReviewView, moveLabel, type FinderState } from '../ui/reviewView';
import { playerName } from '../ui/view';
import type { Page, PageContext } from './shell';

export type ReviewEngine = Pick<EngineAdapter, 'init' | 'search' | 'stop'> & {
  destroy?: () => void;
};

export interface ReviewDeps extends PageContext {
  /** Creates the analysis engine (on first show and after the engine setting changes). */
  createEngine: (kind: EngineKind) => ReviewEngine;
  storage: StorageLike | null;
  analysisEngine?: EngineKind;
  /** Where arrow keys are read (defaults to `document`). */
  doc?: Document;
  now?: () => number;
}

export type GameAnalysis = Array<PositionAnalysis | undefined>;

/** Analysis per engine and game, kept for the whole visit so returning to a game is instant. */
const ANALYSIS_CACHE = new Map<string, GameAnalysis>();

/** Cache key of a game: its start position and moves. */
export function analysisKey(initialFen: string, uciMoves: readonly string[]): string {
  return `${initialFen}|${uciMoves.join(' ')}`;
}

export function clearAnalysisCache(): void {
  ANALYSIS_CACHE.clear();
}

export interface TurningPoint {
  /** Ply after the move (the move is `sanMoves[ply - 1]`). */
  ply: number;
  mover: Color;
  drop: number;
  classification: MoveClass;
}

/**
 * Every move classified Mistake or Blunder, in order. A move is classified
 * once the positions before and after it are analysed.
 */
export function turningPoints(game: ChessGame, analysis: GameAnalysis): TurningPoint[] {
  const out: TurningPoint[] = [];
  for (let ply = 1; ply <= game.ply; ply += 1) {
    const before = analysis[ply - 1];
    const after = analysis[ply];
    if (!before || !after) continue;
    const mover = game.turnAt(ply - 1);
    const { drop, classification } = classifyMove(before.score, after.score, mover);
    if (isTurningPoint(classification)) out.push({ ply, mover, drop, classification });
  }
  return out;
}

interface LoadedGame {
  game: ChessGame;
  white: string;
  black: string;
  result: GameResult;
  orientation: Color;
  key: string;
  loadedAt: number;
}

type FinderStep =
  | { kind: 'ready' }
  | { kind: 'checking' }
  | { kind: 'found'; san: string }
  | { kind: 'missed'; san: string };

export class ReviewPage implements Page {
  readonly body: HTMLElement;
  readonly view: ReviewView;
  private readonly d: ReviewDeps;
  private readonly doc: Document;
  private readonly now: () => number;
  private kind: EngineKind;
  private depth: number;
  private engine: ReviewEngine | null = null;
  private evaluator: PositionEvaluator | null = null;
  private active = false;
  private generation = 0;
  private analysing: number | null = null;

  private loaded: LoadedGame | null = null;
  private analysis: GameAnalysis = [];
  private plyValue = 0;
  /** Ply (after the move) of the selected turning point. */
  private selected: number | null = null;
  private finder: FinderStep = { kind: 'ready' };
  private finderToken = 0;
  /** "Show engine move" was pressed for the selected turning point. */
  private revealed = false;
  /** The Engine moves switch: best-move arrows on the board. */
  private engineMovesOn: boolean;
  private engineFailed = false;

  private readonly onKey = (e: KeyboardEvent): void => this.key(e);

  constructor(deps: ReviewDeps) {
    this.d = deps;
    this.doc = deps.doc ?? document;
    this.now = deps.now ?? (() => Date.now());
    this.kind = deps.analysisEngine ?? ANALYSIS_ENGINE_DEFAULT;
    this.depth = ANALYSIS_DEPTH[this.kind];
    this.view = new ReviewView({
      onSelectPly: (ply) => this.selectPly(ply),
      onSelectTurningPoint: (ply) => this.selectTurningPoint(ply),
      onMove: (orig, dest) => this.boardMove(orig, dest),
      onShowEngineMove: () => this.showEngineMove(),
      onLoadPgn: (text) => this.loadPgn(text),
      onEngineMoves: (on) => this.setEngineMoves(on),
    });
    this.engineMovesOn = loadEngineMoves(deps.storage);
    this.view.setEngineMovesToggle(this.engineMovesOn);
    this.body = this.view.body;
    this.render();
  }

  get engineMoves(): boolean {
    return this.engineMovesOn;
  }

  /**
   * The Engine moves switch picks how a game is reviewed. On (analysis): the
   * board shows the best-move arrows and "Find a better move" is off, since
   * the arrows give the answers. Off (practice, the default): no arrows, and
   * each mistake or blunder can be tried again; "Show engine move" reveals
   * the answer. Turning it on leaves a running exercise. Stored for the next
   * visit.
   */
  setEngineMoves(on: boolean): void {
    this.engineMovesOn = on;
    saveEngineMoves(on, this.d.storage);
    this.view.setEngineMovesToggle(on);
    if (on && this.selected !== null) {
      // Back to the mistake itself, now with its arrow.
      const ply = this.selected;
      this.deselect();
      this.plyValue = ply;
      this.view.closePromotion();
      this.applyTheme();
    }
    this.render();
  }

  get ply(): number {
    return this.plyValue;
  }

  get game(): ChessGame | null {
    return this.loaded?.game ?? null;
  }

  // ------------------------------------------------------------------ page

  show(): void {
    this.active = true;
    this.ensureEngine();
    this.doc.addEventListener('keydown', this.onKey);
    this.loadSavedIfNewer();
    this.updateHeadline();
    this.render();
    this.applyTheme();
    void this.runAnalysis();
  }

  hide(): void {
    this.active = false;
    this.generation += 1;
    this.finderToken += 1;
    this.analysing = null;
    this.evaluator?.clear();
    this.doc.removeEventListener('keydown', this.onKey);
    this.view.closePromotion();
    if (this.finder.kind === 'checking') this.finder = { kind: 'ready' };
  }

  // --------------------------------------------------------------- loading

  /** Loads a pasted PGN. Returns false (and shows why) when it cannot be read. */
  loadPgn(text: string): boolean {
    const parsed = text.trim() === '' ? null : parseGame(text);
    if (!parsed || parsed.sanMoves.length === 0) {
      this.view.setLoadError('That PGN could not be read. Paste one game with its moves.');
      return false;
    }
    let game: ChessGame;
    try {
      game = new ChessGame(parsed.initialFen);
    } catch {
      this.view.setLoadError('That PGN starts from a position that is not legal.');
      return false;
    }
    for (const uci of parsed.uciMoves) if (!game.play(uci)) break;
    this.view.setLoadError(null);
    this.view.clearPgnInput();
    this.load({
      game,
      white: playerName(parsed.white),
      black: playerName(parsed.black),
      result: parsed.result,
      orientation: 'white',
      key: analysisKey(game.initialFen, game.uciMoves),
      loadedAt: this.now(),
    });
    return true;
  }

  /** Loads the last finished Play game when it is newer than what is shown. */
  private loadSavedIfNewer(): void {
    const saved = loadLastGame(this.d.storage);
    if (!saved || (this.loaded && saved.finishedAt <= this.loaded.loadedAt)) return;
    const parsed = parseGame(saved.pgn);
    if (!parsed) return;
    let game: ChessGame;
    try {
      game = new ChessGame(parsed.initialFen);
    } catch {
      return;
    }
    for (const uci of parsed.uciMoves) if (!game.play(uci)) break;
    this.load({
      game,
      white: saved.white,
      black: saved.black,
      result: saved.result,
      orientation: saved.playerColor,
      key: analysisKey(game.initialFen, game.uciMoves),
      loadedAt: saved.finishedAt,
    });
  }

  private load(loaded: LoadedGame): void {
    this.generation += 1;
    this.finderToken += 1;
    this.analysing = null;
    this.evaluator?.clear();
    this.view.closePromotion();
    this.loaded = loaded;
    this.analysis = this.cachedAnalysis(loaded);
    this.plyValue = 0;
    this.selected = null;
    this.finder = { kind: 'ready' };
    this.revealed = false;
    this.view.setEngineMove(null);
    this.updateHeadline();
    this.render();
    this.applyTheme();
    void this.runAnalysis();
  }

  // -------------------------------------------------------------- analysis

  /** The cached analysis of `loaded` for the current engine (created empty when new). */
  private cachedAnalysis(loaded: LoadedGame): GameAnalysis {
    const key = `${this.kind}|${loaded.key}`;
    let analysis = ANALYSIS_CACHE.get(key);
    if (!analysis) {
      analysis = new Array<PositionAnalysis | undefined>(loaded.game.ply + 1).fill(undefined);
      ANALYSIS_CACHE.set(key, analysis);
    }
    return analysis;
  }

  private ensureEngine(): void {
    if (this.evaluator) return;
    const engine = this.d.createEngine(this.kind);
    this.engine = engine;
    engine.init().catch(() => {
      if (engine !== this.engine) return;
      this.engineFailed = true;
      this.view.setStatus('The engine could not be started, so this game cannot be analysed.');
    });
    this.evaluator = new PositionEvaluator(engine, this.depth);
  }

  /** The engine the analysis runs on. */
  get analysisEngine(): EngineKind {
    return this.kind;
  }

  /**
   * Switches the analysis engine (the "Analysis engine" setting): the old
   * engine is stopped and destroyed, and the game is analysed again with the
   * new one at its own depth (or taken from the cache when done before).
   */
  setAnalysisEngine(kind: EngineKind): void {
    if (kind === this.kind) return;
    this.generation += 1;
    this.finderToken += 1;
    this.analysing = null;
    this.evaluator?.clear();
    this.engine?.destroy?.();
    this.evaluator = null;
    this.engine = null;
    this.engineFailed = false;
    this.kind = kind;
    this.depth = ANALYSIS_DEPTH[kind];
    if (this.finder.kind === 'checking') this.finder = { kind: 'ready' };
    if (this.loaded) this.analysis = this.cachedAnalysis(this.loaded);
    if (!this.active) return;
    this.ensureEngine();
    this.render();
    this.applyTheme();
    void this.runAnalysis();
  }

  get analysisComplete(): boolean {
    return this.loaded !== null && this.analysis.every((a) => a !== undefined);
  }

  /** Analyses every position not in the cache yet, one at a time. */
  private async runAnalysis(): Promise<void> {
    const loaded = this.loaded;
    const evaluator = this.evaluator;
    if (!this.active || !loaded || !evaluator || this.engineFailed) return;
    const generation = this.generation;
    if (this.analysing === generation) return;
    this.analysing = generation;
    const total = this.analysis.length;
    for (let ply = 0; ply < total; ply += 1) {
      if (this.analysis[ply]) continue;
      const done = this.analysis.filter((a) => a !== undefined).length;
      this.view.setStatus(`Analysing ${done + 1} / ${total}`);
      const result = await evaluator.evaluate(loaded.game.fenAt(ply));
      if (!result || generation !== this.generation) {
        if (this.analysing === generation) this.analysing = null;
        return;
      }
      this.analysis[ply] = result;
      this.renderAnalysis();
      if (ply === this.plyValue - 1 || ply === this.selected) this.renderArrow();
      if (ply === this.plyValue) this.applyTheme();
    }
    if (this.analysing === generation) this.analysing = null;
    this.renderAnalysis();
  }

  /** Analysis of the position after `ply` moves, from the cache or the engine. */
  private async analysisAt(ply: number): Promise<PositionAnalysis | null> {
    const known = this.analysis[ply];
    if (known) return known;
    const loaded = this.loaded;
    if (!loaded || !this.evaluator) return null;
    return this.evaluator.evaluate(loaded.game.fenAt(ply));
  }

  // ------------------------------------------------------------ navigation

  selectPly(ply: number): void {
    const loaded = this.loaded;
    if (!loaded) return;
    const next = Math.max(0, Math.min(loaded.game.ply, ply));
    if (this.selected !== null && next !== this.selected - 1) this.deselect();
    this.plyValue = next;
    this.view.closePromotion();
    this.render();
    this.applyTheme();
  }

  /** Selects the turning point whose move leads to `ply` and shows the position before it. */
  selectTurningPoint(ply: number): void {
    const loaded = this.loaded;
    if (!loaded || this.engineMovesOn || ply < 1 || ply > loaded.game.ply) return;
    this.finderToken += 1;
    this.selected = ply;
    this.finder = { kind: 'ready' };
    this.revealed = false;
    this.view.setEngineMove(null);
    this.view.closePromotion();
    this.plyValue = ply - 1;
    this.render();
    this.applyTheme();
  }

  private deselect(): void {
    this.finderToken += 1;
    this.selected = null;
    this.finder = { kind: 'ready' };
    this.revealed = false;
    this.view.setEngineMove(null);
  }

  private key(e: KeyboardEvent): void {
    if (!this.active || !this.loaded || e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
      return;
    }
    const steps: Record<string, number> = {
      ArrowLeft: this.plyValue - 1,
      ArrowRight: this.plyValue + 1,
      Home: 0,
      End: this.loaded.game.ply,
    };
    const ply = steps[e.key];
    if (ply === undefined) return;
    e.preventDefault();
    this.selectPly(ply);
  }

  // ---------------------------------------------------------------- finder

  private get finderActive(): boolean {
    return (
      this.selected !== null &&
      this.plyValue === this.selected - 1 &&
      (this.finder.kind === 'ready' || this.finder.kind === 'missed')
    );
  }

  /** A move on the board while a turning point is selected (also the entry point for tests). */
  boardMove(orig: string, dest: string, promotion?: PromotionRole): void {
    const loaded = this.loaded;
    const selected = this.selected;
    if (!loaded || selected === null || !this.finderActive) {
      this.renderBoard();
      return;
    }
    const ply = selected - 1;
    if (!promotion && loaded.game.isPromotion(orig, dest, ply)) {
      this.renderBoard(false);
      this.view.askPromotion(
        (role) => this.boardMove(orig, dest, role),
        () => this.renderBoard(),
      );
      return;
    }
    const candidate = loaded.game.tryMove(ply, `${orig}${dest}${promotion ?? ''}`);
    if (!candidate) {
      this.renderBoard();
      return;
    }
    const token = ++this.finderToken;
    this.finder = { kind: 'checking' };
    this.view.board.set(candidate.fen, candidate.uci);
    this.view.board.setArrow(null);
    this.view.board.setMovable(undefined);
    this.renderFinder();
    const mover = loaded.game.turnAt(ply);
    const played = loaded.game.uciMoves[ply] === candidate.uci;
    void Promise.all([
      this.analysisAt(ply),
      played ? this.analysisAt(ply + 1) : (this.evaluator?.evaluate(candidate.fen) ?? null),
    ]).then(([best, cand]) => {
      if (token !== this.finderToken || !best || !cand) return;
      if (isFoundIt(best.score, cand.score, mover)) {
        this.finder = { kind: 'found', san: candidate.san };
        this.renderFinder();
        return;
      }
      // A miss leaves the arrow hidden: the user can try again.
      this.finder = { kind: 'missed', san: candidate.san };
      this.renderBoard();
      this.renderFinder();
    });
  }

  showEngineMove(): void {
    const loaded = this.loaded;
    if (!loaded || this.selected === null) return;
    const best = this.analysis[this.selected - 1]?.best;
    if (!best) return;
    this.view.setEngineMove(loaded.game.sanOf(best, this.selected - 1) ?? best);
    this.revealed = true;
    // Back to the position with the arrow, unless a tried move is still being checked.
    if (this.finder.kind !== 'checking') this.renderBoard();
  }

  // ---------------------------------------------------------------- render

  private updateHeadline(): void {
    const loaded = this.loaded;
    this.d.title.setHeadline(
      'Review',
      loaded ? `${loaded.white} v ${loaded.black}` : 'No game loaded',
    );
  }

  private applyTheme(): void {
    if (!this.active) return;
    this.d.theme.resetScore(this.analysis[this.plyValue]?.score ?? null);
  }

  private render(): void {
    this.renderBoard();
    this.renderAnalysis();
  }

  private renderBoard(movable = true): void {
    const loaded = this.loaded;
    const board = this.view.board;
    if (!loaded) {
      board.setMovable(undefined);
      return;
    }
    const game = loaded.game;
    board.setOrientation(loaded.orientation);
    board.set(game.fenAt(this.plyValue), game.uciMoves[this.plyValue - 1]);
    if (movable && this.finderActive) {
      board.setMovable(game.turnAt(this.plyValue), game.dests(this.plyValue));
    } else {
      board.setMovable(undefined);
    }
    this.renderArrow();
  }

  /** The engine move to draw as an arrow on the board as `renderBoard` shows it, if any. */
  arrowMove(): string | null {
    const loaded = this.loaded;
    if (!loaded) return null;
    const ply = this.plyValue;
    if (this.selected !== null && ply === this.selected - 1) {
      // The "find a better move" position: the turning point's engine move,
      // only once revealed. While a tried move is on the board, nothing.
      if (this.finder.kind === 'checking' || !this.revealed) return null;
      return this.analysis[ply]?.best ?? null;
    }
    if (ply === 0 || !this.engineMovesOn) return null;
    const best = this.analysis[ply - 1]?.best ?? null;
    return best === loaded.game.uciMoves[ply - 1] ? null : best;
  }

  private renderArrow(): void {
    if (this.finder.kind === 'checking') return;
    this.view.board.setArrow(this.arrowMove());
  }

  private renderAnalysis(): void {
    const loaded = this.loaded;
    if (!loaded) {
      this.view.setStatus('No game loaded. Finish a game in Play or paste a PGN below.');
      this.view.setGraph({ values: [undefined], turningPoints: [], current: 0 });
      this.view.setPosition('', null);
      this.view.setPlayers(null, null);
      this.view.setHistory([], null, '', 'No game loaded.');
      this.renderFinder();
      return;
    }
    const game = loaded.game;
    const complete = this.analysisComplete;
    if (complete) this.view.setStatus(`Analysis complete at depth ${this.depth}.`);
    const points = turningPoints(game, this.analysis);
    this.view.setGraph({
      values: this.analysis.map((a) => (a ? whiteWinPercent(a.score) : undefined)),
      turningPoints: points.map((p) => p.ply),
      current: this.plyValue,
    });
    const san = game.sanMoves[this.plyValue - 1];
    const label =
      this.plyValue === 0 || san === undefined
        ? 'Start position'
        : `After ${moveLabel(this.plyValue, san, game.initialFen)}`;
    const players = { white: loaded.white, black: loaded.black };
    this.view.setPlayers(players, game.turnAt(this.plyValue));
    const by = this.plyValue === 0 ? '' : ` (${players[game.turnAt(this.plyValue - 1)]})`;
    this.view.setPosition(`${label}${by}`, this.analysis[this.plyValue]?.score ?? null);
    // The highlighted move: the selected mistake while looking for a better
    // one, else the move that led to the shown position.
    const currentPly = this.selected ?? this.plyValue;
    this.view.setHistory(
      game.sanMoves.map((moveSan, i) => {
        const ply = i + 1;
        const before = this.analysis[ply - 1];
        const after = this.analysis[ply];
        const mover = game.turnAt(ply - 1);
        return {
          ply,
          san: moveSan,
          move: moveLabel(ply, moveSan, game.initialFen),
          mover,
          classification:
            before && after ? classifyMove(before.score, after.score, mover).classification : null,
          current: ply === currentPly,
          selected: ply === this.selected,
        };
      }),
      players,
      game.initialFen,
      'This game has no moves.',
    );
    this.renderFinder();
  }

  private renderFinder(): void {
    const loaded = this.loaded;
    let state: FinderState;
    if (!loaded) state = { kind: 'no-game' };
    else if (this.selected === null) {
      const none = this.analysisComplete && turningPoints(loaded.game, this.analysis).length === 0;
      state = { kind: none ? 'no-turning-points' : 'none' };
      const point =
        this.plyValue > 0
          ? turningPoints(loaded.game, this.analysis).find((p) => p.ply === this.plyValue)
          : undefined;
      const info = point && {
        move: moveLabel(
          point.ply,
          loaded.game.sanMoves[point.ply - 1] ?? '',
          loaded.game.initialFen,
        ),
        by: point.mover === 'white' ? loaded.white : loaded.black,
        classification: point.classification,
      };
      if (this.engineMovesOn)
        state = info ? { kind: 'engine-on', point: info } : { kind: 'engine-on' };
      else if (point && info && state.kind === 'none')
        state = { kind: 'retry', ply: point.ply, ...info };
    } else if (this.finder.kind === 'ready') {
      const before = this.analysis[this.selected - 1];
      const san = loaded.game.sanMoves[this.selected - 1] ?? '';
      state = before
        ? {
            kind: 'ready',
            move: moveLabel(this.selected, san, loaded.game.initialFen),
            by: loaded.game.turnAt(this.selected - 1) === 'white' ? loaded.white : loaded.black,
          }
        : { kind: 'waiting' };
    } else state = this.finder;
    const canReveal = this.selected !== null && !!this.analysis[this.selected - 1]?.best;
    this.view.setFinder(state, canReveal);
  }
}
