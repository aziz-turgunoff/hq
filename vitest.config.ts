import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['shared/**/*.test.ts', 'web/src/**/*.test.ts', 'mcp/src/**/*.test.ts', 'supabase/functions/_shared/**/*.test.ts', 'tools/**/*.test.mjs'],
  },
});
