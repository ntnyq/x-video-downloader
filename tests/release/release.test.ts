import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect, onTestFinished, test } from 'vitest'
import { parse, stringify } from 'yaml'
import { version } from '../../package.json'
import { prepareReleaseChangelog } from '../../scripts/prepareRelease'
import { REPOSITORY_ROOT } from '../helpers/source'

/**
 * Source repository root used to populate isolated release fixtures.
 */
const ROOT = fileURLToPath(REPOSITORY_ROOT)
/**
 * Bundled locale files that a successful release must update.
 */
const LOCALES = ['en', 'zh_CN', 'zh_TW', 'ja', 'ko'] as const
/**
 * Next patch version expected from the release fixture.
 */
const NEXT_VERSION = version.replace(/\d+$/, patch => String(Number(patch) + 1))
/**
 * Locale namespace derived from the expected release version.
 */
const NEXT_NAMESPACE = `v${NEXT_VERSION.replaceAll('.', '_')}`

/**
 * Runs release commands in a disposable repository without a remote.
 */
function createReleaseFixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'xvd-release-'))

  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))

  for (const path of [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.oxfmtrc.jsonc',
    'bump.config.ts',
    'scripts',
    'constants',
    'types',
    'utils',
    'locales',
    'docs/changelog',
    'vitest.config.ts',
    'wxt.config.ts',
    'tests/helpers/i18n.ts',
    'tests/helpers/source.ts',
    'tests/helpers/wxt.ts',
    'tests/release/changelog.test.ts',
    'tests/release/i18n.test.ts',
  ]) {
    cpSync(join(ROOT, path), join(cwd, path), { recursive: true })
  }

  symlinkSync(join(ROOT, 'node_modules'), join(cwd, 'node_modules'), 'dir')
  writeFileSync(join(cwd, '.gitignore'), 'node_modules\n')
  const draft = {
    baseTag: `v${version}`,
    changes: [
      {
        id: 'release-example',
        type: 'changelog.feature',
        messages: Object.fromEntries(
          LOCALES.map(locale => [locale, `${locale}: Release example $1`]),
        ),
        paths: ['components/video/DownloadSettings.vue'],
        commits: [],
      },
    ],
  }

  writeFileSync(join(cwd, 'docs/changelog/unreleased.yaml'), stringify(draft))
  /**
   * Keeps all Git effects inside the disposable fixture.
   */
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()

  git('init', '--quiet')
  git('config', 'user.name', 'Release Test')
  git('config', 'user.email', 'release@example.test')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'tag.gpgsign', 'false')
  git('add', '.')
  git('commit', '--quiet', '-m', 'chore: seed release fixture')

  return {
    cwd,
    draft,
    git,
  }
}

/**
 * Invokes the configured CLI with commits and tags confined to the fixture.
 *
 * @param cwd - Temporary Git repository used for the release test.
 * @returns Subprocess status and captured output.
 */
function runRelease(cwd: string) {
  return spawnSync(
    'pnpm',
    ['release', '--release', NEXT_VERSION, '--yes', '--no-push'],
    {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        HUSKY: '0',
        RELEASE_TAG: '',
      },
    },
  )
}

test('the configured release command commits the bumped version, history and five translations together', () => {
  const { cwd, git } = createReleaseFixture()
  const result = runRelease(cwd)

  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(
    JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).version,
  ).toBe(NEXT_VERSION)
  expect(
    git('show', '--pretty=', '--name-only', 'HEAD').split('\n').sort(),
  ).toStrictEqual(
    [
      'package.json',
      'constants/changelog.ts',
      'docs/changelog/unreleased.yaml',
      ...LOCALES.map(locale => `locales/${locale}.yaml`),
    ].sort(),
  )
  expect(git('status', '--porcelain')).toBe('')
  expect(git('tag', '--list', `v${NEXT_VERSION}`)).toBe(`v${NEXT_VERSION}`)

  for (const locale of LOCALES) {
    const messages = parse(
      readFileSync(join(cwd, `locales/${locale}.yaml`), 'utf8'),
    )

    expect(messages.changelog.releases[NEXT_NAMESPACE].releaseExample).toBe(
      `${locale}: Release example $1`,
    )
    expect.assert(
      messages.changelog.releases[`v${version.replaceAll('.', '_')}`],
    )
  }

  expect(
    parse(readFileSync(join(cwd, 'docs/changelog/unreleased.yaml'), 'utf8')),
  ).toStrictEqual({
    baseTag: `v${NEXT_VERSION}`,
    changes: [],
  })
  const check = spawnSync('pnpm', ['release:check'], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      RELEASE_TAG: 'v99.0.0',
    },
  })

  expect(check.status, `${check.stdout}\n${check.stderr}`).not.toBe(0)
  expect(`${check.stdout}\n${check.stderr}`).toMatch(
    /The release tag must match package.json/,
  )
})

test.for([
  'empty',
  'missing-locale',
  'blank-message',
  'duplicate-id',
  'stale-base',
] as const)(
  'release rejects %s notes before changing files or creating a commit or tag',
  failure => {
    const { cwd, draft, git } = createReleaseFixture()
    const change = draft.changes[0]

    expect.assert(change)

    switch (failure) {
      case 'empty':
        draft.changes = []
        break
      case 'missing-locale':
        delete change.messages['ko']
        break
      case 'blank-message':
        change.messages['ja'] = ' '
        break
      case 'duplicate-id':
        draft.changes.push(change)
        break
      case 'stale-base':
        draft.baseTag = 'v0.0.0'
        break
    }

    writeFileSync(join(cwd, 'docs/changelog/unreleased.yaml'), stringify(draft))
    git('add', '.')
    git('commit', '--quiet', '-m', 'chore: prepare invalid notes')
    const head = git('rev-parse', 'HEAD')
    const result = runRelease(cwd)

    expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toMatch(
      /release notes|translations|translation|Duplicate release key|Reconcile pending notes/,
    )
    expect(git('status', '--porcelain')).toBe('')
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(git('tag', '--list')).toBe('')
  },
)

test('preparing a release checks every locale before writing and refuses existing release translations', () => {
  const { cwd, git } = createReleaseFixture()
  const packagePath = join(cwd, 'package.json')
  const manifest = JSON.parse(readFileSync(packagePath, 'utf8'))

  manifest.version = NEXT_VERSION
  writeFileSync(packagePath, JSON.stringify(manifest))
  const localePath = join(cwd, 'locales/ko.yaml')
  const messages = parse(readFileSync(localePath, 'utf8'))

  messages.changelog.releases[NEXT_NAMESPACE] = {
    releaseExample: 'Keep this human translation',
  }
  writeFileSync(localePath, stringify(messages))
  const diff = git('diff')

  expect(() => prepareReleaseChangelog(cwd)).toThrow(
    /Release translations already exist/,
  )
  expect(git('diff')).toBe(diff)
})

test('mismatched translation placeholders stop the release before commit and tag', () => {
  const { cwd, draft, git } = createReleaseFixture()
  const change = draft.changes[0]

  expect.assert(change)
  change.messages['ko'] = 'A translation missing its placeholder'
  writeFileSync(join(cwd, 'docs/changelog/unreleased.yaml'), stringify(draft))
  git('add', '.')
  git('commit', '--quiet', '-m', 'chore: prepare mismatched translation')
  const head = git('rev-parse', 'HEAD')
  const result = runRelease(cwd)

  expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0)
  expect(`${result.stdout}\n${result.stderr}`).toMatch(/ko: complete messages/)
  expect(git('rev-parse', 'HEAD')).toBe(head)
  expect(git('tag', '--list')).toBe('')
})

test('release refuses a dirty working tree before changing the version', () => {
  const { cwd, git } = createReleaseFixture()

  writeFileSync(join(cwd, 'unrelated.txt'), 'Uncommitted work\n')
  const head = git('rev-parse', 'HEAD')
  const result = runRelease(cwd)

  expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0)
  expect(`${result.stdout}\n${result.stderr}`).toMatch(
    /Git working tree is not clean/,
  )
  expect(
    JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).version,
  ).toBe(version)
  expect(git('rev-parse', 'HEAD')).toBe(head)
  expect(git('tag', '--list')).toBe('')
})
