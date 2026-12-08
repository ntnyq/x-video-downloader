import { browser } from '#imports'
import {
  buildFilename,
  validateFilenameTemplate,
} from '~/utils/download/filename'
import { normalizeBatchRequest } from '~/utils/download/requests'
import { saveBlob } from '~/utils/download/saveBlob'
import { isRecord } from '~/utils/isRecord'
import { logger } from '~/utils/logger'
import { encodeGif } from './encodeGif'
import type { DownloadRequest } from '~/types/video'

const HISTORY_KEY = 'gifDownloadHistory'
const MAX_HISTORY = 250
const log = logger.withTag('gif')

export type GifDownloadProgress =
  | 'waiting'
  | 'fetching'
  | 'saving'
  | {
      completed: number
      total: number
    }

/** Restores and validates the job associated with this extension tab. */
export async function getGifJob() {
  const response: unknown = await browser.runtime.sendMessage({
    type: 'get-gif-job',
  })

  if (
    !isRecord(response)
    || response['ok'] !== true
    || !isRecord(response['job'])
  ) {
    return
  }

  const { requests, saveAs, filenameTemplate } = response['job']
  const normalized = normalizeBatchRequest({
    type: 'download-videos',
    requests,
  })

  if (
    !normalized?.every(request => request.kind === 'animated_gif')
    || typeof saveAs !== 'boolean'
    || typeof filenameTemplate !== 'string'
    || validateFilenameTemplate(filenameTemplate)
  ) {
    return
  }

  return {
    requests: normalized,
    saveAs,
    filenameTemplate,
  }
}

/** Reads the bounded history of GIFs saved by the converter. */
async function readHistory() {
  const history = (await browser.storage.local.get(HISTORY_KEY))[HISTORY_KEY]

  return Array.isArray(history) ? history.filter(isRecord) : []
}

/** Converts and saves one item after checking this format's native history. */
export async function downloadGif(
  request: DownloadRequest,
  settings: { filenameTemplate: string; saveAs: boolean },
  force: boolean,
  signal: AbortSignal,
  onProgress: (progress: GifDownloadProgress) => void,
) {
  onProgress('waiting')

  return navigator.locks.request('xvd:gif-conversion', { signal }, async () => {
    const key = `${request.postId}/${request.mediaIndex}`
    const history = await readHistory().catch(error => {
      log.warn('Could not read GIF download history', error)

      return []
    })
    const previous = history.find(item => item['key'] === key)

    if (!force && previous && typeof previous['id'] === 'number') {
      const [native] = await browser.downloads.search({ id: previous['id'] })

      if (
        native?.state === 'complete'
        && native.exists
        && native.byExtensionId === browser.runtime.id
        && native.url === previous['url']
      ) {
        return {
          status: 'duplicate',
        } as const
      }
    }

    signal.throwIfAborted()
    onProgress('fetching')
    const { file, width, height } = await encodeGif(
      request.url,
      signal,
      (completed, total) => {
        onProgress({ completed, total })
      },
    )
    const filename = buildFilename(
      request,
      settings.filenameTemplate,
      { width, height },
      'gif',
    )

    onProgress('saving')
    const saved = await saveBlob(file, filename, settings.saveAs, signal)

    await browser.storage.local
      .set({
        [HISTORY_KEY]: [
          { key, ...saved },
          ...history.filter(item => item['key'] !== key),
        ].slice(0, MAX_HISTORY),
      })
      .catch(error => log.warn('Could not record GIF download', error))

    return {
      status: 'complete',
      filename,
    } as const
  })
}
