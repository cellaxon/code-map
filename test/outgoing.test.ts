import { expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { analyzeAt, tempProject } from './helpers/project'

const analyze = async (...java: string[]): Promise<Analysis> => analyzeAt(tempProject({ 'src/a/C.java': ['package a;', 'import java.net.*;', ...java].join('\n') }).root)
const controller = (body: string, members = ''): string =>
  `@RestController class C { static final String BASE = "https://pay.example"; @Value("\${stock.url}") String stockUrl; ${members} @GetMapping("/go") void go(String id, Order order) throws Exception { ${body} } }\nclass Order { }`
/** Where the path of "/go" leaves the application. */
const ends = (a: Analysis): string[] =>
  a.flow(a.summary.endpoints.find((e) => e.path === '/go')?.id ?? '').nodes.filter((n) => n.kind === 'external').map((n) => `${n.label} | ${n.sub ?? ''}${n.note === 'message' ? ' | message' : ''}`)
const sent = async (body: string, members = ''): Promise<string[]> => {
  const a = await analyze(controller(body, members))
  expect(a.summary.gaps.uncertain).toEqual([])
  return ends(a)
}

it('shows what RestTemplate asks for', async () => {
  const run = (body: string): Promise<string[]> => sent(body, 'RestTemplate rest;')
  expect(await run('rest.getForObject(BASE + "/orders/" + id, Order.class);')).toEqual(['RestTemplate.getForObject | GET https://pay.example/orders/${id}'])
  expect(await run('String url = stockUrl + "/items"; rest.postForEntity(url + "?all=true", order, String.class);')).toEqual(['RestTemplate.postForEntity | POST ${stock.url}/items'])
  expect(await run('rest.exchange("/orders/{id}", HttpMethod.PUT, null, Order.class, id);')).toEqual(['RestTemplate.exchange | PUT /orders/{id}'])
  expect(await run('rest.delete(String.format("%s/orders/%d", stockUrl, 1));')).toEqual(['RestTemplate.delete | DELETE {}/orders/{}'])
  expect(await run('URI uri = UriComponentsBuilder.fromHttpUrl(stockUrl).path("/items").queryParam("id", id).build().toUri(); rest.getForEntity(uri, String.class);')).toEqual(['RestTemplate.getForEntity | GET ${stock.url}/items'])
  expect(await run('rest.exchange(RequestEntity.post(URI.create("/orders")).body(order), Order.class);')).toEqual(['RestTemplate.exchange | POST /orders'])
  // A request in a variable is not an address, and one whose address is not known only has a method.
  expect(await run('RequestEntity<Order> request = make(); rest.exchange(request, Order.class); } RequestEntity<Order> make() { return null;')).toEqual(['RestTemplate.exchange | '])
  expect(await run('this.rest.getForObject(this.stockUrl + get(), Order.class); } String get() { return null;')).toEqual(['RestTemplate.getForObject | GET ${stock.url}{}'])
  expect(await run('rest.getForObject(find(), Order.class); } String find() { return null;')).toEqual(['RestTemplate.getForObject | GET'])
})

it('shows what WebClient and RestClient ask for', async () => {
  const run = (body: string): Promise<string[]> => sent(body, 'WebClient web; RestClient rest;')
  expect(await run('web.post().uri(BASE + "/orders").bodyValue(order).retrieve().bodyToMono(Order.class).block();')).toEqual(['WebClient.uri | POST https://pay.example/orders'])
  expect(await run('web.get().uri(b -> b.path("/orders/{id}").queryParam("x", 1).build(id)).retrieve();')).toEqual(['WebClient.uri | GET /orders/{id}'])
  expect(await run('rest.method(HttpMethod.PATCH).uri("/orders/{id}", id).retrieve().toBodilessEntity();')).toEqual(['RestClient.uri | PATCH /orders/{id}'])
  // What comes back is known, so its methods are followed.
  const a = await analyze('@Mapper interface Items { @Select("select 1 from item") int all(); } class Reply { Items items; int store() { return items.all(); } }', controller('web.get().uri("/x").retrieve().bodyToMono(Reply.class).block().store();', 'WebClient web;'))
  expect(a.summary.gaps.uncertain).toEqual([])
  expect(a.summary.endpoints[0]?.data).toBe(true)
})

it('shows what the clients of Java, Apache and OkHttp ask for', async () => {
  expect(await sent('HttpRequest request = HttpRequest.newBuilder(URI.create(BASE + "/orders")).header("a", "b").POST(null).build(); http.send(request, null);', 'HttpClient http;')).toEqual(['HttpClient.send | POST https://pay.example/orders'])
  expect(await sent('var request = HttpRequest.newBuilder().uri(URI.create(BASE)).build(); http.sendAsync(request, null);', 'HttpClient http;')).toEqual(['HttpClient.sendAsync | GET https://pay.example'])
  // The builder may have been told the method in between.
  expect(await sent('HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(BASE)); b.POST(null); http.send(b.build(), null);', 'HttpClient http;')).toEqual(['HttpClient.send | https://pay.example'])
  expect(await sent('HttpPut put = new HttpPut(BASE + "/orders"); http.execute(put);', 'CloseableHttpClient http;')).toEqual(['CloseableHttpClient.execute | PUT https://pay.example/orders'])
  expect(await sent('Request request = new Request.Builder().url(BASE + "/orders").post(null).build(); http.newCall(request).execute();', 'OkHttpClient http;')).toEqual(['OkHttpClient.newCall | POST https://pay.example/orders'])
})

it('shows the queue or topic of a message', async () => {
  expect(await sent('kafka.send(Topics.PAID, id);', 'interface Topics { String PAID = "order-paid"; } KafkaTemplate<String, String> kafka;')).toEqual(['KafkaTemplate.send | order-paid | message'])
  expect(await sent('kafka.send(new ProducerRecord<>("order-paid", id));', 'KafkaTemplate<String, String> kafka;')).toEqual(['KafkaTemplate.send | order-paid | message'])
  expect(await sent('rabbit.convertAndSend("orders", "paid", id); jms.convertAndSend("invoices", id); stream.send("out-0", id); mail.send(null);', 'RabbitTemplate rabbit; JmsTemplate jms; StreamBridge stream; JavaMailSender mail;')).toEqual([
    'RabbitTemplate.convertAndSend | orders | message', 'JmsTemplate.convertAndSend | invoices | message', 'StreamBridge.send | out-0 | message', 'JavaMailSender.send |  | message',
  ])
})

it('shows what an interface that Spring implements asks for', async () => {
  const run = async (declaration: string, call = 'stock.find(id)'): Promise<string[]> => {
    const a = await analyze(declaration, controller(`${call};`, 'Stock stock;'))
    expect(a.summary.gaps.uncertain).toEqual([])
    expect(a.summary.endpoints).toHaveLength(1)
    return ends(a)
  }
  expect(await run('@FeignClient(name = "stock", path = "/api") interface Stock { @GetMapping("/items/{id}") Order find(@PathVariable String id); }')).toEqual(['Stock.find | GET stock/api/items/{id}'])
  expect(await run('@FeignClient(value = "stock", url = "${stock.url}") interface Stock { @RequestMapping(method = RequestMethod.POST, value = "/find") Order find(String id); }')).toEqual(['Stock.find | POST ${stock.url}/find'])
  expect(await run('@HttpExchange("/items") interface Stock { @GetExchange("/{id}") Order find(String id); }')).toEqual(['Stock.find | GET /items/{id}'])
  // Its fallback is not what is called, and the mapping may be on an interface that the other service has as well.
  expect(await run('interface Api { @GetMapping("/items/{id}") Order find(String id); } @FeignClient(name = "stock", fallback = None.class) interface Stock extends Api { } @Component class None implements Stock { public Order find(String id) { return null; } }')).toEqual(['Stock.find | GET stock/items/{id}'])
})

it('follows the project to where it sends something, but takes only data for data', async () => {
  const a = await analyze(
    'class Sender { RestTemplate rest; void send() { rest.postForObject("/x", null, String.class); } } class Alone { RestTemplate rest; void run() { rest.delete("/x"); } }',
    controller('sender.send();', 'Sender sender; Map<String, String> map; void other() { map.put("/x", "y"); }'),
  )
  expect(a.flow(a.summary.endpoints[0]?.id ?? '').nodes.map((n) => n.label)).toEqual(['GET /go', 'C.go', 'Sender.send', 'RestTemplate.postForObject', 'Order'])
  expect(a.summary.endpoints[0]).toMatchObject({ data: false, writes: false, uncertain: false })
  expect(a.summary.gaps.entryCandidates).toEqual([])
  expect(a.find('/x').items.map((x) => x.label)).toEqual(['RestTemplate.postForObject'])
})

it('shows what an interface of Retrofit asks for', async () => {
  const run = async (method: string, call: string, header = 'import retrofit2.http.*;'): Promise<string[]> => {
    const a = await analyze(header, `interface Stock { ${method} }`, controller(`${call};`, 'Stock stock;'))
    expect(a.summary.gaps.uncertain).toEqual([])
    return ends(a)
  }
  expect(await run('@GET("items/{id}") Call<Order> find(@Path("id") String id);', 'stock.find(id).execute()')).toEqual(['Stock.find | GET /items/{id}'])
  expect(await run('@HTTP(method = "DELETE", path = "items/{id}", hasBody = true) Call<Void> drop(String id);', 'stock.drop(id)')).toEqual(['Stock.drop | DELETE /items/{id}'])
  expect(await run('@POST("https://pay.example/orders") Call<Order> pay(@Body Order order);', 'stock.pay(order)', 'import retrofit2.http.POST;')).toEqual(['Stock.pay | POST https://pay.example/orders'])
  // The address is an argument.
  expect(await run('@GET Call<Order> at(@Url String url);', 'stock.at(id)')).toEqual(['Stock.at | GET'])
  // JAX-RS has annotations of the same name, with the path in another one.
  const other = await analyze('import javax.ws.rs.*;', 'interface Stock { @GET Order find(String id); }', controller('stock.find(id);', 'Stock stock;'))
  expect(ends(other)).toEqual([])
})

it('follows what an answer of Retrofit is used for', async () => {
  const a = await analyze(
    'import retrofit2.http.GET;',
    'interface Stock { @GET("items") Call<Reply> all(); } @Mapper interface Items { @Select("select 1 from item") int all(); } class Reply { Items items; int store() { return items.all(); } }',
    controller('stock.all().execute().body().store();', 'Stock stock;'),
  )
  expect(a.summary.gaps.uncertain).toEqual([])
  expect(a.summary.endpoints[0]?.data).toBe(true)
})

it('shows the name of a property, whatever it is called', async () => {
  const a = await analyze(controller('rest.getForObject(stockUrl, String.class); kafka.send(topic, id);', '@Value("${services.stock}") String stockUrl; @Value("${app.orders}") String topic; RestTemplate rest; KafkaTemplate<String, String> kafka;'))
  expect(ends(a)).toEqual(['RestTemplate.getForObject | GET ${services.stock}', 'KafkaTemplate.send | ${app.orders} | message'])
})

it('knows a client by what it inherits', async () => {
  const a = await analyze('import retrofit2.http.GET;', 'interface BaseStock { @GET("items/{id}") Call<Order> find(@Path("id") String id); } interface Stock extends BaseStock { }', controller('stock.find(id);', 'Stock stock;'))
  expect(a.summary.gaps.uncertain).toEqual([]); expect(ends(a)).toEqual(['Stock.find | GET /items/{id}'])
})
