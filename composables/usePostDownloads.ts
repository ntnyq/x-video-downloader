import { isArray, isString, isUndefined } from '@ntnyq/utils'
import { browser } from '#imports'
import { DOWNLOAD_REFRESH_INTERVAL_MS } from '~/constants/download'
import { isDownloadStatus } from '~/utils/download/history'
import { localizeDownloadError } from '~/utils/i18n'
import { isRecord } from '~/utils/isRecord'
import type { MaybeRefOrGetter } from 'vue'
import type { DownloadStatus } from '~/types/download'
import type { DownloadRequest } from '~/types/video'

/**
 * Tracks download history, batch requests, and repeat confirmations for the active view.
 *
 * @param postId - Reactive post filter; omit it to load history for all posts.
 * @param contextKey - Reactive view identity used to discard replies for a previous selection.
 * @param options - Controls automatic progress refresh.
 * @param options.autoRefresh - Whether to refresh on mount, on context changes, and periodically. Defaults to true.
 * @returns Download state and actions scoped to the current view.
 */
export function usePostDownloads(
  postId?: MaybeRefOrGetter<string>,
  contextKey?: MaybeRefOrGetter<string>,
  options: {
    /**
     * Whether to refresh progress on mount, context changes, and an interval.
     * @default true
     */
    autoRefresh?: boolean
  } = {},
) {
  const downloads = shallowRef<DownloadStatus[]>([])
  const isPending = shallowRef(false)
  const isActionPending = shallowRef(false)
  const message = shallowRef('')
  const duplicateRequests = shallowRef<DownloadRequest[]>([])
  const readonlyDuplicateRequests = readonly(duplicateRequests)

  const requestError = shallowRef('')
  const progressError = shallowRef('')

  let refreshingVersion: number | undefined
  let isDisposed = false
  let scopeVersion = 0

  /**
   * Loads and validates download progress for the current post.
   * Responses for a previous post or disposed scope cannot replace the current list.
   *
   * @returns A promise that settles after the refresh attempt or an overlapping-call skip.
   */
  async function refresh() {
    const version = scopeVersion

    if (refreshingVersion === version || isDisposed) {
      return
    }

    refreshingVersion = version
    const id = toValue(postId)

    try {
      const response: unknown = await browser.runtime.sendMessage({
        type: 'get-downloads',
        postId: id,
      })

      if (
        !isRecord(response)
        || response['ok'] !== true
        || !isArray(response['downloads'])
      ) {
        throw new Error(i18n.t('download.progressReadFailed'))
      }

      if (!isDisposed && version === scopeVersion && id === toValue(postId)) {
        // This channel is served only by our background; keep boundary checks
        // for required identity and state before rendering native API data.
        downloads.value = response['downloads']
          .filter(isDownloadStatus)
          .filter(item => isUndefined(id) || item.postId === id)
        progressError.value = ''
      }
    } catch {
      if (!isDisposed && version === scopeVersion && id === toValue(postId)) {
        progressError.value = i18n.t('download.progressReadFailed')
      }
    } finally {
      if (refreshingVersion === version) {
        refreshingVersion = undefined
      }
    }
  }

  /**
   * Starts selected downloads and reports individual batch failures in the UI.
   * The progress list is refreshed after every attempted batch.
   *
   * @param requests - Validated requests for the selected videos across the visible posts.
   * @returns A promise resolving after the batch attempt and progress refresh.
   */
  async function submitDownloadRequests(
    requests: DownloadRequest[],
    force = false,
  ) {
    if (!requests.length || isPending.value || isDisposed) {
      return
    }

    const version = scopeVersion

    isPending.value = true
    requestError.value = ''
    duplicateRequests.value = []
    message.value =
      requests.length > 1
        ? i18n.t('download.startingBatch', [requests.length])
        : i18n.t('download.starting')

    try {
      const response: unknown = await browser.runtime.sendMessage({
        type: 'download-videos',
        requests,
        force,
      })

      if (
        !isRecord(response)
        || response['ok'] !== true
        || !isArray(response['results'])
      ) {
        throw new Error(
          isRecord(response) && isString(response['error'])
            ? localizeDownloadError(response['error'])
            : i18n.t('errors.downloadFailed'),
        )
      }

      if (isDisposed || version !== scopeVersion) {
        return
      }

      const results = response['results'].filter(isRecord)
      const failures = results.filter(
        item => !isRecord(item['result']) || item['result']['ok'] !== true,
      )

      duplicateRequests.value = requests.filter(request =>
        failures.some(
          item =>
            item['postId'] === request.postId
            && item['mediaIndex'] === request.mediaIndex
            && isRecord(item['result'])
            && item['result']['error'] === 'duplicateDownload',
        ),
      )
      const conversions = results.filter(
        ({ result }) =>
          isRecord(result)
          && result['ok'] === true
          && result['conversion'] === 'gif',
      ).length
      const queued = results.length - failures.length - conversions

      message.value = [
        queued || !conversions ? i18n.t('download.created', [queued]) : '',
        conversions ? i18n.t('gif.opened') : '',
      ]
        .filter(Boolean)
        .join(' ')
      const errors = failures.filter(
        item =>
          !isRecord(item['result'])
          || item['result']['error'] !== 'duplicateDownload',
      )

      if (errors.length) {
        requestError.value = errors
          .map(item =>
            i18n.t('download.postVideoError', [
              String(item['postId']),
              String(item['mediaIndex']),
              localizeDownloadError(
                isRecord(item['result']) ? item['result']['error'] : undefined,
              ),
            ]),
          )
          .join(' · ')
      }
    } catch (error) {
      if (isDisposed || version !== scopeVersion) {
        return
      }

      requestError.value =
        error instanceof Error ? error.message : i18n.t('errors.downloadFailed')
      message.value = ''
    } finally {
      isPending.value = false
      await refresh()
    }
  }

  /**
   * Cancels or retries an owned download and refreshes its progress.
   * Concurrent actions are ignored and browser failures become localized UI errors.
   *
   * @param downloadId - Browser identifier of the owned download.
   * @param action - Whether to cancel the transfer or retry its original request.
   * @returns A promise resolving after the action attempt and progress refresh.
   */
  async function action(
    downloadId: number,
    action: 'cancel' | 'retry' | 'pause' | 'resume',
  ) {
    if (isActionPending.value || isDisposed) {
      return
    }

    const version = scopeVersion

    isActionPending.value = true
    requestError.value = ''

    try {
      const response: unknown = await browser.runtime.sendMessage({
        type: 'download-action',
        downloadId,
        action,
      })

      if (!isRecord(response) || response['ok'] !== true) {
        throw new Error(
          isRecord(response) && isString(response['error'])
            ? localizeDownloadError(response['error'])
            : i18n.t('errors.actionFailed'),
        )
      }

      if (isDisposed || version !== scopeVersion) {
        return
      }

      message.value =
        action === 'cancel'
          ? i18n.t('download.cancelled')
          : action === 'pause'
            ? i18n.t('download.paused')
            : action === 'resume'
              ? i18n.t('download.resumed')
              : i18n.t('download.retried')
    } catch (error) {
      if (isDisposed || version !== scopeVersion) {
        return
      }

      requestError.value =
        error instanceof Error ? error.message : i18n.t('errors.actionFailed')
    } finally {
      isActionPending.value = false
      await refresh()
    }
  }

  /**
   * Clears only terminal records selected by the history view, without deleting files.
   */
  async function clear(ids: number[]) {
    if (isActionPending.value || !ids.length || isDisposed) {
      return
    }

    const version = scopeVersion

    isActionPending.value = true
    requestError.value = ''

    try {
      const response: unknown = await browser.runtime.sendMessage({
        type: 'clear-downloads',
        ids,
      })

      if (!isRecord(response) || response['ok'] !== true) {
        throw new Error(
          localizeDownloadError(
            isRecord(response) ? response['error'] : 'actionFailed',
          ),
        )
      }

      if (!isDisposed && version === scopeVersion) {
        message.value = i18n.t('history.cleared')
      }
    } catch (error) {
      if (isDisposed || version !== scopeVersion) {
        return
      }

      requestError.value =
        error instanceof Error ? error.message : i18n.t('errors.actionFailed')
    } finally {
      isActionPending.value = false
      await refresh()
    }
  }

  /**
   * Repeats only the completed downloads explicitly confirmed by the user.
   */
  function confirmDuplicates() {
    return submitDownloadRequests([...duplicateRequests.value], true)
  }

  /**
   * Dismisses the pending repeat-download choice.
   */
  function dismissDuplicates() {
    duplicateRequests.value = []
  }

  watch(
    [() => toValue(postId), () => toValue(contextKey)],
    () => {
      scopeVersion++
      downloads.value = []
      duplicateRequests.value = []
      message.value = ''
      requestError.value = ''
      progressError.value = ''

      if (options.autoRefresh !== false) {
        refresh()
      }
    },
    { immediate: true },
  )

  if (options.autoRefresh !== false) {
    useIntervalFn(() => {
      refresh()
    }, DOWNLOAD_REFRESH_INTERVAL_MS)
  }

  onScopeDispose(() => {
    isDisposed = true
  })

  return {
    downloads,
    isPending,
    isActionPending,
    message,
    requestError,
    progressError,

    submitDownloadRequests,
    action,
    refresh,
    clear,
    duplicateRequests: readonlyDuplicateRequests,
    confirmDuplicates,
    dismissDuplicates,
  }
}
