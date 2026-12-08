import { fileURLToPath } from 'node:url'
import { generateChromeMessages, parseMessagesFile } from '@wxt-dev/i18n/build'
import { expect, test, vi } from 'vitest'
import { CHANGELOG_ENTRIES } from '../../constants/changelog'
import { DOWNLOAD_STATE_LABELS } from '../../constants/download'
import {
  DOWNLOAD_BUTTON_POSITION_OPTIONS,
  QUALITY_OPTIONS,
} from '../../constants/preferences'
import { THEME_PRESETS } from '../../constants/theme'
import { validateFilenameTemplate } from '../../utils/download/filename'
import { formatBytes } from '../../utils/formatBytes'
import { localizeDocument, localizeDownloadError } from '../../utils/i18n'
import { formatVariant } from '../../utils/video/variants'
import { i18n } from '../helpers/i18n'
import { readRepositorySource, REPOSITORY_ROOT } from '../helpers/source'

/**
 * Translation keys referenced by manifest placeholders in the WXT configuration.
 */
const manifestMessageKeys = [
  ...readRepositorySource('wxt.config.ts').matchAll(/__MSG_(\w+)__/g),
].map(match => match[1])

/**
 * Locales checked for matching keys and placeholder contracts.
 */
const LOCALES = ['en', 'zh_CN', 'zh_TW', 'ja', 'ko']
/**
 * English message schema used as the comparison baseline.
 */
const reference = await parseMessagesFile(
  fileURLToPath(new URL('locales/en.yaml', REPOSITORY_ROOT)),
)

test.for(LOCALES)(
  '%s: complete messages, matching substitutions and localized boundaries',
  async locale => {
    const parsed = await parseMessagesFile(
      fileURLToPath(new URL(`locales/${locale}.yaml`, REPOSITORY_ROOT)),
    )
    /**
     * Extracts translation keys and substitution contracts for cross-locale comparison.
     *
     * @param messages - Parsed locale messages to inspect.
     * @returns Comparable key and placeholder signatures in source order.
     */
    const signatures = (messages: typeof reference) =>
      messages.map(({ key, substitutions, namedSubstitutions }) => ({
        key,
        substitutions,
        namedSubstitutions,
      }))

    expect(signatures(parsed)).toStrictEqual(signatures(reference))
    const applicationMessages = parsed.filter(
      ({ key }) => !key[0]?.startsWith('@@'),
    )
    const messages = generateChromeMessages(parsed)

    expect(
      Object.keys(messages).length,
      'Message keys must not collide after flattening',
    ).toBe(applicationMessages.length)
    expect(
      applicationMessages.every(({ key }) => key.length >= 2),
      'Group messages into namespaces',
    ).toBe(true)
    expect(manifestMessageKeys.length).toBeGreaterThan(0)

    for (const key of manifestMessageKeys) {
      expect.assert(
        key && messages[key]?.message,
        `Missing manifest message ${locale}.${key}`,
      )
    }

    for (const [key, { message }] of Object.entries(messages)) {
      expect(message.trim(), `${locale}.${key} is empty`).toBeTruthy()
    }

    /**
     * Reads a generated locale message and fails immediately when the key is absent.
     *
     * @param key - Translation key requested by the module under test.
     * @returns The generated message text.
     * @throws When the locale does not provide the requested message.
     */
    const t = (key: string) => {
      const message = messages[key.replaceAll('.', '_')]?.message

      expect.assert(message, `Missing ${locale}.${key}`)

      return message
    }

    for (const entry of CHANGELOG_ENTRIES) {
      for (const change of entry.changes) {
        expect(t(change.type)).toBeTruthy()
        expect(t(change.key)).toBeTruthy()
      }
    }

    for (const key of [
      ...Object.values(DOWNLOAD_STATE_LABELS),
      ...QUALITY_OPTIONS.map(option => option.label),
      ...DOWNLOAD_BUTTON_POSITION_OPTIONS.map(option => option.label),
      ...THEME_PRESETS.map(preset => preset.label),
    ]) {
      expect(t(key)).toBeTruthy()
    }

    const document = { documentElement: { lang: '' }, title: '' }

    vi.stubGlobal('document', document)
    i18n.t.mockImplementation(t)
    localizeDocument()
    expect(document.documentElement.lang).toBe(t('extension.language'))
    expect(document.title).toBe(t('extension.name'))

    for (const code of [
      'downloadFailed',
      'actionFailed',
      'invalidSender',
      'invalidRequest',
      'foreignDownload',
      'finishedDownload',
      'retryUnavailable',
      'duplicateDownload',
      'pauseUnavailable',
      'resumeUnavailable',
      'queueFull',
    ]) {
      expect(localizeDownloadError(code)).toBe(t(`errors.${code}`))
    }

    expect(localizeDownloadError(undefined)).toBe(t('errors.downloadFailed'))
    expect(localizeDownloadError('USER_CANCELED')).toBe(t('download.cancelled'))
    expect(localizeDownloadError('NETWORK_FAILED')).toBe('NETWORK_FAILED')

    for (const input of ['', 'x'.repeat(161), '../video', '{unsupported}']) {
      expect(t(validateFilenameTemplate(input))).toBeTruthy()
    }

    expect(formatBytes(-1, t('common.unknownSize'))).toBe(
      t('common.unknownSize'),
    )
    expect(
      formatVariant(
        { url: '', width: 0, height: 0, bitrate: 0 },
        t('quality.originalMp4'),
      ),
    ).toBe(t('quality.originalMp4'))
    expect(messages['filename_help']?.message.match(/\$[1-5]/g)?.length).toBe(5)
  },
)
