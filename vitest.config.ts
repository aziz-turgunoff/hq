import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['shared/**/*.test.ts', 'supabase/functions/_shared/**/*.test.ts'],
  },
});
