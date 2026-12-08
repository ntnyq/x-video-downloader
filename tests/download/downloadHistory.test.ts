import { expect, test } from 'vitest'
import {
  filterDownloadHistory,
  isDownloadStatus,
  isTerminalDownload,
} from '../../utils/download/history'
import type { DownloadStatus } from '../../types/download'

/**
 * In-progress history fixture used to exercise text and author filters.
 */
const download: DownloadStatus = {
  id: 42,
  postId: '123',
  mediaIndex: 1,
  filename: 'Launch_Demo.mp4',
  author: 'Alice',
  startedAt: 1000,
  bytesReceived: 25,
  totalBytes: 100,
  state: 'in_progress',
}

test('accepts queued identities, unknown sizes, legacy dates and all supported states', () => {
  for (const state of [
    'queued',
    'in_progress',
    'paused',
    'complete',
    'interrupted',
    'cancelled',
    'missing',
  ]) {
    expect(isDownloadStatus({ ...download, state }), `State: ${state}`).toBe(
      true,
    )
  }

  expect(
    isDownloadStatus({
      ...download,
      id: -1,
      state: 'queued',
      startedAt: 0,
      totalBytes: -1,
      author: undefined,
    }),
  ).toBe(true)
})

test('rejects malformed history data before it reaches rendering or filtering', () => {
  for (const invalid of [
    undefined,
    null,
    [],
    {},
    { ...download, id: 1.5 },
    { ...download, id: Number.MAX_SAFE_INTEGER + 1 },
    { ...download, postId: 'not-a-post' },
    { ...download, filename: null },
    { ...download, mediaIndex: 0 },
    { ...download, mediaIndex: 17 },
    { ...download, mediaIndex: 1.5 },
    { ...download, bytesReceived: Number.NaN },
    { ...download, totalBytes: Infinity },
    { ...download, startedAt: undefined },
    { ...download, startedAt: Number.NaN },
    { ...download, startedAt: Infinity },
    { ...download, author: 3 },
    { ...download, error: {} },
    { ...download, state: 'unknown' },
    { ...download, state: ['complete'] },
  ]) {
    expect(isDownloadStatus(invalid), `Entry: ${JSON.stringify(invalid)}`).toBe(
      false,
    )
  }
})

test('history clearing keeps queued, transferring and paused tasks', () => {
  for (const state of ['queued', 'in_progress', 'paused'] as const) {
    expect(isTerminalDownload({ ...download, state }), `State: ${state}`).toBe(
      false,
    )
  }

  for (const state of [
    'complete',
    'interrupted',
    'cancelled',
    'missing',
  ] as const) {
    expect(isTerminalDownload({ ...download, state }), `State: ${state}`).toBe(
      true,
    )
  }
})

test('searches filenames, authors and post IDs without mutating or reordering history', () => {
  const history: DownloadStatus[] = [
    download,
    {
      ...download,
      id: 43,
      postId: '456',
      author: 'Bob',
      filename: 'Other.mp4',
    },
    {
      ...download,
      id: 44,
      postId: '789',
      author: undefined,
      filename: 'Demo.mp4',
    },
  ]
  const original = structuredClone(history)

  expect(
    filterDownloadHistory(history, '  DEMO  ').map(item => item.id),
  ).toStrictEqual([42, 44])
  expect(
    filterDownloadHistory(history, 'alice').map(item => item.id),
  ).toStrictEqual([42])
  expect(
    filterDownloadHistory(history, '456').map(item => item.id),
  ).toStrictEqual([43])
  expect(filterDownloadHistory(history, '  ')).toStrictEqual(history)
  expect(filterDownloadHistory(history, 'absent')).toStrictEqual([])
  expect(history).toStrictEqual(original)
})

test('combines text search with an exact case-insensitive author filter', () => {
  const history: DownloadStatus[] = [
    download,
    { ...download, id: 43, author: 'AliceOther' },
    { ...download, id: 44, author: undefined },
  ]

  expect(filterDownloadHistory(history, 'demo', '@aLiCe')).toStrictEqual([
    download,
  ])
  expect(filterDownloadHistory(history, 'absent', 'Alice')).toStrictEqual([])
  expect(filterDownloadHistory(history, '', 'Ali')).toStrictEqual([])
})
