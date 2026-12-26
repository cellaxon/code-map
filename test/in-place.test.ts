import { expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { analyzeAt, tempProject } from './helpers/project'

const ITEMS = '@Mapper interface Items { @Select("select 1 from item") int all(); }'
const analyze = async (...java: string[]): Promise<Analysis> => analyzeAt(tempProject({ 'src/a/C.java': ['package a;', 'import java.util.*;', ITEMS, ...java].join('\n') }).root)
const go = (body: string, members = ''): string => `@RestController class C { Items items; ${members} @GetMapping("/go") void go(String text) { ${body} } }`
/** Everything on the path of "/go" below the handler, and what is listed as uncertain. */
const seen = (a: Analysis) => ({
  nodes: a.flow(a.summary.endpoints.find((e) => e.path === '/go')?.id ?? '').nodes.filter((n) => n.depth > 1 && n.kind !== 'sql').map((n) => n.label).sort(),
  gaps: a.summary.gaps.uncertain.map((u) => `${u.label} (${u.note})`),
})

// Each of these has a method that leads to data, so a call by its name on something unknown is worth a look.
const ORDER = 'class Order { Items items; int append(String s) { return items.all(); } int run() { return items.all(); } int get(int i) { return items.all(); } }'

it('knows the text that is put together with a StringBuilder', async () => {
  const a = await analyze(ORDER, go('StringBuilder b = new StringBuilder(text); b.append("a").append(text).insert(0, text).append("c"); new StringBuffer().append(1).append(2); items.all();'))
  expect(seen(a)).toEqual({ nodes: ['Items.all'], gaps: [] })
})

it('takes the type of a library result from the class it is asked for', async () => {
  const run = async (body: string, members = ''): Promise<unknown> => seen(await analyze(ORDER, go(body, members)))
  const found = { nodes: ['Items.all', 'Order.run'], gaps: [] }
  expect(await run('mapper.readValue(text, Order.class).run();', 'ObjectMapper mapper;')).toEqual(found)
  expect(await run('var order = mapper.convertValue(text, new TypeReference<Order>() {}); order.run();', 'ObjectMapper mapper;')).toEqual(found)
  expect(await run('context.getBean(Order.class).run();', 'ApplicationContext context;')).toEqual(found)
  expect(await run('for (var o : context.getBeansOfType(Order.class).values()) o.run();', 'ApplicationContext context;')).toEqual(found)
  expect(await run('rest.getForEntity(text, Order.class).getBody().run();', 'RestTemplate rest;')).toEqual({ ...found, nodes: [...found.nodes, 'RestTemplate.getForEntity'] })
  expect(await run('JSON.parseArray(text, Order.class).forEach(o -> o.run());')).toEqual(found)
  expect(await run('Beans.getBean(Order.class).run();', 'static class Beans extends SpringUtil { }')).toEqual(found)
  // A helper of the project that passes the class on.
  expect(await run('Json.read(text, Order.class).run();', 'static class Json { static ObjectMapper mapper; static <T> T read(String text, Class<T> type) { return mapper.readValue(text, type); } }')).toEqual(found)
  // Nothing is known about the result here.
  expect(await run('mapper.readValue(text, Class.forName(text)).run();', 'ObjectMapper mapper;')).toEqual({ nodes: ['?.run'], gaps: ['?.run (unknownReceiver)'] })
})

it('looks through null checks, copies and arrays', async () => {
  const run = async (body: string, members = ''): Promise<unknown> => seen(await analyze('import static java.util.Objects.requireNonNull;', ORDER, go(body, members)))
  const found = { nodes: ['Items.all', 'Order.run'], gaps: [] }
  expect(await run('Objects.requireNonNull(order, "order").run();', 'Order order;')).toEqual(found)
  expect(await run('requireNonNull(order).run();', 'Order order;')).toEqual(found)
  expect(await run('List.copyOf(orders).get(0).run();', 'List<Order> orders;')).toEqual(found)
  expect(await run('Collections.unmodifiableList(orders).forEach(o -> o.run());', 'List<Order> orders;')).toEqual(found)
  expect(await run('var held = new Order[1]; held[0].run();')).toEqual(found)
  expect(await run('var held = new Order[2][]; held[0][1].run();')).toEqual(found)
})

const NAMED = 'interface Named { String name(); String getTitle(); void setTitle(String t); }'

it('counts the accessors of a record, and those Lombok writes, as implementations', async () => {
  const body = go('named.name(); items.all();', 'Named named;')
  expect(seen(await analyze(NAMED, 'record Shop(String name) implements Named { }', body))).toEqual({ nodes: ['Items.all'], gaps: [] })
  const title = go('named.getTitle(); named.setTitle(text); items.all();', 'Named named;')
  expect(seen(await analyze(NAMED, '@Data class Shop implements Named { private String title; }', title))).toEqual({ nodes: ['Items.all'], gaps: [] })
  // Also when the record itself is asked.
  expect(seen(await analyze(NAMED, 'record Shop(String name) implements Named { }', go('shop.name(); items.all();', 'Shop shop;')))).toEqual({ nodes: ['Items.all'], gaps: [] })
  // Nothing here has the name.
  expect(seen(await analyze(NAMED, 'record Shop(String title) implements Named { }', body)).gaps).toEqual(['Named.name (noImpl)'])
})

it('counts anonymous classes, lambdas and the constants of an enum as implementations', async () => {
  const STEP = 'interface Step { int take(String text); } class Runner { Step own; Runner() { } Runner(Step own) { this.own = own; } int run(Step step) { return step.take(""); } int again() { return own.take(""); } }'
  const quiet = async (...java: string[]): Promise<unknown> => seen(await analyze(...java))
  const nothing = { nodes: ['Items.all'], gaps: [] }
  expect(await quiet(STEP, go('new Runner().run(new Step() { public int take(String text) { return items.all(); } });'))).toEqual(nothing)
  expect(await quiet(STEP, go('new Runner().run(t -> items.all());'))).toEqual(nothing)
  expect(await quiet(STEP, go('new Runner().run(this::one); items.all();', 'int one(String text) { return 1; }'))).toEqual({ nodes: ['C.one', 'Items.all'], gaps: [] })
  expect(await quiet(STEP, go('new Runner(t -> items.all()).again();'))).toEqual(nothing)
  expect(await quiet(STEP, go('Step step = t -> items.all(); step.take(text);'))).toEqual(nothing)
  expect(await quiet(STEP, go('NONE.take(text); items.all();', 'static final Step NONE = t -> 0;'))).toEqual(nothing)
  expect(await quiet(STEP, go('step().take(text);', 'Step step() { return t -> items.all(); }'))).toEqual({ nodes: ['C.step', 'Items.all'], gaps: [] })
  expect(await quiet('enum Rule { ALL { int apply() { return 1; } }; abstract int apply(); }', go('Rule.ALL.apply(); items.all();'))).toEqual(nothing)
  // Not a lambda for this interface.
  expect(await quiet(STEP, go('new Runner().run(null); items.stream().map(t -> 1);'))).toMatchObject({ gaps: expect.arrayContaining(['Step.take (noImpl)']) })
})

it('leads to the @Bean method that writes an implementation in place', async () => {
  const PORT = 'interface Port { int send(); } @RestController class C { @Autowired Port port; @GetMapping("/go") void go() { port.send(); } }'
  const beans = (body: string): string => `@Configuration class Beans { @Bean Port port(Items items) { ${body} } }`
  const found = { nodes: ['Beans.port', 'Items.all'], gaps: [] }
  expect(seen(await analyze(PORT, beans('return () -> items.all();')))).toEqual(found)
  expect(seen(await analyze(PORT, beans('return new Port() { public int send() { return items.all(); } };')))).toEqual(found)
  // What a library makes may do anything.
  expect(seen(await analyze(PORT, beans('return Proxies.of(Port.class);'))).gaps).toEqual(['Port.send (noImpl)'])
})

it('follows elements into maps, futures and functions, and out of them', async () => {
  const run = async (body: string, members = ''): Promise<unknown> => seen(await analyze(ORDER, 'record Line(String id, Order order) { }', go(body, `List<Order> orders; List<Line> lines; ${members}`)))
  const found = { nodes: ['Items.all', 'Order.run'], gaps: [] }
  expect(await run('var byId = lines.stream().collect(Collectors.toMap(Line::id, x -> x.order())); byId.get(text).run();')).toEqual(found)
  expect(await run('var byId = orders.stream().collect(Collectors.toMap(x -> text, Function.identity())); byId.getOrDefault(text, null).run();')).toEqual(found)
  expect(await run('orders.stream().collect(Collectors.groupingBy(x -> text)).get(text).forEach(x -> x.run());')).toEqual(found)
  expect(await run('orders.stream().collect(Collectors.groupingBy(x -> text, LinkedHashMap::new, Collectors.toList())).get(text).get(0).run();')).toEqual(found)
  expect(await run('lines.sort(Comparator.comparing(x -> x.order().run()));')).toEqual(found)
  expect(await run('orders.stream().map(o -> CompletableFuture.supplyAsync(() -> o)).map(CompletableFuture::join).forEach(o -> o.run());')).toEqual(found)
  expect(await run('things.stream().map(Order.class::cast).forEach(o -> o.run());', 'List<Object> things;')).toEqual(found)
  expect(await run('find.apply(text).run();', 'Function<String, Order> find;')).toEqual(found)
  expect(await run('var some = text == null ? List.of() : orders; some.get(0).run();')).toEqual(found)
  // Known to be a map, but not of what: there is nothing to look for in the project.
  expect(await run('var counts = orders.stream().collect(Collectors.toMap(x -> other(x), x -> other(x))); counts.get(1); items.all();')).toEqual({ nodes: ['Items.all'], gaps: [] })
  expect(await run('orders.stream().collect(Collectors.toMap(x -> text, x -> other(x))).get(text).run();')).toEqual({ nodes: ['?.run'], gaps: ['?.run (unknownReceiver)'] })
  expect(await run('Map.of("a", new Order(), "b", new Line(null, null)).get(text).run();')).toEqual({ nodes: ['?.run'], gaps: ['?.run (unknownReceiver)'] })
})

it('does not suspect what a library hands out, also in a loop', async () => {
  const run = async (body: string): Promise<unknown> => seen(await analyzeAt(tempProject({ 'src/a/C.java': ['package a;', 'import com.lib.JsonMapper;', ITEMS, ORDER, go(body, 'JsonMapper json;')].join('\n') }).root))
  const nothing = { nodes: ['Items.all'], gaps: [] }
  expect(await run('for (var n : json.readTree(text).get(1)) { n.get(0); n.get(0).get(1); } items.all();')).toEqual(nothing)
  expect(await run('json.readTree(text).forEach(n -> n.get(0)); items.all();')).toEqual(nothing)
  expect(await run('var mapper = com.lib.Mappers.builder().build(); mapper.readTree(text).get(0); items.all();')).toEqual(nothing)
  // The library may give back what it was given.
  expect(await run('for (var n : json.wrap(new Order())) n.get(0);')).toEqual({ nodes: ['?.get'], gaps: ['?.get (unknownReceiver)'] })
})

it('follows a base class that works on the repository of its subclasses', async () => {
  const base = 'abstract class Dao<E> { abstract JpaRepository<E, Long> repository(); E find(Long id) { return repository().findById(id).orElse(null); } void drop(Long id) { repository().deleteById(id); } }'
  const orders = '@Entity class Order { } interface Orders extends JpaRepository<Order, Long> { } @Repository class OrderDao extends Dao<Order> { Orders orders; JpaRepository<Order, Long> repository() { return orders; } }'
  const a = await analyze(base, orders, '@RestController class C { OrderDao dao; @GetMapping("/go") void go() { dao.find(1L); } @DeleteMapping("/go") void drop() { dao.drop(1L); } }')
  expect(a.summary.endpoints.map((e) => [e.http, e.data, e.writes]).sort()).toEqual([['DELETE', true, true], ['GET', true, false]])
  expect(a.flow(a.summary.endpoints.find((e) => e.http === 'GET')?.id ?? '').nodes.filter((n) => n.kind === 'sql').map((n) => n.label)).toEqual(['JpaRepository.findById'])
})

it('follows constructors', async () => {
  const cart = 'class Base { Base(Items items) { items.all(); } } class Cart extends Base { Cart(Items items) { this(items, 1); } Cart(Items items, int n) { super(items); } } record Label(String text) { Label { Objects.requireNonNull(text); } }'
  const nodes = ['Base.new', 'Cart.new', 'Cart.new', 'Items.all']
  expect(seen(await analyze(cart, go('new Label(text); new Cart(items);')))).toEqual({ nodes, gaps: [] })
  expect(seen(await analyze(cart, go('List.of(1).forEach(x -> run(new Cart(items)));', 'void run(Object o) { }')))).toEqual({ nodes: ['Base.new', 'C.run', ...nodes.slice(1)], gaps: [] })
  // A class without source, or a library's, is only created here.
  expect(seen(await analyzeAt(tempProject({ 'src/a/b/C.java': ['package a.b;', 'import a.b.gen.Row;', ITEMS, go('new Row(text); new ArrayList<>(); items.all();')].join('\n') }).root))).toEqual({ nodes: ['Items.all'], gaps: [] })
})

it('knows what a type parameter extends, and which overload a method reference means', async () => {
  const run = async (body: string, members: string, ...more: string[]): Promise<unknown> => seen(await analyze(ORDER, ...more, go(body, members)))
  const found = { nodes: ['C.each', 'Items.all', 'Order.run'], gaps: [] }
  expect(await run('each(new Order());', '<T extends Order & Named> void each(T one) { one.run(); }')).toEqual(found)
  expect(await run('new Each<Order>().each(null);', '', 'class Each<T extends Order> { void each(T one) { one.run(); } }')).toEqual({ ...found, nodes: ['Each.each', ...found.nodes.slice(1)] })
  expect(await run('each(1);', '<T> void each(T one) { one.run(); }')).toMatchObject({ gaps: ['?.run (unknownReceiver)'] })

  const views = 'record Line(String id) { } class Views { static Items items; static String of(Order o) { items.all(); return ""; } static String of(Line l) { return ""; } static String of(Line l, int i) { return ""; } }'
  expect(await run('orders.stream().map(Views::of).toList(); lines.forEach(Views::of);', 'List<Order> orders; List<Line> lines;', views)).toEqual({ nodes: ['Items.all', 'Views.of'], gaps: [] })
  expect(await run('things.stream().map(Views::of).toList();', 'Things things;', views)).toMatchObject({ gaps: ['C.go → Views.of (overload)'] })
})

it('knows what a lambda returns', async () => {
  const run = async (body: string, members = ''): Promise<unknown> => seen(await analyze(ORDER, 'interface Work<R> { R work() throws Exception; }', go(body, `Order order; List<Order> orders; ${members}`)))
  const found = { nodes: ['Items.all', 'Order.run'], gaps: [] }
  expect(await run('orders.stream().map(o -> { if (o == null) { return null; } var x = o; return x; }).forEach(o -> o.run());')).toEqual(found)
  expect(await run('orders.stream().map(o -> { log(o); return o; }).toList().get(0).run();')).toEqual(found)
  const helper = { ...found, nodes: ['C.in', ...found.nodes] }
  expect(await run('in(() -> order).run();', '<T> T in(Supplier<T> s) { items.all(); return s.get(); }')).toEqual(helper)
  expect(await run('in(() -> { return order; }).run();', '<T> T in(Work<T> s) { items.all(); return s.work(); }')).toEqual(helper)
})

it('asks nothing about converters that MapStruct writes', async () => {
  const run = (annotation: string): Promise<Analysis> => analyze('import org.mapstruct.Mapper;', ORDER, `interface Converter<A, B> { B convert(A a); } @${annotation} interface OrderConverter extends Converter<Order, String> { String name(Order o); }`, go('converter.convert(null); converter.name(null); any.convert(null); items.all();', 'OrderConverter converter; Converter<Order, String> any;'))
  expect((await run('Mapper')).summary.gaps.uncertain.filter((u) => u.note === 'noImpl')).toEqual([])
  expect((await run('Component')).summary.gaps.uncertain.filter((u) => u.note === 'noImpl')).not.toEqual([])
})
