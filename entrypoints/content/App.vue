<script lang="ts" setup>
import { onClickOutside } from '@vueuse/core'
import { i18n } from '#i18n'
import { browser } from '#imports'
import IconButton from '~/components/shared/IconButton.vue'
import SurfaceHeader from '~/components/shared/SurfaceHeader.vue'
import DownloadWorkspace from '~/components/video/DownloadWorkspace.vue'
import FloatingDownloadLauncher from '~/components/video/FloatingDownloadLauncher.vue'
import { provideOverlayTarget } from '~/composables/useOverlayTarget'
import { usePageTheme } from '~/composables/usePageTheme'
import { useTheme } from '~/composables/useTheme'
import { isRecord } from '~/utils/isRecord'
import type { PageVideos } from '~/types/video'

/**
 * State supplied by the content script that owns the floating download panel.
 */
interface Props {
  /**
   * Videos associated with posts on the current page.
   */
  snapshot: PageVideos
  /**
   * Whether the floating download panel is visible.
   */
  isOpen: boolean
  /**
   * Post selected by an inline button, when a post filter is active.
   */
  selectedPostId?: string
}

/**
 * Current page snapshot and panel state supplied by the content script.
 */
const props = defineProps<Props>()

/**
 * Panel visibility, selection, and refresh requests sent to the content script.
 */
const emit = defineEmits<{
  /**
   * Requests that the floating download panel be opened.
   */
  open: []
  /**
   * Requests that the floating download panel be closed.
   */
  close: []
  /**
   * Requests a capture replay and a fresh scan of page videos.
   */
  refresh: []
  /**
   * Clears the post filter to display all captured page videos.
   */
  showAll: []
}>()

/**
 * Color mode observed from the surrounding X page.
 */
const pageTheme = usePageTheme()
/**
 * Accent variables shared by the floating panel and its portalled descendants.
 */
const { themeStyle } = useTheme()

/**
 * Panel surface used when moving focus into the open panel.
 */
const surfaceRef = useTemplateRef('surfaceRef')
/**
 * Close action that receives focus when the user opens the panel.
 */
const closeButtonRef = useTemplateRef('closeButtonRef')
/**
 * Fallback launcher action that receives focus after the panel closes.
 */
const toggleButtonRef = useTemplateRef('toggleButtonRef')
/**
 * Portal container inside the content script's shadow root.
 */
const overlayRef = useTemplateRef('overlayRef')

/**
 * Localized feedback when the extension settings page cannot be opened.
 */
const settingsError = shallowRef('')

/**
 * Stable ID linking the panel to its controlling button.
 */
const panelId = useId()

provideOverlayTarget(overlayRef)

// Include the launcher and portalled menus in the same outside-click boundary.
onClickOutside(surfaceRef, () => {
  if (props.isOpen) {
    emit('close')
  }
})

/**
 * Asks the background to open settings because content scripts lack openOptionsPage.
 */
async function openSettings() {
  settingsError.value = ''

  try {
    const response: unknown = await browser.runtime.sendMessage({
      type: 'open-settings',
    })
    const { ok } = isRecord(response) ? response : { ok: false }

    if (ok !== true) {
      settingsError.value = i18n.t('errors.actionFailed')
    }
  } catch {
    settingsError.value = i18n.t('errors.actionFailed')
  }
}

watch(
  () => props.isOpen,
  async value => {
    await nextTick()

    if (value) {
      closeButtonRef.value?.focus()
    } else {
      toggleButtonRef.value?.focus()
    }
  },
)
</script>

<template>
  <aside
    @keydown.esc.stop="emit('close')"
    ref="surfaceRef"
    :style="themeStyle"
    :data-xvd-theme="pageTheme"
    :aria-label="i18n.t('extension.name')"
    class="pointer-events-none fixed inset-0 z-2147483647 text-foreground font-sans"
  >
    <FloatingDownloadLauncher
      @toggle="isOpen ? emit('close') : emit('open')"
      ref="toggleButtonRef"
      :is-open
      :panel-id
    >
      <section
        v-if="isOpen"
        :aria-label="i18n.t('panel.options')"
        :id="panelId"
        class="animate-in fade-in zoom-in-95 duration-150 motion-reduce:animate-none xvd-panel-shadow max-h-[inherit] w-full flex flex-col overflow-hidden overscroll-contain border border-border rounded-2xl bg-background"
      >
        <SurfaceHeader :title="i18n.t('extension.name')">
          <IconButton
            @click="openSettings"
            :label="i18n.t('common.settings')"
            icon="settings"
          />
          <IconButton
            @click="emit('close')"
            ref="closeButtonRef"
            :label="i18n.t('panel.close')"
            icon="close"
          />
        </SurfaceHeader>
        <p
          v-if="settingsError"
          role="alert"
          class="px-5 pt-3 text-xs text-destructive"
        >
          {{ settingsError }}
        </p>
        <DownloadWorkspace
          @refresh="emit('refresh')"
          @show-all="emit('showAll')"
          :snapshot
          :selected-post-id
        />
      </section>
    </FloatingDownloadLauncher>
    <div ref="overlayRef" />
  </aside>
</template>
