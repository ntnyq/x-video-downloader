import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as vue from 'vue'
import ToolbarDownloadButton from '../../components/video/ToolbarDownloadButton.vue'
import { stubGlobals } from '../helpers/globals'
import { setupComponent } from '../helpers/vueComponent'
import type { DownloadRequest, VideoPost } from '../../types/video'

const usePostDownloads = vi.hoisted(() => vi.fn())

vi.mock('vue', async importOriginal => ({
  ...(await importOriginal<typeof vue>()),
  useSSRContext() {
    return {
      modules: new Set(),
    }
  },
}))
vi.mock('../../components/shared/IconButton.vue', () => ({
  default: {},
}))
vi.mock('../../components/video/DuplicateDownloadNotice.vue', () => ({
  default: {},
}))
vi.mock('../../composables/usePageTheme', () => ({
  usePageTheme: () => vue.shallowRef('light'),
}))
vi.mock('../../composables/useTheme', () => ({
  useTheme() {
    return {
      themeStyle: vue.shallowRef({}),
    }
  },
}))
vi.mock('../../composables/usePostDownloads', () => ({
  usePostDownloads,
}))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  stubGlobals({ computed: vue.computed, watch: vue.watch })
})

afterEach(() => {
  vi.useRealTimers()
})

interface ToolbarButtonState {
  handleClick: (event: MouseEvent) => void
  handleDoubleClick: (event: MouseEvent) => Promise<void>
  confirmDuplicate: (event: MouseEvent) => Promise<void> | undefined
}

/**
 * Post with multiple renditions used to distinguish quick-download quality from the panel action.
 */
const post: VideoPost = {
  id: '123',
  text: 'Video post',
  media: [
    {
      id: '1',
      hasHls: false,
      variants: [
        {
          url: 'https://video.twimg.com/low.mp4',
          bitrate: 1000,
          width: 640,
          height: 360,
        },
        {
          url: 'https://video.twimg.com/high.mp4',
          bitrate: 4000,
          width: 1920,
          height: 1080,
        },
      ],
    },
  ],
}

/**
 * Creates a trusted pointer or keyboard activation without a browser DOM.
 *
 * @param detail - Click count, with zero representing keyboard activation.
 * @param isTrusted - Trust flag exposed to the component's event guard.
 */
function click(detail = 1, isTrusted = true) {
  const event: Partial<MouseEvent> = { detail, isTrusted }

  return event as MouseEvent
}

/**
 * Runs the real toolbar component with controllable single-click timing and batch downloads.
 *
 * @param value - Initial captured post supplied to the toolbar fixture.
 */
function createButton(value: VideoPost | undefined = post) {
  const calls: DownloadRequest[][] = []
  const events: string[] = []
  const props = vue.shallowReactive({ post: value })
  const isPending = vue.shallowRef(false)
  const scope = vue.effectScope()
  let confirmations = 0

  usePostDownloads.mockReturnValue({
    isPending,
    requestError: vue.shallowRef(''),
    duplicateRequests: vue.shallowRef([]),
    async submitDownloadRequests(requests: DownloadRequest[]) {
      calls.push(structuredClone(requests))
    },
    async confirmDuplicates() {
      confirmations++
    },
    dismissDuplicates() {},
  })
  const state = scope.run(() =>
    setupComponent<{ post?: VideoPost }, ToolbarButtonState>(
      ToolbarDownloadButton,
      props,
      event => events.push(event),
    ),
  )

  expect.assert(state)

  return {
    props,
    state,
    calls,
    events,
    scope,
    isPending,
    get confirmations() {
      return confirmations
    },
    flushClick: () => vi.runOnlyPendingTimers(),
  }
}

test('a toolbar single-click opens the panel without starting a download', ({
  onTestFinished,
}) => {
  const button = createButton()

  onTestFinished(() => button.scope.stop())
  button.state.handleClick(click())
  expect(button.events).toStrictEqual([])
  button.flushClick()
  expect(button.events).toStrictEqual(['open'])
  expect(button.calls).toStrictEqual([])
})

test('a double-click cancels the single-click and downloads the highest version once', async ({
  onTestFinished,
}) => {
  const button = createButton()

  onTestFinished(() => button.scope.stop())
  button.state.handleClick(click(1))
  button.state.handleClick(click(2))
  await button.state.handleDoubleClick(click(2))
  button.flushClick()
  expect(button.events).toStrictEqual([])
  expect(button.calls.length).toBe(1)
  expect(button.calls[0]?.[0]?.url).toBe('https://video.twimg.com/high.mp4')
})

test('double-click downloads each available video while retaining original media positions', async ({
  onTestFinished,
}) => {
  const button = createButton({
    ...post,
    media: [
      { id: 'hls', hasHls: true, variants: [] },
      ...post.media,
      ...post.media,
    ],
  })

  onTestFinished(() => button.scope.stop())
  await button.state.handleDoubleClick(click(2))
  expect(button.calls[0]?.map(request => request.mediaIndex)).toStrictEqual([
    2, 3,
  ])
  expect(
    button.calls[0]?.every(
      request => request.url === 'https://video.twimg.com/high.mp4',
    ),
  ).toBe(true)
})

test('keyboard activation opens the panel immediately', ({
  onTestFinished,
}) => {
  const button = createButton()

  onTestFinished(() => button.scope.stop())
  button.state.handleClick(click(0))
  expect(button.events).toStrictEqual(['open'])
  button.flushClick()
  expect(button.events.length).toBe(1)
})

test('untrusted or pending toolbar interactions do not open or download', async ({
  onTestFinished,
}) => {
  const button = createButton()

  onTestFinished(() => button.scope.stop())
  button.state.handleClick(click(1, false))
  await button.state.handleDoubleClick(click(2, false))
  button.isPending.value = true
  button.state.handleClick(click())
  await button.state.handleDoubleClick(click(2))
  button.flushClick()
  expect(button.events).toStrictEqual([])
  expect(button.calls).toStrictEqual([])
})

test('post changes and teardown cancel a delayed panel opening', ({
  onTestFinished,
}) => {
  const button = createButton()

  onTestFinished(() => button.scope.stop())
  button.state.handleClick(click())
  button.props.post = { ...post, id: '456' }
  button.flushClick()
  expect(button.events).toStrictEqual([])
  button.state.handleClick(click())
  button.scope.stop()
  button.flushClick()
  expect(button.events).toStrictEqual([])
})

test('missing MP4 data opens detection and duplicate downloads still require a trusted confirmation', async ({
  onTestFinished,
}) => {
  const button = createButton({ ...post, media: [] })

  onTestFinished(() => button.scope.stop())
  await button.state.handleDoubleClick(click(2))
  expect(button.events).toStrictEqual(['open'])
  expect(button.calls).toStrictEqual([])
  await button.state.confirmDuplicate(click(1, false))
  expect(button.confirmations).toBe(0)
  await button.state.confirmDuplicate(click())
  expect(button.confirmations).toBe(1)
})
