import { readFileSync } from 'node:fs'

/**
 * Base URL for test inputs resolved relative to the repository.
 */
export const REPOSITORY_ROOT = new URL('../../', import.meta.url)

/**
 * Reads a UTF-8 source file using a repository-relative path.
 */
export function readRepositorySource(path: string) {
  return readFileSync(new URL(path, REPOSITORY_ROOT), 'utf8')
}
