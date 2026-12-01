import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'enforcer/test/**/*.test.ts', 'verifier/test/**/*.test.ts', 'scripts/test/**/*.test.ts', 'web/app/test/**/*.test.{ts,tsx}'],
  },
});
