import type { GeneratedI18nStructure } from '#i18n'

/**
 * One published release displayed in the extension's bundled history.
 */
export interface ChangelogEntry {
  /**
   * Release date in YYYY-MM-DD format.
   */
  date: string
  /**
   * Published extension version, matching the release tag and manifest.
   */
  version: string
  /**
   * User-facing changes translated by the bundled locale files.
   */
  changes: readonly {
    /**
     * Translation key for the change text in every bundled locale.
     */
    key: Extract<keyof GeneratedI18nStructure, `changelog.releases.${string}`>
    /**
     * Translation key for the category shown alongside the change.
     */
    type: 'changelog.feature' | 'changelog.fix' | 'changelog.improvement'
  }[]
}
