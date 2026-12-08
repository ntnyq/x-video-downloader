import { expect, test } from 'vitest'
import { MAX_MEDIA_URL_LENGTH } from '../../constants/video'
import {
  createDownloadRequest,
  normalizeDownloadRequest,
} from '../../utils/download/requests'
import { isAllowedSender } from '../../utils/extension/sender'
import { isRecord } from '../../utils/isRecord'
import { normalizeReplayUrl } from '../../utils/replay/url'
import { extractPostIdFromUrl } from '../../utils/video/identity'
import { extractVideoPosts, normalizePost } from '../../utils/video/posts'
import {
  isXGifPreview,
  normalizeMediaUrl,
  normalizeVariants,
} from '../../utils/video/variants'

/**
 * Allowed HD source with codec path and query parameters for URL normalization.
 */
const URL_HD =
  'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/high.mp4?tag=12'
/**
 * Allowed lower resolution source used in variant ordering and selection tests.
 */
const URL_SD = 'https://video.twimg.com/ext_tw_video/1/pu/vid/640x360/low.mp4'
/**
 * Playlist source used to exercise HLS detection alongside downloadable MP4 renditions.
 */
const URL_HLS = 'https://video.twimg.com/ext_tw_video/1/pu/pl/master.m3u8'

/**
 * Creates a nested X response fixture with MP4 and HLS video versions.
 *
 * @param id - String post identifier used in both modern and legacy response fields.
 * @param type - Media kind to exercise, defaulting to video.
 * @returns A post response object suitable for extraction and normalization tests.
 */
export function tweet(id: string, type = 'video') {
  return {
    rest_id: id,
    legacy: {
      id_str: id,
      full_text: '测试视频',
      extended_entities: {
        media: [
          {
            id_str: '111',
            type,
            video_info: {
              variants: [
                { url: URL_SD, bitrate: 256000 },
                { url: URL_HD, bitrate: 2176000 },
                { url: URL_HLS, content_type: 'application/x-mpegURL' },
              ],
            },
          },
        ],
      },
    },
  }
}

test('keeps large snowflake IDs as strings and supports video routes', () => {
  expect(
    extractPostIdFromUrl(
      'https://x.com/ntnyq/status/2105974296740811141/video/2',
    ),
  ).toBe('2105974296740811141')
  expect(extractPostIdFromUrl('https://mobile.twitter.com/a/status/123')).toBe(
    '123',
  )

  for (const url of [
    'https://x.com.evil.test/a/status/123',
    'https://x.com/a/status/123abc',
    'http://x.com/a/status/123',
  ]) {
    expect(extractPostIdFromUrl(url)).toBeUndefined()
  }
})

test('only accepts HTTPS MP4 media from the exact video host', () => {
  expect(normalizeMediaUrl(`${URL_HD}#fragment`)).toBe(URL_HD)

  for (const url of [
    'blob:https://x.com/id',
    URL_HLS,
    'https://video.twimg.com.evil.test/a.mp4',
    'https://user@video.twimg.com/a.mp4',
    'https://video.twimg.com:8080/a.mp4',
    'https://x.com/a.mp4',
    'javascript:alert(1)',
  ]) {
    expect(normalizeMediaUrl(url), `Media URL: ${url}`).toBeUndefined()
  }
})

test('applies media URL limits after percent-encoding as well as before parsing', () => {
  const query = `?label=${'界'.repeat(Math.ceil(MAX_MEDIA_URL_LENGTH / 8))}`

  expect(normalizeMediaUrl(`${URL_SD}${query}`)).toBeUndefined()
  expect(normalizeReplayUrl(`${URL_HLS}${query}`, 'playlist')).toBeUndefined()
  expect(normalizeMediaUrl(`${URL_SD}?label=界`)).toBe(
    `${URL_SD}?label=%E7%95%8C`,
  )
})

test('deduplicates, excludes HLS and sorts MP4s by pixels then bitrate', () => {
  const variants = normalizeVariants([
    { url: URL_SD },
    { url: URL_HD, bitrate: 2000000 },
    { url: URL_HD, bitrate: 2000000 },
    { url: URL_HLS },
    null,
  ])

  expect(variants.length).toBe(2)
  expect(variants[0]?.url).toBe(URL_HD)
  expect(variants[0]?.width).toBe(1280)
})

test('keeps latest duplicate metadata and stable ordering for equal qualities', () => {
  const otherHd = URL_HD.replace('high.mp4', 'other.mp4')
  const input = [
    { url: URL_HD, bitrate: 1 },
    { url: otherHd, bitrate: 2 },
    { url: URL_SD, bitrate: 9 },
    { url: URL_HD, bitrate: 2 },
  ]
  const original = structuredClone(input)
  const variants = normalizeVariants(input)

  expect(variants.map(variant => variant.url)).toStrictEqual([
    URL_HD,
    otherHd,
    URL_SD,
  ])
  expect(variants[0]?.bitrate).toBe(2)
  expect(input).toStrictEqual(original)
})

test('record boundaries reject arrays and callable objects with valid-looking fields', () => {
  const callable = Object.assign(() => {}, {
    type: 'download-video',
    postId: '123',
    mediaIndex: 1,
    url: URL_HD,
    id: '123',
    media: [{ variants: [{ url: URL_HD }] }],
  })

  for (const value of [null, [], callable]) {
    expect(isRecord(value)).toBe(false)
    expect(normalizePost(value)).toBeUndefined()
    expect(normalizeDownloadRequest(value)).toBeUndefined()
  }
})

test('extracts timeline, quote, retweet, GIF and multiple media independently', () => {
  const own = tweet('2105974296740811141')
  const quote = tweet('2105974296740811142', 'animated_gif')

  own.legacy.extended_entities.media.push({
    ...own.legacy.extended_entities.media[0]!,
    id_str: '222',
  })
  const posts = extractVideoPosts({
    timeline: [{ result: { ...own, quoted_status_result: { result: quote } } }],
    retweet: { result: tweet('2105974296740811143') },
  })

  expect(posts.length).toBe(3)
  expect(posts.find(post => post.id === own.rest_id)?.media.length).toBe(2)
  expect(posts.find(post => post.id === quote.rest_id)?.media.length).toBe(1)
  expect(posts.every(post => post.media[0]?.variants[0]?.url === URL_HD)).toBe(
    true,
  )
})

test('retains the verified media kind through capture and download request normalization', () => {
  for (const kind of ['animated_gif', 'video']) {
    const [captured] = extractVideoPosts(tweet('123', kind))
    const post = normalizePost(captured)
    const media = post?.media[0]
    const variant = media?.variants[0]

    expect.assert(post && variant)
    expect(media.kind).toBe(kind)
    const request = createDownloadRequest(post, 1, variant)

    expect(normalizeDownloadRequest(request)?.kind).toBe(kind)
    expect(
      normalizeDownloadRequest({ ...request, kind: 'photo' }),
    ).toBeUndefined()
  }

  const fallback = normalizePost({
    id: '123',
    media: [{ variants: [{ url: URL_HD }] }],
  })

  expect.assert(fallback)
  expect(fallback.media[0]?.kind).toBeUndefined()
})

test('recognizes the paired X GIF source and thumbnail on public post pages', () => {
  const gif = 'https://video.twimg.com/tweet_video/DBMDLy_U0AAqUWP.mp4'
  const thumbnail = 'https://pbs.twimg.com/tweet_video_thumb/DBMDLy_U0AAqUWP'

  expect(isXGifPreview(gif, `${thumbnail}?format=jpg&name=large`)).toBe(true)
  expect(isXGifPreview(gif, `${thumbnail}.jpg`)).toBe(true)
  expect(isXGifPreview(URL_HD, thumbnail)).toBe(false)
  expect(isXGifPreview(gif, '')).toBe(false)
  expect(isXGifPreview(gif, `${thumbnail}other.jpg`)).toBe(false)
  expect(
    isXGifPreview(gif, thumbnail.replace('pbs.twimg.com', 'example.com')),
  ).toBe(false)
})

test('keeps HLS-only posts visible with no fake MP4', () => {
  const post = normalizePost({
    id: '123',
    media: [{ id: '1', variants: [{ url: URL_HLS }], hasHls: true }],
  })

  expect(post?.media[0]?.hasHls).toBe(true)
  expect(post?.media[0]?.variants).toStrictEqual([])
})

test('rejects malformed records and ignores images and numeric IDs', () => {
  expect(normalizePost({ id: 123, media: [] })).toBeUndefined()
  expect(
    normalizePost({
      id: '123',
      media: [{ variants: [{ url: 'https://evil.test/a.mp4' }] }],
    }),
  ).toBeUndefined()
  expect(extractVideoPosts(tweet('123', 'photo'))).toStrictEqual([])
})

test('handles cyclic and malformed response payloads without hanging', () => {
  const cyclic: Record<string, unknown> = { child: tweet('123') }

  cyclic['self'] = cyclic
  expect(extractVideoPosts(cyclic).length).toBe(1)
  expect(
    extractVideoPosts({ legacy: null, entities: { media: [null, false] } }),
  ).toStrictEqual([])
})

test('validates download filenames and media positions at the background boundary', () => {
  const valid = {
    type: 'download-video',
    postId: '123',
    mediaIndex: 2,
    url: URL_HD,
  }

  expect(normalizeDownloadRequest(valid)).toStrictEqual(valid)

  for (const mediaIndex of [0, 17, 1.5, '1', null]) {
    expect(normalizeDownloadRequest({ ...valid, mediaIndex })).toBeUndefined()
  }

  expect(
    normalizeDownloadRequest({ ...valid, postId: '../test' }),
  ).toBeUndefined()
  expect(normalizeDownloadRequest({ ...valid, url: URL_HLS })).toBeUndefined()
})

test('accepts only this extension popup or an X content script', () => {
  const popup = 'chrome-extension://extension-id/popup.html'

  expect(
    isAllowedSender({ id: 'extension-id', url: popup }, 'extension-id', popup),
  ).toBe(true)
  expect(
    isAllowedSender(
      { id: 'extension-id', url: 'https://x.com/home', tab: {} },
      'extension-id',
      popup,
    ),
  ).toBe(true)
  expect(
    isAllowedSender({ id: 'other', url: popup }, 'extension-id', popup),
  ).toBe(false)
  expect(
    isAllowedSender(
      { id: 'extension-id', url: 'https://example.com', tab: {} },
      'extension-id',
      popup,
    ),
  ).toBe(false)
})
