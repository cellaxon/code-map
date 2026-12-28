import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { copyGrammar, nodeBundle } from '../scripts/bundle-options.mjs'
import type { JavaFileData } from '../src/core/java/model'

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'codemap-bundle-'))
  await copyGrammar(dir)
  await build({ ...nodeBundle, entryPoints: [resolve('test/bundle/parse-worker.ts')], outfile: join(dir, 'worker.cjs') })
})
afterAll(() => rm(dir, { recursive: true, force: true }))

it('loads the grammar inside a worker from a bundled CommonJS file', async () => {
  const source = 'package a; class A { B b; void run(int n) { b.save(n); } }'
  const worker = new Worker(join(dir, 'worker.cjs'), { workerData: { wasmDir: dir, source } })
  const data = await new Promise<JavaFileData>((done, fail) => {
    worker.once('message', done)
    worker.once('error', fail)
  })
  await worker.terminate()
  expect(data.classes[0]).toMatchObject({ fqn: 'a.A', fields: new Map([['b', 'B']]) })
  expect(data.classes[0]?.methods[0]?.calls).toEqual([{ name: 'save', argc: 1, obj: { k: 'name', name: 'b' }, args: [{ k: 'local', i: 0 }], line: 1 }])
})
