import { expect, it } from 'vitest'
import { affectsMap, Coalescer, type ChangeKind } from '../src/extension/changes'

it.each<[string, ChangeKind, boolean]>([
  ['src/main/java/a/A.java', 'change', true],
  ['src/main/resources/mapper/A.xml', 'create', true],
  ['src/test/java/a/ATest.java', 'change', false],
  ['target/classes/mapper/A.xml', 'change', false],
  // Names of build folders are ordinary packages below a source root.
  ['src/main/java/a/adapter/out/A.java', 'change', true],
  ['src/main/resources/build/A.xml', 'change', true],
  ['src/main/resources/node_modules/A.xml', 'change', false],
  ['src/shop/target/classes/A.xml', 'change', false],
  ['README.md', 'change', false],
  ['.codemap/links.json', 'change', true],
  ['.codemap/links.json.lock', 'create', false],
  // A moved or deleted folder may be reported on its own.
  ['src/main/java/a', 'delete', true],
  ['src/main/java/a', 'change', false],
  ['modules/order-1.0', 'delete', true],
  ['modules/com.acme.orders', 'create', true],
  ['.codemap', 'delete', true],
  ['.codemap', 'change', false],
  ['README.md', 'delete', false],
  ['notes.txt~', 'create', false],
  ['target', 'delete', false],
  ['.git/refs/heads/main', 'create', false],
])('decides whether a change matters: %s %s', (file, kind, expected) => {
  expect(affectsMap(file, kind)).toBe(expected)
})

/** A job that ends when told to. */
function manual() {
  const runs: { full: boolean; end: () => void; fail: () => void }[] = []
  const jobs = new Coalescer<boolean>((full) => new Promise((end, fail) => runs.push({ full, end, fail: () => fail(new Error('no')) })), (a, b) => a || b)
  return { runs, jobs }
}

it('runs once more for all requests that arrive during a run', async () => {
  const { runs, jobs } = manual()
  const first = jobs.run(false)
  const later = [jobs.run(false), jobs.run(true), jobs.run(false)]
  expect(runs).toHaveLength(1)
  runs[0]?.end()
  await first
  await expect.poll(() => runs.length).toBe(2)
  expect(runs[1]?.full).toBe(true)
  runs[1]?.end()
  await Promise.all(later)
  expect(runs).toHaveLength(2)
})

it('carries on after a failed run', async () => {
  const { runs, jobs } = manual()
  const first = jobs.run(false)
  const second = jobs.run(false)
  runs[0]?.fail()
  await expect(first).rejects.toThrow('no')
  await expect.poll(() => runs.length).toBe(2)
  runs[1]?.end()
  await second
})
