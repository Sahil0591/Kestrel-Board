// Kestrel Board entry point: the app shell with Live, Play and Review.
// Engines come from engine/profiles.ts: Play runs Kestrel; Live and Review
// use the "Analysis engine" setting (Stockfish by default, or Kestrel).

import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@lichess-org/chessground/assets/chessground.base.css';
import './styles/pieces.css';
import './styles/main.css';

import { LiveApp } from './app/live';
import { PlayPage } from './app/play';
import { ReviewPage } from './app/review';
import { AppShell, type Page } from './app/shell';
import {
  ANALYSIS_ENGINE_DEFAULT,
  EngineAdapter,
  PLAY_BOT_ENGINE,
  PLAY_EVALUATOR_ENGINE,
  createEngineWorker,
  type EngineKind,
} from './engine';
import { loadAnalysisEngine, saveAnalysisEngine } from './lib/settings';
import { createEngineSetting } from './ui/engineSetting';
import { BroadcastClient } from './live';
import { ThemeController, safeLocalStorage } from './ui/theme';
import { injectThemeCss } from './ui/themeCss';
import { LiveView } from './ui/view';

injectThemeCss();

function engine(kind: EngineKind, hashMb = 16): EngineAdapter {
  return new EngineAdapter(() => createEngineWorker(kind), { options: { Hash: hashMb } });
}

/** Live analyses one position for a long time, so Stockfish gets a larger table. */
function liveEngine(kind: EngineKind): EngineAdapter {
  return engine(kind, kind === 'stockfish' ? 32 : 16);
}

const mount = document.getElementById('app');
if (mount) {
  const storage = safeLocalStorage();
  const theme = new ThemeController(document.documentElement, storage);
  let analysisKind = loadAnalysisEngine(storage, ANALYSIS_ENGINE_DEFAULT);
  /** Called when the setting changes on any page; each page follows it. */
  const analysisListeners: Array<(kind: EngineKind) => void> = [];
  const setAnalysisKind = (kind: EngineKind): void => {
    if (kind === analysisKind) return;
    analysisKind = kind;
    saveAnalysisEngine(kind, storage);
    for (const listener of analysisListeners) listener(kind);
  };
  const shell = new AppShell({
    mount,
    theme,
    pages: {
      live: ({ title }): Page => {
        let app: LiveApp | null = null;
        const view = new LiveView(
          null,
          theme.mode,
          {
            onMode: (mode) => shell.setMode(mode),
            onRound: (id) => void app?.selectRound(id),
            onGame: (id) => app?.selectGame(id),
          },
          title,
        );
        let current = liveEngine(analysisKind);
        const live = new LiveApp({
          client: new BroadcastClient(),
          engine: current,
          view,
          theme,
          params: new URLSearchParams(window.location.search),
          onSelection: (params) => {
            const url = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
            window.history.replaceState(null, '', url);
          },
        });
        app = live;
        const setting = createEngineSetting('live', analysisKind, setAnalysisKind);
        view.info.append(setting.root);
        analysisListeners.push((kind) => {
          setting.control.set(kind);
          const old = current;
          current = liveEngine(kind);
          live.setEngine(current);
          old.destroy();
        });
        let started = false;
        return {
          top: view.top,
          body: view.body,
          show: () => {
            live.setActive(true);
            if (!started) {
              started = true;
              void live.start();
            }
          },
          hide: () => live.setActive(false),
        };
      },
      play: (ctx) =>
        new PlayPage({
          ...ctx,
          storage,
          botEngine: PLAY_BOT_ENGINE,
          analysisEngine: PLAY_EVALUATOR_ENGINE,
          createEngine: (role) => engine(role === 'bot' ? PLAY_BOT_ENGINE : PLAY_EVALUATOR_ENGINE),
        }),
      review: (ctx) => {
        const page = new ReviewPage({
          ...ctx,
          storage,
          analysisEngine: analysisKind,
          createEngine: (kind) => engine(kind),
        });
        const setting = createEngineSetting('review', analysisKind, setAnalysisKind);
        page.view.info.append(setting.root);
        analysisListeners.push((kind) => {
          setting.control.set(kind);
          page.setAnalysisEngine(kind);
        });
        return page;
      },
    },
  });
  shell.start();
}

// Colours apply instantly on first render; the 3 s fade is for later changes.
requestAnimationFrame(() =>
  requestAnimationFrame(() => document.documentElement.classList.remove('kb-preload')),
);
