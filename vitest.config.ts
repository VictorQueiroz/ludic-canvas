import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx,mjs}'],
    environment: 'node',
    // CI's pull request report counts the tests from this file.
    reporters: process.env.CI
      ? [...configDefaults.reporters, ['json', { outputFile: 'build/ci/vitest.json' }]]
      : configDefaults.reporters,
  },
});
