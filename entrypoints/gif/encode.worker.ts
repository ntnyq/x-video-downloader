import { applyPalette, GIFEncoder, quantize } from 'gifenc'
import type { GifEncoderRequest } from './encodeGif'

const encoder = GIFEncoder()

self.addEventListener(
  'message',
  ({ data }: MessageEvent<GifEncoderRequest>) => {
    if (data.type === 'finish') {
      encoder.finish()

      // The encoder may keep spare capacity. Send only the finished file bytes.
      self.postMessage(new Blob([encoder.bytes()], { type: 'image/gif' }))

      return
    }

    const { pixels, width, height, delay } = data
    const palette = quantize(pixels, 256)

    encoder.writeFrame(applyPalette(pixels, palette), width, height, {
      delay,
      palette,
      repeat: 0,
    })
    self.postMessage(null)
  },
)
