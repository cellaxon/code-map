import { expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { addLink } from '../src/core/record-edits'
import { analyzeAt, tempProject } from './helpers/project'

const ITEMS = '@Mapper interface Items { @Select("select 1 from item") int all(); }'
const TWO = 'interface Sender { void send(); void stop(); }'
const sender = (name: string, annotations: string): string => `${annotations} class ${name} implements Sender { private Items items; public void send() { items.all(); } public void stop() { items.all(); } }`

const analyze = async (...java: string[]): Promise<Analysis> => analyzeAt(tempProject({ 'src/a/C.java': ['package a;', ITEMS, ...java].join('\n') }).root)
/** What the handler of "/go" calls, with a question mark where that is uncertain. */
const called = (a: Analysis): string[] => {
  const { nodes, edges } = a.flow(a.summary.endpoints.find((e) => e.path === '/go')?.id ?? '')
  const handler = edges.find((e) => e.from.startsWith('ep:'))?.to
  return edges.filter((e) => e.from === handler).map((e) => `${nodes.find((n) => n.id === e.to)?.label}${e.uncertain ? ' ?' : ''}`).sort()
}
const uncertain = (a: Analysis) => a.summary.gaps.uncertain.map(({ label, also, sameBean }) => ({ label, more: also?.length ?? 0, ...(sameBean ? { sameBean } : {}) }))

const controller = (field: string, annotations = ''): string => `@RestController ${annotations} class C { ${field} @GetMapping("/go") void go() { sender.send(); } }`
const BOTH = ['MailSender.send ?', 'SmsSender.send ?']

it('follows the bean that Spring takes for a field', async () => {
  const mail = sender('MailSender', '@Service')
  const primary = await analyze(TWO, mail, sender('SmsSender', '@Primary @Service'), controller('@Autowired Sender sender;'))
  expect(called(primary)).toEqual(['SmsSender.send'])
  expect(uncertain(primary)).toEqual([])

  const senders = [TWO, mail, sender('SmsSender', '@Service("texts")')]
  expect(called(await analyze(...senders, controller('@Autowired @Qualifier("texts") Sender sender;')))).toEqual(['SmsSender.send'])
  expect(called(await analyze(...senders, controller('@Resource(name = Names.MAIL) Sender sender;'), 'class Names { static final String MAIL = "mailSender"; }'))).toEqual(['MailSender.send'])
  expect(called(await analyze(...senders, controller('final Sender sender; C(@Qualifier("mailSender") Sender sender) { this.sender = sender; }')))).toEqual(['MailSender.send'])
  // The name of the field decides when nothing else does.
  const byName = (declaration: string, annotations = ''): Promise<Analysis> => analyze(...senders, controller(declaration, annotations).replace('sender.send()', 'mailSender.send()'))
  expect(called(await byName('private final Sender mailSender;', '@RequiredArgsConstructor'))).toEqual(['MailSender.send'])
  expect(called(await byName('@Autowired private Sender mailSender;'))).toEqual(['MailSender.send'])
  // Through a getter of another bean.
  expect(called(await analyze(...senders, '@Getter @Component class Context { @Autowired private Sender mailSender; }', controller('@Autowired Context context;').replace('sender.send()', 'context.getMailSender().send()')))).toContain('MailSender.send')
})

it('looks for the name of a @Resource field before the primary bean', async () => {
  const senders = [TWO, sender('MailSender', '@Service'), sender('SmsSender', '@Primary @Service')]
  const by = async (annotation: string): Promise<string[]> => called(await analyze(...senders, controller(`${annotation} Sender mailSender;`).replace('sender.send()', 'mailSender.send()')))
  expect(await by('@Resource')).toEqual(['MailSender.send'])
  expect(await by('@Autowired')).toEqual(['SmsSender.send'])
})

it('does not guess when the settings, another module or nothing decides between the beans', async () => {
  const field = controller('@Autowired Sender sender;')
  const mail = sender('MailSender', '@Service')
  expect(called(await analyze(TWO, mail, sender('SmsSender', '@Service'), field))).toEqual(BOTH)
  expect(called(await analyze(TWO, mail, sender('SmsSender', '@Primary @Service @ConditionalOnProperty("sms")'), field))).toEqual(BOTH)
  expect(called(await analyze(TWO, mail, sender('SmsSender', '@Primary @Service @Profile("sms")'), field))).toEqual(BOTH)
  expect(called(await analyze(TWO, sender('MailSender', '@Primary @Service'), sender('SmsSender', '@Primary @Service'), field))).toEqual(BOTH)
  expect(called(await analyze(TWO, mail, sender('SmsSender', '@Service'), '@Configuration class Beans { @Bean @Primary Sender both() { return null; } }', field.replace(/sender([;.])/g, 'mailSender$1')))).toEqual(BOTH)
  // Not filled by Spring.
  expect(called(await analyze(TWO, mail, sender('SmsSender', '@Primary @Service'), controller('Sender sender = Senders.pick();')))).toEqual(BOTH)
  expect(called(await analyze(TWO, mail, sender('SmsSender', '@Service'), controller('@Autowired @Qualifier("other") Sender sender;')))).toEqual(BOTH)

  // The library is also used without the application that has the primary bean.
  const files = (primary: string, other: string): Record<string, string> => ({
    'lib/src/main/java/a/C.java': ['package a;', ITEMS, TWO, field].join('\n'),
    [`${primary}/src/main/java/a/SmsSender.java`]: `package a; ${sender('SmsSender', '@Primary @Service')}`,
    [`${other}/src/main/java/a/MailSender.java`]: `package a; ${mail}`,
  })
  expect(called(await analyzeAt(tempProject(files('app', 'lib')).root))).toEqual(BOTH)
  expect(called(await analyzeAt(tempProject(files('lib', 'app')).root))).toEqual(['SmsSender.send'])
  expect(called(await analyzeAt(tempProject(files('app', 'app')).root))).toEqual(['SmsSender.send'])
})

it('leaves out the implementations of other type arguments', async () => {
  const handlers = `interface Handler<T> { void handle(T t); }
class Order {} class Rush extends Order {} class Refund {}
class OrderHandler implements Handler<Order> { Items items; public void handle(Order o) { items.all(); } }
class RefundHandler implements Handler<Refund> { Items items; public void handle(Refund r) { items.all(); } }`
  const logged = 'class LoggedHandler<T> implements Handler<T> { Items items; public void handle(T t) { items.all(); } }'
  const go = (type: string): string => `@RestController class C { @GetMapping("/go") void go() { ${type} h = Registry.pick(); h.handle(null); } }`
  const exact = await analyze(handlers, go('Handler<Order>'))
  expect(called(exact)).toEqual(['OrderHandler.handle'])
  expect(uncertain(exact)).toEqual([])
  const all = ['OrderHandler.handle ?', 'RefundHandler.handle ?']
  expect(called(await analyze(handlers, go('Handler<?>')))).toEqual(all)
  expect(called(await analyze(handlers, go('Handler')))).toEqual(all)
  expect(called(await analyze(handlers, go('Handler<? super Rush>')))).toEqual(['OrderHandler.handle'])
  expect(called(await analyze(handlers, go('Handler<String>')))).toEqual(all)
  // One for any type may be the one that is meant, or something that has no name.
  expect(called(await analyze(handlers, logged, go('Handler<Order>')))).toEqual(['LoggedHandler.handle ?', 'OrderHandler.handle ?'])
  expect(called(await analyze(handlers, logged, go('Handler<String>')))).toEqual(['LoggedHandler.handle ?'])
})

const SENDERS = [TWO, sender('MailSender', '@Service'), sender('SmsSender', '@Service')]
const users = (file: string, field = 'sender'): string => `package a;
@Service class ${file} {
  @Autowired private Sender ${field};
  void one() { ${field}.send(); }
  void two() { ${field}.stop(); }
}
@RestController class ${file}Controller { @Autowired ${file} service; @GetMapping("/${file}") void go() { service.one(); service.two(); } }`

it('lists the calls on one bean once, and settles them with one link', async () => {
  const { root } = tempProject({
    'src/main/java/a/Senders.java': ['package a;', ITEMS, ...SENDERS].join('\n'),
    'src/main/java/a/First.java': users('First'),
    'src/main/java/a/Second.java': users('Second'),
    'src/main/java/a/Third.java': users('Third', 'backup'),
    'other/src/main/java/a/Fourth.java': users('Fourth'),
  })
  const before = await analyzeAt(root)
  const label = (cls: string): string => `${cls}.one → MailSender.send, SmsSender.send`
  const byLabel = (a: Analysis) => uncertain(a).toSorted((x, y) => (x.label < y.label ? -1 : 1))
  expect(byLabel(before)).toEqual([
    { label: label('First'), more: 3, sameBean: true },
    { label: label('Fourth'), more: 1, sameBean: true },
    { label: label('Third'), more: 1, sameBean: true },
  ])

  const link = { fromClass: 'First', fromMethod: 'one', toMethod: 'send', line: 4, note: 'spring.profiles.active' }
  const { id } = addLink(before, { ...link, toClass: 'SmsSender' })
  const after = await analyzeAt(root)
  // Another module, or a field with another name, may have another bean.
  expect(byLabel(after).map((u) => u.label)).toEqual([label('Fourth'), label('Third')])
  const edges = after.flow('ep:a.SecondController#go()').edges
  expect(edges).toContainEqual({ from: 'm:a.Second#two()', to: 'm:a.SmsSender#stop()', line: 5, source: 'agent', annId: id })
  expect(edges).toContainEqual({ from: 'm:a.Second#two()', to: 'm:a.MailSender#stop()', line: 5, uncertain: true, note: 'multipleImpl' })

  // Records that do not agree say nothing about the other calls.
  addLink(after, { ...link, toClass: 'MailSender' })
  expect(byLabel(await analyzeAt(root))).toContainEqual({ label: 'First.two → MailSender.stop, SmsSender.stop', more: 2, sameBean: true })
})

it('takes a method that several classes inherit for any of them', async () => {
  const java = `abstract class Text implements Sender { Items items; public void send() { items.all(); } }
@Service class Short extends Text { public void stop() { items.all(); } }
@Service class Long extends Text { public void stop() { items.all(); } }
@RestController class C {
  @Autowired Sender sender;
  @GetMapping("/go") void go() {
    sender.send();
    sender.stop();
  }
}`
  const { root } = tempProject({ 'src/a/C.java': ['package a;', ITEMS, TWO, sender('MailSender', '@Service'), java].join('\n') })
  const before = await analyzeAt(root)
  const line = before.summary.gaps.uncertain[0]?.line ?? 0
  addLink(before, { fromClass: 'C', fromMethod: 'go', toClass: 'Text', toMethod: 'send', line, note: '' })
  const after = await analyzeAt(root)
  expect(called(after)).toEqual(['Long.stop ?', 'MailSender.send ?', 'MailSender.stop ?', 'Short.stop ?', 'Text.send'])
  addLink(after, { fromClass: 'C', fromMethod: 'go', toClass: 'Long', toMethod: 'stop', line: line + 1, note: '' })
  expect(uncertain(await analyzeAt(root))).toEqual([])
})

it('lists other calls with the same implementations once, but settles each on its own', async () => {
  const java = `@RestController class C {
  @GetMapping("/go") void go(String kind) { Registry.pick(kind).send(); one(Registry.pick(kind)); two(Registry.pick(kind)); }
  void one(Sender s) { s.send(); }
  void two(Sender s) { s.send(); s.stop(); }
}
class Registry { static Sender pick(String kind) { return null; } }`
  const { root } = tempProject({ 'src/a/C.java': ['package a;', ITEMS, ...SENDERS, java].join('\n') })
  const before = await analyzeAt(root)
  expect(uncertain(before)).toEqual([{ label: 'C.go → MailSender.send, SmsSender.send', more: 2 }, { label: 'C.two → MailSender.stop, SmsSender.stop', more: 0 }])
  addLink(before, { fromClass: 'C', fromMethod: 'go', toClass: 'MailSender', toMethod: 'send', line: before.summary.gaps.uncertain[0]?.line ?? 0, note: '' })
  expect(uncertain(await analyzeAt(root))).toEqual([{ label: 'C.one → MailSender.send, SmsSender.send', more: 1 }, { label: 'C.two → MailSender.stop, SmsSender.stop', more: 0 }])
})

it('takes every implementation when the object comes out of a collection', async () => {
  const senders = [TWO, sender('MailSender', '@Service'), sender('SmsSender', '@Service')]
  const by = async (body: string, members = ''): Promise<string[]> => {
    const a = await analyze('import java.util.*;', ...senders, `@RestController class C { List<Sender> all; Map<String, Sender> byName; Sender[] array; Sender one; ${members} @GetMapping("/go") void go(String name) { ${body} } }`)
    expect(uncertain(a).length > 0).toBe(called(a).some((c) => c.endsWith('?')))
    return called(a).filter((c) => c.includes('Sender.'))
  }
  const every = ['MailSender.send', 'SmsSender.send']
  expect(await by('for (Sender s : all) s.send();')).toEqual(every)
  expect(await by('for (var s : byName.values()) s.send();')).toEqual(every)
  expect(await by('array[0].send();')).toEqual(every)
  expect(await by('all.forEach(s -> s.send());')).toEqual(every)
  expect(await by('all.forEach(Sender::send);')).toEqual(every)
  expect(await by('byName.get(name).send();')).toEqual(every)
  expect(await by('Sender s = all.stream().filter(x -> x != null).findFirst().orElseThrow(); s.send();')).toEqual(every)
  expect(await by('all.stream().findFirst().ifPresent(s -> s.send());')).toEqual(every)
  expect(await by('var some = all.stream().filter(x -> x != null).toList(); some.getFirst().send();')).toEqual(every)
  expect(await by('find(name).send();', 'Sender find(String name) { Sender s = byName.get(name); if (s == null) throw new IllegalStateException(); return s; }')).toEqual(every)
  // One bean, whichever it is.
  expect(await by('one.send();')).toEqual(BOTH)
  expect(await by('Optional.of(one).get().send();')).toEqual(BOTH)
  expect(await by('pick().send();', 'Sender pick() { all.forEach(x -> { return; }); return one; }')).toEqual(BOTH)
})
