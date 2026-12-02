// "Analysis engine" section (Live and Review): a segmented control choosing
// Stockfish or Kestrel, with one muted sentence about the difference.

import type { EngineKind } from '../engine/profiles';
import { el, section } from './dom';
import { createSegmented, type Segmented } from './segmented';

export interface EngineSetting {
  root: HTMLElement;
  control: Segmented<EngineKind>;
}

export const ENGINE_SETTING_NOTE =
  'Stockfish is the stronger analyst. Kestrel is this project’s own engine, written in Rust.';

/** `id` keeps heading ids unique when several pages show the setting. */
export function createEngineSetting(
  id: string,
  initial: EngineKind,
  onChange: (kind: EngineKind) => void,
): EngineSetting {
  const { root, body } = section('Analysis engine', `engine-${id}`);
  const control = createSegmented<EngineKind>(
    'Analysis engine',
    [
      ['stockfish', 'Stockfish'],
      ['kestrel', 'Kestrel'],
    ],
    initial,
    onChange,
    'segmented--engine',
  );
  body.append(control.el, el('p', 'section-note', ENGINE_SETTING_NOTE));
  return { root, control };
}
