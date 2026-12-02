// The "Analysis engine" setting for Live and Review, kept in localStorage.
// Play always uses Kestrel and ignores it.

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
