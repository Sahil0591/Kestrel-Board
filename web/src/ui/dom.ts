// Small DOM helpers shared by the page views.

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** An information section: heading (13px uppercase, muted) and a body. */
export function section(title: string, id: string): { root: HTMLElement; body: HTMLElement } {
  const root = el('section', `info-section info-section--${id}`);
  root.setAttribute('aria-labelledby', `h-${id}`);
  const heading = el('h2', 'section-heading', title);
  heading.id = `h-${id}`;
  const body = el('div', 'section-body');
  root.append(heading, body);
  return { root, body };
}

export function link(href: string, text: string): HTMLAnchorElement {
  const a = el('a', undefined, text);
  a.href = href;
  if (/^https?:/.test(href)) a.rel = 'noopener noreferrer';
  return a;
}

/** A text button in the Magazine style (2px ink border, uppercase). */
export function button(text: string, onClick: () => void, className = ''): HTMLButtonElement {
  const b = el('button', `button ${className}`.trim(), text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

export const SOURCE_URL = 'https://github.com/Sahil0591/Kestrel-Board';

/** Site footer: credits, the Stockfish licence and the source link. */
export function createFooter(): HTMLElement {
  const footer = el('footer', 'site-footer');
  const credits = el('p');
  credits.append(
    'Chessnut pieces by Alexis Luengas (Apache 2.0) · Play and optional analysis by Kestrel, this project’s Rust engine · Analysis by ',
    link('https://stockfishchess.org/', 'Stockfish'),
    ' (GPL-3.0, ',
    link(`${import.meta.env.BASE_URL}engine/COPYING.txt`, 'licence'),
    ') via stockfish.js · Live games from the Lichess broadcast API · ',
    link(SOURCE_URL, 'Source'),
  );
  footer.append(credits);
  return footer;
}
