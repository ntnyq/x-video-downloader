import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_MEDIA_URL_LENGTH } from '../constants/video'
import {
  createDownloadRequest,
  normalizeDownloadRequest,
} from '../utils/download/requests'
import { isAllowedSender } from '../utils/extension/sender'
import { isRecord } from '../utils/isRecord'
import { normalizeReplayUrl } from '../utils/replay/url'
import { extractPostIdFromUrl } from '../utils/video/identity'
import { extractVideoPosts, normalizePost } from '../utils/video/posts'
import {
  isXGifPreview,
  normalizeMediaUrl,
  normalizeVariants,
} from '../utils/video/variants'

const URL_HD =
  'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/high.mp4?tag=12'
const URL_SD = 'https://video.twimg.com/ext_tw_video/1/pu/vid/640x360/low.mp4'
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
  assert.equal(
    extractPostIdFromUrl(
      'https://x.com/ntnyq/status/2105974296740811141/video/2',
    ),
    '2105974296740811141',
  )
  assert.equal(
    extractPostIdFromUrl('https://mobile.twitter.com/a/status/123'),
    '123',
  )

  for (const url of [
    'https://x.com.evil.test/a/status/123',
    'https://x.com/a/status/123abc',
    'http://x.com/a/status/123',
  ]) {
    assert.equal(extractPostIdFromUrl(url), undefined)
  }
})

test('only accepts HTTPS MP4 media from the exact video host', () => {
  assert.equal(normalizeMediaUrl(`${URL_HD}#fragment`), URL_HD)

  for (const url of [
    'blob:https://x.com/id',
    URL_HLS,
    'https://video.twimg.com.evil.test/a.mp4',
    'https://user@video.twimg.com/a.mp4',
    'https://video.twimg.com:8080/a.mp4',
    'https://x.com/a.mp4',
    'javascript:alert(1)',
  ]) {
    assert.equal(normalizeMediaUrl(url), undefined, url)
  }
})

test('applies media URL limits after percent-encoding as well as before parsing', () => {
  const query = `?label=${'界'.repeat(Math.ceil(MAX_MEDIA_URL_LENGTH / 8))}`

  assert.equal(normalizeMediaUrl(`${URL_SD}${query}`), undefined)
  assert.equal(normalizeReplayUrl(`${URL_HLS}${query}`, 'playlist'), undefined)
  assert.equal(
    normalizeMediaUrl(`${URL_SD}?label=界`),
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

  assert.equal(variants.length, 2)
  assert.equal(variants[0]?.url, URL_HD)
  assert.equal(variants[0]?.width, 1280)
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

  assert.deepEqual(
    variants.map(variant => variant.url),
    [URL_HD, otherHd, URL_SD],
  )
  assert.equal(variants[0]?.bitrate, 2)
  assert.deepEqual(input, original)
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
    assert.equal(isRecord(value), false)
    assert.equal(normalizePost(value), undefined)
    assert.equal(normalizeDownloadRequest(value), undefined)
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

  assert.equal(posts.length, 3)
  assert.equal(posts.find(post => post.id === own.rest_id)?.media.length, 2)
  assert.equal(posts.find(post => post.id === quote.rest_id)?.media.length, 1)
  assert.equal(
    posts.every(post => post.media[0]?.variants[0]?.url === URL_HD),
    true,
  )
})

test('retains the verified media kind through capture and download request normalization', () => {
  for (const kind of ['animated_gif', 'video']) {
    const [captured] = extractVideoPosts(tweet('123', kind))
    const post = normalizePost(captured)
    const media = post?.media[0]
    const variant = media?.variants[0]

    assert.ok(post && variant)
    assert.equal(media.kind, kind)
    const request = createDownloadRequest(post, 1, variant)

    assert.equal(normalizeDownloadRequest(request)?.kind, kind)
    assert.equal(
      normalizeDownloadRequest({ ...request, kind: 'photo' }),
      undefined,
    )
  }

  const fallback = normalizePost({
    id: '123',
    media: [{ variants: [{ url: URL_HD }] }],
  })

  assert.ok(fallback)
  assert.equal(fallback.media[0]?.kind, undefined)
})

test('recognizes the paired X GIF source and thumbnail on public post pages', () => {
  const gif = 'https://video.twimg.com/tweet_video/DBMDLy_U0AAqUWP.mp4'
  const thumbnail = 'https://pbs.twimg.com/tweet_video_thumb/DBMDLy_U0AAqUWP'

  assert.equal(isXGifPreview(gif, `${thumbnail}?format=jpg&name=large`), true)
  assert.equal(isXGifPreview(gif, `${thumbnail}.jpg`), true)
  assert.equal(isXGifPreview(URL_HD, thumbnail), false)
  assert.equal(isXGifPreview(gif, ''), false)
  assert.equal(isXGifPreview(gif, `${thumbnail}other.jpg`), false)
  assert.equal(
    isXGifPreview(gif, thumbnail.replace('pbs.twimg.com', 'example.com')),
    false,
  )
})

test('keeps HLS-only posts visible with no fake MP4', () => {
  const post = normalizePost({
    id: '123',
    media: [{ id: '1', variants: [{ url: URL_HLS }], hasHls: true }],
  })

  assert.equal(post?.media[0]?.hasHls, true)
  assert.deepEqual(post?.media[0]?.variants, [])
})

test('rejects malformed records and ignores images and numeric IDs', () => {
  assert.equal(normalizePost({ id: 123, media: [] }), undefined)
  assert.equal(
    normalizePost({
      id: '123',
      media: [{ variants: [{ url: 'https://evil.test/a.mp4' }] }],
    }),
    undefined,
  )
  assert.deepEqual(extractVideoPosts(tweet('123', 'photo')), [])
})

test('handles cyclic and malformed response payloads without hanging', () => {
  const cyclic: Record<string, unknown> = { child: tweet('123') }

  cyclic['self'] = cyclic
  assert.equal(extractVideoPosts(cyclic).length, 1)
  assert.deepEqual(
    extractVideoPosts({ legacy: null, entities: { media: [null, false] } }),
    [],
  )
})

test('validates download filenames and media positions at the background boundary', () => {
  const valid = {
    type: 'download-video',
    postId: '123',
    mediaIndex: 2,
    url: URL_HD,
  }

  assert.deepEqual(normalizeDownloadRequest(valid), valid)

  for (const mediaIndex of [0, 17, 1.5, '1', null]) {
    assert.equal(normalizeDownloadRequest({ ...valid, mediaIndex }), undefined)
  }

  assert.equal(
    normalizeDownloadRequest({ ...valid, postId: '../test' }),
    undefined,
  )
  assert.equal(normalizeDownloadRequest({ ...valid, url: URL_HLS }), undefined)
})

test('accepts only this extension popup or an X content script', () => {
  const popup = 'chrome-extension://extension-id/popup.html'

  assert.equal(
    isAllowedSender({ id: 'extension-id', url: popup }, 'extension-id', popup),
    true,
  )
  assert.equal(
    isAllowedSender(
      { id: 'extension-id', url: 'https://x.com/home', tab: {} },
      'extension-id',
      popup,
    ),
    true,
  )
  assert.equal(
    isAllowedSender({ id: 'other', url: popup }, 'extension-id', popup),
    false,
  )
  assert.equal(
    isAllowedSender(
      { id: 'extension-id', url: 'https://example.com', tab: {} },
      'extension-id',
      popup,
    ),
    false,
  )
})
