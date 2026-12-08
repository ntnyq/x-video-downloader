import { Buffer } from 'node:buffer'
import { expect, test } from 'vitest'
import {
  createBroadcastCapture,
  normalizeBroadcastReplay,
} from '../../utils/replay/broadcast'
import {
  ReplayFormatError,
  ReplayLimitError,
  ReplayStorageError,
  ReplayUnfinishedError,
} from '../../utils/replay/errors'
import { validateReplayMp4Output } from '../../utils/replay/mp4'
import {
  alignReplayTransportSegments,
  decodeReplayPlaylist,
  MAX_REPLAY_SEGMENTS,
  parseReplayTrack,
  selectReplayVariant,
} from '../../utils/replay/playlist'
import {
  getReplayStorageBudget,
  isReplayQuotaError,
} from '../../utils/replay/storage'
import { validateReplayTransportSegment } from '../../utils/replay/transport'
import { extractBroadcastIdFromUrl } from '../../utils/video/identity'
import { extractVideoPosts } from '../../utils/video/posts'
import { normalizeMediaUrl } from '../../utils/video/variants'
import type { BroadcastReplay } from '../../utils/replay/broadcast'

/**
 * Broadcast identifier shared by the metadata and replay fixtures.
 */
const id = '2POrzNVOKzVLpg'
/**
 * Observed GraphQL request fixture carrying broadcast metadata.
 */
const metadataUrl = 'https://x.com/i/api/graphql/example/BroadcastQuery'
/**
 * Observed playback status URL paired with the broadcast's media key.
 */
const streamUrl = 'https://x.com/i/api/1.1/live_video_stream/status/28_123'
/**
 * Replay master URL on an allowed media host.
 */
const playlist = 'https://video.twimg.com/replay/master.m3u8?source=example'
/**
 * Finished broadcast fixture marked as available for replay.
 */
const broadcast = {
  broadcast_id: id,
  media_key: '28_123',
  state: 'ENDED',
  available_for_replay: true,
  status: 'An archived broadcast',
}

test('reports malformed UTF-8 playlists as unsupported replay data', () => {
  expect(decodeReplayPlaylist(new TextEncoder().encode('#EXTM3U\n'))).toBe(
    '#EXTM3U\n',
  )
  expect(() => decodeReplayPlaylist(Uint8Array.of(0xff))).toThrow(
    ReplayFormatError,
  )
})

test('requires AAC in a replay output when the playlist declares audio', async () => {
  function box(type: string, ...payload: Uint8Array[]) {
    const size = 8 + payload.reduce((total, bytes) => total + bytes.length, 0)
    const header = Buffer.alloc(8)

    header.writeUInt32BE(size)
    header.write(type, 4)

    return Buffer.concat([header, ...payload])
  }

  function track(codec: string) {
    const stsd = box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box(codec))

    return box('trak', box('mdia', box('minf', box('stbl', stsd))))
  }

  function output(...codecs: string[]) {
    return new Blob([
      box('ftyp'),
      box('moov', box('mvex'), ...codecs.map(track)),
      box('moof'),
      box('mdat'),
    ])
  }

  await validateReplayMp4Output(output('avc3', 'mp4a'), true)
  await validateReplayMp4Output(output('avc1'), false)
  await expect(validateReplayMp4Output(output('avc1'), true)).rejects.toThrow(
    ReplayFormatError,
  )
  await expect(
    validateReplayMp4Output(output('avc1', 'ac-3'), true),
  ).rejects.toThrow(ReplayFormatError)
  await expect(validateReplayMp4Output(output('mp4a'), true)).rejects.toThrow(
    ReplayFormatError,
  )
  await expect(
    validateReplayMp4Output(output('avc1').slice(0, 20), false),
  ).rejects.toThrow(ReplayFormatError)
})

test('joins completed broadcasts and their captured source in either response order', () => {
  const tasks = [
    [metadataUrl, { data: { broadcast } }],
    [streamUrl, { source: { noRedirectPlaybackUrl: playlist } }],
  ] as const

  for (const pair of [tasks, [...tasks].reverse()]) {
    const replays: BroadcastReplay[] = []
    const { handleResponse } = createBroadcastCapture(replay =>
      replays.push(replay),
    )

    for (const [url, data] of pair) {
      handleResponse(url, data)
    }

    expect(replays.length).toBe(1)
    expect(replays[0]).toStrictEqual({
      post: {
        id: `broadcast-${id}`,
        broadcastId: id,
        text: broadcast.status,
        media: [],
      },
      playlist,
    })
    expect(normalizeBroadcastReplay(replays[0])?.playlist).toBe(playlist)
  }
})

test('ignores live, unrelated, and off-domain playback sources', () => {
  const replays: BroadcastReplay[] = []
  const { handleResponse } = createBroadcastCapture(replay =>
    replays.push(replay),
  )

  handleResponse(metadataUrl, {
    data: { broadcast: { ...broadcast, state: 'RUNNING' } },
  })
  handleResponse(streamUrl, { source: { location: playlist } })
  expect(replays.length).toBe(0)

  handleResponse(metadataUrl, {
    data: { broadcast: { ...broadcast, media_key: '28_456' } },
  })
  handleResponse('https://x.com/i/api/1.1/live_video_stream/status/28_456', {
    source: { location: 'https://video.twimg.com.example.com/replay.m3u8' },
  })
  expect(replays.length).toBe(0)
})

test('associates a timeline broadcast card with the same ID used on its standalone page', () => {
  const url = `https://x.com/i/broadcasts/${id}`
  const posts = extractVideoPosts({
    rest_id: '123',
    legacy: { full_text: 'Replay' },
    card: {
      legacy: {
        name: '123:broadcast',
        binding_values: [
          { key: 'broadcast_url', value: { string_value: url } },
        ],
      },
    },
  })

  expect(posts).toStrictEqual([
    {
      id: '123',
      text: 'Replay',
      media: [],
      author: undefined,
      createdAt: undefined,
      relatedBroadcastId: extractBroadcastIdFromUrl(url),
    },
  ])
  expect(
    extractBroadcastIdFromUrl(`https://example.org/i/broadcasts/${id}`),
  ).toBeUndefined()
})

test('honors the selected quality and resolves the default audio rendition', () => {
  const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English, main",DEFAULT=YES,URI="main.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Japanese",DEFAULT=NO,URI="alternate.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1080x1920,CODECS="avc1.640029,mp4a.40.2",AUDIO="audio"
large.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1100000,RESOLUTION=720x1280,CODECS="avc1.64001F,mp4a.40.2",AUDIO="audio"
mid.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=360x640,CODECS="av01.0.04M.08"
alternate-codec.m3u8
`
  const full = selectReplayVariant(master, playlist, 'highest')
  const capped = selectReplayVariant(master, playlist, '720p')

  expect(full?.height).toBe(1920)
  expect(capped?.videoUrl).toBe('https://video.twimg.com/replay/mid.m3u8')
  expect(capped?.audioUrl).toBe('https://video.twimg.com/replay/main.m3u8')
  expect(capped?.audioRequired).toBe(true)
  expect(selectReplayVariant(master, playlist, 'smallest')?.width).toBe(720)
  expect(() =>
    selectReplayVariant(
      master.replace('DEFAULT=YES', 'DEFAULT=NO'),
      playlist,
      'highest',
    ),
  ).toThrow(ReplayFormatError)
  expect(() =>
    selectReplayVariant(
      master.replace('large.m3u8', '//example.com/large.m3u8'),
      playlist,
      'highest',
    ),
  ).toThrow(ReplayFormatError)
})

test('retries another rendition in preference order without revisiting failed renditions', () => {
  const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="fallback",DEFAULT=YES,URI="fallback-audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=848x480
large.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=568x320,AUDIO="fallback"
medium.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=420x240,AUDIO="missing"
unsupported.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180
small.m3u8
`
  const first = selectReplayVariant(master, playlist, 'smallest')

  expect(first?.videoUrl).toBe(new URL('small.m3u8', playlist).href)
  expect(first?.segmentPlaylistUrls).toStrictEqual([
    new URL('large.m3u8', playlist).href,
  ])
  expect(first?.retry?.rendition).toStrictEqual({
    width: 568,
    height: 320,
    bitrate: 600000,
  })

  const second = selectReplayVariant(master, playlist, 'smallest', first?.retry)

  expect(second?.videoUrl).toBe(new URL('medium.m3u8', playlist).href)
  expect(second?.audioUrl).toBe(new URL('fallback-audio.m3u8', playlist).href)

  const third = selectReplayVariant(master, playlist, 'smallest', second?.retry)

  expect(third?.videoUrl).toBe(new URL('large.m3u8', playlist).href)
  expect(third?.retry).toBeUndefined()
  expect(() =>
    selectReplayVariant(
      master.replace('medium.m3u8', 'updated.m3u8'),
      playlist,
      'smallest',
      first?.retry,
    ),
  ).toThrow(ReplayFormatError)
})

test('chooses a playable quality when the preferred rendition has no usable audio group', () => {
  const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=848x480,AUDIO="missing"
preferred.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=568x320
playable.m3u8
`

  const selected = selectReplayVariant(master, playlist, 'highest')

  expect(selected?.videoUrl).toBe(new URL('playable.m3u8', playlist).href)
  expect(selected?.retry).toBeUndefined()
})

test('rejects truncated or misaligned transport packets before conversion', () => {
  const complete = new Uint8Array(376)

  complete[0] = 0x47
  complete[188] = 0x47
  expect(() => validateReplayTransportSegment(complete)).not.toThrow()
  expect(() =>
    validateReplayTransportSegment(complete.subarray(0, 375)),
  ).toThrow(ReplayFormatError)
  expect(() => validateReplayTransportSegment(new Uint8Array(188))).toThrow(
    ReplayFormatError,
  )
})

test('pairs independent transport segments by start time and duration across renditions', () => {
  const track = `#EXTM3U
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-PROGRAM-DATE-TIME:2026-11-02T14:58:06.395Z
#EXTINF:4.166,
one.ts
#EXT-X-PROGRAM-DATE-TIME:2026-11-02T14:58:10.559Z
#EXTINF:4.167,
two.ts
#EXT-X-ENDLIST
`
  const backup = track
    .replace('4.166,', '2.000,')
    .replace('two.ts', 'backup.ts')
  const primary = parseReplayTrack(track, playlist)

  expect(
    alignReplayTransportSegments(primary, parseReplayTrack(backup, playlist)),
  ).toStrictEqual([undefined, new URL('backup.ts', playlist).href])
  expect(
    alignReplayTransportSegments(
      primary,
      parseReplayTrack(
        backup.replace(
          '#EXT-X-PROGRAM-DATE-TIME:2026-11-02T14:58:06.395Z\n#EXTINF:2.000,\none.ts\n',
          '',
        ),
        playlist,
      ),
    ),
  ).toStrictEqual([undefined, new URL('backup.ts', playlist).href])
  expect(
    alignReplayTransportSegments(
      primary,
      parseReplayTrack(
        backup.replace('#EXT-X-INDEPENDENT-SEGMENTS', ''),
        playlist,
      ),
    ),
  ).toBeUndefined()
})

/**
 * Final fragmented MP4 playlist with one initialization segment and two media segments.
 */
const media = `#EXTM3U
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-TARGETDURATION:2
#EXT-X-MAP:URI="init.mp4?key=example"
#EXTINF:2,
parts/0001.m4s
#EXTINF:1.5,
parts/0002.m4s
#EXT-X-ENDLIST
`

test('keeps initialization and media segments in playlist order', () => {
  expect(selectReplayVariant(media, playlist, 'highest')).toBeUndefined()
  expect(parseReplayTrack(media, playlist)).toStrictEqual({
    init: 'https://video.twimg.com/replay/init.mp4?key=example',
    segments: [
      'https://video.twimg.com/replay/parts/0001.m4s',
      'https://video.twimg.com/replay/parts/0002.m4s',
    ],
  })
})

test('rejects unfinished and unsupported media playlists', () => {
  expect(() =>
    parseReplayTrack(media.replace('#EXT-X-ENDLIST', ''), playlist),
  ).toThrow(ReplayUnfinishedError)
  expect(() =>
    parseReplayTrack(media.replace('TYPE:VOD', 'TYPE:EVENT'), playlist),
  ).toThrow(ReplayUnfinishedError)

  for (const invalid of [
    media.replace('parts/0001.m4s', '//example.com/video.m4s'),
    media.replace('parts/0001.m4s', 'https://video.twimg.com:9999/video.m4s'),
    media.replace('parts/0001.m4s', 'https://name@video.twimg.com/video.m4s'),
    media.replace('parts/0001.m4s', 'video.ts'),
    media.replace(
      '#EXTINF:2,',
      '#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:2,',
    ),
    media.replace('#EXTINF:2,', '#EXT-X-DISCONTINUITY\n#EXTINF:2,'),
    media.replace('#EXTINF:2,', '#EXT-X-BYTERANGE:1000@0\n#EXTINF:2,'),
    media.replace('#EXTINF:1.5,', '#EXT-X-MAP:URI="second.mp4"\n#EXTINF:1.5,'),
  ]) {
    expect(() => parseReplayTrack(invalid, playlist)).toThrow(ReplayFormatError)
  }
})

test('accepts a long replay while bounding playlist complexity', () => {
  const track = (count: number) =>
    [
      '#EXTM3U',
      '#EXT-X-MAP:URI="init.mp4"',
      ...Array.from(
        { length: count },
        (_, index) => `#EXTINF:4,
part-${index}.m4s`,
      ),
      '#EXT-X-ENDLIST',
    ].join('\n')

  expect(parseReplayTrack(track(2160), playlist).segments.length).toBe(2160)
  expect(() =>
    parseReplayTrack(track(MAX_REPLAY_SEGMENTS + 1), playlist),
  ).toThrow(ReplayLimitError)
})

test('selects and parses the finished Periscope transport stream layout', () => {
  const url = 'https://prod-fastly-p.video.pscp.tv/replay/master.m3u8'
  const master = [
    '#EXTM3U',
    '#EXT-X-DYNAMICALLY-GENERATED',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
    '720p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=848x480,CODECS="avc1.64001e,mp4a.40.2"',
    '480p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=568x320,CODECS="avc1.640015,mp4a.40.2"',
    '320p.m3u8',
  ].join('\n')
  const videoUrl = 'https://prod-fastly-p.video.pscp.tv/replay/720p.m3u8'
  const media = [
    '#EXTM3U',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    '#EXTINF:4.2,',
    'one.ts',
    '#EXTINF:4.1,',
    'two.ts',
    '#EXT-X-ENDLIST',
  ].join('\n')

  expect(selectReplayVariant(master, url, 'highest')?.videoUrl).toBe(videoUrl)
  expect(selectReplayVariant(master, url, '480p')?.height).toBe(480)
  expect(selectReplayVariant(master, url, '360p')?.height).toBe(320)
  expect(parseReplayTrack(media, videoUrl)).toStrictEqual({
    segments: [
      'https://prod-fastly-p.video.pscp.tv/replay/one.ts',
      'https://prod-fastly-p.video.pscp.tv/replay/two.ts',
    ],
  })
  expect(() =>
    parseReplayTrack(
      media.replace('two.ts', 'https://video.twimg.com/two.ts'),
      videoUrl,
    ),
  ).toThrow(ReplayFormatError)
  expect(
    normalizeMediaUrl('https://prod-fastly-p.video.pscp.tv/replay/file.mp4'),
  ).toBeUndefined()
})

test('uses the remaining browser quota to budget input and assembly separately', () => {
  const gib = 1024 ** 3

  expect(getReplayStorageBudget({ quota: 8 * gib, usage: 4 * gib })).toBe(gib)
  expect(getReplayStorageBudget({ quota: 8 * gib, usage: 5 * gib }, true)).toBe(
    gib,
  )
  expect(getReplayStorageBudget({ quota: 5 * gib, usage: 6 * gib })).toBe(0)
  expect(() => getReplayStorageBudget({ quota: 0 })).toThrow(ReplayStorageError)
  expect(() => getReplayStorageBudget({ quota: Infinity, usage: 0 })).toThrow(
    ReplayStorageError,
  )
})

test('recognizes quota failures from the browser and media worker', () => {
  const quota = new DOMException('Storage is full', 'QuotaExceededError')
  const workerQuota = Object.assign(new Error('Storage is full'), {
    name: 'QuotaExceededError',
  })

  expect(isReplayQuotaError(quota)).toBe(true)
  expect(
    isReplayQuotaError(
      new AggregateError([workerQuota], 'Worker cleanup failed'),
    ),
  ).toBe(true)
  expect(isReplayQuotaError(new DOMException('Aborted', 'AbortError'))).toBe(
    false,
  )
})
