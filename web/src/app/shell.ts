// App shell: owns the title block (navigation, kicker, H1, colour mode
// control) and the footer, and swaps the page content on `hashchange`.
// Pages are created on first visit and kept; a hidden page must not run
// engine searches (`hide` stops them).

import type { ColorMode } from '../types';
import { createFooter, el } from '../ui/dom';
import type { ThemeController } from '../ui/theme';
import { TitleBlock } from '../ui/titleBlock';
import type { TitleSink } from '../ui/view';
import { ROUTES, routeFromHash, type Route } from './router';

export interface Page {
  /** Shown above the title block (Live's toolbar). */
  readonly top?: HTMLElement;
  /** The page content under the title block. */
  readonly body: HTMLElement;
  /** The page became visible: resume engine work and refresh its headline. */
  show(): void;
  /** Another page is shown: stop engine work. */
  hide(): void;
}

export interface PageContext {
  /** Headline for this page; applied whenever the page is visible. */
  title: TitleSink;
  theme: ThemeController;
}

export type PageFactory = (ctx: PageContext) => Page;

export interface ShellDeps {
  mount: HTMLElement;
  theme: ThemeController;
  pages: Record<Route, PageFactory>;
  /** Defaults to `window`. */
  win?: Window;
}

export class AppShell {
  private readonly d: ShellDeps;
  private readonly win: Window;
  private readonly titleBlock: TitleBlock;
  private readonly topSlot: HTMLElement;
  private readonly bodySlot: HTMLElement;
  private readonly pages = new Map<Route, Page>();
  private readonly headlines = new Map<Route, { kicker: string; title: string }>();
  private currentRoute: Route | null = null;
  private readonly onHashChange = (): void => this.go(routeFromHash(this.win.location.hash));

  constructor(deps: ShellDeps) {
    this.d = deps;
    this.win = deps.win ?? window;
    const root = el('div', 'page');
    this.topSlot = el('div', 'page-top');
    this.titleBlock = new TitleBlock(deps.theme.mode, (mode) => this.setMode(mode));
    this.bodySlot = el('div', 'page-slot');
    root.append(this.topSlot, this.titleBlock.el, this.bodySlot, createFooter());
    deps.mount.replaceChildren(root);
  }

  get route(): Route | null {
    return this.currentRoute;
  }

  /** Shows the page for the current hash and starts listening to `hashchange`. */
  start(): void {
    this.win.addEventListener('hashchange', this.onHashChange);
    this.onHashChange();
  }

  stop(): void {
    this.win.removeEventListener('hashchange', this.onHashChange);
  }

  setMode(mode: ColorMode): void {
    this.d.theme.setMode(mode);
    this.titleBlock.setMode(mode);
  }

  /** Switches to `route`, creating its page on first visit. */
  private go(route: Route): void {
    if (route === this.currentRoute) return;
    const previous = this.currentRoute === null ? undefined : this.pages.get(this.currentRoute);
    previous?.hide();
    this.currentRoute = route;
    const page = this.page(route);
    for (const r of ROUTES) {
      const p = this.pages.get(r);
      if (!p) continue;
      const visible = r === route;
      p.body.hidden = !visible;
      if (p.top) p.top.hidden = !visible;
    }
    this.titleBlock.setRoute(route);
    const headline = this.headlines.get(route);
    this.titleBlock.setHeadline(headline?.kicker ?? '', headline?.title ?? 'Kestrel Board');
    this.bodySlot.dataset.route = route;
    page.show();
  }

  private page(route: Route): Page {
    const existing = this.pages.get(route);
    if (existing) return existing;
    const title: TitleSink = {
      setHeadline: (kicker, text) => {
        this.headlines.set(route, { kicker, title: text });
        if (this.currentRoute === route) this.titleBlock.setHeadline(kicker, text);
      },
    };
    const page = this.d.pages[route]({ title, theme: this.d.theme });
    this.pages.set(route, page);
    if (page.top) this.topSlot.append(page.top);
    this.bodySlot.append(page.body);
    return page;
  }
}
