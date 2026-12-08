import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { shallowRef } from 'vue'
import { stubGlobals } from '../helpers/globals'
import { defineContentScript } from '../helpers/wxt'
import type { ContentScriptContext } from '#imports'

vi.mock('../../entrypoints/content/App.vue', () => ({
  default: './App.vue',
}))
vi.mock('../../components/video/InlineDownloadButton.vue', () => ({
  default: '~/components/video/InlineDownloadButton.vue',
}))
vi.mock('../../components/video/ToolbarDownloadButton.vue', () => ({
  default: '~/components/video/ToolbarDownloadButton.vue',
}))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

/**
 * Subset of shadow UI creation options observed by the lifecycle fixture.
 */
interface UiOptions {
  /**
   * Shadow host name distinguishing the panel from per-post controls.
   */
  name: string
  /**
   * Native element targeted by this UI.
   */
  anchor: unknown
  /**
   * Placement relative to the native anchor.
   */
  append?: string
  /**
   * Host styling applied outside the component's shadow root.
   */
  css?: string
  /**
   * Events stopped at the shadow boundary.
   */
  isolateEvents: string[]
  /**
   * Vue mounting callback supplied by the real content script.
   */
  onMount: (container: { lang?: string }) => { unmount: () => void }
  /**
   * Vue teardown callback supplied by the real content script.
   */
  onRemove?: (app: { unmount: () => void } | undefined) => void
}

/**
 * Executes the actual content entrypoint with a native-action-row and storage fixture.
 *
 * @param useNewUi - Stored preference enabling the toolbar icon.
 * @param deferFirstControl - Whether to hold the first inline mount pending for lifecycle assertions.
 * @param position - Stored icon placement, including deliberately invalid fixture values.
 */
async function createContent(
  useNewUi = false,
  deferFirstControl = false,
  position: unknown = 'actionRow',
) {
  const attached = new Set<unknown>()
  const rendered: string[] = []
  const created: { options: UiOptions; mounted: boolean; removed: boolean }[] =
    []
  const invalidation = new Set<() => void>()
  const gate = Promise.withResolvers<void>()
  let deferred = deferFirstControl
  let actions = {}
  let postId = '123'
  let scan = () => {}
  let extensionId: string | undefined = 'test'
  let changeSetting = (_value: boolean) => {}
  let changePosition = (_value: unknown) => {}
  const headerRow = { style: { display: 'flex', flexDirection: 'row' } }
  let menu: ReturnType<typeof createMenu> | undefined
  const article = {
    isConnected: true,
    querySelectorAll() {
      return [createMenu(true), ...(menu ? [menu] : [])]
    },
    querySelector(selector: string) {
      if (selector.startsWith('[data-testid="reply"]')) {
        return {
          closest: () => actions,
        }
      }

      if (selector === 'x-video-download-button') {
        return attached.size ? {} : null
      }

      return {}
    },
  }

  /**
   * Models More controls inside column wrappers, including a quoted-post decoy.
   */
  function createMenu(isQuoted = false) {
    const control = {
      parentElement: {
        parentElement: headerRow,
        style: { display: 'flex', flexDirection: 'column' },
      },
      closest(selector: string): unknown {
        if (selector === 'article') {
          return article
        }

        if (selector === 'button, [role="button"]') {
          return control
        }

        return isQuoted ? {} : null
      },
    }

    return control
  }

  menu = createMenu()
  const ctx = {
    isInvalid: false,
    addEventListener() {},
    onInvalidated(callback: () => void) {
      invalidation.add(callback)

      return () => invalidation.delete(callback)
    },
  }

  stubGlobals({
    document: {
      body: {},
      querySelectorAll: () => (article.isConnected ? [article] : []),
    },
    window: {},
    getComputedStyle: (element: { style: unknown }) => element.style,
    i18n: { t: (key: string) => key },
  })
  vi.resetModules()
  using _vue = vi.doMock('vue', () => ({
    shallowRef,
    h(component: string) {
      rendered.push(component)

      return {}
    },
    createApp(options: { render: () => unknown }) {
      return {
        mount: () => options.render(),
        unmount() {},
      }
    },
  }))
  using _imports = vi.doMock('#imports', () => ({
    defineContentScript,
    browser: {
      runtime: {
        get id() {
          return extensionId
        },
        onMessage: {
          addListener() {},
          removeListener() {
            if (!extensionId) {
              throw new Error('Extension context invalidated.')
            }
          },
        },
      },
    },
  }))
  using _preferences = vi.doMock(
    '../../utils/storage/downloadPreferences',
    () => ({
      downloadButtonPositionSetting: {
        getValue: async () => position,
        watch(callback: (value: unknown) => void) {
          changePosition = callback

          return () => {
            changePosition = () => {}
          }
        },
      },
      newUiSetting: {
        getValue: async () => useNewUi,
        watch(callback: (value: boolean) => void) {
          changeSetting = callback

          return () => {
            if (!extensionId) {
              throw new Error('Extension context invalidated.')
            }

            changeSetting = () => {}
          }
        },
      },
    }),
  )
  using _pageVideos = vi.doMock('../../entrypoints/content/pageVideos', () => ({
    createPageVideos() {
      return {
        snapshot: shallowRef({ posts: [] }),
        getArticleVideoId: () => postId,
        requestReplay() {},
        scan: () => scan(),
        observe(callback: () => void) {
          scan = callback
          scan()
        },
      }
    },
  }))
  using _shadow = vi.doMock('../../entrypoints/content/shadowUi', () => ({
    async createDisposableShadowRootUi(_context: unknown, options: UiOptions) {
      const record = { options, mounted: false, removed: false }

      created.push(record)

      if (options.name === 'x-video-download-button' && deferred) {
        deferred = false
        await gate.promise
      }

      let app: { unmount: () => void } | undefined
      const ui = {
        shadowHost: { style: {} },
        mount() {
          record.mounted = true

          if (options.name === 'x-video-download-button') {
            attached.add(ui)
          }

          app = options.onMount({})
        },
        remove() {
          record.removed = true
          attached.delete(ui)
          options.onRemove?.(app)
        },
      }

      ctx.onInvalidated(ui.remove)

      return ui
    },
  }))
  const { default: content } = await import('../../entrypoints/content')

  await content.main(ctx as unknown as ContentScriptContext)
  await vi.advanceTimersByTimeAsync(0)

  return {
    created,
    rendered,
    attached,
    get actions() {
      return actions
    },
    get menuAnchor() {
      return menu?.parentElement
    },
    changePosition: (value: unknown) => changePosition(value),
    replaceMenu(isPresent = true) {
      menu = isPresent ? createMenu() : undefined
      scan()
    },
    changeUi: (value: boolean) => changeSetting(value),
    releaseControl: () => gate.resolve(),
    replacePost(id: string) {
      postId = id
      scan()
    },
    replaceActions() {
      actions = {}
      scan()
    },
    stop(extensionReloaded = false) {
      ctx.isInvalid = true

      if (extensionReloaded) {
        extensionId = undefined
      }

      for (const callback of invalidation) {
        callback()
      }
    },
  }
}

test('reloading the extension detaches its old panel even after the runtime goes away', async () => {
  const content = await createContent()

  expect(() => content.stop(true)).not.toThrow()
  expect(content.created[0]?.removed).toBe(true)
  expect(content.attached.size).toBe(0)
})

test('the legacy post control stays below the native action row by default', async ({
  onTestFinished,
}) => {
  const content = await createContent()

  onTestFinished(() => content.stop())
  const control = content.created[1]

  expect(control?.options.anchor).toBe(content.actions)
  expect(control?.options.append).toBe('after')
  expect(content.rendered).toContain(
    '~/components/video/InlineDownloadButton.vue',
  )
})

test('the opted-in icon is appended inside the action row and isolates double-clicks', async ({
  onTestFinished,
}) => {
  const content = await createContent(true)

  onTestFinished(() => content.stop())
  const control = content.created[1]

  expect(control?.options.anchor).toBe(content.actions)
  expect(control?.options.append).toBe('last')
  expect(control?.options.isolateEvents).toContain('dblclick')
  expect(content.rendered).toContain(
    '~/components/video/ToolbarDownloadButton.vue',
  )
})

test('changing the setting remounts exactly one control and replaced action rows get a new anchor', async ({
  onTestFinished,
}) => {
  const content = await createContent()

  onTestFinished(() => content.stop())
  content.changeUi(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[1]?.removed).toBe(true)
  expect(content.created[2]?.options.append).toBe('last')
  expect(content.attached.size).toBe(1)
  content.replaceActions()
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[2]?.removed).toBe(true)
  expect(content.created[3]?.options.anchor).toBe(content.actions)
  content.changeUi(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[4]?.options.append).toBe('after')
  expect(content.attached.size).toBe(1)
})

test('an old pending mount is discarded when the UI setting changes', async ({
  onTestFinished,
}) => {
  const content = await createContent(false, true)

  onTestFinished(() => content.stop())
  expect(content.attached.size).toBe(0)
  content.changeUi(true)
  content.releaseControl()
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[1]?.mounted).toBe(false)
  expect(content.created[1]?.removed).toBe(true)
  expect(content.created[2]?.options.append).toBe('last')
  expect(content.attached.size).toBe(1)
})

test('mounts the new post control when a pending article is recycled', async ({
  onTestFinished,
}) => {
  const content = await createContent(false, true)

  onTestFinished(() => content.stop())
  content.replacePost('456')
  expect(content.created.length).toBe(2)
  content.releaseControl()
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[1]?.mounted).toBe(false)
  expect(content.created[1]?.removed).toBe(true)
  expect(content.created[2]?.mounted).toBe(true)
  expect(content.attached.size).toBe(1)
})

test('the header option places the icon before the owning More wrapper with space and isolated double-clicks', async ({
  onTestFinished,
}) => {
  const content = await createContent(true, false, 'postHeader')

  onTestFinished(() => content.stop())
  const control = content.created[1]

  expect(control?.options.anchor).toBe(content.menuAnchor)
  expect(control?.options.append).toBe('before')
  expect(control?.options.css ?? '').toMatch(/margin-inline-end: 8px/)
  expect(control?.options.isolateEvents).toContain('dblclick')
  expect(content.rendered).toContain(
    '~/components/video/ToolbarDownloadButton.vue',
  )
})

test('switching icon positions moves exactly one control and preserves the choice across legacy mode', async ({
  onTestFinished,
}) => {
  const content = await createContent(true)

  onTestFinished(() => content.stop())

  content.changePosition('postHeader')
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[1]?.removed).toBe(true)
  expect(content.created[2]?.options.anchor).toBe(content.menuAnchor)
  expect(content.attached.size).toBe(1)

  content.changeUi(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[3]?.options.anchor).toBe(content.actions)
  expect(content.created[3]?.options.append).toBe('after')

  content.changeUi(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[4]?.options.anchor).toBe(content.menuAnchor)
  expect(content.attached.size).toBe(1)

  content.changePosition('invalid')
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[5]?.options.anchor).toBe(content.actions)
  expect(content.created[5]?.options.append).toBe('last')
})

test('replaced or missing More controls remount without targeting quoted menus', async ({
  onTestFinished,
}) => {
  const content = await createContent(true, false, 'postHeader')

  onTestFinished(() => content.stop())

  content.replaceMenu()
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[1]?.removed).toBe(true)
  expect(content.created[2]?.options.anchor).toBe(content.menuAnchor)

  content.replaceMenu(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[3]?.options.anchor).toBe(content.actions)
  expect(content.created[3]?.options.append).toBe('last')

  content.replaceMenu()
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[4]?.options.anchor).toBe(content.menuAnchor)
  expect(content.attached.size).toBe(1)
})

test('a position change discards an older pending mount', async ({
  onTestFinished,
}) => {
  const content = await createContent(true, true)

  onTestFinished(() => content.stop())

  content.changePosition('postHeader')
  content.releaseControl()
  await vi.advanceTimersByTimeAsync(0)
  expect(content.created[1]?.mounted).toBe(false)
  expect(content.created[1]?.removed).toBe(true)
  expect(content.created[2]?.options.anchor).toBe(content.menuAnchor)
  expect(content.attached.size).toBe(1)
})
