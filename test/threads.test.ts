import { build } from 'esbuild'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { nodeBundle } from '../scripts/bundle-options.mjs'
import { analyze, type Analysis, type FileCache } from '../src/core/analyze'
import type { Progress } from '../src/core/types'
import { fixture, tempProject, wasmDir } from './helpers/project'

let dir: string
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'codemap-threads-'))
  await build({ ...nodeBundle, entryPoints: [resolve('src/core/reader-thread.ts')], outfile: join(dir, 'reader.cjs') })
})
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const everything = (a: Analysis): unknown => [a.summary, a.summary.endpoints.map((e) => a.flow(e.id))]
const sorted = (cache: FileCache): unknown => [...cache].sort(([a], [b]) => (a < b ? -1 : 1))
async function read(root: string, script?: string, seen: Progress[] = []) {
  const cache: FileCache = new Map()
  const a = await analyze(root, { wasmDir, cache, onProgress: (p) => seen.push(p), ...(script ? { threads: { script, count: 3 } } : {}) })
  return { files: sorted(cache), map: everything(a), count: a.timings.filesRead }
}
const rust = {
  'Cargo.toml': '[package]\nname = "shop"\n[dependencies]\ndb = { package = "my-db", version = "1" }\n',
  'src/main.rs': 'mod orders; mod broken;\nuse axum::{routing::get, Router};\nfn app() -> Router { Router::new().route("/orders", get(orders::constructor)) }\n',
  'src/orders.rs': 'pub enum Kind { Big { size: u8 }, Small }\npub struct Pair<T: Clone>(T, u8);\npub async fn constructor() { sqlx::query("select 1 from orders").execute(&db).await; }\n',
  'src/broken.rs': 'fn (( {\n',
  'src/latin.rs': new Uint8Array([0x2f, 0x2f, 0xe9, 0x0a]),
}

it('reads the same in several threads as in one', async () => {
  // Tells that it was started.
  const used = join(dir, 'used.cjs')
  writeFileSync(used, 'require("node:fs").writeFileSync(`${__dirname}/used-${require("node:worker_threads").threadId}`, ""); require("./reader.cjs")')
  for (const root of [fixture('basic'), fixture('names'), fixture('jpa'), tempProject(rust).root]) {
    const seen: Progress[] = []
    const [one, several] = [await read(root), await read(root, used, seen)]
    expect(several).toStrictEqual(one)
    const steps = seen.flatMap((p) => (p.phase === 'read' ? [p.done] : []))
    expect(steps.every((n) => n < one.count)).toBe(true)
  }
  expect(readdirSync(dir).filter((f) => f.startsWith('used-')).length).toBeGreaterThan(4)
})

it('reads all files where the threads do not start or die', async () => {
  const script = (name: string, text: string): string => (writeFileSync(join(dir, name), text), join(dir, name))
  const { root } = tempProject(rust)
  const expected = await read(root)
  const failing = [
    join(dir, 'missing.cjs'),
    script('throws.cjs', 'throw new Error("no")'),
    script('exits.cjs', 'require("node:worker_threads").parentPort.on("message", () => process.exit(1))'),
    // Dies at the second batch, after it has read the first one.
    script('dies.cjs', 'let n = 0; require("node:worker_threads").parentPort.on("message", () => { if (n++) throw new Error("no") }); require("./reader.cjs")'),
  ]
  for (const f of failing) expect(await read(root, f), f).toStrictEqual(expected)
})
