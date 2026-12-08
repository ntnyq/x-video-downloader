import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '#i18n': resolve(import.meta.dirname, 'tests/helpers/i18n.ts'),
      '#imports': resolve(import.meta.dirname, 'tests/helpers/wxt.ts'),
      '~': import.meta.dirname,
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    watch: false,
  },
})
