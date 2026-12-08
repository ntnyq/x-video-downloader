import { vi } from 'vitest'

/**
 * Installs the browser globals or WXT auto-imports used by a test harness.
 */
export function stubGlobals(globals: Record<string, unknown>) {
  for (const [name, value] of Object.entries(globals)) {
    vi.stubGlobal(name, value)
  }
}
