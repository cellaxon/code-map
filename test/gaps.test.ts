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
  expect(a.code.ownersNamed('B')[0]?.methods.map((m) => m.name)).toEqual(['run'])
  expect(a.code.ownersNamed('Ok')).toHaveLength(1)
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

const doubts = async (files: Record<string, string>): Promise<string[]> => (await analyzeAt(tempProject(files).root)).graph.gaps.uncertain.map((u) => `${u.note} ${u.label}`)
const ITEMS = '@Mapper interface Items { @Select("select 1 from item") int all(); @Select("select 1 from item where id = #{id}") int getById(long id); }'

it('leaves out accessors and builders of data classes without source', async () => {
  const controller = (extra: string): string => `package a.b.web;
import a.b.Items;
import a.b.types.Item;
import a.b.types.ItemInput;
import a.b.remote.Stock;
import a.b.remote.StockClient;
@RestController class C {
  private Items items;
  private Stock stock;
  @GetMapping("/x") Item x(ItemInput input) { items.all(); input.setSize(1); return Item.newBuilder().title(input.getTitle()).build(); }
  @GetMapping("/y") int y(StockClient client) { ${extra} return items.all(); }
}`
  const items = { 'src/a/Items.java': `package a.b; ${ITEMS}` }
  expect(await doubts({ ...items, 'src/a/C.java': controller('') })).toEqual([])
  // A class that is a field of a bean, is named like one, or does more than hold data may lead anywhere.
  expect(await doubts({ ...items, 'src/a/C.java': controller('stock.getCount(); client.getCount(); new Item().publish();') })).toEqual([
    'missingSource Item.newBuilder',
    'missingSource Stock.getCount',
    'missingSource StockClient.getCount',
    'missingSource Item.publish',
  ])
})

it('does not take what a library returns for an object of the project', async () => {
  const java = (body: string): string => `package a.b;
import org.flow.Engine;
@RestController class C {
  private Items items;
  @GetMapping("/x") int x() { items.all(); ${body} return 1; }
}
@Service class Things { private Items items; int getById(long id) { return items.getById(id); } }
@Service class Heard implements org.flow.Listener { private Items items; public void heard(long id) { items.getById(id); } }
${ITEMS}`
  expect(await doubts({ 'src/a/C.java': java('Engine.instances().getById(1); var found = Engine.instances("main"); found.getById(2);') })).toEqual([])
  // The library was given a class of the project, or hands out something that a class of the project implements.
  expect(await doubts({ 'src/a/C.java': java('Engine.find(Things.class).getById(1);') })).toEqual(['unknownReceiver ?.getById'])
  expect(await doubts({ 'src/a/C.java': java('Engine.listener().heard(1);') })).toEqual(['unknownReceiver ?.heard'])
})

it('follows a generic method that returns what it is given', async () => {
  const java = `package a.b;
@RestController class C {
  private Things things;
  @GetMapping("/x") int x() { return things.load(1); }
}
@Service class Things {
  private Items items;
  int load(long id) { return Beans.proxyOf(this).cached(id) + Beans.of(Things.class).second(id) + Beans.first(java.util.List.of(this)).third(id); }
  int cached(long id) { return items.getById(id); }
  int second(long id) { return items.all(); }
  int third(long id) { return items.all(); }
}
class Beans {
  static <T> T proxyOf(T target) { return target; }
  static <T> T of(Class<T> type) { return null; }
  static <E> E first(java.util.List<E> list) { return list.get(0); }
}
${ITEMS}`
  const a = await analyzeAt(tempProject({ 'src/a/C.java': java }).root)
  expect(a.graph.gaps.uncertain).toEqual([])
  expect(a.flow(a.summary.endpoints[0]?.id ?? '').nodes.map((n) => n.label)).toEqual(expect.arrayContaining(['Things.cached', 'Things.second', 'Things.third']))
})

it('does not ask for an implementation that a class may inherit from a library', async () => {
  const java = (superclass: string, held = 'Query'): string => `package a.b;
@RestController class C {
  private Items items;
  private ${held} query;
  @GetMapping("/x") int x() { query.limit(1); return items.all(); }
}
interface Query { void limit(int n); }
@Component class MyQuery ${superclass} implements Query {}
${ITEMS}`
  expect(await doubts({ 'src/a/C.java': java('extends org.query.BaseQuery') })).toEqual([])
  expect(await doubts({ 'src/a/C.java': java('extends org.query.BaseQuery', 'MyQuery') })).toEqual([])
  expect(await doubts({ 'src/a/C.java': java('') })).toEqual(['noImpl Query.limit'])
})

it('knows messages generated from a schema by how they are built and written', async () => {
  const java = (calls: string): string => `package a.b.web;
import a.b.Items;
import a.b.gen.Protos.Order;
@RestController class C {
  private Items items;
  private Order last;
  @GetMapping("/x") int x(Order order, Order.Builder builder) { items.all(); ${calls} return 1; }
}`
  const items = { 'src/a/Items.java': `package a.b; ${ITEMS}` }
  expect(await doubts({ ...items, 'src/a/C.java': java('builder.addAllLines(order.getLinesList()).putNotes("a", "b"); order.getLines(0); last.toByteArray(); Order.parseFrom(new byte[0]);') })).toEqual([])
  expect(await doubts({ ...items, 'src/a/C.java': java('order.getLines(0); last.submit(1);') })).toEqual(['missingSource Order.getLines', 'missingSource Order.submit'])
})

it('does not take a library for the project because one of its classes is replaced', async () => {
  const java = `package a.b;
import org.springframework.http.HttpHeaders;
import a.b.gone.Stock;
@RestController class C {
  private Items items;
  private Stock stock;
  @GetMapping("/x") int x() { HttpHeaders headers = new HttpHeaders(); headers.add("a", "b"); stock.take(); return items.all(); }
}
${ITEMS}`
  expect(await doubts({ 'src/a/C.java': java, 'src/o/HttpRange.java': 'package org.springframework.http; public class HttpRange {}' })).toEqual(['missingSource Stock.take'])
})
