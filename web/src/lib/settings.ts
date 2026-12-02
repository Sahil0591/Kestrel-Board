// Settings kept in localStorage: the "Analysis engine" for Live and Review
// (Play always uses Kestrel and ignores it) and Review's Engine moves switch.

import type { EngineKind } from '../engine/profiles';
import type { StorageLike } from './theme';

export const ANALYSIS_ENGINE_STORAGE_KEY = 'kestrel-board:analysis-engine';

/** The stored analysis engine, or `fallback` when nothing valid is stored or storage fails. */
export function loadAnalysisEngine(
  storage: StorageLike | null | undefined,
  fallback: EngineKind,
): EngineKind {
  try {
    const value = storage?.getItem(ANALYSIS_ENGINE_STORAGE_KEY);
    return value === 'stockfish' || value === 'kestrel' ? value : fallback;
  } catch {
    return fallback;
  }
}

/** Stores the analysis engine; storage errors are ignored. */
export function saveAnalysisEngine(
  kind: EngineKind,
  storage: StorageLike | null | undefined,
): void {
  try {
    storage?.setItem(ANALYSIS_ENGINE_STORAGE_KEY, kind);
  } catch {
    // Private mode or storage full: the choice lasts for this visit only.
  }
}

export const ENGINE_MOVES_STORAGE_KEY = 'kestrel-board:review-engine-moves';

/** Review's Engine moves switch: off (practice) unless `on` is stored. */
export function loadEngineMoves(storage: StorageLike | null | undefined): boolean {
  try {
    return storage?.getItem(ENGINE_MOVES_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Stores the toggle; storage errors are ignored. */
export function saveEngineMoves(on: boolean, storage: StorageLike | null | undefined): void {
  try {
    storage?.setItem(ENGINE_MOVES_STORAGE_KEY, on ? 'on' : 'off');
  } catch {
    // The choice lasts for this visit only.
  }
}
