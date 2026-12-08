import { expect, test, vi } from 'vitest'
import { stageReplay } from '../../entrypoints/replay/stageReplay'

test('stages an aligned backup segment and records the rendition switch for remuxing', async () => {
  const master = 'https://video.twimg.com/replay/master.m3u8'
  const media = `#EXTM3U
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-PROGRAM-DATE-TIME:2026-11-02T14:58:06Z
#EXTINF:4,
first.ts
#EXT-X-PROGRAM-DATE-TIME:2026-11-02T14:58:10Z
#EXTINF:4,
second.ts
#EXT-X-ENDLIST
`
  const first = new Uint8Array(376)
  const backup = new Uint8Array(188)

  first[0] = 0x47
  first[188] = 0x47
  backup[0] = 0x47
  backup[1] = 0x01

  const responses = new Map<string, BodyInit>([
    [
      'master.m3u8',
      `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=848x480
primary.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=568x320
backup.m3u8
`,
    ],
    ['primary.m3u8', media],
    ['backup.m3u8', media.replace('second.ts', 'backup.ts')],
    ['first.ts', first],
    ['second.ts', new Uint8Array(188)],
    ['backup.ts', backup],
  ])
  const requested: string[] = []
  const written: Uint8Array<ArrayBuffer>[] = []
  const progress: number[] = []

  vi.spyOn(globalThis, 'fetch').mockImplementation(url => {
    expect.assert(typeof url === 'string')
    const resource = url.slice(new URL('.', master).href.length)
    const body = responses.get(resource)

    expect.assert(body, `Unexpected replay resource: ${url}`)
    requested.push(resource)

    return Promise.resolve(new Response(body))
  })

  const directory = {
    getFileHandle(name: string) {
      expect(name).toBe('video.ts')

      return {
        createWritable() {
          return {
            write: (bytes: Uint8Array<ArrayBuffer>) => written.push(bytes),
            close: () => {},
            abort: () => Promise.resolve(),
          }
        },
        getFile: () => new File(written, name),
      }
    },
  } as unknown as FileSystemDirectoryHandle

  const staged = await stageReplay(master, directory, {
    quality: 'highest',
    inputBudget: first.byteLength + backup.byteLength,
    signal: new AbortController().signal,
    onProgress: ({ completed }) => progress.push(completed),
  })

  expect.assert(!(staged.video instanceof Blob))
  expect(staged.video.segmentOffsets).toStrictEqual([0, first.byteLength])
  expect(staged.video.renditionSwitches).toStrictEqual([1])
  expect(staged.stagedBytes).toBe(first.byteLength + backup.byteLength)
  expect(written).toStrictEqual([first, backup])
  expect(progress).toStrictEqual([0, 1, 2])
  expect(requested).toStrictEqual([
    'master.m3u8',
    'primary.m3u8',
    'first.ts',
    'second.ts',
    'backup.m3u8',
    'backup.ts',
  ])
})
