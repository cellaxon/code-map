import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { analyze, type Analysis, type FileCache } from '../src/core/analyze'
import type { Progress } from '../src/core/types'
import { fixture, tempProject, wasmDir } from './helpers/project'

const freeze = (value: unknown): void => {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return
  Object.freeze(value)
  Object.values(value).forEach(freeze)
}
const everything = (a: Analysis): unknown => [a.summary, a.summary.endpoints.map((e) => a.flow(e.id))]

it.each(['basic', 'jpa', 'dispatch', 'mapping', 'names', 'gaps'])('gives the same map from cached files: %s', async (name) => {
  const cache: FileCache = new Map()
  const first = everything(await analyze(fixture(name), { wasmDir, cache }))
  freeze([...cache.values()])
  const again = await analyze(fixture(name), { wasmDir, cache })
  expect(again.timings.filesRead).toBe(0)
  expect(everything(again)).toEqual(first)
})

it('reads only what changed, and forgets deleted files', async () => {
  const controller = (path: string): string => `package a; @org.springframework.web.bind.annotation.RestController class C { @org.springframework.web.bind.annotation.GetMapping("${path}") String get() { return ""; } }`
  const { root } = tempProject({ 'src/a/C.java': controller('/one'), 'src/a/Other.java': 'package a; class Other {}' })
  const cache: FileCache = new Map()
  const run = async () => {
    const a = await analyze(root, { wasmDir, cache })
    return { read: a.timings.filesRead, paths: a.summary.endpoints.map((e) => e.path), files: a.summary.stats.files }
  }
  expect(await run()).toEqual({ read: 2, paths: ['/one'], files: 2 })
  writeFileSync(join(root, 'src/a/C.java'), controller('/changed'))
  expect(await run()).toEqual({ read: 1, paths: ['/changed'], files: 2 })
  rmSync(join(root, 'src/a/C.java'))
  expect(await run()).toEqual({ read: 0, paths: [], files: 1 })
})

it('reports how far it is, and names the phases in order', async () => {
  const seen: Progress[] = []
  const cache: FileCache = new Map()
  const run = () => analyze(fixture('basic'), { wasmDir, cache, onProgress: (p) => seen.push(p) })
  const { filesRead } = (await run()).timings
  expect([...new Set(seen.map((p) => p.phase))]).toEqual(['scan', 'read', 'build'])
  expect(seen.find((p) => p.phase === 'read')).toMatchObject({ done: 0, total: filesRead })
  // Nothing has changed, so nothing is read.
  seen.length = 0
  await run()
  expect(seen.map((p) => p.phase)).not.toContain('read')
})
