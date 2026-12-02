// @vitest-environment jsdom
// Contract: hash routing. #/live, #/play and #/review show the right page;
// unknown or empty hashes fall back to Live. Never weaken these tests.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashForRoute, routeFromHash, type Route } from '../../src/app/router';
import { AppShell, type Page, type PageFactory } from '../../src/app/shell';
import { ThemeController } from '../../src/ui/theme';
import { realDelay } from '../fixtures/pages';

describe('routeFromHash', () => {
  it('maps the three page hashes', () => {
    expect(routeFromHash('#/live')).toBe('live');
    expect(routeFromHash('#/play')).toBe('play');
    expect(routeFromHash('#/review')).toBe('review');
  });

  it('falls back to Live for empty or unknown hashes', () => {
    for (const hash of [
      '',
      '#',
      '#/',
      '#/nope',
      '#/playground',
      '#/review/extra',
      'play',
      '#play/x',
    ]) {
      expect(routeFromHash(hash)).toBe('live');
    }
  });

  it('round-trips with hashForRoute', () => {
    for (const route of ['live', 'play', 'review'] as const) {
      expect(hashForRoute(route)).toBe(`#/${route}`);
      expect(routeFromHash(hashForRoute(route))).toBe(route);
    }
  });
});

interface StubPage extends Page {
  shows: number;
  hides: number;
}

function stub(route: Route): PageFactory & { page?: StubPage } {
  const factory: PageFactory & { page?: StubPage } = (ctx) => {
    const body = document.createElement('div');
    body.dataset.page = route;
    body.textContent = `${route} page`;
    const page: StubPage = {
      body,
      shows: 0,
      hides: 0,
      show() {
        page.shows += 1;
        ctx.title.setHeadline(`${route} kicker`, `${route} title`);
      },
      hide() {
        page.hides += 1;
      },
    };
    factory.page = page;
    return page;
  };
  return factory;
}

function visiblePage(): string | undefined {
  const shown = [...document.querySelectorAll<HTMLElement>('[data-page]')].filter((p) => !p.hidden);
  expect(shown).toHaveLength(1);
  return shown[0]?.dataset.page;
}

async function navigate(hash: string): Promise<void> {
  window.location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await realDelay(5);
}

let shell: AppShell | null = null;

function start() {
  const mount = document.createElement('div');
  document.body.replaceChildren(mount);
  const pages = { live: stub('live'), play: stub('play'), review: stub('review') };
  const theme = new ThemeController(document.documentElement, null, () => 0);
  shell = new AppShell({ mount, theme, pages });
  shell.start();
  return pages;
}

beforeEach(async () => {
  window.location.hash = '';
  await realDelay(5);
});

afterEach(() => {
  shell?.stop();
  shell = null;
});

describe('app shell routing', () => {
  it('shows Live by default', () => {
    start();
    expect(visiblePage()).toBe('live');
    expect(shell?.route).toBe('live');
    expect(document.querySelector('h1')?.textContent).toBe('live title');
  });

  it('shows the page for each hash and falls back to Live', async () => {
    const pages = start();
    await navigate('#/play');
    expect(visiblePage()).toBe('play');
    expect(document.querySelector('.kicker')?.textContent).toBe('play kicker');
    await navigate('#/review');
    expect(visiblePage()).toBe('review');
    expect(document.querySelector('h1')?.textContent).toBe('review title');
    await navigate('#/live');
    expect(visiblePage()).toBe('live');
    await navigate('#/review');
    await navigate('#/unknown');
    expect(visiblePage()).toBe('live');
    await navigate('');
    expect(visiblePage()).toBe('live');
    // Leaving a page hides it (so it stops its engine work); each page is created once.
    expect(pages.play.page?.hides).toBe(1);
    expect(pages.review.page?.hides).toBe(2);
    expect(pages.review.page?.shows).toBe(2);
  });

  it('starts on the page in the hash', async () => {
    window.location.hash = '#/review';
    await realDelay(5);
    start();
    expect(visiblePage()).toBe('review');
  });

  it('renders the navigation as real links with the active page marked', async () => {
    start();
    const links = [...document.querySelectorAll<HTMLAnchorElement>('nav a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Live', '#/live'],
      ['Play', '#/play'],
      ['Review', '#/review'],
    ]);
    const current = (): string[] =>
      links
        .filter((a) => a.getAttribute('aria-current') === 'page')
        .map((a) => a.textContent ?? '');
    expect(current()).toEqual(['Live']);
    await navigate('#/play');
    expect(current()).toEqual(['Play']);
    // The nav sits in the title block, above the kicker.
    const block = document.querySelector('.title-block');
    expect(block?.querySelector('nav')?.nextElementSibling?.classList.contains('kicker')).toBe(
      true,
    );
    expect(block?.querySelector('.mode-control')).not.toBeNull();
  });
});
