import { expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { toMermaid } from '../src/shared/mermaid'
import { analyzeAt, tempProject } from './helpers/project'

const analyze = (code: string): Promise<Analysis> => analyzeAt(tempProject({ 'src/a/C.java': `package a;\n${code}` }).root)

it('marks what runs in a transaction', async () => {
  const a = await analyze(`@Mapper interface Items { @Select("select 1 from item") int all(); }
@Transactional(readOnly = true) class Base { Items items; void inherited() { items.all(); } }
@Service class S extends Base {
  @Transactional void plain() { items.all(); }
  @Transactional(propagation = Propagation.REQUIRES_NEW) void own() { items.all(); }
  @Transactional("ORDER_TX") void named() { items.all(); }
  @ReadOnly void composed() { items.all(); }
  void byClass() { items.all(); }
  private void hidden() { items.all(); }
  void all() { plain(); own(); named(); composed(); byClass(); hidden(); inherited(); }
}
@Service class None { Items items; void run() { items.all(); } }
@Transactional(readOnly = true) @interface ReadOnly { }
@RestController class C { S s; None none; @GetMapping("/go") void go() { s.all(); none.run(); } }`)
  const marks = Object.fromEntries(a.flow(a.summary.endpoints[0]?.id ?? '').nodes.filter((n) => n.kind === 'service' || n.label.startsWith('Base')).map((n) => [n.label, n.tx]))
  expect(marks).toEqual({
    'S.all': 'readOnly', 'S.plain': '', 'S.own': 'REQUIRES_NEW', 'S.named': '', 'S.composed': 'readOnly', 'S.byClass': 'readOnly', 'S.hidden': undefined, 'Base.inherited': 'readOnly', 'None.run': undefined,
  })
})

it('knows the methods of a file that get a link', async () => {
  const a = await analyze('@RestController class C {\n  @GetMapping("/a")\n  @PostMapping("/b")\n  void a() { }\n  void b() { }\n  @Scheduled(cron = "x")\n  void job() { }\n}')
  expect(a.entryMethods('src/a/C.java')).toEqual([{ name: 'a', line: 5, start: 3 }, { name: 'job', line: 8, start: 7 }])
  expect(a.entryMethods('src/a/Other.java')).toEqual([])
})

it('writes a path as a Mermaid flowchart', async () => {
  const a = await analyze(`@Mapper interface Items { @Select("select 1 from item") int all(); }
interface Sender { void send(); } @Service class Mail implements Sender { Items items; public void send() { items.all(); } } @Service class Sms implements Sender { Items items; public void send() { items.all(); } }
@RestController class C { RestTemplate rest; @GetMapping("/go/{id}") void go() { Sender s = null; s.send(); rest.delete("/x"); } }`)
  const text = toMermaid(a.flow(a.summary.endpoints[0]?.id ?? ''), (n) => (n.kind === 'external' ? (n.sub ?? '') : n.kind === 'sql' ? '"1" <2>' : ''))
  expect(text).toBe(`flowchart LR
  n0(["GET /go/{id}"])
  n1["C.go"]
  n2["Mail.send"]
  n3["Sms.send"]
  n4{{"RestTemplate.delete<br/>DELETE /x"}}
  n5["Items.all"]
  n6[("@Select<br/>#34;1#34; #60;2#62;")]
  n0 --> n1
  n1 -.-> n2
  n1 -.-> n3
  n1 --> n4
  n2 --> n5
  n3 --> n5
  n5 --> n6
`)
})
