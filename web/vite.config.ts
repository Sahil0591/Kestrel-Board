import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Process CSS so tests can read stylesheets with ?raw (otherwise they are stubbed out).
    css: true,
  },
});
