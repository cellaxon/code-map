import { expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { analyzeAt, tempProject } from './helpers/project'

const DATA = 'package a; @Mapper public interface M { @Update("update t set x = 1") void write(); @Select("select 1 from t") int read(); }'
const analyze = (files: Record<string, string>): Promise<Analysis> => analyzeAt(tempProject(files).root)
const one = (...java: string[]): Promise<Analysis> => analyze({ 'src/a/M.java': DATA, 'src/a/C.java': ['package a;', ...java].join('\n') })
const api = (body: string, members = ''): string => `@RestController class C { ${members} @GetMapping("/go") void go(String id) { ${body} } }`
/** What comes after the places where something leaves the application. */
const next = (a: Analysis, path = '/go'): string[] => {
  const { nodes, edges } = a.flow(a.summary.endpoints.find((e) => e.path === path)?.id ?? '')
  const label = new Map(nodes.map((n) => [n.id, n]))
  return edges.flatMap((e) => (label.get(e.from)?.kind === 'external' ? [`${label.get(e.to)?.label} (${e.note}${e.uncertain ? ', uncertain' : ''})`] : [])).sort()
}

it('goes on from a message to the listeners of its topic', async () => {
  const listeners = `interface Topics { String PAID = "order-paid"; }
@Component class On {
  M m;
  @KafkaListener(topics = {"order-paid", "order-late"}) void paid(String s) { m.write(); }
  @KafkaListener(topics = "refunded") void other(String s) { m.read(); }
  @KafkaListener(topicPattern = "order-.*") void all(String s) { m.read(); }
  @KafkaListener(topicPartitions = @TopicPartition(topic = Topics.PAID, partitions = "0")) void part(String s) { }
  @JmsListener(destination = "order-paid") void jms(String s) { m.read(); }
}`
  const a = await one(listeners, api('kafka.send(Topics.PAID, id);', 'KafkaTemplate<String, String> kafka;'))
  expect(next(a)).toEqual(['On.all (received)', 'On.paid (received)', 'On.part (received)'])
  expect(a.summary.endpoints.find((e) => e.path === '/go')).toMatchObject({ writes: true, data: true, uncertain: false })
  expect(a.reach('m:a.M#write()').map((e) => e.http)).toEqual(['GET', 'LISTENER'])
  expect(a.summary.gaps.entryCandidates).toEqual([])
  expect(a.summary.gaps.uncertain).toEqual([])
})

it('knows a name from the configuration by what is looked up', async () => {
  const run = (listens: string, body: string, members: string): Promise<string[]> => one(`@Component class On { M m; ${listens} void on(String s) { m.read(); } }`, api(body, members)).then((a) => next(a))
  const kafka = 'KafkaTemplate<String, String> kafka;'
  const topic = `@Value("\${shop.topic:orders}") String topic; ${kafka}`
  expect(await run('@KafkaListener(topics = "${shop.topic}")', 'kafka.send(topic, id);', topic)).toEqual(['On.on (received)'])
  expect(await run(`@KafkaListener(topics = "#{'\${shop.topic}'.split(',')}")`, 'this.kafka.send(this.topic, id);', topic)).toEqual(['On.on (received)'])
  expect(await run('@KafkaListener(topics = "${shop.topic}")', 'kafka.send(topic, id);', `String topic; ${kafka} C(@Value("\${shop.topic}") String topic) { this.topic = topic; }`)).toEqual(['On.on (received)'])
  // The names of two variables say nothing about what is in them.
  expect(await run('@KafkaListener(topics = "${topic}")', 'send(id, id); } void send(String topic, String s) { kafka.send(topic, s);', kafka)).toEqual([])
  expect(await run('@KafkaListener(topics = "${topic}")', 'kafka.send(topic, id);', `String topic; ${kafka}`)).toEqual([])
  expect(await run('@KafkaListener(topics = "orders")', 'kafka.send("orders" + id, id);', kafka)).toEqual([])
  const a = await one(api('kafka.send(topic, id);', topic))
  expect(a.flow('ep:a.C#go(String)').nodes.find((n) => n.kind === 'external')?.sub).toBe('${shop.topic}')
})

it('says so when the type of the message decides who handles it', async () => {
  const a = await one('@Component @KafkaListener(topics = "t") class On { M m; @KafkaHandler void text(String s) { m.read(); } @KafkaHandler void number(Long n) { m.read(); } }', api('kafka.send("t", id);', 'KafkaTemplate<String, String> kafka;'))
  expect(next(a)).toEqual(['On.number (anyImpl)', 'On.text (anyImpl)'])
  expect(a.summary.gaps.uncertain).toEqual([])
})

it('follows RabbitMQ from the exchange to the queue', async () => {
  const on = `@Component class On {
  M m;
  @RabbitListener(queues = "mail") void mail(String s) { m.read(); }
  @RabbitListener(queues = Names.STOCK) void stock(String s) { m.read(); }
  @RabbitListener(bindings = @QueueBinding(value = @Queue("audit"), exchange = @Exchange(value = "orders", type = "topic"), key = {"order.#", "x"})) void audit(String s) { m.read(); }
  @RabbitListener(bindings = @QueueBinding(value = @Queue("all"), exchange = @Exchange(name = Names.EVENTS, type = "fanout"))) void all(String s) { m.read(); }
}
class Names { static final String STOCK = "stock-queue"; static final String EVENTS = "events"; }
@Configuration class Config {
  @Bean Queue stockQueue() { return new Queue(Names.STOCK, true); }
  @Bean("mails") Queue mailQueue() { return QueueBuilder.durable("mail").build(); }
  @Bean TopicExchange orders() { return new TopicExchange("orders"); }
  @Bean Binding stockBinding(Queue stockQueue, TopicExchange orders) { return BindingBuilder.bind(stockQueue).to(orders).with("order.*.paid"); }
  @Bean Binding mailBinding() { return BindingBuilder.bind(mailQueue()).to(orders()).with("mail"); }
}`
  const run = (body: string): Promise<string[]> => one(on, api(body, 'RabbitTemplate rabbit;')).then((a) => next(a))
  expect(await run('rabbit.convertAndSend("mail", id);')).toEqual(['On.mail (received)'])
  expect(await run('rabbit.convertAndSend("orders", "mail", id);')).toEqual(['On.mail (received)'])
  expect(await run('rabbit.convertAndSend("orders", "order.eu.paid", id);')).toEqual(['On.audit (received)', 'On.stock (received)'])
  expect(await run('rabbit.convertAndSend("orders", "order.eu.north.paid", id);')).toEqual(['On.audit (received)'])
  expect(await run('rabbit.convertAndSend(Names.EVENTS, "", id);')).toEqual(['On.all (received)'])
  expect(await run('rabbit.convertAndSend("mail", id, m -> m);')).toEqual(['On.mail (received)'])
  expect(await run('rabbit.convertAndSend("orders", id + ".paid", id);')).toEqual(['On.audit (anyImpl)', 'On.mail (anyImpl)', 'On.stock (anyImpl)'])
  expect(await run('rabbit.convertAndSend("nowhere", "mail", id);')).toEqual([])
})

const service = (name: string, path: string, more = ''): Record<string, string> => ({
  [`${name}/src/main/java/${name}/M.java`]: DATA.replace('package a', `package ${name}`),
  [`${name}/src/main/java/${name}/Api.java`]: `package ${name}; @RestController @RequestMapping("/api") class Api { M m; @PostMapping("${path}") void run(String id) { m.write(); } } ${more}`,
})
const caller = (declaration: string, call = 'stock.take(id);', members = 'Stock stock;'): Record<string, string> => ({ 'order/src/main/java/order/C.java': `package order; ${declaration} ${api(call, members)}` })

it('goes on from a client to the controller of another module', async () => {
  const run = async (files: Record<string, string>): Promise<string[]> => {
    const a = await analyze(files)
    expect(a.summary.gaps.uncertain).toEqual([])
    return next(a)
  }
  const feign = (at: string, path: string): Record<string, string> => caller(`@FeignClient(${at}) interface Stock { @PostMapping("${path}") void take(@PathVariable String id); }`)
  expect(await run({ ...feign('name = "stock-service", path = "/api"', '/items/{id}/take'), ...service('stock', '/items/{itemId}/take') })).toEqual(['Api.run (handledHere)'])
  expect(await run({ ...feign('name = "stock", url = "${stock.url}"', '/api/items/{id:[0-9]{2}}/take'), ...service('stock', '/items/{itemId}/take') })).toEqual(['Api.run (handledHere)'])
  expect(await run({ ...feign('"stock"', '/api/items/{id}'), ...service('stock', '/items/{itemId}/take') })).toEqual([])
  // The folder with the name of the service is the one, and without it nothing tells two apart.
  const two = { ...service('stock', '/items/{id}/take'), ...service('archive', '/items/{id}/take') }
  expect(await run({ ...feign('"stock"', '/api/items/{id}/take'), ...two })).toEqual(['Api.run (handledHere)'])
  expect(await run({ ...feign('"goods"', '/api/items/{id}/take'), ...two })).toEqual([])
  // A service of that name is there, and it has no such path.
  expect(await run({ ...feign('"stock"', '/api/items/{id}/take'), ...service('stock', '/other'), ...service('archive', '/items/{id}/take') })).toEqual([])
  // An address says as much as a client does.
  expect(await run({ ...caller('', 'rest.postForObject("http://stock:8080/api/items/" + id + "/take", null, String.class);', 'RestTemplate rest;'), ...service('stock', '/items/{itemId}/take') })).toEqual(['Api.run (handledHere)'])
  expect(await run({ ...caller('', 'web.post().uri("/api/items/{id}/take", id).retrieve();', 'WebClient web;'), ...service('stock', '/items/{itemId}/take') })).toEqual(['Api.run (handledHere)'])
  expect(await run({ ...caller('', 'web.get().uri("/api/items/{id}/take", id).retrieve();', 'WebClient web;'), ...service('stock', '/items/{itemId}/take') })).toEqual([])
})

it('does not take the own path of a service for that of another one', async () => {
  const same = { ...caller('@FeignClient("stock") interface Stock { @GetMapping("/go") void take(String id); }') }
  expect(next(await analyze({ ...same, ...service('archive', '/x') }))).toEqual([])
  expect(next(await analyze(same))).toEqual([])
})

it('traces an API through the other service to its data', async () => {
  const a = await analyze({ ...caller('@FeignClient("stock") interface Stock { @PostMapping("/api/take") void take(String id); }'), ...service('stock', '/take') })
  expect(a.flow('ep:order.C#go(String)').nodes.map((n) => n.label)).toEqual(['GET /go', 'C.go', 'Stock.take', 'Api.run', 'M.write', '@Update'])
  expect(a.table(a.find('t').items.find((x) => x.kind === 'table')?.id ?? '')?.reach.map((e) => e.path)).toEqual(['/api/take', '/go'])
})

it('does not ask who calls a method that reaches data only through another service', async () => {
  const client = 'class Client { Stock stock; KafkaTemplate<String, String> kafka; void take(String id) { stock.take(id); } void send(String id) { kafka.send("t", id); } } @Component class On { M m; @KafkaListener(topics = "t") void on(String s) { } }'
  const a = await analyze({ ...caller('@FeignClient("stock") interface Stock { @PostMapping("/api/take") void take(String id); }', 'id.trim();'), 'order/src/main/java/order/Client.java': `package order; ${client}`, ...service('stock', '/take') })
  expect(a.summary.gaps.entryCandidates).toEqual([])
})
