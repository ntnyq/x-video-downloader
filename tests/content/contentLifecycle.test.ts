import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root'
import {
  createPageVideos,
  getArticlePostId,
} from '../../entrypoints/content/pageVideos'
import { createDisposableShadowRootUi } from '../../entrypoints/content/shadowUi'
import { stubGlobals } from '../helpers/globals'

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: vi.fn(),
}))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

test('skips unrelated timestamps and malformed media links when locating a post', () => {
  const timestamp = (href: string) => ({
    closest: (selector: string) => (selector === 'a[href]' ? { href } : null),
  })
  const timestamps = [
    timestamp('https://x.com/home'),
    timestamp('https://x.com/author/status/123'),
  ]
  const links = [
    { href: 'https://[invalid/status/999/video/1' },
    { href: 'https://x.com/author/status/456/video/1' },
  ]
  const article = {
    querySelector: () => null,
    querySelectorAll(selector: string) {
      return selector === 'time' ? timestamps : links
    },
  } as unknown as Element

  expect(getArticlePostId(article)).toBe('123')
  timestamps.pop()
  expect(getArticlePostId(article)).toBe('456')
})

test('uses the current permalink on public post pages without a timestamp element', () => {
  const link = {
    href: 'https://x.com/FloodSocial/status/870042717589340160',
    closest: () => null,
  }
  const article = {
    querySelector: () => null,
    querySelectorAll(selector: string) {
      return selector.includes('aria-current') ? [link] : []
    },
  } as unknown as Element

  expect(getArticlePostId(article, '870042717589340160')).toBe(
    '870042717589340160',
  )
  expect(getArticlePostId(article, '123')).toBeUndefined()
  expect(getArticlePostId(article)).toBeUndefined()
})

/**
 * Creates a controllable WXT context with observable timers and invalidation callbacks.
 *
 * @returns The mock context, tracked resources, and helpers for timer execution and teardown.
 */
function createContext() {
  const invalidationCallbacks = new Set<() => void>()
  const ctx = {
    isInvalid: false,
    /**
     * Exposes the inverse of the simulated context's invalidation flag.
     *
     * @returns Whether the mock context can still schedule work.
     */
    get isValid(): boolean {
      return !ctx.isInvalid
    },
    options: { cssInjectionMode: 'ui' },
    /**
     * Tracks a teardown callback and exposes its unregister operation.
     *
     * @param callback - Cleanup registered by the code under test.
     * @returns A function that removes the callback from the tracked set.
     */
    onInvalidated(callback: () => void) {
      invalidationCallbacks.add(callback)

      return () => invalidationCallbacks.delete(callback)
    },
    /**
     * Accepts page event registration without installing real DOM listeners.
     */
    addEventListener() {},
    /**
     * Schedules a timer with the per-timer invalidation behavior of the WXT fixture.
     *
     * @param callback - Work to execute when the fixture flushes timers.
     * @param delay - Milliseconds to delay the callback.
     * @returns The fake timer identifier.
     */
    setTimeout(callback: () => void, delay: number) {
      const id = setTimeout(callback, delay)

      ctx.onInvalidated(() => clearTimeout(id))

      return id
    },
  }

  /**
   * Marks the simulated context invalid and invokes its registered cleanup callbacks.
   */
  function invalidate() {
    ctx.isInvalid = true

    for (const callback of invalidationCallbacks) {
      callback()
    }
  }

  return {
    ctx,
    invalidationCallbacks,
    invalidate,
  }
}

/**
 * Creates an isolated page harness for testing content-script capture and scans.
 *
 * @param href - Initial X route exposed by the simulated location.
 * @param metadata - Values supplied by the stubbed document metadata lookup.
 * @returns The page script and controls for driving its lifecycle in tests.
 */
function createPageHarness(
  href = 'https://x.com/home',
  metadata = new Map<string, string>(),
) {
  const harness = createContext()
  /**
   * Provides an inert mutation callback until the observer fixture is constructed.
   */
  let mutationCallback = () => {}
  let disconnected = false
  const location = { href, origin: 'https://x.com' }

  stubGlobals({
    window: {
      /**
       * Accepts capture replay messages without dispatching them in the DOM fixture.
       */
      postMessage() {},
      setTimeout,
      clearTimeout,
    },
    document: {
      body: {},
      head: {
        querySelector(selector: string) {
          const content = metadata.get(selector)

          return content === undefined ? null : { content }
        },
      },
      /**
       * Simulates a page with no timeline articles or video elements.
       *
       * @returns An empty element list.
       */
      querySelectorAll: () => [],
    },
    location,
    MutationObserver: class {
      /**
       * Captures the mutation observer callback for explicit test delivery.
       *
       * @param callback - Scan scheduler registered by the page-video controller.
       */
      constructor(callback: () => void) {
        mutationCallback = callback
      }
      /**
       * Accepts observation setup without attaching to a real document.
       */
      observe() {}
      /**
       * Records that the page-video controller disconnected its observer.
       */
      disconnect() {
        disconnected = true
      }
    },
  })
  const videos = createPageVideos(
    harness.ctx as unknown as Parameters<typeof createPageVideos>[0],
  )

  return {
    ...harness,
    location,
    videos,
    mutate: () => mutationCallback(),
    isDisconnected: () => disconnected,
  }
}

test('shows and opens a standalone broadcast replay from the page metadata before playback', () => {
  const id = '2ZBKOYylEAJRgV'
  const playlist =
    'https://prod-fastly-p.video.pscp.tv/replay/master.m3u8?source=example'
  const state = 'meta[name="twitter:string:broadcast_state"]'
  const source = 'meta[property="og:video:secure_url"]'
  const metadata = new Map([
    ['meta[name="twitter:text:broadcast_id"]', id],
    ['meta[name="twitter:text:broadcast_title"]', 'A broadcast replay'],
    ['meta[name="twitter:text:broadcaster_username"]', 'streamer'],
    [state, 'ENDED'],
    [source, playlist],
  ])
  const { location, videos } = createPageHarness(
    `https://x.com/i/broadcasts/${id}`,
    metadata,
  )

  videos.scan()
  const [post] = videos.snapshot.value.posts

  expect.assert(post)
  expect(post.broadcastId).toBe(id)
  expect(post.text).toBe('A broadcast replay')
  expect(post.author).toBe('streamer')
  expect(videos.getReplay(id)?.playlist).toBe(playlist)

  metadata.set(state, 'RUNNING')
  expect(videos.getReplay(id)).toBeUndefined()
  expect(videos.snapshot.value.posts.length).toBe(0)

  metadata.set(state, 'ENDED')
  metadata.set(
    source,
    'https://prod-fastly-p.video.pscp.tv.example/replay.m3u8',
  )
  expect(videos.getReplay(id)).toBeUndefined()
  expect(videos.snapshot.value.posts.length).toBe(0)

  metadata.set('meta[property="og:video:url"]', playlist)
  expect(videos.getReplay(id)?.playlist).toBe(playlist)

  metadata.set(source, playlist)
  location.href = 'https://x.com/i/broadcasts/DifferentBroadcast'
  expect(videos.getReplay(id)).toBeUndefined()
  expect(videos.snapshot.value.posts.length).toBe(0)
})

test('repeated scans keep cleanup bounded and cancel pending work on invalidation', () => {
  const harness = createPageHarness()
  const { videos } = harness
  let scans = 0

  videos.observe(() => scans++)
  expect(vi.getTimerCount(), 'initial scan cancels the replay timer').toBe(0)
  const initialCallbacks = harness.invalidationCallbacks.size

  for (let index = 0; index < 100; index++) {
    harness.mutate()
    harness.mutate()
    expect(vi.getTimerCount()).toBe(1)
    vi.runOnlyPendingTimers()
  }

  expect(scans).toBe(101)
  expect(harness.invalidationCallbacks.size).toBe(initialCallbacks)

  harness.mutate()
  videos.scan()
  expect(vi.getTimerCount(), 'manual scan cancels queued work').toBe(0)
  harness.mutate()
  harness.invalidate()
  expect(vi.getTimerCount()).toBe(0)
  expect(harness.isDisconnected()).toBe(true)
  vi.runOnlyPendingTimers()
  harness.mutate()
  videos.scan()
  expect(vi.getTimerCount()).toBe(0)
  expect(scans).toBe(102)
})

test('removed shadow UIs release callbacks while live UIs still invalidate', async () => {
  const harness = createContext()
  let removals = 0
  let shouldFail = false

  vi.mocked(createShadowRootUi).mockImplementation(async (ctx, options) => {
    expect(ctx.options?.cssInjectionMode).toBe('ui')
    const remove = () => options.onRemove?.(undefined)

    ctx.onInvalidated(remove)

    if (shouldFail) {
      throw new Error('UI creation failed')
    }

    const ui = { remove }

    return ui as Awaited<ReturnType<typeof createShadowRootUi>>
  })
  /**
   * Creates a disposable UI whose teardown increments the test's removal counter.
   *
   * @returns A promise resolving to the disposable mock UI.
   * @throws When the configured mock factory fails.
   */
  const createUi = () =>
    createDisposableShadowRootUi(
      harness.ctx as unknown as Parameters<
        typeof createDisposableShadowRootUi
      >[0],
      {
        name: 'test-shadow-ui',
        position: 'inline',
        onMount: () => undefined,
        /**
         * Counts UI removals observed by the fixture.
         *
         * @returns The removal count before this callback increments it.
         */
        onRemove: () => removals++,
      },
    )

  for (let index = 0; index < 100; index++) {
    const ui = await createUi()

    expect(harness.invalidationCallbacks.size).toBe(1)
    ui.remove()
    expect(harness.invalidationCallbacks.size).toBe(0)
  }

  expect(removals).toBe(100)

  shouldFail = true
  await expect(createUi()).rejects.toThrow(/UI creation failed/)
  expect(harness.invalidationCallbacks.size).toBe(0)
  shouldFail = false
  await createUi()
  await createUi()
  harness.invalidate()
  expect(removals).toBe(102)
  expect(harness.invalidationCallbacks.size).toBe(0)
})
