import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { onTestFinished } from 'vitest'
import { analyze, type Analysis } from '../../src/core/analyze'
import type { Language } from '../../src/core/language'

/** The grammar straight from node_modules: unit tests do not need a build. */
export const wasmDir = resolve('tmp/wasm')
export const fixture = (name: string): string => resolve('test/fixtures', name)

export const analyzeAt = (root: string, maxDepth?: number, languages?: readonly Language[]): Promise<Analysis> => analyze(root, { wasmDir, ...(maxDepth === undefined ? {} : { maxDepth }), ...(languages ? { languages } : {}) })

/** A throwaway project from a map of path to content. */
export function tempProject(files: Record<string, string | Uint8Array>): { root: string; write: (path: string, content: string | Uint8Array) => void } {
  const root = mkdtempSync(join(tmpdir(), 'codemap-test-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const write = (path: string, content: string | Uint8Array): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  for (const [path, content] of Object.entries(files)) write(path, content)
  return { root, write }
}
