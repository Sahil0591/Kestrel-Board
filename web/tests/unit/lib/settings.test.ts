// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  ANALYSIS_ENGINE_STORAGE_KEY,
  loadAnalysisEngine,
  saveAnalysisEngine,
} from '../../../src/lib/settings';
import { ENGINE_SETTING_NOTE, createEngineSetting } from '../../../src/ui/engineSetting';
import { memoryStorage } from '../../fixtures/pages';

describe('analysis engine setting', () => {
  it('round-trips through storage and falls back on bad values', () => {
    const storage = memoryStorage();
    expect(loadAnalysisEngine(storage, 'stockfish')).toBe('stockfish');
    saveAnalysisEngine('kestrel', storage);
    expect(storage.getItem(ANALYSIS_ENGINE_STORAGE_KEY)).toBe('kestrel');
    expect(loadAnalysisEngine(storage, 'stockfish')).toBe('kestrel');
    storage.setItem(ANALYSIS_ENGINE_STORAGE_KEY, 'leela');
    expect(loadAnalysisEngine(storage, 'stockfish')).toBe('stockfish');
    expect(loadAnalysisEngine(null, 'kestrel')).toBe('kestrel');
  });

  it('survives a throwing localStorage', () => {
    const broken = {
      getItem: (): string | null => {
        throw new Error('denied');
      },
      setItem: (): void => {
        throw new Error('denied');
      },
    };
    expect(loadAnalysisEngine(broken, 'stockfish')).toBe('stockfish');
    expect(() => saveAnalysisEngine('kestrel', broken)).not.toThrow();
  });

  it('renders a labelled segmented control', () => {
    const picked: string[] = [];
    const setting = createEngineSetting('test', 'stockfish', (k) => picked.push(k));
    document.body.replaceChildren(setting.root);
    expect(document.querySelector('h2')?.textContent).toBe('Analysis engine');
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.segmented__button')];
    expect(buttons.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['Stockfish', 'true'],
      ['Kestrel', 'false'],
    ]);
    buttons[1]?.click();
    expect(picked).toEqual(['kestrel']);
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Analysis engine',
    );
    expect(document.body.textContent).toContain(ENGINE_SETTING_NOTE);
  });
});
