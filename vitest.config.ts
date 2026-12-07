import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // CLI tests start tsx several times. On the merge of PR #2 one of them took 5.2s and hit
    // Vitest's default 5s limit; the same test took 4.6s on the pull request and passed.
    testTimeout: 20_000,
  },
});
