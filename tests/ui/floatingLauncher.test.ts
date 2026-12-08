import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as vue from 'vue'
import type { FloatingPlacement } from '../../utils/ui/floatingPosition'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

/**
 * Mounts the real composable with DOM geometry and extension storage adapters.
 *
 * @param read - Stored value or deferred read supplied by the test.
 * @param write - Storage write supplied by the test.
 * @returns Launcher handlers, scope, window, and captured persistence calls.
 * @throws When a dependency is unsupported or the scope fails to initialize.
 */
async function createLauncher(
  read: () => Promise<unknown> = async () => null,
  write: (value: FloatingPlacement) => Promise<void> = async () => {},
) {
  const window = Object.assign(new EventTarget(), {
    innerWidth: 1000,
    innerHeight: 800,
  })
  const writes: FloatingPlacement[] = []
  const warnings: unknown[][] = []
  const scope = vue.effectScope()

  vi.stubGlobal('window', window)
  vi.resetModules()
  using _logger = vi.doMock('../../utils/logger', () => ({
    logger: {
      withTag() {
        return {
          warn: (...args: unknown[]) => warnings.push(args),
        }
      },
    },
  }))
  using _storage = vi.doMock(
    '../../utils/storage/floatingLauncherSetting',
    () => ({
      floatingLauncherSetting: {
        getValue: read,
        async setValue(value: FloatingPlacement) {
          writes.push(structuredClone(value))
          await write(value)
        },
      },
    }),
  )
  const { useFloatingLauncher } =
    await import('../../composables/useFloatingLauncher')
  let getRect = () => ({
    left: 948,
    top: 736,
  })
  // Only pointer capture and geometry are needed from the button in this harness.
  const button = vue.shallowRef({
    getBoundingClientRect() {
      return getRect()
    },
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
  } as unknown as HTMLButtonElement)
  const state = scope.run(() => useFloatingLauncher(button))

  expect.assert(state)
  getRect = () => ({
    left: Number(state.buttonStyle.value.left.slice(0, -2)),
    top: Number(state.buttonStyle.value.top.slice(0, -2)),
  })

  return {
    state,
    scope,
    window,
    writes,
    warnings,
  }
}

/**
 * Supplies the pointer fields consumed by the launcher without a browser runtime.
 *
 * @param x - Horizontal pointer position.
 * @param y - Vertical pointer position.
 * @returns A primary pointer event fixture.
 */
function pointer(x: number, y: number): PointerEvent {
  const event: Partial<PointerEvent> = {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: x,
    clientY: y,
    preventDefault() {},
  }

  return event as PointerEvent
}

test('dragged placements survive remounts on all four edges', async () => {
  for (const [x, y, edge] of [
    [8, 300, 'left'],
    [948, 300, 'right'],
    [400, 8, 'top'],
    [400, 748, 'bottom'],
  ] as const) {
    let saved: FloatingPlacement | null = null
    const launcher = await createLauncher(
      async () => saved,
      async value => {
        saved = value
      },
    )

    await vi.advanceTimersByTimeAsync(0)
    launcher.state.onPointerDown(pointer(948, 736))
    launcher.state.onPointerMove(pointer(x, y))
    expect(launcher.writes.length).toBe(0)
    launcher.state.onPointerUp(pointer(x, y))
    await vi.advanceTimersByTimeAsync(0)
    expect(structuredClone(saved)).toStrictEqual({ x, y, edge })
    launcher.scope.stop()

    const reloaded = await createLauncher(async () => saved)

    await vi.advanceTimersByTimeAsync(0)
    expect(reloaded.state.buttonStyle.value.left).toBe(`${x}px`)
    expect(reloaded.state.buttonStyle.value.top).toBe(`${y}px`)
    expect(reloaded.writes.length).toBe(0)
    reloaded.scope.stop()
  }
})

test('restoration uses the current viewport and preserves the saved edge after resize', async ({
  onTestFinished,
}) => {
  const launcher = await createLauncher(async () => ({
    edge: 'bottom',
    x: 900,
    y: 748,
  }))

  onTestFinished(() => launcher.scope.stop())
  launcher.window.innerWidth = 320
  launcher.window.innerHeight = 240
  await vue.nextTick()
  launcher.window.dispatchEvent(new Event('resize'))
  await vi.advanceTimersByTimeAsync(0)
  expect(launcher.state.buttonStyle.value.left).toBe('268px')
  expect(launcher.state.buttonStyle.value.top).toBe('188px')
  expect(launcher.writes.length).toBe(0)
})

test('missing or malformed stored placements keep the default and clicks do not save it', async () => {
  for (const saved of [
    null,
    [],
    {},
    { edge: 'invalid', x: 1, y: 2 },
    { edge: 'left', x: NaN, y: 2 },
    { edge: 'top', x: 1, y: Infinity },
    { edge: 'right', x: '8', y: 20 },
  ]) {
    const launcher = await createLauncher(async () => saved)

    await vi.advanceTimersByTimeAsync(0)
    expect(launcher.state.buttonStyle.value.left).toBe('948px')
    expect(launcher.state.buttonStyle.value.top).toBe('736px')
    launcher.state.onPointerDown(pointer(948, 736))
    launcher.state.onPointerUp(pointer(948, 736))
    await vi.advanceTimersByTimeAsync(0)
    expect(launcher.writes.length).toBe(0)
    launcher.scope.stop()
  }
})

test('a late storage read cannot overwrite a new drag or a disposed launcher', async () => {
  for (const dispose of [false, true]) {
    let resolveRead: (value: unknown) => void = () => {}
    const launcher = await createLauncher(
      () =>
        new Promise(resolve => {
          resolveRead = resolve
        }),
    )

    if (dispose) {
      launcher.scope.stop()
    } else {
      launcher.state.onPointerDown(pointer(948, 736))
      launcher.state.onPointerUp(pointer(8, 300))
    }

    resolveRead({ edge: 'top', x: 400, y: 8 })
    await vi.advanceTimersByTimeAsync(0)
    expect(launcher.state.buttonStyle.value.left).toBe(
      dispose ? '948px' : '8px',
    )
    expect(launcher.state.buttonStyle.value.top).toBe(
      dispose ? '736px' : '300px',
    )
    launcher.scope.stop()
  }
})

test('failed storage reads and writes leave dragging usable and later writes can succeed', async ({
  onTestFinished,
}) => {
  let shouldFail = true
  const launcher = await createLauncher(
    async () => {
      throw new Error('read failed')
    },
    async () => {
      if (shouldFail) {
        throw new Error('write failed')
      }
    },
  )

  onTestFinished(() => launcher.scope.stop())
  await vi.advanceTimersByTimeAsync(0)
  launcher.state.onPointerDown(pointer(948, 736))
  launcher.state.onPointerUp(pointer(8, 300))
  await vi.advanceTimersByTimeAsync(0)
  expect(launcher.warnings.length).toBe(2)
  shouldFail = false
  launcher.state.onPointerDown(pointer(8, 300))
  launcher.state.onPointerUp(pointer(400, 8))
  await vi.advanceTimersByTimeAsync(0)
  expect(launcher.writes.at(-1)).toStrictEqual({ edge: 'top', x: 400, y: 8 })
  expect(launcher.warnings.length).toBe(2)
})
