import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['eval/immersive/__tests__/**/*.test.ts'],
  },
});
