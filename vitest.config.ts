import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    // DOM tests own their jsdom storage. Node's experimental disk-backed storage
    // emits a warning for each worker when no storage file is configured.
    poolOptions: {
      forks: {
        execArgv: process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage')
          ? ['--no-experimental-webstorage']
          : [],
      },
    },
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
