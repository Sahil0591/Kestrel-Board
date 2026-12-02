// Kestrel Board entry point: the app shell with Live, Play and Review.
// Engines come from engine/profiles.ts (Stockfish for now).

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
  createEngineWorker,
  createStockfishWorker,
  type EngineKind,
} from './engine';
import { BroadcastClient } from './live';
import { ThemeController, safeLocalStorage } from './ui/theme';
import { injectThemeCss } from './ui/themeCss';
import { LiveView } from './ui/view';

injectThemeCss();

function engine(kind: EngineKind): EngineAdapter {
  return new EngineAdapter(() => createEngineWorker(kind), { options: { Hash: 16 } });
}

const mount = document.getElementById('app');
if (mount) {
  const storage = safeLocalStorage();
  const theme = new ThemeController(document.documentElement, storage);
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
        const live = new LiveApp({
          client: new BroadcastClient(),
          engine: new EngineAdapter(createStockfishWorker, { options: { Hash: 32 } }),
          view,
          theme,
          params: new URLSearchParams(window.location.search),
          onSelection: (params) => {
            const url = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
            window.history.replaceState(null, '', url);
          },
        });
        app = live;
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
          createEngine: (role) =>
            engine(role === 'bot' ? PLAY_BOT_ENGINE : ANALYSIS_ENGINE_DEFAULT),
        }),
      review: (ctx) =>
        new ReviewPage({
          ...ctx,
          storage,
          createEngine: () => engine(ANALYSIS_ENGINE_DEFAULT),
        }),
    },
  });
  shell.start();
}

// Colours apply instantly on first render; the 3 s fade is for later changes.
requestAnimationFrame(() =>
  requestAnimationFrame(() => document.documentElement.classList.remove('kb-preload')),
);
