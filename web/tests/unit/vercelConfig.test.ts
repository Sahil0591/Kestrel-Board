import { describe, expect, it } from 'vitest';
import raw from '../../vercel.json?raw';

describe('vercel.json', () => {
  it('is strict JSON that Vercel can parse', () => {
    expect(() => JSON.parse(raw) as unknown).not.toThrow();
  });

  it('builds the static Vite site into dist', () => {
    const config = JSON.parse(raw) as { buildCommand: string; outputDirectory: string };
    expect(config.buildCommand).toBe('npm run build');
    expect(config.outputDirectory).toBe('dist');
  });

  it('installs Rust before npm so the Kestrel engine can be built to WebAssembly', () => {
    const config = JSON.parse(raw) as { installCommand: string };
    expect(config.installCommand).toBe('bash scripts/install-rust.sh && npm ci');
  });
});
