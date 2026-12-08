import { useIntervalFn } from '@vueuse/core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as vue from 'vue'
import { DOWNLOAD_REFRESH_INTERVAL_MS } from '../../constants/download'
import * as downloadHistory from '../../utils/download/history'
import { stubGlobals } from '../helpers/globals'
import { createRuntimeMessaging } from '../helpers/runtimeMessaging'
import type { usePostDownloads } from '../../composables/usePostDownloads'
import type { DownloadStatus } from '../../types/download'
import type { DownloadRequest } from '../../types/video'
import type { RuntimeMessageResponder } from '../helpers/runtimeMessaging'

vi.mock('../../utils/i18n', () => ({
  localizeDownloadError: (error: unknown) => `error:${String(error)}`,
}))

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  })
  stubGlobals({
    shallowRef: vue.shallowRef,
    readonly: vue.readonly,
    watch: vue.watch,
    toValue: vue.toValue,
    onScopeDispose: vue.onScopeDispose,
    useIntervalFn,
    i18n: {
      t: (key: string, values: unknown[] = []) => `${key}:${values.join('|')}`,
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
})

/**
 * Valid media request for testing batch results and repeat confirmation.
 */
const request: DownloadRequest = {
  type: 'download-video',
  postId: '123',
  mediaIndex: 1,
  url: 'https://video.twimg.com/video.mp4',
}
/**
 * In-progress browser download returned by mocked progress requests.
 */
const download: DownloadStatus = {
  id: 42,
  postId: '123',
  mediaIndex: 1,
  filename: 'demo.mp4',
  author: 'Alice',
  startedAt: 1000,
  bytesReceived: 25,
  totalBytes: 100,
  state: 'in_progress',
}

/**
 * Runs the actual composable in a Vue scope with controlled browser responses.
 *
 * @param respond - Runtime message responder for this test.
 * @param postId - Optional reactive post selection, omitted for global history.
 * @param contextKey - Optional visible-page identity for cross-post batches.
 * @param options - Composable options forwarded by the test harness.
 * @returns Public composable state, recorded messages, and manual polling/cleanup.
 * @throws When a module requests an unexpected dependency or cannot initialize.
 */
async function createDownloads(
  respond: RuntimeMessageResponder,
  postId?: vue.MaybeRefOrGetter<string>,
  contextKey?: vue.MaybeRefOrGetter<string>,
  options?: Parameters<typeof usePostDownloads>[2],
) {
  const { browser, calls } = createRuntimeMessaging(respond)
  const scope = vue.effectScope()

  vi.resetModules()
  using _imports = vi.doMock('#imports', () => ({
    browser,
  }))
  const { usePostDownloads } =
    await import('../../composables/usePostDownloads')
  const state = scope.run(() => usePostDownloads(postId, contextKey, options))

  expect.assert(state)

  return {
    state,
    calls,
    /**
     * Runs one scheduled poll without advancing wall-clock time.
     */
    poll: () => vi.advanceTimersByTime(DOWNLOAD_REFRESH_INTERVAL_MS),
    /**
     * Disposes the composable and its polling scope.
     */
    stop() {
      scope.stop()
    },
  }
}

test('toolbar downloads do not start per-post progress polling', async ({
  onTestFinished,
}) => {
  const postId = vue.shallowRef('123')
  const harness = await createDownloads(
    () => ({
      ok: true,
      downloads: [],
    }),
    postId,
    undefined,
    { autoRefresh: false },
  )

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  harness.poll()
  postId.value = '456'
  await vue.nextTick()
  expect(harness.calls.length).toBe(0)
  await harness.state.refresh()
  expect(harness.calls.length).toBe(1)
})

test('global history includes multiple posts while post views reject unrelated and invalid records', async ({
  onTestFinished,
}) => {
  const response = {
    ok: true,
    downloads: [
      download,
      { ...download, id: 43, postId: '456' },
      { ...download, id: 'bad' },
    ],
  }
  const global = await createDownloads(() => response)
  const post = await createDownloads(() => response, '123')

  onTestFinished(() => global.stop())
  onTestFinished(() => post.stop())
  await vi.advanceTimersByTimeAsync(0)
  expect(global.state.downloads.value.map(item => item.id)).toStrictEqual([
    42, 43,
  ])
  expect(post.state.downloads.value.map(item => item.id)).toStrictEqual([42])
  expect(global.calls[0]?.['postId']).toBeUndefined()
  expect(post.calls[0]?.['postId']).toBe('123')
})

test('duplicate confirmation resubmits only matching post-media pairs and preserves successful downloads', async ({
  onTestFinished,
}) => {
  const duplicate = { ...request, postId: '456' }
  const failed = { ...request, postId: '789' }
  const harness = await createDownloads(message => {
    if (message['type'] === 'get-downloads') {
      return {
        ok: true,
        downloads: [],
      }
    }

    return {
      ok: true,
      results:
        message['force'] === true
          ? [
              {
                postId: '456',
                mediaIndex: 1,
                result: { ok: true, downloadId: 44 },
              },
            ]
          : [
              {
                postId: '123',
                mediaIndex: 1,
                result: { ok: true, downloadId: 42 },
              },
              {
                postId: '456',
                mediaIndex: 1,
                result: { ok: false, error: 'duplicateDownload' },
              },
              {
                postId: '789',
                mediaIndex: 1,
                result: { ok: false, error: 'NETWORK_FAILED' },
              },
            ],
    }
  })

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  await harness.state.submitDownloadRequests([request, duplicate, failed])
  expect(
    [...harness.state.duplicateRequests.value].map(item => item.postId),
  ).toStrictEqual(['456'])
  expect(harness.state.message.value).toBe('download.created:1')
  expect(harness.state.requestError.value).toMatch(
    /789\|1\|error:NETWORK_FAILED/,
  )
  await harness.state.confirmDuplicates()
  const batches = harness.calls.filter(
    item => item['type'] === 'download-videos',
  )

  expect(batches.length).toBe(2)
  expect(batches[1]?.['requests']).toStrictEqual([duplicate])
  expect(batches[1]?.['force']).toBe(true)
  expect(harness.state.duplicateRequests.value.length).toBe(0)
  expect(harness.state.requestError.value).toBe('')
})

test('dismissing duplicate confirmation never starts another download', async ({
  onTestFinished,
}) => {
  const harness = await createDownloads(message =>
    message['type'] === 'get-downloads'
      ? { ok: true, downloads: [] }
      : {
          ok: true,
          results: [
            {
              postId: '123',
              mediaIndex: 1,
              result: { ok: false, error: 'duplicateDownload' },
            },
          ],
        },
  )

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  await harness.state.submitDownloadRequests([request])
  harness.state.dismissDuplicates()
  await harness.state.confirmDuplicates()
  expect(
    harness.calls.filter(item => item['type'] === 'download-videos').length,
  ).toBe(1)
  expect(harness.state.duplicateRequests.value.length).toBe(0)
})

test('pause and resume send owned actions and refresh the resulting transfer state', async ({
  onTestFinished,
}) => {
  let state: DownloadStatus['state'] = 'in_progress'
  const harness = await createDownloads(message => {
    if (message['type'] === 'get-downloads') {
      return {
        ok: true,
        downloads: [{ ...download, state }],
      }
    }

    state = message['action'] === 'pause' ? 'paused' : 'in_progress'

    return {
      ok: true,
    }
  })

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  await harness.state.action(42, 'pause')
  expect(harness.state.downloads.value[0]?.state).toBe('paused')
  expect(harness.state.message.value).toBe('download.paused:')
  await harness.state.action(42, 'resume')
  expect(harness.state.downloads.value[0]?.state).toBe('in_progress')
  expect(harness.state.message.value).toBe('download.resumed:')
  expect(
    harness.calls.filter(item => item['type'] === 'download-action'),
  ).toStrictEqual([
    { type: 'download-action', downloadId: 42, action: 'pause' },
    { type: 'download-action', downloadId: 42, action: 'resume' },
  ])
})

test('history clearing sends only terminal IDs selected by the active filters', async ({
  onTestFinished,
}) => {
  const history: DownloadStatus[] = [
    { ...download, state: 'complete' },
    { ...download, id: 43, state: 'paused' },
    { ...download, id: 44, author: 'Bob', state: 'complete' },
    { ...download, id: 45, postId: '456', state: 'cancelled' },
  ]
  const harness = await createDownloads(message =>
    message['type'] === 'get-downloads'
      ? { ok: true, downloads: history }
      : { ok: true },
  )

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  const ids = downloadHistory
    .filterDownloadHistory(harness.state.downloads.value, '', 'Alice')
    .filter(downloadHistory.isTerminalDownload)
    .map(item => item.id)

  await harness.state.clear(ids)
  expect(
    harness.calls.find(item => item['type'] === 'clear-downloads'),
  ).toStrictEqual({
    type: 'clear-downloads',
    ids: [42, 45],
  })
  expect(harness.state.message.value).toBe('history.cleared:')
  await harness.state.clear([])
  expect(
    harness.calls.filter(item => item['type'] === 'clear-downloads').length,
  ).toBe(1)
})

test('pending actions block conflicting clear requests and surface browser failures', async ({
  onTestFinished,
}) => {
  const action = Promise.withResolvers<unknown>()
  const harness = await createDownloads(message =>
    message['type'] === 'get-downloads'
      ? { ok: true, downloads: [download] }
      : action.promise,
  )

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  const pending = harness.state.action(42, 'pause')

  expect(harness.state.isActionPending.value).toBe(true)
  await harness.state.clear([42])
  await harness.state.action(42, 'resume')
  action.resolve({ ok: false, error: 'NETWORK_FAILED' })
  await pending
  expect(
    harness.calls.filter(item => item['type'] === 'download-action').length,
  ).toBe(1)
  expect(
    harness.calls.filter(item => item['type'] === 'clear-downloads').length,
  ).toBe(0)
  expect(harness.state.isActionPending.value).toBe(false)
  expect(harness.state.requestError.value).toBe('error:NETWORK_FAILED')
})

test('late refreshes cannot replace the selected post after navigation', async ({
  onTestFinished,
}) => {
  const initial = Promise.withResolvers<unknown>()
  const postId = vue.shallowRef('123')
  const nextDownload = { ...download, id: 43, postId: '456' }
  const harness = await createDownloads(
    message =>
      message['postId'] === '123'
        ? initial.promise
        : { ok: true, downloads: [nextDownload] },
    postId,
  )

  onTestFinished(() => harness.stop())
  postId.value = '456'
  await vue.nextTick()
  await vi.advanceTimersByTimeAsync(0)
  expect(harness.state.downloads.value).toStrictEqual([nextDownload])

  initial.resolve({ ok: true, downloads: [download] })
  await vi.advanceTimersByTimeAsync(0)
  expect(harness.state.downloads.value).toStrictEqual([nextDownload])
})

test('a failed refresh for a previous post does not show an error for the current post', async ({
  onTestFinished,
}) => {
  const initial = Promise.withResolvers<unknown>()
  const postId = vue.shallowRef('123')
  const harness = await createDownloads(
    message =>
      message['postId'] === '123'
        ? initial.promise
        : { ok: true, downloads: [] },
    postId,
  )

  onTestFinished(() => harness.stop())
  postId.value = '456'
  await vue.nextTick()
  initial.reject(new Error('Previous tab closed'))
  await vi.advanceTimersByTimeAsync(0)
  expect(harness.state.progressError.value).toBe('')
})

test('disposed scopes ignore late progress responses and stop polling', async () => {
  for (const shouldReject of [false, true]) {
    const response = Promise.withResolvers<unknown>()
    const harness = await createDownloads(() => response.promise)

    harness.stop()

    if (shouldReject) {
      response.reject(new Error('Closed tab'))
    } else {
      response.resolve({ ok: true, downloads: [download] })
    }

    await vi.advanceTimersByTimeAsync(0)
    harness.poll()
    expect(harness.state.downloads.value.length).toBe(0)
    expect(harness.state.progressError.value).toBe('')
    expect(harness.calls.length).toBe(1)
  }
})

test('a pending batch cannot show old duplicates or errors after the selected post changes', async ({
  onTestFinished,
}) => {
  for (const shouldReject of [false, true]) {
    const batch = Promise.withResolvers<unknown>()
    const postId = vue.shallowRef('123')
    const harness = await createDownloads(
      message =>
        message['type'] === 'get-downloads'
          ? { ok: true, downloads: [] }
          : batch.promise,
      postId,
    )

    onTestFinished(() => harness.stop())
    await vi.advanceTimersByTimeAsync(0)
    const pending = harness.state.submitDownloadRequests([request])

    postId.value = '456'
    await vue.nextTick()

    if (shouldReject) {
      batch.reject(new Error('Old post request failed'))
    } else {
      batch.resolve({
        ok: true,
        results: [
          {
            postId: '123',
            mediaIndex: 1,
            result: { ok: false, error: 'duplicateDownload' },
          },
        ],
      })
    }

    await pending
    expect(harness.state.duplicateRequests.value.length).toBe(0)
    expect(harness.state.requestError.value).toBe('')
    expect(harness.state.message.value).toBe('')
    expect(harness.state.isPending.value).toBe(false)
  }
})

test('late actions do not show success or failure on a newly selected post', async ({
  onTestFinished,
}) => {
  for (const shouldReject of [false, true]) {
    const action = Promise.withResolvers<unknown>()
    const postId = vue.shallowRef('123')
    const harness = await createDownloads(
      message =>
        message['type'] === 'get-downloads'
          ? { ok: true, downloads: [] }
          : action.promise,
      postId,
    )

    onTestFinished(() => harness.stop())
    await vi.advanceTimersByTimeAsync(0)
    const pending = harness.state.action(42, 'pause')

    postId.value = '456'
    await vue.nextTick()

    if (shouldReject) {
      action.reject(new Error('Old post pause failed'))
    } else {
      action.resolve({ ok: true })
    }

    await pending
    expect(harness.state.message.value).toBe('')
    expect(harness.state.requestError.value).toBe('')
    expect(harness.state.isActionPending.value).toBe(false)
  }
})

test('finishing a batch after disposal does not repopulate prompts or start another refresh', async () => {
  const batch = Promise.withResolvers<unknown>()
  const harness = await createDownloads(message =>
    message['type'] === 'get-downloads'
      ? { ok: true, downloads: [] }
      : batch.promise,
  )

  await vi.advanceTimersByTimeAsync(0)
  const pending = harness.state.submitDownloadRequests([request])

  harness.stop()
  const messageAtDisposal = harness.state.message.value
  const callsAtDisposal = harness.calls.length

  batch.resolve({
    ok: true,
    results: [
      {
        postId: '123',
        mediaIndex: 1,
        result: { ok: false, error: 'duplicateDownload' },
      },
    ],
  })
  await pending
  expect(harness.state.duplicateRequests.value.length).toBe(0)
  expect(harness.state.message.value).toBe(messageAtDisposal)
  expect(harness.calls.length).toBe(callsAtDisposal)
})

test('changing the visible cross-post context invalidates a pending duplicate result', async ({
  onTestFinished,
}) => {
  const batch = Promise.withResolvers<unknown>()
  const contextKey = vue.shallowRef('123,456')
  const harness = await createDownloads(
    message =>
      message['type'] === 'get-downloads'
        ? { ok: true, downloads: [] }
        : batch.promise,
    undefined,
    contextKey,
  )

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  const pending = harness.state.submitDownloadRequests([request])

  contextKey.value = '789'
  await vue.nextTick()
  batch.resolve({
    ok: true,
    results: [
      {
        postId: '123',
        mediaIndex: 1,
        result: { ok: false, error: 'duplicateDownload' },
      },
    ],
  })
  await pending
  expect(harness.state.duplicateRequests.value.length).toBe(0)
  expect(harness.state.message.value).toBe('')
})

test('returning to the same post cannot revive a response from an earlier visit', async ({
  onTestFinished,
}) => {
  const batch = Promise.withResolvers<unknown>()
  const postId = vue.shallowRef('123')
  const harness = await createDownloads(
    message =>
      message['type'] === 'get-downloads'
        ? { ok: true, downloads: [] }
        : batch.promise,
    postId,
  )

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  const pending = harness.state.submitDownloadRequests([request])

  postId.value = '456'
  await vue.nextTick()
  postId.value = '123'
  await vue.nextTick()
  batch.resolve({
    ok: true,
    results: [
      {
        postId: '123',
        mediaIndex: 1,
        result: { ok: false, error: 'duplicateDownload' },
      },
    ],
  })
  await pending
  expect(harness.state.duplicateRequests.value.length).toBe(0)
  expect(harness.state.message.value).toBe('')
})

test('rescanning the same visible post IDs preserves pending replies and duplicate notices', async ({
  onTestFinished,
}) => {
  const batch = Promise.withResolvers<unknown>()
  const snapshot = vue.shallowRef({ posts: [{ id: '123' }] })
  const harness = await createDownloads(
    message =>
      message['type'] === 'get-downloads'
        ? { ok: true, downloads: [] }
        : batch.promise,
    undefined,
    () => snapshot.value.posts.map(post => post.id).join(','),
  )

  onTestFinished(() => harness.stop())
  await vi.advanceTimersByTimeAsync(0)
  const pending = harness.state.submitDownloadRequests([request])

  snapshot.value = { posts: [{ id: '123' }] }
  await vue.nextTick()
  expect(harness.state.message.value).toBe('download.starting:')

  batch.resolve({
    ok: true,
    results: [
      {
        postId: '123',
        mediaIndex: 1,
        result: { ok: false, error: 'duplicateDownload' },
      },
    ],
  })
  await pending
  expect(harness.state.duplicateRequests.value.length).toBe(1)
  expect(harness.state.message.value).toBe('download.created:0')

  snapshot.value = { posts: [{ id: '123' }] }
  await vue.nextTick()
  expect(harness.state.duplicateRequests.value.length).toBe(1)
  expect(harness.state.message.value).toBe('download.created:0')

  snapshot.value = { posts: [{ id: '456' }] }
  await vue.nextTick()
  expect(harness.state.duplicateRequests.value.length).toBe(0)
  expect(harness.state.message.value).toBe('')
})
