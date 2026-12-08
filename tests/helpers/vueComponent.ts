import { expect } from 'vitest'

/**
 * Runs the setup compiled by Vite and exposes the handlers used by the fixture.
 */
export function setupComponent<Props, State>(
  component: { setup?: unknown },
  props: Props,
  emit: (event: string) => void,
): State {
  const { setup } = component

  expect.assert(typeof setup === 'function')

  return setup(props, { emit, expose() {} }) as State
}
