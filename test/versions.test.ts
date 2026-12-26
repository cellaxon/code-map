import { expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { addLink } from '../src/core/record-edits'
import { analyzeAt, tempProject } from './helpers/project'

const DATA = `
@Mapper interface Orders { @Select("select 1 from orders") int find(); @Insert("insert into orders values (1)") int add(); }
@Mapper interface Users { @Select("select 1 from users") int find(); }`
const project = (...java: string[]): string => tempProject({ 'src/a/C.java': ['package a;', DATA, ...java].join('\n') }).root
const analyze = (...java: string[]): Promise<Analysis> => analyzeAt(project(...java))
const id = (a: Analysis, path: string): string => a.summary.endpoints.find((e) => e.path === path)?.id ?? ''
/** Labels below the handler of an API, and what is listed as uncertain. */
const seen = (a: Analysis, path = '/orders') => ({
  nodes: a.flow(id(a, path)).nodes.filter((n) => n.depth > 1 && n.kind !== 'sql').map((n) => n.label).sort(),
  gaps: a.summary.gaps.uncertain.map((u) => `${u.label} (${u.note})`),
})

// The base class runs what the class of the object fills in.
const TASK = 'abstract class Task { int run() { return inner(); } private int inner() { return work(); } abstract int work(); }'
const TASKS = `${TASK}
@Service class OrderTask extends Task { Orders orders; int work() { return orders.find(); } }
@Service class UserTask extends Task { Users users; int work() { return users.find(); } }`
const API = '@RestController class C { OrderTask o; UserTask u; @GetMapping("/orders") int a() { return o.run(); } @GetMapping("/users") int b() { return u.run(); } @GetMapping("/both") int c() { return o.run() + u.run(); } }'

it('follows an inherited method as the class of the object runs it', async () => {
  const a = await analyze(TASKS, API)
  expect(seen(a)).toEqual({ nodes: ['OrderTask.work', 'Orders.find', 'Task.inner', 'Task.run'], gaps: [] })
  expect(seen(a, '/users').nodes).toEqual(['Task.inner', 'Task.run', 'UserTask.work', 'Users.find'])
  expect(a.summary.endpoints.every((e) => !e.uncertain && e.data)).toBe(true)
  expect(a.summary.gaps.entryCandidates).toEqual([])
})

it('follows a handler that controllers inherit as each of them runs it', async () => {
  const a = await analyze(`abstract class Base { @GetMapping("/list") int list() { return find(); } abstract int find(); }
@RestController @RequestMapping("/orders") class OrderApi extends Base { Orders orders; int find() { return orders.find(); } }
@RestController @RequestMapping("/users") class UserApi extends Base { Users users; int find() { return users.find(); } }`, 'class Unused { }')
  expect(seen(a, '/orders/list')).toEqual({ nodes: ['OrderApi.find', 'Orders.find'], gaps: [] })
  expect(seen(a, '/users/list').nodes).toEqual(['UserApi.find', 'Users.find'])
  expect(a.summary.gaps.entryCandidates).toEqual([])
})

it('shows the versions of a method as one node', async () => {
  const a = await analyze(TASKS, API)
  const { nodes, edges } = a.flow(id(a, '/both'))
  expect(nodes.filter((n) => n.label === 'Task.run')).toHaveLength(1)
  expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length)
  expect(edges.filter((e) => e.from === 'm:a.Task#inner()').map((e) => [e.to, e.uncertain])).toEqual([['m:a.OrderTask#work()', undefined], ['m:a.UserTask#work()', undefined]])
  expect(a.summary.endpoints.find((e) => e.path === '/both')?.nodes).toBe(nodes.length)
  // From the method to the APIs, and in the search.
  expect(a.reach('m:a.Task#inner()').map((e) => e.path).sort()).toEqual(['/both', '/orders', '/users'])
  expect(a.reach('m:a.OrderTask#work()').map((e) => e.path).sort()).toEqual(['/both', '/orders'])
  expect(a.find('Task.run').items).toHaveLength(1)
})

it('asks one question where the class of the object is not known', async () => {
  const a = await analyze(TASKS, API.replace('OrderTask o', 'Task o').replace('UserTask u', 'Task u'))
  expect(seen(a)).toEqual({ nodes: ['OrderTask.work', 'Orders.find', 'Task.inner', 'Task.run', 'UserTask.work', 'Users.find'], gaps: ['Task.inner → OrderTask.work, UserTask.work (multipleImpl)'] })
})

it('uses what a class below replaces, calls with super and declares for a default method', async () => {
  const replaced = `class Base { Orders orders; int run() { return step(); } int step() { return orders.find(); } }
@Service class Plain extends Base { }
@Service class Special extends Base { Users users; int run() { return super.run(); } int step() { return users.find(); } }`
  const api = '@RestController class C { Plain p; Special s; @GetMapping("/orders") int a() { return p.run(); } @GetMapping("/users") int b() { return s.run(); } }'
  const a = await analyze(replaced, api)
  expect(seen(a)).toEqual({ nodes: ['Base.run', 'Base.step', 'Orders.find'], gaps: [] })
  expect(seen(a, '/users').nodes).toEqual(['Base.run', 'Special.run', 'Special.step', 'Users.find'])

  const defaults = `interface Port { default int run() { return work(); } int work(); }
@Service class One implements Port { Orders orders; public int work() { return orders.find(); } }
@Service class Two implements Port { Users users; public int work() { return users.find(); } }`
  expect(seen(await analyze(defaults, api.replace('Plain p', 'One p').replace('Special s', 'Two s')))).toEqual({ nodes: ['One.work', 'Orders.find', 'Port.run'], gaps: [] })
})

it('does not take a method for a replacement that cannot be one', async () => {
  // A private or static method is not replaced by one of the same name below.
  const a = await analyze(`abstract class Base { Orders orders; int run() { return step() + open(); } private int step() { return orders.find(); } abstract int open(); }
@Service class One extends Base { Users users; int step() { return users.find(); } int open() { return 1; } }
@Service class Two extends Base { int open() { return 2; } }`, '@RestController class C { One o; @GetMapping("/orders") int a() { return o.run(); } }')
  expect(seen(a)).toEqual({ nodes: ['Base.run', 'Base.step', 'One.open', 'Orders.find'], gaps: [] })
})

it('knows the type arguments of the class of the object', async () => {
  const a = await analyze(`import org.springframework.data.jpa.repository.JpaRepository;
@Entity @Table(name = "t_order") class Order { } @Entity @Table(name = "t_user") class User { }
interface OrderRepository extends JpaRepository<Order, Long> { } interface UserRepository extends JpaRepository<User, Long> { }
abstract class Dao<E> { abstract JpaRepository<E, Long> repository(); E store(E e) { return repository().save(e); } }
@Repository class OrderDao extends Dao<Order> { OrderRepository own; JpaRepository<Order, Long> repository() { return own; } }
@Repository class UserDao extends Dao<User> { UserRepository own; JpaRepository<User, Long> repository() { return own; } }
@RestController class C { OrderDao o; UserDao u; @PostMapping("/orders") void a() { o.store(new Order()); } @PostMapping("/users") void b() { u.store(new User()); } }`)
  const tables = (path: string): string[] => a.flow(id(a, path)).nodes.filter((n) => n.kind === 'sql').flatMap((n) => (n.tables ?? []).map((t) => t.name))
  expect(tables('/orders')).toEqual(['t_order'])
  expect(tables('/users')).toEqual(['t_user'])
  expect(a.summary.gaps.uncertain).toEqual([])
})

it('applies a record to every version, and starts at the class of the controller', async () => {
  const root = project(`interface Sender { int send(); }
@Service class Mail implements Sender { Orders orders; public int send() { return orders.find(); } }
@Service class Sms implements Sender { Users users; public int send() { return users.find(); } }
abstract class Base { Sender[] all; int go() { Sender s = pick(); return s.send() + own(); } Sender pick() { return null; } abstract int own(); }
@RestController class One extends Base { Orders orders; @GetMapping("/orders") int a() { return go(); } int own() { return orders.add(); } }
@RestController class Two extends Base { @GetMapping("/users") int a() { return go(); } int own() { return 0; } }`)
  const a = await analyzeAt(root)
  expect(a.summary.endpoints.map((e) => [e.path, e.writes])).toEqual([['/orders', true], ['/users', false]])
  expect(a.summary.gaps.uncertain.map((u) => u.label)).toEqual(['Base.go → Mail.send, Sms.send'])
  addLink(a, { fromClass: 'Base', fromMethod: 'go', toClass: 'Mail', toMethod: 'send', line: a.summary.gaps.uncertain[0]?.line ?? 0, note: '' })
  const b = await analyzeAt(root)
  expect(b.summary.gaps.uncertain).toEqual([])
  for (const path of ['/orders', '/users']) expect(b.flow(id(b, path)).edges.filter((e) => e.source).map((e) => e.to)).toEqual(['m:a.Mail#send()'])
})
