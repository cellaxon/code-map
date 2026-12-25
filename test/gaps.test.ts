import { expect, it } from 'vitest'
import { analyzeAt, fixture, tempProject } from './helpers/project'

const notes = async (name: string, maxDepth?: number) => (await analyzeAt(fixture(name), maxDepth)).summary.gaps.uncertain.map((u) => `${u.note} ${u.label}`)

it('lists each kind of doubt once', async () => {
  expect(await notes('gaps')).toEqual([
    'missingSource GoneService.run',
    'unknownReceiver ?.selectHole',
    'noImpl Widget.draw',
    'sqlNotFound HoleMapper.missingStatement',
  ])
  expect(await notes('names')).toEqual(['ambiguousClass WildcardController.byWildcard → Store.load'])
  expect(await notes('dispatch')).toEqual([
    'multipleImpl PayController.notifyAll → MailNotifier.send, SmsNotifier.send',
    'overload PayController.byRaw → LedgerService.read',
  ])
})

it('says where it stopped following a deep path', async () => {
  expect(await notes('gaps', 4)).toContain('depthLimit Deep.three')
  expect(await notes('gaps', 40)).not.toContain('depthLimit Deep.three')
})

it('marks the endpoints that a doubt affects', async () => {
  const { endpoints } = (await analyzeAt(fixture('gaps'))).summary
  expect(endpoints.filter((e) => e.uncertain).map((e) => e.path)).toEqual(['/gone', '/no-impl', '/no-sql', '/unknown'])
})

it('reports files it could not read in full, and still uses what it can', async () => {
  const latin1 = Buffer.concat([Buffer.from('package a; class B { /* '), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]), Buffer.from(' */ void run() {} }')])
  const { root } = tempProject({ 'src/a/A.java': 'package a; class A { void x( }', 'src/a/B.java': latin1, 'src/a/Ok.java': '\uFEFFpackage a; class Ok {}' })
  const a = await analyzeAt(root)
  expect(a.summary.gaps.files).toEqual([{ file: 'src/a/A.java', reason: 'syntax', line: 1 }, { file: 'src/a/B.java', reason: 'encoding' }])
  expect(a.classesNamed('B')[0]?.methods.map((m) => m.name)).toEqual(['run'])
  expect(a.classesNamed('Ok')).toHaveLength(1)
})

it('does not take the attributes of an annotation for calls', async () => {
  const java = `package a;
@RestController class C {
  private Items items;
  @GetMapping("/x") void x(Audit audit) { if (audit.title().isEmpty()) items.all(); }
}
@interface Audit { String title() default ""; }
@Mapper interface Items { @Select("select 1 from item") int all(); }`
  const a = await analyzeAt(tempProject({ 'src/a/C.java': java }).root)
  expect(a.graph.gaps.uncertain).toEqual([])
  expect(a.flow(a.summary.endpoints[0]?.id ?? '').nodes.map((n) => n.label)).not.toContain('Audit.title')
})
