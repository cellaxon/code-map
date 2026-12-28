import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { FILE_RULES } from '../src/core/file-rules'
import { LANGUAGES } from '../src/core/languages'
import { addEntryPoint, addLink, checkGap } from '../src/core/record-edits'
import { openGaps } from '../src/core/types'
import { analyzeAt, tempProject } from './helpers/project'
import { TOY } from './helpers/toy'

const analyzeToy = (root: string) => analyzeAt(root, undefined, [...LANGUAGES, TOY])

const files = {
  'orders.toy': `module orders
route GET /orders list after login
route GET /v2/orders list
route POST /orders place
fn list
  call store.all
fn place
  sql insert into orders (id) values (1)
  call ?.audit
fn login
  sql select * from users
`,
  'store.toy': `module store
fn all
  sql select * from orders o join items i on i.order_id = o.id
fn audit
  sql insert into log values (1)
fn cleanup
  sql delete from orders
`,
  'tests/orders.toy': 'module tests\nroute GET /test x\nfn x\n  sql select 1 from nothing\n',
  'src/main/java/shop/JobController.java': `package shop;
@RestController class JobController {
  private final JdbcTemplate jdbc;
  @GetMapping("/jobs") void run() { jdbc.update("delete from orders"); }
}
`,
}

it('keeps what is about one language in the folder of that language', () => {
  const core = resolve('src/core')
  const folders = readdirSync(core, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(core, e.name))
  expect(folders.map((f) => basename(f))).toEqual(['java', 'rust'])
  const wrong: string[] = []
  for (const file of readdirSync('src', { recursive: true, encoding: 'utf8' }).map((f) => resolve('src', f)).filter((f) => f.endsWith('.ts'))) {
    const home = folders.find((f) => file.startsWith(f))
    for (const [, path = ''] of readFileSync(file, 'utf8').matchAll(/(?:from |import |import\()'(\.[^']+)'/g)) {
      const target = folders.find((f) => resolve(dirname(file), path).startsWith(f))
      if (target && target !== home && !['languages.ts', 'file-rules.ts'].includes(basename(file))) wrong.push(`${basename(file)} imports ${path}`)
    }
  }
  expect(wrong).toEqual([])
})

it('has the file rules of every language, and what the manifest repeats of them', () => {
  expect(FILE_RULES).toEqual(LANGUAGES.map((l) => l.files))
  const { activationEvents, contributes } = JSON.parse(readFileSync('package.json', 'utf8')) as { activationEvents: string[]; contributes: { menus: Record<string, { command: string; when: string }[]> } }
  expect(activationEvents.filter((e) => e.startsWith('workspaceContains:'))).toEqual(FILE_RULES.flatMap((r) => r.projectFiles.map((f) => `workspaceContains:**/${f}`)))
  for (const { when } of contributes.menus['editor/context'] ?? []) {
    const endings = /resourceExtname =~ \/\^\\\.\((.+)\)\$\//.exec(when)?.[1]?.split('|') ?? []
    expect(FILE_RULES.map((r) => endings.filter((e) => r.code.test(`.${e}`)).length)).toEqual(FILE_RULES.map(() => 1))
  }
})

it('maps functions without a class, next to code in another language', async () => {
  const a = await analyzeToy(tempProject(files).root)
  const { endpoints, stats } = a.summary
  // One function answers at two addresses.
  expect(endpoints.map((e) => `${e.http} ${e.path} ${e.handler} ${e.writes ? 'writes' : 'reads'}`)).toEqual([
    'GET /jobs JobController.run writes',
    'GET /orders orders.list reads',
    'GET /v2/orders orders.list reads',
    'POST /orders orders.place writes',
  ])
  expect(stats).toEqual({ endpoints: 4, files: 3, counts: { classes: 1, mapperXml: 0 } })
  const labels = (id: string): string[] => a.flow(id).nodes.map((n) => n.label)
  // What runs before the function belongs to the one address only.
  expect(labels('ep:orders#list() GET /orders')).toEqual(['GET /orders', 'orders.list', 'orders.login', 'store.all', 'select * from users', 'select * from orders o join items i on i.order_id = o.id'])
  expect(a.flow('ep:orders#list() GET /orders').edges.find((e) => e.to === 'm:orders#login()')?.via).toBe('login')
  expect(labels('ep:orders#list() GET /v2/orders')).not.toContain('orders.login')
  // A table is the same one for both languages.
  expect(a.table('table:orders')?.reach.map((r) => `${r.op} ${r.path}`)).toEqual(['write /jobs', 'write /orders', 'read /orders', 'read /v2/orders'])
  expect(a.methodAt('store.toy', 3)).toMatchObject({ id: 'm:store#all()', label: 'store.all', reach: [{ path: '/orders' }, { path: '/v2/orders' }] })
  expect(a.entryMethods('orders.toy').map((m) => m.name)).toEqual(['list', 'place'])
  expect(a.find('login').items.map((i) => i.label)).toEqual(['orders.login'])
})

it('lists what it does not know, and takes records about it', async () => {
  const { root } = tempProject(files)
  let a = await analyzeToy(root)
  expect(a.summary.gaps.uncertain).toEqual([{ label: '?.audit', note: 'unknownReceiver', file: 'orders.toy', line: 9, detail: 'store.audit' }])
  expect(a.summary.gaps.entryCandidates).toMatchObject([{ class: 'store', method: 'audit' }, { class: 'store', method: 'cleanup', reaches: ['delete from orders'] }])
  addLink(a, { fromClass: 'orders', fromMethod: 'place', toClass: 'store', toMethod: 'audit', line: 9 })
  addEntryPoint(a, { type: 'scheduler', name: 'nightly', class: 'store', method: 'cleanup' })
  a = await analyzeToy(root)
  expect(openGaps(a.summary.gaps)).toBe(0)
  expect(a.summary.annotations.map((r) => r.status)).toEqual(['ok', 'ok'])
  expect(a.table('table:log')?.reach).toMatchObject([{ http: 'POST', path: '/orders', op: 'write' }])
  expect(a.table('table:orders')?.reach).toContainEqual(expect.objectContaining({ http: 'SCHEDULER', path: 'nightly', op: 'write' }))
})

it('lets a person settle a gap in any language', async () => {
  const { root } = tempProject(files)
  const a = await analyzeToy(root)
  checkGap(a, { file: 'store.toy', line: 6, note: '' })
  expect((await analyzeToy(root)).summary.gaps.entryCandidates.map((c) => c.method)).toEqual(['audit'])
})

it('tells what a change affects, in every language at once', async () => {
  const { root, write } = tempProject(files)
  const git = (...args: string[]): void => void execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: root })
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'first')
  write('store.toy', files['store.toy'].replace('join items i on i.order_id = o.id', ''))
  write('orders.toy', files['orders.toy'].replace('route GET /v2/orders list', 'route GET /v3/orders list'))
  write('src/main/java/shop/JobController.java', files['src/main/java/shop/JobController.java'].replace('delete from orders', 'delete from jobs'))
  const { apis, code, removed, others } = await (await analyzeToy(root)).impact('')
  expect(code.map((c) => `${c.file} ${c.label} ${c.apis}`)).toEqual(['src/main/java/shop/JobController.java JobController.run 1', 'store.toy all 2'])
  expect(apis.map((x) => `${x.state ?? ''} ${x.http} ${x.path}`)).toEqual(['added GET /v3/orders', ' GET /jobs', ' GET /orders'])
  expect(removed.map((r) => r.path)).toEqual(['/v2/orders'])
  expect(others).toEqual([])
})
