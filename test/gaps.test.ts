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
  // A class that is a field of a bean or is named like one may lead anywhere.
  expect(await doubts({ ...items, 'src/a/C.java': controller('stock.getCount(); client.getCount(); new Item().publish();') })).toEqual([
    'missingSource Stock.getCount',
    'missingSource StockClient.getCount',
  ])
})

it('leaves out helpers for values from another library of the same organisation', async () => {
  const java = (body: string): string => `package a.b.web; import a.b.Items; import a.b.core.TextUtils; import a.b.core.StockUtils; import a.b.trace.Tracer;
@RestController class C { private Items items; @GetMapping("/x") int x(String s) { ${body} return items.all(); } }`
  const items = { 'src/a/Items.java': `package a.b; ${ITEMS}` }
  expect(await doubts({ ...items, 'src/a/C.java': java('if (TextUtils.isBlank(s) || TextUtils.equals(s, "x")) Tracer.logEvent("x", s);') })).toEqual([])
  expect(await doubts({ ...items, 'src/a/C.java': java('StockUtils.isEmpty(s); StockUtils.reserve(s);') })).toEqual(['missingSource StockUtils.isEmpty', 'missingSource StockUtils.reserve'])
})

it('knows that a builder of a library builds nothing of the project', async () => {
  const java = `package a.b; import org.lib.Request; import org.lib.Client;
@Mapper interface Items { @Select("select 1 from item") int all(); }
class ItemBuilder { Items items; int build() { return items.all(); } }
class Cache implements AutoCloseable { Items items; public void close() {} int find(String s) { return items.all(); } }
@RestController class C { private Client client;
  @GetMapping("/x") void x(ItemBuilder b) { Request r = Request.newBuilder().with(b).size(1).build(); client.kv().find("x"); }
  @GetMapping("/y") void y() { Object o = Request.of("x").copy().build(); }
}`
  expect(await doubts({ 'src/a/C.java': java })).toEqual([])
  expect(await doubts({ 'src/a/C.java': java.replace('Request.of("x").copy().build()', 'made().build()') })).toEqual(['unknownReceiver ?.build'])
})

it('follows calls on the object around', async () => {
  const java = `package a.b; ${ITEMS}
@RestController class C { private Items items; private void save(int x) { items.all(); }
  @GetMapping("/x") void x() { run(new Step() { public void go() { C.this.save(1); C.this.items.getById(1L); } }); }
  class Inner { void other() { C.this.save(2); } }
  void run(Step s) { s.go(); }
}
interface Step { void go(); }`
  const a = await analyzeAt(tempProject({ 'src/a/C.java': java }).root)
  expect(a.graph.gaps.uncertain).toEqual([])
  expect(a.reach('m:a.b.Items#getById(long)').map((e) => e.path)).toEqual(['/x'])
  expect(a.graph.gaps.entryCandidates.map((c) => c.method)).toEqual(['other'])
})

it('chooses between methods of one name by lists, dates, functions and chained setters', async () => {
  const java = `package a.b; ${ITEMS}
@Data class Filter { String name; int size; }
interface Field<T> { Object of(T t); }
@Service class S { Items items;
  int list(java.util.Collection<Long> ids) { return items.all(); } int list(Filter f) { return items.getById(1); }
  int day(LocalDate d) { return items.all(); } int day(Integer back) { return items.getById(1); }
  int by(String column, Object v) { return items.all(); } int by(Field<Filter> f, Object v) { return items.getById(1); }
}
@RestController class C { S s;
  @GetMapping("/filter") int a() { return s.list(new Filter().setName("x").setSize(1)); }
  @GetMapping("/list") int b(java.util.List<Long> ids) { return s.list(ids); }
  @GetMapping("/day") int c(LocalDate d) { return s.day(d.minusDays(1)); }
  @GetMapping("/now") int d() { return s.day(LocalDate.now()); }
  @GetMapping("/by") int e() { return s.by(Filter::getName, 1); }
}`
  const a = await analyzeAt(tempProject({ 'src/a/C.java': java }).root)
  expect(a.graph.gaps.uncertain).toEqual([])
  const reads = (path: string): string[] => a.flow(a.summary.endpoints.find((e) => e.path === path)?.id ?? '').nodes.filter((n) => n.kind === 'mapper').map((n) => n.label)
  expect(['/filter', '/list', '/day', '/now', '/by'].map((p) => `${p} ${reads(p).join()}`)).toEqual(['/filter Items.getById', '/list Items.all', '/day Items.all', '/now Items.all', '/by Items.getById'])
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
