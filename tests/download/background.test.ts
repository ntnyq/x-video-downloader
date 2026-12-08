import { expect, test, vi } from 'vitest'
import * as requests from '../../utils/download/requests'
import { isRecord } from '../../utils/isRecord'
import { defineBackground } from '../helpers/wxt'

/**
 * Representative video request with a large post ID kept as a string.
 */
const request = {
  type: 'download-video',
  postId: '2105974296740811141',
  mediaIndex: 2,
  url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/sample.mp4',
}
/**
 * Mock extension URL used to identify popup-originated requests.
 */
const popupUrl = 'chrome-extension://test/popup.html'
/**
 * Captured replay returned by the simulated X content script.
 */
const replay = {
  post: {
    id: 'broadcast-replay123',
    broadcastId: 'replay123',
    text: '',
    media: [],
  },
  playlist: 'https://video.twimg.com/replay/source.m3u8',
}

/**
 * Sender metadata supplied to the background listener in tests.
 */
type Sender = {
  /**
   * Extension identifier supplied to the simulated message listener.
   */
  id: string
  /**
   * Popup or content-script URL supplied by the simulated sender.
   */
  url: string
  /**
   * Optional tab marker used to simulate a content-script sender.
   */
  tab?: object
}
/**
 * Background message listener signature exercised by the mock runtime.
 */
type Listener = (
  message: unknown,
  sender: Sender,
  respond: (value: unknown) => void,
) => unknown
/**
 * Installation event fields needed to exercise welcome and upgrade navigation.
 */
type InstalledDetails = {
  reason: string
  previousVersion?: string
}
/**
 * Minimal native download event used to signal that a transfer resumed.
 */
type DownloadDelta = { id: number; state?: { current: 'in_progress' } }

/**
 * Runs the background entrypoint against in-memory browser and storage adapters.
 *
 * @param shouldFail - Whether native download attempts should simulate user cancellation.
 * @param isDevelopment - Whether the background is running in WXT development mode.
 * @param gifDownloadFormat - Stored output format supplied by the simulated settings reader.
 * @returns Recorded download options and a helper for sending runtime messages.
 * @throws When the entrypoint cannot be loaded or requests an unexpected dependency.
 */
async function createBackground(
  shouldFail = false,
  isDevelopment = false,
  gifDownloadFormat: 'gif' | 'mp4' = 'mp4',
) {
  const calls: unknown[] = []
  const openedUrls: string[] = []
  const warnings: unknown[][] = []
  const session = new Map<string, unknown>()
  let listener: Listener | undefined
  let installedListener:
    | ((details: InstalledDetails) => Promise<void>)
    | undefined
  const changedListeners = new Set<(delta: DownloadDelta) => void>()
  let erasedListener: ((id: number) => void) | undefined
  let nextId = 42
  const items = new Map<
    number,
    {
      id: number
      url: string
      byExtensionId?: string
      state: 'in_progress' | 'complete' | 'interrupted'
      bytesReceived: number
      totalBytes: number
      paused?: boolean
      error?: string
    }
  >()
  const browser = {
    runtime: {
      id: 'test',
      /**
       * Resolves extension page URLs for navigation tests.
       *
       * @returns An absolute URL in the test extension.
       */
      getURL: (path: string) => `chrome-extension://test${path}`,
      getManifest() {
        return {
          version: '0.0.3',
        }
      },
      /**
       * Records settings navigation or simulates a browser API failure.
       */
      async openOptionsPage() {
        if (shouldFail) {
          throw new Error('OPTIONS_FAILED')
        }

        calls.push('open-settings')
      },
      onMessage: {
        /**
         * Captures the background message listener for test-driven message delivery.
         *
         * @param callback - Listener registered by the background entrypoint.
         */
        addListener(callback: Listener) {
          listener = callback
        },
      },
      onInstalled: {
        /**
         * Captures the listener for installation and update lifecycle tests.
         */
        addListener(callback: (details: InstalledDetails) => Promise<void>) {
          installedListener = callback
        },
      },
    },
    tabs: {
      onRemoved: { addListener() {} },
      async query() {
        return [{ id: 7, url: 'https://x.com/home' }]
      },
      async sendMessage(
        tabId: number,
        message: { type: string; broadcastId: string },
        options: { frameId: number },
      ) {
        if (
          tabId === 7
          && message.type === 'get-captured-broadcast-replay'
          && message.broadcastId === replay.post.broadcastId
          && options.frameId === 0
        ) {
          return replay
        }
      },
      async create({ url }: { url: string }) {
        if (shouldFail) {
          throw new Error('TAB_FAILED')
        }

        openedUrls.push(url)

        return {
          id: 8,
        }
      },
      async update(_id: number, { url }: { url: string }) {
        openedUrls.push(url)
      },
      async remove() {},
    },
    storage: {
      session: {
        async get(key: string) {
          return {
            [key]: session.get(key),
          }
        },
        async set(items: Record<string, unknown>) {
          for (const [key, value] of Object.entries(items)) {
            session.set(key, value)
          }
        },
        async remove(key: string) {
          session.delete(key)
        },
      },
    },
    commands: {
      onCommand: {
        /**
         * Ignores command listeners because keyboard shortcuts are outside these message tests.
         */
        addListener() {},
      },
    },
    downloads: {
      onChanged: {
        addListener(callback: (delta: DownloadDelta) => void) {
          changedListeners.add(callback)
        },
        removeListener(callback: (delta: DownloadDelta) => void) {
          changedListeners.delete(callback)
        },
      },
      onErased: {
        addListener(callback: (id: number) => void) {
          erasedListener = callback
        },
      },
      async pause(id: number) {
        const item = items.get(id)

        if (item) {
          item.paused = true
        }
      },
      async resume(id: number) {
        const item = items.get(id)

        if (item) {
          item.paused = false
        }
      },
      /**
       * Simulates the absence of previously recorded browser downloads.
       *
       * @returns A promise resolving to an empty native-download list.
       */
      async search({ id }: { id: number }) {
        return items.has(id) ? [items.get(id)] : []
      },
      /**
       * Accepts cancellation without a native browser in this harness.
       *
       * @returns A resolved cancellation promise.
       */
      async cancel(id: number) {
        const item = items.get(id)

        if (item) {
          item.state = 'interrupted'
          item.error = 'USER_CANCELED'
        }
      },
      /**
       * Records native download options and simulates browser acceptance or cancellation.
       *
       * @param options - Options passed to the mocked downloads API.
       * @param options.url - Original URL reported by the native download item.
       * @returns The fixed browser download identifier 42.
       * @throws With USER_CANCELED when this harness is configured to reject downloads.
       */
      async download(options: { url: string }) {
        calls.push(options)

        if (shouldFail) {
          throw new Error('USER_CANCELED')
        }

        const id = nextId++

        items.set(id, {
          id,
          url: options.url,
          byExtensionId: browser.runtime.id,
          state: 'in_progress',
          bytesReceived: 0,
          totalBytes: 100,
        })

        return id
      },
    },
  }

  vi.resetModules()
  vi.stubEnv('DEV', isDevelopment)
  using _imports = vi.doMock('#imports', () => ({
    browser,
    defineBackground,
  }))
  using _logger = vi.doMock('../../utils/logger', () => ({
    logger: {
      withTag() {
        return {
          warn: (...args: unknown[]) => warnings.push(args),
        }
      },
    },
  }))
  using _preferences = vi.doMock(
    '../../utils/storage/downloadPreferences',
    () => ({
      async getDownloadPreferences() {
        return {
          concurrency: 1,
          saveAs: false,
          filenameTemplate: 'X-{postId}-{index}',
          gifDownloadFormat,
        }
      },
      concurrencySetting: { watch() {} },
    }),
  )
  using _records = vi.doMock('../../utils/storage/downloadRecords', () => ({
    downloadRecords: { getValue: async () => [], setValue: async () => {} },
  }))

  const { default: background } = await import('../../entrypoints/background')

  background.main()

  /**
   * Delivers a message to the captured runtime listener and waits for its response.
   *
   * @param message - Payload to deliver to the background entrypoint.
   * @param sender - Simulated browser sender metadata.
   * @returns A promise resolving with the listener's response payload.
   */
  function send(message: unknown, sender: Sender) {
    return new Promise<unknown>(resolve => {
      if (listener?.(message, sender, resolve) !== true) {
        resolve(undefined)
      }
    })
  }

  return {
    calls,
    openedUrls,
    warnings,
    installed: (details: InstalledDetails) => installedListener?.(details),
    send,
    items,
    browser,
    changed(id: number, state?: DownloadDelta['state']) {
      for (const listener of changedListeners) {
        listener({ id, state })
      }
    },
    erased: (id: number) => erasedListener?.(id),
  }
}

test('rejects controls when a stored native ID belongs to another browser download', async () => {
  const background = await createBackground()
  const sender = { id: 'test', url: popupUrl }

  await background.send(request, sender)

  const item = background.items.get(42)!

  delete item.byExtensionId
  const result = await background.send(
    { type: 'download-action', downloadId: 42, action: 'cancel' },
    sender,
  )

  expect(isRecord(result) && result['error']).toBe('finishedDownload')
  expect(item.state).toBe('in_progress')
})

test('waits for Firefox resume to start without waiting for transfer completion', async () => {
  const background = await createBackground()
  const sender = { id: 'test', url: popupUrl }
  const requested = Promise.withResolvers<void>()
  const completed = Promise.withResolvers<void>()

  await background.send(request, sender)

  const item = background.items.get(42)!

  item.paused = true
  item.state = 'interrupted'
  item.error = 'USER_CANCELED'
  const resume = vi
    .spyOn(background.browser.downloads, 'resume')
    .mockImplementation(() => {
      requested.resolve()

      return completed.promise
    })

  const response = background.send(
    { type: 'download-action', downloadId: 42, action: 'resume' },
    sender,
  )

  await Promise.race([requested.promise, response])
  expect(resume).toHaveBeenCalledTimes(1)
  item.state = 'in_progress'
  item.paused = false
  delete item.error
  background.changed(42, { current: 'in_progress' })

  try {
    const result = await response

    expect(isRecord(result) && result['ok']).toBe(true)
  } finally {
    completed.resolve()
  }
})

test('opens a replay task only for an ID captured on the source tab', async () => {
  const background = await createBackground()
  const sender = { id: 'test', url: 'https://x.com/home', tab: { id: 7 } }
  const kind = 'open-broadcast-replay-v1'

  await background.send(
    { type: kind, broadcastId: 'other', playlist: replay.playlist },
    sender,
  )
  await background.send(
    { type: kind, broadcastId: 'replay123' },
    { ...sender, id: 'other' },
  )
  expect(background.openedUrls).toStrictEqual([])

  await background.send({ type: kind, broadcastId: 'replay123' }, sender)
  expect(background.openedUrls).toStrictEqual([
    'chrome-extension://test/replay.html#7/replay123',
  ])
  expect(background.calls).toStrictEqual([])
})

test('a popup hosted in a tab still opens the replay from the active X tab', async () => {
  const background = await createBackground()

  await background.send(
    { type: 'open-broadcast-replay-v1', broadcastId: 'replay123' },
    { id: 'test', url: popupUrl, tab: { id: 8 } },
  )

  expect(background.openedUrls).toStrictEqual([
    'chrome-extension://test/replay.html#7/replay123',
  ])
})

test('returns captured playlist data only to the matching extension task page', async () => {
  const background = await createBackground()
  const type = 'get-broadcast-replay-v1'

  const unauthorized = await background.send(
    { type },
    { id: 'test', url: popupUrl },
  )

  expect(isRecord(unauthorized) && unauthorized['ok']).toBe(false)

  const result = await background.send(
    { type, broadcastId: 'other' },
    {
      id: 'test',
      url: 'chrome-extension://test/replay.html#7/replay123',
    },
  )

  expect(isRecord(result) && result['ok']).toBe(true)
  expect(isRecord(result) && result['replay']).toStrictEqual(replay)
})

test('first installation opens the welcome page only', async () => {
  const background = await createBackground()

  await background.installed({ reason: 'install' })
  expect(background.openedUrls).toStrictEqual([
    'chrome-extension://test/welcome.html',
  ])
})

test('version updates open the bundled changelog, including skipped releases', async () => {
  for (const previousVersion of ['0.0.1', '0.0.2', undefined]) {
    const background = await createBackground()

    await background.installed({ reason: 'update', previousVersion })
    expect(background.openedUrls).toStrictEqual([
      'chrome-extension://test/changelog.html',
    ])
  }
})

test('same-version reloads, browser updates and development updates do not open release notes', async () => {
  const background = await createBackground()

  await background.installed({ reason: 'update', previousVersion: '0.0.3' })
  await background.installed({ reason: 'chrome_update' })
  await background.installed({ reason: 'shared_module_update' })
  expect(background.openedUrls).toStrictEqual([])

  const development = await createBackground(false, true)

  await development.installed({ reason: 'update', previousVersion: '0.0.2' })
  expect(development.openedUrls).toStrictEqual([])
})

test('failed introduction tabs are logged without rejecting the installation listener', async () => {
  for (const reason of ['install', 'update']) {
    const background = await createBackground(true)

    await background.installed({ reason, previousVersion: '0.0.2' })
    expect(background.openedUrls).toStrictEqual([])
    expect(background.warnings.length).toBe(1)
    expect(background.warnings[0]?.[0]).toBe(
      'Could not open the extension introduction page',
    )
    expect(String(background.warnings[0]?.[1])).toBe('Error: TAB_FAILED')
  }
})

test('background starts downloads with chosen quality, stable filename and saved preference', async () => {
  const background = await createBackground()
  const result = await background.send(request, { id: 'test', url: popupUrl })

  expect(JSON.stringify(result)).toBe(
    JSON.stringify({ ok: true, downloadId: 42 }),
  )
  expect(JSON.stringify(background.calls[0])).toBe(
    JSON.stringify({
      url: request.url,
      filename: 'X-2105974296740811141-2.mp4',
      conflictAction: 'uniquify',
      saveAs: false,
    }),
  )
})

test('background returns browser failures to the content script', async () => {
  const background = await createBackground(true)
  const result = await background.send(request, {
    id: 'test',
    url: 'https://x.com/home',
    tab: {},
  })

  expect(JSON.stringify(result)).toBe(
    JSON.stringify({ ok: false, error: 'USER_CANCELED' }),
  )
})

test('keeps X animated GIF downloads on the native MP4 queue by default', async () => {
  const background = await createBackground()
  const result = await background.send(
    { ...request, kind: 'animated_gif' },
    { id: 'test', url: popupUrl },
  )

  expect(JSON.stringify(result)).toBe(
    JSON.stringify({ ok: true, downloadId: 42 }),
  )
  expect(background.openedUrls).toStrictEqual([])
})

test('groups X GIFs in one tab and queues ordinary and unclassified videos in input order', async () => {
  const background = await createBackground(false, false, 'gif')
  const gif = { ...request, kind: 'animated_gif' }
  const video = { ...request, postId: '456', kind: 'video' }
  const nextGif = { ...gif, mediaIndex: 3 }
  const unclassified = { ...request, postId: '789' }
  const response = await background.send(
    { type: 'download-videos', requests: [gif, video, nextGif, unclassified] },
    { id: 'test', url: popupUrl },
  )
  const gifPage = 'chrome-extension://test/gif.html'

  expect(background.openedUrls).toStrictEqual(['about:blank', gifPage])
  expect(background.calls.length).toBe(1)
  expect.assert(isRecord(response) && Array.isArray(response['results']))
  expect(
    JSON.stringify(
      response['results'].map(entry => [
        entry.mediaIndex,
        entry.result.conversion ?? 'mp4',
      ]),
    ),
  ).toBe(
    JSON.stringify([
      [2, 'gif'],
      [2, 'mp4'],
      [3, 'gif'],
      [2, 'mp4'],
    ]),
  )

  const message = { type: 'get-gif-job' }
  const wrongPage = await background.send(message, {
    id: 'test',
    url: popupUrl,
    tab: { id: 8 },
  })
  const wrongTab = await background.send(message, {
    id: 'test',
    url: gifPage,
    tab: { id: 9 },
  })
  const conversion = await background.send(message, {
    id: 'test',
    url: gifPage,
    tab: { id: 8 },
  })

  expect(isRecord(wrongPage) && wrongPage['error']).toBe('invalidSender')
  expect(isRecord(wrongTab) && wrongTab['job']).toBeUndefined()
  expect(JSON.stringify(isRecord(conversion) && conversion['job'])).toBe(
    JSON.stringify({
      requests: [
        requests.normalizeDownloadRequest(gif),
        requests.normalizeDownloadRequest(nextGif),
      ],
      filenameTemplate: 'X-{postId}-{index}',
      saveAs: false,
    }),
  )
})

test('background never starts a download for untrusted senders or URLs', async () => {
  const background = await createBackground()

  await background.send(request, { id: 'other', url: popupUrl })
  await background.send(
    { ...request, url: 'https://example.com/video.mp4' },
    { id: 'test', url: popupUrl },
  )
  expect(background.calls.length).toBe(0)
})

test('opens settings for this extension on X while rejecting untrusted senders', async () => {
  const background = await createBackground()
  const message = { type: 'open-settings' }
  const result = await background.send(message, {
    id: 'test',
    url: 'https://x.com/home',
    tab: {},
  })

  expect(JSON.stringify(result)).toBe(JSON.stringify({ ok: true }))
  expect(background.calls).toStrictEqual(['open-settings'])

  for (const sender of [
    { id: 'other', url: 'https://x.com/home', tab: {} },
    { id: 'test', url: 'https://example.com/', tab: {} },
  ]) {
    const rejected = await background.send(message, sender)

    expect(JSON.stringify(rejected)).toBe(
      JSON.stringify({ ok: false, error: 'invalidSender' }),
    )
  }

  expect(background.calls.length).toBe(1)
})

test('reports a settings navigation failure to the requesting panel', async () => {
  const background = await createBackground(true)
  const result = await background.send(
    { type: 'open-settings' },
    { id: 'test', url: 'https://x.com/home', tab: {} },
  )

  expect(JSON.stringify(result)).toBe(
    JSON.stringify({ ok: false, error: 'OPTIONS_FAILED' }),
  )
})

test('background advances cross-post queues from native completion and erased events', async () => {
  const background = await createBackground()
  const sender = { id: 'test', url: popupUrl }

  await background.send(
    {
      type: 'download-videos',
      requests: [
        request,
        { ...request, postId: '456' },
        { ...request, postId: '789' },
      ],
    },
    sender,
  )
  expect(background.calls.length).toBe(1)
  background.items.get(42)!.state = 'complete'
  background.changed(42)
  await background.send({ type: 'get-downloads' }, sender)
  expect(background.calls.length).toBe(2)
  background.items.delete(43)
  background.erased(43)
  await background.send({ type: 'get-downloads' }, sender)
  expect(background.calls.length).toBe(3)
})

test('validates management payloads and repeat confirmation before native effects', async () => {
  const background = await createBackground()
  const sender = { id: 'test', url: popupUrl }
  const sparseIds = [42]
  const sparseRequests = [request]

  sparseIds.length = 2
  sparseRequests.length = 2

  for (const message of [
    { ...request, force: 'yes' },
    { type: 'get-downloads', postId: 'invalid' },
    { type: 'download-action', downloadId: 42.5, action: 'pause' },
    { type: 'download-action', downloadId: 42, action: 'erase' },
    { type: 'clear-downloads', ids: ['42'] },
    { type: 'clear-downloads', ids: [42.5] },
    { type: 'clear-downloads', ids: sparseIds },
    { type: 'download-videos', requests: [request, request] },
    { type: 'download-videos', requests: sparseRequests },
  ]) {
    expect(JSON.stringify(await background.send(message, sender))).toBe(
      JSON.stringify({ ok: false, error: 'invalidRequest' }),
    )
  }

  for (const message of [
    { type: 'get-downloads' },
    { type: 'clear-downloads' },
    { type: 'download-action', downloadId: 42, action: 'pause' },
    { type: 'download-action', downloadId: 42, action: 'resume' },
  ]) {
    expect(
      JSON.stringify(
        await background.send(message, { id: 'other', url: popupUrl }),
      ),
    ).toBe(JSON.stringify({ ok: false, error: 'invalidSender' }))
  }

  expect(background.calls.length).toBe(0)
})

test('ignores non-string message types without coercing them', async () => {
  const background = await createBackground()
  const sender = { id: 'test', url: popupUrl }

  expect(
    await background.send({ type: { toString: null, valueOf: null } }, sender),
  ).toBeUndefined()
  expect(background.calls.length).toBe(0)
})

test('confirms completed repeats explicitly and clears terminal records without deleting native history', async () => {
  const background = await createBackground()
  const sender = { id: 'test', url: popupUrl }

  await background.send(request, sender)
  background.items.get(42)!.state = 'complete'
  expect(JSON.stringify(await background.send(request, sender))).toBe(
    JSON.stringify({ ok: false, error: 'duplicateDownload' }),
  )
  expect(
    JSON.stringify(await background.send({ ...request, force: true }, sender)),
  ).toBe(JSON.stringify({ ok: true, downloadId: 43 }))
  expect(
    JSON.stringify(
      await background.send({ type: 'clear-downloads', ids: [42, 43] }, sender),
    ),
  ).toBe(JSON.stringify({ ok: true, removed: 1 }))
  expect(background.items.size).toBe(2)
})
