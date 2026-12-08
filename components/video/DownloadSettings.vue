<script lang="ts" setup>
import { toast } from 'vue-sonner'
import { i18n } from '#i18n'
import HelpDisclosure from '~/components/shared/HelpDisclosure.vue'
import SettingsSection from '~/components/shared/SettingsSection.vue'
import { Label } from '~/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { Switch } from '~/components/ui/switch'
import { useDownloadPreferences } from '~/composables/useDownloadPreferences'
import {
  DOWNLOAD_BUTTON_POSITION_OPTIONS,
  MAX_CONCURRENCY,
  QUALITY_OPTIONS,
} from '~/constants/preferences'
import {
  normalizeDownloadButtonPosition,
  normalizeGifDownloadFormat,
  normalizeQuality,
} from '~/utils/download/preferences'
import { logger } from '~/utils/logger'
import {
  concurrencySetting,
  downloadButtonPositionSetting,
  gifDownloadFormatSetting,
  newUiSetting,
  qualitySetting,
  saveAsSetting,
} from '~/utils/storage/downloadPreferences'
import FilenameSettings from './FilenameSettings.vue'

const { preferences, isReady, preferenceError } = useDownloadPreferences()

const isSaving = shallowRef(false)
const requestError = shallowRef('')

const log = logger.withTag('settings')

async function savePreference(save: () => Promise<void>) {
  if (!isReady.value || isSaving.value) {
    return
  }

  isSaving.value = true
  requestError.value = ''

  try {
    await save()
    toast.success(i18n.t('settings.saved'))
  } catch (error) {
    log.warn('Could not save download preferences', error)
    requestError.value = i18n.t('settings.saveFailed')
  } finally {
    isSaving.value = false
  }
}

function updateSaveAs(value: boolean) {
  return savePreference(() => saveAsSetting.setValue(value))
}

function updateNewUi(value: boolean) {
  return savePreference(() => newUiSetting.setValue(value))
}

function updateDownloadButtonPosition(value: string) {
  return savePreference(() =>
    downloadButtonPositionSetting.setValue(
      normalizeDownloadButtonPosition(value),
    ),
  )
}

function updateQuality(value: string) {
  return savePreference(() => qualitySetting.setValue(normalizeQuality(value)))
}

function updateGifDownloadFormat(value: string) {
  return savePreference(() =>
    gifDownloadFormatSetting.setValue(normalizeGifDownloadFormat(value)),
  )
}

function updateConcurrency(value: number) {
  return savePreference(() => concurrencySetting.setValue(value))
}
</script>

<template>
  <SettingsSection
    :title="i18n.t('settings.downloads')"
    icon="download"
  >
    <div class="flex items-start justify-between gap-4">
      <div class="min-w-0 space-y-1.5">
        <Label
          for="new-post-ui"
          class="text-sm"
          >{{ i18n.t('settings.newUi') }}</Label
        >
        <p
          id="new-post-ui-help"
          class="text-xs leading-relaxed text-muted-foreground"
        >
          {{ i18n.t('settings.newUiHelp') }}
        </p>
        <p
          id="new-post-ui-deprecation"
          class="text-xs leading-relaxed text-muted-foreground"
        >
          {{ i18n.t('settings.legacyUiDeprecated') }}
        </p>
      </div>
      <Switch
        @update:model-value="updateNewUi"
        :model-value="preferences.useNewUi"
        :disabled="!isReady || isSaving"
        id="new-post-ui"
        aria-describedby="new-post-ui-help new-post-ui-deprecation"
        class="mt-0.5 shrink-0"
      />
    </div>
    <div
      v-if="preferences.useNewUi"
      class="grid grid-cols-[minmax(0,1fr)_minmax(7rem,40%)] items-center gap-4"
    >
      <Label
        for="download-button-position"
        class="text-sm"
      >
        {{ i18n.t('settings.downloadButtonPosition') }}
      </Label>
      <Select
        @update:model-value="updateDownloadButtonPosition"
        :model-value="preferences.downloadButtonPosition"
        :disabled="!isReady || isSaving"
      >
        <SelectTrigger
          id="download-button-position"
          aria-describedby="download-button-position-help"
          class="text-xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="option in DOWNLOAD_BUTTON_POSITION_OPTIONS"
            :key="option.value"
            :value="option.value"
            >{{ i18n.t(option.label) }}</SelectItem
          >
        </SelectContent>
      </Select>
      <p
        id="download-button-position-help"
        class="col-span-2 text-xs leading-relaxed text-muted-foreground"
      >
        {{ i18n.t('settings.downloadButtonPositionHelp') }}
      </p>
    </div>
    <div
      class="grid grid-cols-[minmax(0,1fr)_minmax(7rem,40%)] items-center gap-4"
    >
      <Label
        for="default-quality"
        class="text-sm"
        >{{ i18n.t('settings.defaultQuality') }}</Label
      >
      <Select
        @update:model-value="updateQuality"
        :model-value="preferences.quality"
        :disabled="!isReady || isSaving"
      >
        <SelectTrigger
          id="default-quality"
          class="text-xs"
          ><SelectValue
        /></SelectTrigger>
        <SelectContent
          ><SelectItem
            v-for="option in QUALITY_OPTIONS"
            :key="option.value"
            :value="option.value"
            >{{ i18n.t(option.label) }}</SelectItem
          ></SelectContent
        >
      </Select>
      <Label
        for="gif-download-format"
        class="text-sm"
      >
        {{ i18n.t('settings.gifDownloadFormat') }}
      </Label>
      <Select
        @update:model-value="updateGifDownloadFormat"
        :model-value="preferences.gifDownloadFormat"
        :disabled="!isReady || isSaving"
      >
        <SelectTrigger
          id="gif-download-format"
          aria-describedby="gif-download-format-help"
          class="text-xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="mp4">{{ i18n.t('settings.gifAsMp4') }}</SelectItem>
          <SelectItem value="gif">{{ i18n.t('settings.gifAsGif') }}</SelectItem>
        </SelectContent>
      </Select>
      <p
        id="gif-download-format-help"
        class="col-span-2 -mt-2 text-xs leading-relaxed text-muted-foreground"
      >
        {{ i18n.t('settings.gifDownloadFormatHelp') }}
      </p>
      <Label
        for="download-concurrency"
        class="text-sm"
        >{{ i18n.t('settings.concurrentDownloads') }}</Label
      >
      <Select
        @update:model-value="updateConcurrency"
        :model-value="preferences.concurrency"
        :disabled="!isReady || isSaving"
      >
        <SelectTrigger
          id="download-concurrency"
          class="text-xs"
          ><SelectValue
        /></SelectTrigger>
        <SelectContent
          ><SelectItem
            v-for="count in MAX_CONCURRENCY"
            :key="count"
            :value="count"
            >{{ count }}</SelectItem
          ></SelectContent
        >
      </Select>
      <Label
        for="save-location"
        class="text-sm leading-relaxed"
        >{{ i18n.t('settings.chooseSaveLocation') }}</Label
      >
      <Switch
        @update:model-value="updateSaveAs"
        :model-value="preferences.saveAs"
        :disabled="!isReady || isSaving"
        id="save-location"
        class="justify-self-end"
      />
    </div>
    <HelpDisclosure :title="i18n.t('settings.rules')"
      ><p>{{ i18n.t('settings.qualityHelp') }}</p>
      <p>{{ i18n.t('settings.concurrencyHelp') }}</p>
      <p>{{ i18n.t('settings.saveLocationHelp') }}</p></HelpDisclosure
    >
    <p
      v-if="preferenceError || requestError"
      role="alert"
      class="text-xs text-destructive"
    >
      {{ preferenceError || requestError }}
    </p>
  </SettingsSection>
  <FilenameSettings
    :template="preferences.filenameTemplate"
    :disabled="!isReady"
  />
</template>
