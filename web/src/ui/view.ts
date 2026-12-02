// Page layout ("Magazine" design, docs/DESIGN.md): title block with the colour
// mode control, then the board column and the four information sections.
// The view only renders; app/live.ts decides what to show. Inside the app
// shell the title block and footer belong to the shell: the view then exposes
// its toolbar (`top`) and content (`body`) and sends headlines to `title`.

import { estimateWdl, formatScore } from '../lib/eval';
import { toMoveSentence, verdict } from '../lib/theme';
import type {
  BroadcastGame,
  BroadcastRound,
  Clocks,
  Color,
  ColorMode,
  Evaluation,
  GameResult,
  PlayerInfo,
} from '../types';
import { Board } from './board';
import { formatClock } from './clock';
import { EvalBar } from './evalBar';
import { createFooter, el, section } from './dom';
import { createModeControl } from './modeControl';
import { renderMoves } from './moves';

export { SOURCE_URL } from './dom';

/** Where the view sends its kicker and H1 when the app shell owns the title block. */
export interface TitleSink {
  setHeadline(kicker: string, title: string): void;
}

interface PlayerRow {
  row: HTMLElement;
  name: HTMLElement;
  label: HTMLElement;
  clock: HTMLElement;
}

interface WdlRow {
  label: HTMLElement;
  fill: HTMLElement;
  value: HTMLElement;
}

export function resultSentence(result: GameResult): string {
  if (result === '1-0') return 'Game over: White won.';
  if (result === '0-1') return 'Game over: Black won.';
  if (result === '1/2-1/2') return 'Game over: draw.';
  return '';
}

export function playerName(p: PlayerInfo): string {
  return p.name.trim() === '' ? '?' : p.name;
}

export interface ViewHandlers {
  onMode: (mode: ColorMode) => void;
  onRound: (roundId: string) => void;
  onGame: (gameId: string) => void;
}

export class LiveView {
  readonly root: HTMLElement;
  /** Toolbar (status line and selectors), shown above the title block. */
  readonly top: HTMLElement;
  /** Notice and content row. */
  readonly body: HTMLElement;
  private readonly titleSink: TitleSink | undefined;
  /** Information column (sections stacked 32px apart). */
  readonly info: HTMLElement;
  readonly board: Board;
  readonly evalBar: EvalBar;
  private readonly kicker: HTMLElement | null = null;
  private readonly title: HTMLElement | null = null;
  private readonly status: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly roundSelect: HTMLSelectElement;
  private readonly gameSelect: HTMLSelectElement;
  private readonly score: HTMLElement;
  private readonly verdictText: HTMLElement;
  private readonly players: Record<Color, PlayerRow>;
  private readonly wdl: { white: WdlRow; draw: WdlRow; black: WdlRow };
  private readonly moves: HTMLElement;
  private readonly setModeButtons: (mode: ColorMode) => void = () => undefined;

  /**
   * Standalone (`title` omitted): renders the whole page into `mount`.
   * In the app shell (`title` given): builds `top` and `body` only; the shell
   * places them, and `mount` and `initialMode` are not used.
   */
  constructor(
    mount: HTMLElement | null,
    initialMode: ColorMode,
    handlers: ViewHandlers,
    title?: TitleSink,
  ) {
    this.root = el('div', 'page');
    this.titleSink = title;

    // Toolbar: status line and the round / game selectors.
    const toolbar = el('div', 'toolbar');
    this.status = el('p', 'status', 'Loading broadcasts...');
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    const selectors = el('div', 'selectors');
    this.roundSelect = el('select', 'select');
    this.roundSelect.setAttribute('aria-label', 'Round');
    this.gameSelect = el('select', 'select');
    this.gameSelect.setAttribute('aria-label', 'Game');
    this.roundSelect.addEventListener('change', () => handlers.onRound(this.roundSelect.value));
    this.gameSelect.addEventListener('change', () => handlers.onGame(this.gameSelect.value));
    selectors.append(this.roundSelect, this.gameSelect);
    toolbar.append(this.status, selectors);

    // Title block (standalone only).
    let header: HTMLElement | null = null;
    if (!title) {
      header = el('header', 'title-block');
      const titles = el('div', 'title-block__text');
      this.kicker = el('p', 'kicker', 'Kestrel Board · Live');
      this.title = el('h1', 'headline', 'Kestrel Board');
      titles.append(this.kicker, this.title);
      const mode = createModeControl(initialMode, handlers.onMode);
      this.setModeButtons = mode.set;
      header.append(titles, mode.el);
    } else {
      title.setHeadline('Kestrel Board · Live', 'Kestrel Board');
    }

    this.notice = el('p', 'notice');
    this.notice.hidden = true;

    // Content row.
    const content = el('main', 'content');
    const boardCol = el('div', 'board-column');
    this.evalBar = new EvalBar();
    this.board = new Board();
    const boardWrap = el('div', 'board-wrap');
    boardWrap.append(this.board.el);
    boardCol.append(this.evalBar.el, boardWrap);

    const info = el('div', 'info-column');
    this.info = info;

    const evalSection = section('Evaluation', 'eval');
    this.score = el('p', 'score', '0.00');
    this.verdictText = el('p', 'verdict', 'Waiting for the engine.');
    evalSection.body.append(this.score, this.verdictText);

    const playersSection = section('Players', 'players');
    const table = el('div', 'players');
    const makeRow = (color: Color): PlayerRow => {
      const row = el('div', `player player--${color}`);
      const chip = el('span', `chip chip--16 chip--${color}`);
      chip.setAttribute('aria-hidden', 'true');
      const who = el('div', 'player__who');
      const name = el('span', 'player__name', '?');
      const label = el('span', 'player__label', color === 'white' ? 'WHITE' : 'BLACK');
      who.append(name, label);
      const clock = el('span', 'player__clock', formatClock(null));
      row.append(chip, who, clock);
      table.append(row);
      return { row, name, label, clock };
    };
    this.players = { white: makeRow('white'), black: makeRow('black') };
    playersSection.body.append(table);

    const wdlSection = section('Result prediction · Estimate', 'wdl');
    const makeWdl = (kind: 'white' | 'draw' | 'black', text: string): WdlRow => {
      const row = el('div', `wdl-row wdl-row--${kind}`);
      const chip = el('span', `chip chip--10 chip--${kind}`);
      chip.setAttribute('aria-hidden', 'true');
      const label = el('span', 'wdl-row__label', text);
      const track = el('span', 'wdl-row__track');
      const fill = el('span', `wdl-row__fill wdl-row__fill--${kind}`);
      fill.hidden = true;
      track.append(fill);
      const value = el('span', 'wdl-row__value', '-');
      row.append(chip, label, track, value);
      wdlSection.body.append(row);
      return { label, fill, value };
    };
    this.wdl = {
      white: makeWdl('white', 'White'),
      draw: makeWdl('draw', 'Draw'),
      black: makeWdl('black', 'Black'),
    };
    const wdlNote = el('p', 'wdl-note', 'Estimated from the engine evaluation.');
    wdlSection.body.append(wdlNote);

    const movesSection = section('Moves', 'moves');
    this.moves = el('p', 'moves');
    movesSection.body.append(this.moves);
    renderMoves(this.moves, [], '');

    info.append(evalSection.root, playersSection.root, wdlSection.root, movesSection.root);
    content.append(boardCol, info);

    this.top = toolbar;
    this.body = el('div', 'page-body');
    this.body.append(this.notice, content);
    if (header && mount) {
      this.root.append(toolbar, header, this.body, createFooter());
      mount.replaceChildren(this.root);
    }
  }

  setMode(mode: ColorMode): void {
    this.setModeButtons(mode);
  }

  setStatus(text: string): void {
    this.status.textContent = text;
  }

  /** One-line notice under the title (e.g. nothing live right now); null hides it. */
  setNotice(text: string | null): void {
    this.notice.hidden = text === null;
    this.notice.textContent = text ?? '';
  }

  setRounds(rounds: readonly BroadcastRound[], selectedId: string | undefined): void {
    this.roundSelect.replaceChildren(
      ...rounds.map((r) => {
        const o = el('option', undefined, `${r.tourName} · ${r.name}${r.ongoing ? ' · Live' : ''}`);
        o.value = r.id;
        o.selected = r.id === selectedId;
        return o;
      }),
    );
    this.roundSelect.disabled = rounds.length === 0;
  }

  setGames(games: readonly BroadcastGame[], selectedId: string | undefined): void {
    const current = this.gameSelect.value;
    const want = selectedId ?? current;
    this.gameSelect.replaceChildren(
      ...games.map((g) => {
        const res = g.result === '*' ? 'live' : g.result;
        const o = el(
          'option',
          undefined,
          `${playerName(g.white)} v ${playerName(g.black)} (${res})`,
        );
        o.value = g.id;
        o.selected = g.id === want;
        return o;
      }),
    );
    this.gameSelect.disabled = games.length === 0;
  }

  setHeadline(kicker: string, white: string, black: string): void {
    const title = `${white} v ${black}`;
    if (this.titleSink) {
      this.titleSink.setHeadline(kicker, title);
      return;
    }
    if (this.kicker) this.kicker.textContent = kicker;
    if (this.title) this.title.textContent = title;
  }

  setGame(game: BroadcastGame): void {
    this.board.set(game.fen, game.lastMove);
    this.players.white.name.textContent = playerName(game.white);
    this.players.black.name.textContent = playerName(game.black);
    this.wdl.white.label.textContent = playerName(game.white);
    this.wdl.black.label.textContent = playerName(game.black);
    for (const color of ['white', 'black'] as const) {
      const p = this.players[color];
      const toMove = game.result === '*' && game.turn === color;
      p.row.classList.toggle('player--to-move', toMove);
      p.label.textContent = `${color === 'white' ? 'WHITE' : 'BLACK'}${toMove ? ' · TO MOVE' : ''}`;
    }
    renderMoves(this.moves, game.sanMoves, game.initialFen);
  }

  setClocks(clocks: Clocks): void {
    this.players.white.clock.textContent = formatClock(clocks.white);
    this.players.black.clock.textContent = formatClock(clocks.black);
  }

  /** Engine output for the shown position; null clears it while the engine starts. */
  setEvaluation(evaluation: Evaluation | null, turn: Color, result: GameResult): void {
    const tail = result === '*' ? toMoveSentence(turn) : resultSentence(result);
    if (!evaluation) {
      this.score.textContent = '0.00';
      this.score.classList.add('score--pending');
      this.verdictText.textContent = `Waiting for the engine. ${tail}`.trim();
      this.evalBar.set(50);
      for (const row of Object.values(this.wdl)) {
        row.fill.style.width = '0%';
        row.fill.hidden = true;
        row.value.textContent = '-';
      }
      return;
    }
    this.score.classList.remove('score--pending');
    this.score.textContent = formatScore(evaluation.score);
    this.verdictText.textContent = `${verdict(evaluation.score)} ${tail}`.trim();
    this.evalBar.set(evaluation.whiteWinPercent);
    const wdl = estimateWdl(evaluation.score);
    for (const kind of ['white', 'draw', 'black'] as const) {
      this.wdl[kind].fill.style.width = `${wdl[kind]}%`;
      // A bordered 0% bar would still show as a sliver.
      this.wdl[kind].fill.hidden = wdl[kind] <= 0;
      this.wdl[kind].value.textContent = `${wdl[kind]}%`;
    }
  }
}
