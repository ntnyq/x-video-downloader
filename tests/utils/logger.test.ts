import { expect, test, vi } from 'vitest'
import type { LogObject } from 'consola/browser'

test('scoped diagnostics retain original errors and suppress production debug output', async ({
  onTestFinished,
}) => {
  vi.stubEnv('DEV', false)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  const { logger } = await import('../../utils/logger')
  const logs: LogObject[] = []
  const scoped = logger.withTag('downloads')

  scoped.setReporters([{ log: entry => logs.push(entry) }])
  const error = new Error('Storage unavailable')

  scoped.debug('Development detail')
  scoped.info('Routine update')
  scoped.warn('Could not persist download state', error)
  scoped.error('Could not restore download state', error)

  expect(logs.map(entry => entry.type)).toStrictEqual(['warn', 'error'])
  expect(
    logs.every(entry => entry.tag === 'x-video-downloader:downloads'),
  ).toBe(true)
  expect(logs[0]?.args[1]).toBe(error)
  expect(logs[1]?.args[1]).toBe(error)
})
