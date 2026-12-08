import process from 'node:process'
import { expect, test } from 'vitest'
import { CHANGELOG_ENTRIES } from '../../constants/changelog'
import { version } from '../../package.json'

test('bundled release history starts with the package version and contains unique releases in descending order', () => {
  const versions = CHANGELOG_ENTRIES.map(entry => entry.version)

  expect(versions[0], 'Add release notes when bumping package.json').toBe(
    version,
  )
  expect(new Set(versions).size).toBe(versions.length)
  expect(versions).toStrictEqual(
    [...versions].sort((a, b) => b.localeCompare(a, 'en', { numeric: true })),
  )

  for (const entry of CHANGELOG_ENTRIES) {
    expect(entry.version).toMatch(/^\d+\.\d+\.\d+(?:\.\d+)?$/)
    expect(new Date(entry.date).toISOString().slice(0, 10)).toBe(entry.date)
    expect(entry.changes.length).toBeGreaterThan(0)

    for (const change of entry.changes) {
      expect(
        change.key.startsWith(
          `changelog.releases.v${entry.version.replaceAll('.', '_')}.`,
        ),
        `Release ${entry.version} must reference its own translated messages`,
      ).toBe(true)
    }
  }
})

test('the release tag matches the package version before publication', () => {
  const expectedTag = `v${version}`
  const tag = process.env['RELEASE_TAG'] || expectedTag

  expect(tag, 'The release tag must match package.json').toBe(expectedTag)
})
