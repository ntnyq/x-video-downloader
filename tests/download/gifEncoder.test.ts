import { decodeGifFrames, readGifInfo } from '@ntnyq/gifkit/decode'
import { expect, test, vi } from 'vitest'
import { stubGlobals } from '../helpers/globals'
import type { GifEncoderRequest } from '../../entrypoints/gif/encodeGif'

test('encodes successive video frames as an opaque looping GIF with their original timing', async () => {
  const worker = new EventTarget()
  const postMessage = vi.fn<(message: Blob | null) => void>()

  stubGlobals({ self: Object.assign(worker, { postMessage }) })
  await import('../../entrypoints/gif/encode.worker')

  const frames = [
    { pixels: Uint8ClampedArray.of(255, 0, 0, 255, 0, 0, 0, 255), delay: 80 },
    { pixels: Uint8ClampedArray.of(0, 0, 255, 255, 0, 0, 0, 0), delay: 90 },
  ]

  for (const frame of frames) {
    worker.dispatchEvent(
      new MessageEvent<GifEncoderRequest>('message', {
        data: { type: 'frame', width: 2, height: 1, ...frame },
      }),
    )
  }

  expect(postMessage.mock.calls).toStrictEqual([[null], [null]])

  worker.dispatchEvent(
    new MessageEvent<GifEncoderRequest>('message', {
      data: { type: 'finish' },
    }),
  )
  const blob = postMessage.mock.lastCall?.[0]

  expect.assert(blob instanceof Blob)
  expect(blob.type).toBe('image/gif')

  const bytes = new Uint8Array(await blob.arrayBuffer())
  const info = readGifInfo(bytes)

  expect(info).toMatchObject({ width: 2, height: 1, loop: 0 })
  expect(info.frames.map(frame => frame.delayMs)).toStrictEqual([80, 90])
  expect(
    Array.from(decodeGifFrames(bytes), frame => [...frame.pixels]),
  ).toStrictEqual([
    [255, 0, 0, 255, 0, 0, 0, 255],
    [0, 0, 255, 255, 0, 0, 0, 255],
  ])
})
