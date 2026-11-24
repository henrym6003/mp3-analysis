import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // `npm run build` also emits compiled copies of the tests into dist/.
    exclude: ['dist/**', 'node_modules/**'],
  },
});
