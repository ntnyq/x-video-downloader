import { vi } from 'vitest'

/**
 * Translation stub shared by tests that load WXT modules through Vite.
 */
export const i18n = {
  t: vi.fn((key: string, _substitutions?: unknown[]) => key),
}
