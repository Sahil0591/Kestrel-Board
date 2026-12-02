// Geometry of the Review evaluation graph: ply <-> x, win% -> y and the SVG
// path of White's win% across the game. Pure functions only.

/** x of `ply` (0 is the start position) when the game has `lastPly` moves. */
export function plyToX(ply: number, lastPly: number, width: number): number {
  if (lastPly <= 0) return width / 2;
  const p = Math.max(0, Math.min(lastPly, ply));
  return (p / lastPly) * width;
}

/** Nearest ply to a click at `x`, clamped to the game. */
export function xToPly(x: number, lastPly: number, width: number): number {
  if (lastPly <= 0 || !(width > 0)) return 0;
  const ply = Math.round((x / width) * lastPly);
  return Math.max(0, Math.min(lastPly, ply));
}

/** y of a White win% (100 at the top, 0 at the bottom). */
export function winToY(winPercent: number, height: number): number {
  const w = Number.isFinite(winPercent) ? Math.max(0, Math.min(100, winPercent)) : 50;
  return height - (w / 100) * height;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * SVG path through every known value (`undefined` plies are skipped, so the
 * line grows while the analysis runs). Empty when nothing is known.
 */
export function linePath(
  values: ReadonlyArray<number | undefined>,
  width: number,
  height: number,
): string {
  const lastPly = values.length - 1;
  const parts: string[] = [];
  values.forEach((v, ply) => {
    if (v === undefined) return;
    const cmd = parts.length === 0 ? 'M' : 'L';
    parts.push(`${cmd}${round(plyToX(ply, lastPly, width))} ${round(winToY(v, height))}`);
  });
  return parts.join(' ');
}
