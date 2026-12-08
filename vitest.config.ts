import { defineConfig } from 'vitest/config';
// Shared CI runners (notably macOS Intel) run 3-4x slower than a developer
// machine and twice exceeded the 5 s default on CPU-bound decoder tests.
export default defineConfig({
  test: {
    include: ['tests/*.test.ts'],
    testTimeout: process.env.CI ? 30000 : 5000,
    // `npm run coverage`: what the unit tests execute in the renderer code
    // and the Electron main process. UI and desktop tests are not counted.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}', 'electron/**/*.cjs'],
      reporter: ['text-summary', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
    },
  },
});
