import { expect, test, vi } from 'vitest'
import * as constants from '../../constants/video'
import capture from '../../entrypoints/capture.content'
import { isRecord } from '../../utils/isRecord'
import * as broadcast from '../../utils/replay/broadcast'
import { stubGlobals } from '../helpers/globals'
import type { ContentScriptContext } from '#imports'

/**
 * Allowed MP4 URL embedded in the observed response fixture.
 */
const mediaUrl =
  'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/sample.mp4'
/**
 * Minimal X response containing one downloadable video in the legacy media list.
 */
const payload = {
  rest_id: '2105974296740811141',
  legacy: {
    extended_entities: {
      media: [
        {
          id_str: '1',
          type: 'video',
          video_info: { variants: [{ url: mediaUrl }] },
        },
      ],
    },
  },
}

/**
 * Executes the page capture script with mocked fetch, XHR, and message channels.
 *
 * @param response - Native response that the fetch stub should resolve with.
 * @returns The simulated page APIs, captured messages, replay listeners, and XHR class.
 * @throws When the entrypoint cannot be loaded or imports an unexpected module.
 */
function createHarness(response: Response) {
  const messages: unknown[] = []
  const listeners: Array<(event: unknown) => void> = []
  const promise = Promise.resolve(response)

  class MockXhr extends EventTarget {
    addedListeners = vi.spyOn(this as EventTarget, 'addEventListener')
    removedListeners = vi.spyOn(this as EventTarget, 'removeEventListener')
    status = 200
    responseType = 'json'
    responseURL = ''
    response = payload
    responseText = JSON.stringify(payload)
    contentType: string | null = 'application/json'
    openArgs: unknown[] = []
    autoComplete = true
    sendError?: Error
    openError?: Error
    /**
     * Supplies the configured content type for the XHR response.
     *
     * @returns The response MIME type, when provided.
     */
    getResponseHeader() {
      return this.contentType
    }
    /**
     * Records arguments passed through the capture script's XHR open wrapper.
     *
     * @param args - Native open arguments supplied by the test.
     */
    open(...args: unknown[]) {
      if (this.openError) {
        throw this.openError
      }

      this.openArgs = args
      this.dispatchEvent(new Event('readystatechange'))
    }
    /**
     * Synchronously emits the load event to exercise XHR response capture.
     */
    send() {
      if (this.sendError) {
        throw this.sendError
      }

      if (this.autoComplete) {
        this.dispatchEvent(new Event('load'))
        this.dispatchEvent(new Event('loadend'))
      }
    }
  }

  const window = {
    /**
     * Returns the original promise so tests can check that capture preserves its identity.
     *
     * @returns The promise resolving to the supplied response.
     */
    fetch: () => promise,
    /**
     * Records messages published by the capture script.
     *
     * @param message - Payload posted to the simulated page channel.
     * @returns The number of recorded messages after appending the payload.
     */
    postMessage: (message: unknown) => messages.push(message),
    /**
     * Collects replay listeners for explicit delivery by the test.
     *
     * @param _type - Event name accepted but unused by this message-only stub.
     * @param listener - Callback registered by the capture entrypoint.
     * @returns The number of registered replay listeners.
     */
    addEventListener(_type: string, listener: (event: unknown) => void) {
      return listeners.push(listener)
    },
  }

  stubGlobals({
    window,
    XMLHttpRequest: MockXhr,
    location: { href: 'https://x.com/home', origin: 'https://x.com' },
  })
  capture.main({} as ContentScriptContext)

  function expectObserversReleased(xhr: MockXhr) {
    const observers = xhr.addedListeners.mock.calls.filter(
      ([event]) => event === 'load' || event === 'loadend',
    )

    expect(observers.map(([event]) => event)).toEqual(
      expect.arrayContaining(['load', 'loadend']),
    )

    for (const [event, listener] of observers) {
      expect(xhr.removedListeners).toHaveBeenCalledWith(event, listener)
    }
  }

  return {
    window,
    messages,
    listeners,
    promise,
    MockXhr,
    expectObserversReleased,
  }
}

test('boots independently, preserves fetch promise and leaves response readable', async () => {
  const response = Response.json(payload)
  const harness = createHarness(response)
  const fetch = harness.window.fetch as (url: string) => Promise<Response>

  expect(fetch('https://x.com/i/api/graphql/hash/TweetDetail')).toBe(
    harness.promise,
  )
  expect(isRecord(harness.messages[0]) && harness.messages[0]['type']).toBe(
    'capture-ready',
  )
  await vi.waitFor(() => {
    expect(harness.messages).toContainEqual(
      expect.objectContaining({ type: 'post' }),
    )
  })
  expect(await response.json()).toStrictEqual(payload)
})

test('ignores direct-message operations and responses redirected outside the capture scope', async () => {
  const tweetUrl = 'https://x.com/i/api/graphql/hash/TweetDetail'
  const messageUrl = 'https://x.com/i/api/graphql/hash/DmAllSearchSlice'
  const redirected = Response.json(payload)

  Object.defineProperty(redirected, 'url', {
    value: 'https://example.org/i/api/graphql/hash/TweetDetail',
  })

  for (const [input, response] of [
    [messageUrl, Response.json(payload)],
    [tweetUrl, redirected],
  ] as const) {
    const clone = vi.spyOn(response, 'clone')
    const harness = createHarness(response)
    const captureFetch = harness.window.fetch as (
      url: string,
    ) => Promise<Response>
    const xhr = new harness.MockXhr()

    await captureFetch(input)
    xhr.open('GET', input)
    xhr.responseURL = response.url || input
    xhr.send()
    expect(clone).not.toHaveBeenCalled()
    expect(
      harness.messages.map(message => isRecord(message) && message['type']),
    ).toStrictEqual(['capture-ready'])
  }
})

test('replays cached videos when the isolated script starts later', async () => {
  const harness = createHarness(Response.json(payload))
  const xhr = new harness.MockXhr()

  xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
  xhr.send()
  harness.messages.length = 0
  harness.listeners[0]?.({
    source: harness.window,
    origin: 'https://x.com',
    data: { channel: constants.VIDEO_CHANNEL, type: 'ready' },
  })
  expect(
    harness.messages.filter(
      message => isRecord(message) && message['type'] === 'post',
    ).length,
  ).toBe(1)
  expect(xhr.openArgs).toStrictEqual([
    'GET',
    'https://x.com/i/api/graphql/hash/TweetDetail',
  ])
})

test('joins a direct BroadcastQuery response with a Periscope playback response missing its content type', async () => {
  const broadcastId = 'FixtureReplay'
  const mediaKey = '28_1200'
  const playlist = 'https://prod-fastly-p.video.pscp.tv/replay/master.m3u8'
  const response = new Response(
    new TextEncoder().encode(
      JSON.stringify({ source: { location: playlist, streamType: 'HLS' } }),
    ),
  )
  const harness = createHarness(response)
  const fetch = harness.window.fetch as (url: string) => Promise<Response>
  const xhr = new harness.MockXhr()

  expect(response.headers.get('content-type')).toBeNull()
  await fetch(`https://api.x.com/1.1/live_video_stream/status/${mediaKey}`)

  xhr.responseType = 'text'
  xhr.responseText = JSON.stringify({
    data: {
      broadcast_by_rest_id: {
        available_for_replay: true,
        broadcast_id: broadcastId,
        media_key: mediaKey,
        state: 'Ended',
      },
    },
  })
  xhr.open('GET', 'https://api.x.com/graphql/hash/BroadcastQuery')
  xhr.send()
  await vi.waitFor(() => {
    expect(harness.messages).toContainEqual(
      expect.objectContaining({ type: 'broadcast-replay' }),
    )
  })

  const replay = harness.messages.find(
    message => isRecord(message) && message['type'] === 'broadcast-replay',
  )

  expect.assert(isRecord(replay))
  expect(broadcast.normalizeBroadcastReplay(replay['replay'])?.playlist).toBe(
    playlist,
  )
  expect(
    broadcast.normalizeBroadcastReplay(replay['replay'])?.post.broadcastId,
  ).toBe(broadcastId)
})

test('captures an X replay when the same-origin playback XHR has no content type', () => {
  const harness = createHarness(Response.json(payload))
  const xhr = new harness.MockXhr()
  const broadcastId = 'FixtureReplay'
  const mediaKey = '28_1200'
  const playlist = 'https://prod-fastly-p.video.pscp.tv/replay/master.m3u8'

  xhr.responseType = ''
  xhr.open('GET', '/i/api/graphql/hash/BroadcastQuery')
  xhr.responseURL = 'https://x.com/i/api/graphql/hash/BroadcastQuery'
  xhr.responseText = JSON.stringify({
    data: {
      broadcast: {
        available_for_replay: true,
        broadcast_id: broadcastId,
        media_key: mediaKey,
        state: 'Ended',
      },
    },
  })
  xhr.send()

  const playbackPath = `/i/api/1.1/live_video_stream/status/${mediaKey}`

  xhr.open('GET', playbackPath)
  xhr.responseURL = `https://x.com${playbackPath}`
  xhr.contentType = null
  xhr.responseText = JSON.stringify({ source: { location: playlist } })
  xhr.send()

  const replay = harness.messages.find(
    message => isRecord(message) && message['type'] === 'broadcast-replay',
  )

  expect.assert(isRecord(replay))
  expect(broadcast.normalizeBroadcastReplay(replay['replay'])?.playlist).toBe(
    playlist,
  )
  expect(
    broadcast.normalizeBroadcastReplay(replay['replay'])?.post.broadcastId,
  ).toBe(broadcastId)
})

test('captures text JSON while ignoring malformed and non-object XHR payloads', () => {
  const harness = createHarness(Response.json(payload))

  for (const responseText of [
    JSON.stringify(payload),
    '{broken',
    'null',
    '42',
  ]) {
    const xhr = new harness.MockXhr()

    xhr.responseType = 'text'
    xhr.responseText = responseText
    xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
    xhr.send()
    expect(xhr.responseText).toBe(responseText)
  }

  const posts = harness.messages.filter(
    message => isRecord(message) && message['type'] === 'post',
  )

  expect(posts.length).toBe(1)
})

test('ignores unrelated requests, direct messages and cross-origin replay messages', async () => {
  const response = Response.json(payload)
  const clone = vi.spyOn(response, 'clone')
  const harness = createHarness(response)
  const fetch = harness.window.fetch as (url: string) => Promise<Response>

  await fetch('https://other.test/i/api/graphql/hash/TweetDetail')
  await fetch('https://x.com/i/api/1.1/dm/inbox_initial_state.json')
  expect(clone).not.toHaveBeenCalled()
  expect(harness.messages.length).toBe(1)
  harness.listeners[0]?.({
    source: harness.window,
    origin: 'https://evil.test',
    data: { channel: constants.VIDEO_CHANNEL, type: 'ready' },
  })
  expect(harness.messages.length).toBe(1)
})

for (const termination of ['abort', 'error', 'timeout']) {
  test(`releases observers after ${termination} and ignores an excluded response on XHR reuse`, () => {
    const harness = createHarness(Response.json(payload))
    const xhr = new harness.MockXhr()

    xhr.autoComplete = false
    xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
    xhr.send()
    xhr.dispatchEvent(new Event(termination))
    xhr.dispatchEvent(new Event('loadend'))
    harness.expectObserversReleased(xhr)

    xhr.autoComplete = true
    xhr.open('GET', 'https://x.com/i/api/1.1/dm/inbox_initial_state.json')
    xhr.send()
    expect(harness.messages.length, 'only capture-ready is published').toBe(1)

    xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
    xhr.send()
    expect(
      harness.messages.length,
      'a later eligible response is captured',
    ).toBe(2)
    harness.expectObserversReleased(xhr)
  })
}

test('reopening a pending XHR replaces its observer even without a terminal event', () => {
  const harness = createHarness(Response.json(payload))
  const xhr = new harness.MockXhr()

  xhr.autoComplete = false
  xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
  xhr.send()
  xhr.open('GET', 'https://other.test/i/api/graphql/hash/TweetDetail')
  harness.expectObserversReleased(xhr)
  xhr.autoComplete = true
  xhr.send()
  expect(harness.messages.length).toBe(1)

  xhr.autoComplete = false

  for (let index = 0; index < 3; index++) {
    xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
    xhr.send()
  }

  xhr.dispatchEvent(new Event('load'))
  xhr.dispatchEvent(new Event('loadend'))
  expect(harness.messages.length, 'the replacement is captured once').toBe(2)
})

test('a synchronous send failure preserves its error and leaves no stale capture observer', () => {
  const harness = createHarness(Response.json(payload))
  const xhr = new harness.MockXhr()
  const error = new Error('send failed')

  xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
  xhr.sendError = error
  expect(() => xhr.send()).toThrow(
    expect.toSatisfy(candidate => candidate === error),
  )
  harness.expectObserversReleased(xhr)

  xhr.sendError = undefined
  xhr.send()
  expect(harness.messages.length, 'retrying send captures exactly once').toBe(2)
})

test('a rejected second send preserves capture of the already pending request', () => {
  const harness = createHarness(Response.json(payload))
  const xhr = new harness.MockXhr()

  xhr.autoComplete = false
  xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
  xhr.send()
  const error = new Error('request already sent')

  xhr.sendError = error
  expect(() => xhr.send()).toThrow(
    expect.toSatisfy(candidate => candidate === error),
  )
  xhr.dispatchEvent(new Event('load'))
  xhr.dispatchEvent(new Event('loadend'))
  expect(harness.messages.length, 'the pending request is captured once').toBe(
    2,
  )
  harness.expectObserversReleased(xhr)
})

test('a rejected open preserves the pending request identity and native error', () => {
  const harness = createHarness(Response.json(payload))
  const xhr = new harness.MockXhr()

  xhr.autoComplete = false
  xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
  xhr.send()
  const error = new Error('invalid URL')

  xhr.openError = error
  expect(() => xhr.open('GET', 'invalid URL')).toThrow(
    expect.toSatisfy(candidate => candidate === error),
  )
  xhr.dispatchEvent(new Event('load'))
  xhr.dispatchEvent(new Event('loadend'))
  expect(harness.messages.length).toBe(2)
})

test('send inside the synchronous open event uses the new request eligibility', () => {
  const harness = createHarness(Response.json(payload))
  const xhr = new harness.MockXhr()

  xhr.addEventListener('readystatechange', () => xhr.send())
  xhr.open('GET', 'https://x.com/i/api/graphql/hash/TweetDetail')
  expect(harness.messages.length, 'the eligible response is captured').toBe(2)
  xhr.open('GET', 'https://x.com/i/api/1.1/dm/inbox_initial_state.json')
  expect(harness.messages.length, 'the excluded response is ignored').toBe(2)
  harness.expectObserversReleased(xhr)
})
