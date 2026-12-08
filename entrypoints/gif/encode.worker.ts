import { GifEncoder } from '@ntnyq/gifkit'
import type { GifEncoderRequest } from './encodeGif'

/**
 * Encoder for one GIF, initialized once the first frame supplies its dimensions.
 */
let encoder: GifEncoder | undefined

self.addEventListener(
  'message',
  ({ data }: MessageEvent<GifEncoderRequest>) => {
    if (data.type === 'finish') {
      if (!encoder) {
        throw new Error('Cannot finish a GIF without frames')
      }

      self.postMessage(new Blob([encoder.finish()], { type: 'image/gif' }))

      return
    }

    const { pixels, width, height, delay } = data

    encoder ??= new GifEncoder({
      width,
      height,
      loop: 0,
      // Video frames are encoded as opaque RGB.
      alphaThreshold: 0,
    })
    encoder.addFrame(pixels, { delayMs: delay, disposal: 'unspecified' })
    self.postMessage(null)
  },
)
