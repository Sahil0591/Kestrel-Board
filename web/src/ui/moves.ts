// Moves list: SAN moves wrapping inline, muted move numbers, latest move marked.

/** Full-move number and side to move of a FEN (defaults: 1, White). */
function fenStart(fen: string): { moveNumber: number; blackFirst: boolean } {
  const parts = fen.trim().split(/\s+/);
  const n = Number.parseInt(parts[5] ?? '', 10);
  return { moveNumber: Number.isFinite(n) && n > 0 ? n : 1, blackFirst: parts[1] === 'b' };
}

/** Replaces `container`'s content with the moves of a game. */
export function renderMoves(
  container: HTMLElement,
  sanMoves: readonly string[],
  initialFen: string,
): void {
  const { moveNumber, blackFirst } = fenStart(initialFen);
  const frag = document.createDocumentFragment();
  if (sanMoves.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'moves__empty';
    empty.textContent = 'No moves yet.';
    frag.append(empty);
  }
  sanMoves.forEach((san, i) => {
    const ply = i + (blackFirst ? 1 : 0);
    const isWhite = ply % 2 === 0;
    const number = moveNumber + Math.floor(ply / 2);
    if (isWhite || i === 0) {
      const num = document.createElement('span');
      num.className = 'moves__num';
      num.textContent = isWhite ? `${number}.` : `${number}...`;
      frag.append(num, ' ');
    }
    const move = document.createElement('span');
    move.className = 'moves__san';
    move.textContent = san;
    if (i === sanMoves.length - 1) {
      move.classList.add('moves__san--latest');
      move.setAttribute('aria-current', 'true');
    }
    frag.append(move, ' ');
  });
  container.replaceChildren(frag);
}
