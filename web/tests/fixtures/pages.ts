// Helpers to run the Play and Review pages in jsdom on scripted engines.

import { PlayPage } from '../../src/app/play';
import { ReviewPage } from '../../src/app/review';
import { EngineAdapter } from '../../src/engine';
import type { StorageLike } from '../../src/lib/theme';
import { ThemeController } from '../../src/ui/theme';
import type { TitleSink } from '../../src/ui/view';
import { ScriptedWorker, type Responder } from './fakeUci';

/** setTimeout before any fake timers are installed (chessground renders on animation frames). */
const realSetTimeout = globalThis.setTimeout;

const shown: Array<{ hide(): void }> = [];

/** Hides every page started by these helpers (stops their timers and engines). */
export function hideAll(): void {
  for (const page of shown.splice(0)) page.hide();
}

export function realDelay(ms: number): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, ms));
}

export function memoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

/** Side-to-move score in centipawns for a FEN (default 0). */
export type ScoreFor = (fen: string) => number;

/** Evaluator lines: one exact info with a PV, then a bestmove (the PV's first move). */
export function evaluatorResponder(scoreFor: ScoreFor, pv: string[]): Responder {
  return (fen) => [
    `info depth 14 seldepth 18 score cp ${scoreFor(fen)} nodes 1000 pv ${pv.join(' ')}`,
    `bestmove ${pv[0] ?? '(none)'}${pv[1] ? ` ponder ${pv[1]}` : ''}`,
  ];
}

/** Bot lines: plays `moves` in order, each with a PV tail of moves that are never played. */
export function botResponder(moves: string[], pvTail: string[]): Responder {
  let i = 0;
  return () => {
    const move = moves[i] ?? '(none)';
    i += 1;
    return [`info depth 5 score cp 10 pv ${move} ${pvTail.join(' ')}`, `bestmove ${move}`];
  };
}

export function titleRecorder(): TitleSink & { kicker: string; title: string } {
  const sink = {
    kicker: '',
    title: '',
    setHeadline(kicker: string, title: string) {
      sink.kicker = kicker;
      sink.title = title;
    },
  };
  return sink;
}

export interface PlaySetup {
  bot: Responder;
  evaluator: Responder;
  storage?: StorageLike | null;
  random?: () => number;
}

export function startPlay(setup: PlaySetup) {
  const workers = {
    bot: new ScriptedWorker(setup.bot),
    evaluator: new ScriptedWorker(setup.evaluator),
  };
  const theme = new ThemeController(document.documentElement, null, () => Date.now());
  const title = titleRecorder();
  const page = new PlayPage({
    title,
    theme,
    storage: setup.storage ?? null,
    createEngine: (role) => new EngineAdapter(() => workers[role]),
    now: () => Date.now(),
    random: setup.random ?? (() => 0),
  });
  document.body.replaceChildren(page.body);
  page.show();
  shown.push(page);
  return { page, workers, title, theme };
}

export function startReview(evaluator: Responder, storage: StorageLike | null = null) {
  const worker = new ScriptedWorker(evaluator);
  const theme = new ThemeController(document.documentElement, null, () => 0);
  const title = titleRecorder();
  const page = new ReviewPage({
    title,
    theme,
    storage,
    createEngine: () => new EngineAdapter(() => worker),
    now: () => Date.now(),
  });
  document.body.replaceChildren(page.body);
  page.show();
  shown.push(page);
  return { page, worker, title, theme };
}

export function text(selector: string, root: ParentNode = document): string {
  return root.querySelector(selector)?.textContent ?? '';
}
