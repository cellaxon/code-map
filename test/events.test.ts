import { expect, it } from 'vitest'
import { addLink } from '../src/core/record-edits'
import { analyzeAt, tempProject } from './helpers/project'

const base = {
  'src/a/M.java': 'package a; @Mapper public interface M { @Update("update t set x = 1") void write(); }',
  'src/a/Paid.java': 'package a; public class Paid extends Changed { }',
  'src/a/Changed.java': 'package a; public class Changed { }',
  'src/a/Order.java': 'package a; public class Order { }',
  'src/a/Customer.java': 'package a; public class Customer { }',
  'src/a/Created.java': 'package a; public class Created<T> { public Created(T t) {} }',
  'src/a/Refunded.java': 'package a; @Builder public class Refunded { int amount; }',
}
const publisher = (body: string): string => `package a;
@RestController class C { ApplicationEventPublisher events; ApplicationContext context;
  @PostMapping("/x") void x(${body.includes('given') ? 'Object given' : ''}) { ${body} }
}`
const listeners = `package a;
@Component class On { M m;
  @EventListener void paid(Paid e) { m.write(); }
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT) void changed(Changed e) { m.write(); }
  @EventListener({Paid.class, Refunded.class}) void named() { m.write(); }
  @EventListener void order(Created<Order> e) { m.write(); }
  @EventListener void customer(Created<Customer> e) { m.write(); }
  @EventListener void text(PayloadApplicationEvent<String> e) { m.write(); }
}`

/** Methods the endpoint leads to from where the event is published, with what is said about the connection. */
async function heard(body: string, extra: Record<string, string> = {}): Promise<string[]> {
  const a = await analyzeAt(tempProject({ ...base, 'src/a/C.java': publisher(body), 'src/a/On.java': listeners, ...extra }).root)
  const flow = a.flow('ep:a.C#x(' + (body.includes('given') ? 'Object' : '') + ')')
  const labels = new Map(flow.nodes.map((n) => [n.id, n.label]))
  return flow.edges.filter((e) => e.from.startsWith('m:a.C#')).map((e) => `${labels.get(e.to)} ${e.note}${e.uncertain ? '?' : ''}`)
}

it('connects an event to the listeners of its class and of the classes above it', async () => {
  const paid = ['On.paid event', 'On.changed event', 'On.named event']
  expect(await heard('events.publishEvent(new Paid());')).toEqual(paid)
  expect(await heard('Paid p = make(); context.publishEvent(p); } Paid make() { return null;')).toEqual(expect.arrayContaining(paid))
  expect(await heard('events.publishEvent(new Changed());')).toEqual(['On.changed event'])
  expect(await heard('events.publishEvent("text");')).toEqual(['On.text event'])
  expect(await heard('events.publishEvent(new Order());')).toEqual([])
})

it('is not sure when the variable may hold an event of a subclass', async () => {
  const found = await heard('Changed c = make(); events.publishEvent(c); } Changed make() { return null;')
  expect(found.filter((x) => x.startsWith('On.')).toSorted()).toEqual(['On.changed event', 'On.named eventSubtype?', 'On.paid eventSubtype?'])
})

it('takes type arguments into account', async () => {
  expect(await heard('events.publishEvent(new OrderCreated());', { 'src/a/OrderCreated.java': 'package a; class OrderCreated extends Created<Order> { }' })).toEqual(['On.order event'])
  const telling = { 'src/a/Created.java': 'package a; public class Created<T> implements ResolvableTypeProvider { }' }
  expect(await heard('events.publishEvent(new Created<Order>());', telling)).toEqual(['On.order event'])
  // At run time this is only a Created.
  expect(await heard('events.publishEvent(new Created<Order>(null));')).toEqual(['On.order event', 'On.customer eventSubtype?'])
  expect(await heard('events.publishEvent(new Created<>(null));')).toEqual(['On.order eventSubtype?', 'On.customer eventSubtype?'])
})

it('knows the class an event builder makes', async () => {
  expect(await heard('events.publishEvent(Refunded.builder().amount(1).build());')).toEqual(['On.named event'])
})

it('finds listeners that implement ApplicationListener, also through a class of their own', async () => {
  const extra = {
    'src/a/Direct.java': 'package a; @Component class Direct implements ApplicationListener<Shipped> { M m; public void onApplicationEvent(ContextClosedEvent e) { m.write(); } public void onApplicationEvent(Shipped e) { m.write(); } }',
    'src/a/Base.java': 'package a; abstract class Base<E extends ApplicationEvent> implements ApplicationListener<E> { M m; public void onApplicationEvent(E e) { m.write(); } }',
    'src/a/Sub.java': 'package a; @Component class Sub extends Base<Shipped> { }',
    'src/a/Any.java': 'package a; @Component class Any implements ApplicationListener<ApplicationEvent> { M m; public void onApplicationEvent(ApplicationEvent e) { m.write(); } }',
    'src/a/Shipped.java': 'package a; public class Shipped extends ApplicationEvent { }',
  }
  expect((await heard('events.publishEvent(new Shipped());', extra)).toSorted()).toEqual(['Any.onApplicationEvent event', 'Base.onApplicationEvent event', 'Direct.onApplicationEvent event'])
})

it('says when the type of the event is unknown, until someone settles it', async () => {
  expect(await heard('events.publishEvent(given);')).toEqual(['?.publishEvent unknownEvent?'])
  const { root } = tempProject({ ...base, 'src/a/C.java': publisher('events.publishEvent(given);'), 'src/a/On.java': listeners })
  const before = await analyzeAt(root)
  expect(before.summary.gaps.uncertain).toMatchObject([{ note: 'unknownEvent', detail: 'On.paid, On.changed, On.named, …' }])
  addLink(before, { fromClass: 'C', fromMethod: 'x', toClass: 'On', toMethod: 'paid', line: 3, note: 'the only event sent here' })
  const after = await analyzeAt(root)
  expect(after.summary.gaps.uncertain).toEqual([])
  expect(after.flow('ep:a.C#x(Object)').nodes.map((n) => n.label)).toContain('On.paid')
})

it('counts a listener as reached only when its event is published', async () => {
  const candidates = async (body: string) => (await analyzeAt(tempProject({ ...base, 'src/a/C.java': publisher(body), 'src/a/On.java': listeners }).root)).summary.gaps.entryCandidates.map((c) => c.method)
  expect(await candidates('events.publishEvent(new Paid());')).toEqual(['order', 'customer', 'text'])
  expect(await candidates('')).toEqual(['paid', 'changed', 'named', 'order', 'customer', 'text'])
})
