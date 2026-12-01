// Kestrel Board entry point: live mode on Stockfish.

import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@lichess-org/chessground/assets/chessground.base.css';
import './styles/pieces.css';
import './styles/main.css';

import { LiveApp } from './app/live';
import { EngineAdapter, createStockfishWorker } from './engine';
import { BroadcastClient } from './live';
import { ThemeController, safeLocalStorage } from './ui/theme';
import { injectThemeCss } from './ui/themeCss';
import { LiveView } from './ui/view';

injectThemeCss();

const mount = document.getElementById('app');
if (mount) {
  const theme = new ThemeController(document.documentElement, safeLocalStorage());
  const engine = new EngineAdapter(createStockfishWorker, { options: { Hash: 32 } });
  let app: LiveApp | null = null;
  const view = new LiveView(mount, theme.mode, {
    onMode: (mode) => app?.setMode(mode),
    onRound: (id) => void app?.selectRound(id),
    onGame: (id) => app?.selectGame(id),
  });
  app = new LiveApp({
    client: new BroadcastClient(),
    engine,
    view,
    theme,
    params: new URLSearchParams(window.location.search),
    onSelection: (params) => {
      const url = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
      window.history.replaceState(null, '', url);
    },
  });
  void app.start();
}

// Colours apply instantly on first render; the 3 s fade is for later changes.
requestAnimationFrame(() =>
  requestAnimationFrame(() => document.documentElement.classList.remove('kb-preload')),
);
