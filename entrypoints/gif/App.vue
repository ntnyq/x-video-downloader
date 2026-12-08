<script lang="ts" setup>
import { i18n } from '#i18n'
import { browser } from '#imports'
import { Button } from '~/components/ui/button'
import { useTheme } from '~/composables/useTheme'
import {
  BlobSaveCancelledError,
  BlobSaveError,
} from '~/utils/download/blobSaveErrors'
import { logger } from '~/utils/logger'
import { downloadGif, getGifJob } from './downloadGif'
import type { DownloadRequest } from '~/types/video'
import type { GifDownloadProgress } from './downloadGif'

/**
 * Per-item states displayed while a conversion is queued, running, or finished.
 */
type GifItemState =
  | { status: 'pending' | 'duplicate' | 'cancelled' }
  | { status: 'failed'; message: string }
  | { status: 'complete'; filename: string }
  | { status: 'active'; progress: GifDownloadProgress }

/**
 * One source from the background job and its current conversion state.
 */
interface GifItem {
  /**
   * Validated MP4 source and metadata used to name the converted file.
   */
  request: DownloadRequest
  /**
   * Current progress or result for this item.
   */
  state: GifItemState
}

/**
 * Extension accent variables applied to the conversion page.
 */
const { themeStyle } = useTheme()

/**
 * Whether the page is restoring the job and checking host access.
 */
const isLoading = shallowRef(true)
/**
 * Whether the page must request source host access from a user gesture.
 */
const isPermissionNeeded = shallowRef(false)
/**
 * Cancellation controller for the active run, including all selected items.
 */
const controller = shallowRef<AbortController>()
/**
 * Validated requests and settings restored for this converter tab.
 */
const job = shallowRef<Awaited<ReturnType<typeof getGifJob>>>()
/**
 * Reactive conversion rows backed by the source requests.
 */
const items = ref<GifItem[]>([])
/**
 * Localized error for job restoration or source host permission.
 */
const pageError = shallowRef('')

/**
 * Rows still waiting for their first conversion attempt.
 */
const pendingItems = computed(() =>
  items.value.filter(item => item.state.status === 'pending'),
)

/**
 * Optional origin access needed to fetch X's source MP4 in this extension tab.
 */
const permission = {
  origins: ['https://video.twimg.com/*'],
}
/**
 * Logger for conversion page access and item failures.
 */
const log = logger.withTag('gif')

/**
 * Aborts the current run when the user cancels or leaves the page.
 */
function cancel() {
  controller.value?.abort()
}

/**
 * Resolves the localized badge text for a queued, duplicate, or cancelled item.
 *
 * @param status - Row state with a fixed label.
 * @returns The localized badge text.
 */
function itemStatus(status: 'pending' | 'duplicate' | 'cancelled') {
  /**
   * Translation keys for rows that use a fixed status badge.
   */
  const labels = {
    /**
     * The row is waiting for conversion to start.
     */
    pending: 'download.state.queued',
    /**
     * A completed GIF already exists and the user can confirm another download.
     */
    duplicate: 'gif.duplicate',
    /**
     * The current attempt was cancelled.
     */
    cancelled: 'download.state.cancelled',
  } as const

  return i18n.t(labels[status])
}

/**
 * Converts the selected items sequentially and records each result independently.
 *
 * @param selected - Pending rows or rows explicitly selected for another attempt.
 * @param event - User gesture that lets the page request host permission when needed.
 */
async function run(selected: GifItem[], event?: MouseEvent) {
  const settings = job.value

  if (
    !settings
    || !selected.length
    || controller.value
    || (event && !event.isTrusted)
  ) {
    return
  }

  pageError.value = ''
  const abort = new AbortController()

  controller.value = abort

  try {
    if (event && !(await browser.permissions.request(permission))) {
      isPermissionNeeded.value = true
      pageError.value = i18n.t('gif.permissionDenied')

      return
    }

    isPermissionNeeded.value = false

    for (const item of selected) {
      if (abort.signal.aborted) {
        break
      }

      try {
        item.state = await downloadGif(
          item.request,
          settings,
          item.state.status === 'duplicate',
          abort.signal,
          progress => {
            item.state = { status: 'active', progress }
          },
        )
      } catch (error) {
        if (abort.signal.aborted || error instanceof BlobSaveCancelledError) {
          item.state = { status: 'cancelled' }
        } else {
          log.warn('GIF download failed', error)
          item.state = {
            status: 'failed',
            message: i18n.t(
              error instanceof BlobSaveError ? 'gif.saveFailed' : 'gif.failed',
            ),
          }
        }
      }
    }
  } catch (error) {
    log.warn('Could not request GIF host permission', error)
    pageError.value = i18n.t('gif.permissionDenied')
  } finally {
    controller.value = undefined
  }
}

/**
 * Restores the tab's job and starts pending conversions automatically if host access is already granted.
 */
async function load() {
  try {
    job.value = await getGifJob()

    if (job.value) {
      items.value = job.value.requests.map(request => ({
        request,
        state: { status: 'pending' },
      }))
      isPermissionNeeded.value =
        !(await browser.permissions.contains(permission))
      isLoading.value = false

      if (!isPermissionNeeded.value) {
        await run(pendingItems.value)
      }
    } else {
      pageError.value = i18n.t('gif.sourceUnavailable')
    }
  } catch (error) {
    log.warn('Could not load GIF conversion task', error)
    pageError.value = i18n.t('gif.sourceUnavailable')
  } finally {
    isLoading.value = false
  }
}

onMounted(() => {
  return load()
})
useEventListener(window, 'pagehide', cancel)
</script>

<template>
  <main
    :style="themeStyle"
    class="min-h-screen bg-background px-4 py-8 text-foreground font-sans sm:py-14"
  >
    <section
      class="mx-auto max-w-lg space-y-5 rounded-xl border border-border bg-card p-5 sm:p-7"
    >
      <header class="flex items-center gap-3">
        <span
          class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary"
        >
          <UiIcon
            name="download"
            class="size-5"
          />
        </span>
        <h1 class="text-xl font-semibold">{{ i18n.t('gif.title') }}</h1>
      </header>
      <p
        v-if="isLoading"
        role="status"
        class="text-sm text-muted-foreground"
      >
        {{ i18n.t('replay.validating') }}
      </p>
      <p
        v-if="isPermissionNeeded"
        class="text-sm text-muted-foreground"
      >
        {{ i18n.t('gif.permissionHelp') }}
      </p>
      <p
        v-if="pageError"
        role="alert"
        class="text-sm text-destructive"
      >
        {{ pageError }}
      </p>
      <ul
        v-if="items.length"
        class="divide-y divide-border rounded-lg border border-border"
      >
        <li
          v-for="item in items"
          :key="`${item.request.postId}/${item.request.mediaIndex}`"
          class="px-4 py-3"
        >
          <div
            class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
          >
            <a
              :href="`https://x.com/i/status/${item.request.postId}`"
              target="_blank"
              rel="noreferrer"
              class="inline-flex items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline"
            >
              {{ item.request.author ? `@${item.request.author} · ` : ''
              }}{{ i18n.t('gif.number', [item.request.mediaIndex]) }}
              <UiIcon
                name="external"
                class="size-3 text-muted-foreground"
              />
            </a>
            <span
              v-if="item.state.status === 'complete'"
              role="status"
              class="inline-flex items-center gap-1.5 text-xs font-medium"
            >
              <UiIcon
                name="check"
                class="size-3.5 text-primary"
              />
              {{ i18n.t('download.state.complete') }}
            </span>
            <Button
              @click="run([item], $event)"
              v-else-if="
                item.state.status === 'duplicate'
                || item.state.status === 'failed'
                || item.state.status === 'cancelled'
              "
              :disabled="!!controller"
              size="sm"
              variant="outline"
            >
              {{
                i18n.t(
                  item.state.status === 'duplicate'
                    ? 'download.again'
                    : 'common.retry',
                )
              }}
            </Button>
          </div>
          <p
            v-if="item.state.status === 'complete'"
            class="mt-1 break-all text-xs text-muted-foreground"
          >
            {{ item.state.filename }}
          </p>
          <p
            v-else-if="item.state.status === 'failed'"
            role="alert"
            class="mt-1 text-xs text-destructive"
          >
            {{ item.state.message }}
          </p>
          <div
            v-else-if="item.state.status === 'active'"
            class="mt-2 space-y-1"
          >
            <p
              role="status"
              class="text-xs text-muted-foreground"
            >
              {{
                typeof item.state.progress === 'string'
                  ? i18n.t(`gif.${item.state.progress}`)
                  : i18n.t('gif.encoding')
              }}
            </p>
            <progress
              v-if="typeof item.state.progress !== 'string'"
              :value="item.state.progress.completed"
              :max="item.state.progress.total"
              :aria-label="i18n.t('gif.encoding')"
              class="block h-2 w-full accent-primary"
            />
          </div>
          <p
            v-else
            class="mt-1 text-xs text-muted-foreground"
          >
            {{ itemStatus(item.state.status) }}
          </p>
        </li>
      </ul>
      <Button
        @click="cancel"
        v-if="controller"
        variant="outline"
      >
        {{ i18n.t('common.cancel') }}
      </Button>
      <Button
        @click="run(pendingItems, $event)"
        v-else-if="pendingItems.length"
      >
        {{ i18n.t('gif.start') }}
      </Button>
    </section>
  </main>
</template>
