import { normalizeMediaUrl } from '~/utils/video/variants'

/**
 * Maximum size of the MP4 input in bytes, enforced while reading the response.
 */
const MAX_SOURCE_BYTES = 32 * 1024 * 1024
/**
 * Maximum source video duration in seconds accepted by the converter.
 */
const MAX_DURATION_SECONDS = 60
/**
 * Maximum output width or height in pixels; shorter edges scale proportionally.
 */
const MAX_EDGE = 480
/**
 * Maximum number of samples encoded for one GIF, even for long sources.
 */
const MAX_FRAMES = 240
/**
 * Target time in centiseconds between sampled frames before applying the frame cap.
 */
const TARGET_FRAME_CS = 8
/**
 * Timeout in milliseconds for fetching the source or waiting for one media or worker event.
 */
const OPERATION_TIMEOUT_MS = 20_000

/**
 * Worker messages that append one frame or request the finalized GIF.
 */
export type GifEncoderRequest =
  | {
      type: 'frame'
      /**
       * Interleaved RGBA bytes transferred from the canvas to the worker.
       */
      pixels: Uint8ClampedArray<ArrayBuffer>
      /**
       * Scaled frame width in pixels.
       */
      width: number
      /**
       * Scaled frame height in pixels.
       */
      height: number
      /**
       * Time in milliseconds to display this frame.
       */
      delay: number
    }
  | { type: 'finish' }

/**
 * Fetches only a validated source without credentials, redirects, or an unbounded body.
 *
 * @param url - Candidate HTTPS MP4 URL from the X animation request.
 * @param signal - Cancels the request and response body read.
 * @returns The bounded source bytes packaged as an MP4 blob.
 */
async function fetchSource(url: string, signal: AbortSignal) {
  const source = normalizeMediaUrl(url)

  if (!source) {
    throw new Error('Invalid GIF source')
  }

  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  const timer = setTimeout(
    () => controller.abort(new Error('GIF source timed out')),
    OPERATION_TIMEOUT_MS,
  )

  signal.addEventListener('abort', abort, { once: true })

  try {
    signal.throwIfAborted()
    const response = await fetch(source, {
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    })

    if (
      !response.ok
      || !response.body
      || Number(response.headers.get('content-length')) > MAX_SOURCE_BYTES
    ) {
      throw new Error('Invalid GIF source response')
    }

    const reader = response.body.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let bytes = 0

    while (true) {
      const { done, value } = await reader.read()

      if (done) {
        return new Blob(chunks, { type: 'video/mp4' })
      }

      bytes += value.byteLength

      if (bytes > MAX_SOURCE_BYTES) {
        throw new Error('GIF source exceeds the size limit')
      }

      chunks.push(value)
    }
  } finally {
    controller.abort()
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

/**
 * Waits for a media or worker step and releases its listeners on every exit.
 *
 * @param target - Media element or encoder worker that reports completion.
 * @param name - Event that ends the step successfully.
 * @param signal - Aborts the step and propagates the cancellation reason.
 * @param start - Starts the step after its listeners are in place.
 * @returns The successful completion event.
 */
function waitForStep(
  target: EventTarget,
  name: string,
  signal: AbortSignal,
  start: () => void,
): Promise<Event> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()

    const timeout = setTimeout(fail, OPERATION_TIMEOUT_MS)

    function cleanup() {
      clearTimeout(timeout)
      target.removeEventListener(name, complete)
      target.removeEventListener('error', fail)
      signal.removeEventListener('abort', abort)
    }

    function complete(event: Event) {
      cleanup()
      resolve(event)
    }

    function fail() {
      cleanup()
      reject(new Error(`GIF conversion step failed: ${name}`))
    }

    function abort() {
      cleanup()
      reject(signal.reason)
    }

    target.addEventListener(name, complete, { once: true })
    target.addEventListener('error', fail, { once: true })
    signal.addEventListener('abort', abort, { once: true })

    try {
      start()
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}

/**
 * Decodes bounded, evenly spaced frames and encodes a looping GIF in a Worker.
 *
 * @param url - Source MP4 for the X animation.
 * @param signal - Cancels the input fetch and subsequent media or encoder steps.
 * @param onProgress - Reports encoded and total frame counts, including zero before encoding starts.
 * @returns The GIF blob and its scaled dimensions in pixels.
 */
export async function encodeGif(
  url: string,
  signal: AbortSignal,
  onProgress: (completed: number, total: number) => void,
) {
  const source = await fetchSource(url, signal)
  const video = document.createElement('video')
  const sourceUrl = URL.createObjectURL(source)
  let worker: Worker | undefined

  try {
    video.preload = 'auto'
    video.muted = true
    await waitForStep(video, 'loadeddata', signal, () => {
      video.src = sourceUrl
    })

    if (
      !Number.isFinite(video.duration)
      || video.duration <= 0
      || video.duration > MAX_DURATION_SECONDS
      || !video.videoWidth
      || !video.videoHeight
    ) {
      throw new Error('Unsupported GIF source dimensions or duration')
    }

    const scale = Math.min(
      1,
      MAX_EDGE / Math.max(video.videoWidth, video.videoHeight),
    )
    const canvas = document.createElement('canvas')
    const width = (canvas.width = Math.max(
      1,
      Math.round(video.videoWidth * scale),
    ))
    const height = (canvas.height = Math.max(
      1,
      Math.round(video.videoHeight * scale),
    ))
    const context = canvas.getContext('2d', { willReadFrequently: true })

    if (!context) {
      throw new Error('Could not read GIF frames')
    }

    const encoder = new Worker(new URL('./encode.worker.ts', import.meta.url), {
      type: 'module',
    })

    worker = encoder

    // Round cumulative boundaries to preserve the total duration, with a 2-centisecond minimum.
    const duration = Math.max(2, Math.round(video.duration * 100))
    const frames = Math.min(MAX_FRAMES, Math.ceil(duration / TARGET_FRAME_CS))

    onProgress(0, frames)

    for (let index = 0; index < frames; index++) {
      const start = Math.round((duration * index) / frames)
      const end = Math.round((duration * (index + 1)) / frames)

      // loadeddata supplied the first frame. Seeking the same time may emit no event.
      if (index) {
        await waitForStep(video, 'seeked', signal, () => {
          video.currentTime = start / 100
        })
      }

      context.drawImage(video, 0, 0, width, height)
      const pixels = context.getImageData(0, 0, width, height).data
      const frame: GifEncoderRequest = {
        type: 'frame',
        pixels,
        width,
        height,
        delay: (end - start) * 10,
      }

      await waitForStep(encoder, 'message', signal, () => {
        // Transfer pixels to the worker and wait for its acknowledgment before sampling again.
        encoder.postMessage(frame, [pixels.buffer])
      })
      onProgress(index + 1, frames)
    }

    const result = await waitForStep(encoder, 'message', signal, () => {
      encoder.postMessage({ type: 'finish' } satisfies GifEncoderRequest)
    })

    if (!(result instanceof MessageEvent) || !(result.data instanceof Blob)) {
      throw new TypeError('GIF encoder returned an invalid file')
    }

    return {
      file: result.data,
      width,
      height,
    }
  } finally {
    worker?.terminate()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(sourceUrl)
  }
}
