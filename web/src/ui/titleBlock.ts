// Title block owned by the app shell: the page navigation (Live · Play ·
// Review), the kicker, the H1 and the colour mode control.

import { ROUTES, ROUTE_LABELS, hashForRoute, type Route } from '../app/router';
import type { ColorMode } from '../types';
import { el } from './dom';
import { createModeControl } from './modeControl';

export class TitleBlock {
  readonly el: HTMLElement;
  private readonly kicker: HTMLElement;
  private readonly title: HTMLElement;
  private readonly links = new Map<Route, HTMLAnchorElement>();
  private readonly setModeButtons: (mode: ColorMode) => void;

  constructor(initialMode: ColorMode, onMode: (mode: ColorMode) => void) {
    this.el = el('header', 'title-block');
    const text = el('div', 'title-block__text');
    const nav = el('nav', 'site-nav');
    nav.setAttribute('aria-label', 'Pages');
    ROUTES.forEach((route, i) => {
      if (i > 0) {
        const dot = el('span', 'site-nav__sep', '·');
        dot.setAttribute('aria-hidden', 'true');
        nav.append(dot);
      }
      const a = el('a', 'site-nav__link', ROUTE_LABELS[route]);
      a.href = hashForRoute(route);
      a.dataset.route = route;
      this.links.set(route, a);
      nav.append(a);
    });
    this.kicker = el('p', 'kicker', '');
    this.title = el('h1', 'headline', 'Kestrel Board');
    text.append(nav, this.kicker, this.title);
    const mode = createModeControl(initialMode, onMode);
    this.setModeButtons = mode.set;
    this.el.append(text, mode.el);
  }

  setHeadline(kicker: string, title: string): void {
    this.kicker.textContent = kicker;
    this.title.textContent = title;
  }

  setMode(mode: ColorMode): void {
    this.setModeButtons(mode);
  }

  /** Marks the active page link with `aria-current="page"` (underlined by the CSS). */
  setRoute(route: Route): void {
    for (const [r, a] of this.links) {
      if (r === route) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }
}
