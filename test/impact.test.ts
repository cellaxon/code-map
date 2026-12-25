import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Impact } from '../src/core/types'
import { createTools } from '../src/mcp/tools'
import { analyzeAt, tempProject } from './helpers/project'

const J = 'src/main/java/shop'
const XML = 'src/main/resources/mapper/OrderMapper.xml'
const files: Record<string, string> = {
  [`${J}/OrderController.java`]: `package shop;
import org.springframework.web.bind.annotation.*;
@RestController @RequestMapping("/orders")
class OrderController {
  private final OrderService orders;
  @GetMapping("/{id}") OrderView find(long id) { return orders.find(id); }
  @PostMapping OrderView place(@RequestBody OrderForm form) { return orders.place(form); }
  @DeleteMapping("/{id}") void cancel(long id) { orders.cancel(id); }
}
`,
  [`${J}/OrderService.java`]: `package shop;
@Service
class OrderService {
  private static final int LIMIT = 10;
  private final OrderMapper mapper;
  private final Prices prices;
  OrderView find(long id) { return mapper.selectOrder(id); }
  OrderView place(OrderForm form) {
    if (form.lines().size() > LIMIT) throw new IllegalArgumentException();
    prices.total(form);
    mapper.insertOrder(form);
    return null;
  }
  void cancel(long id) { mapper.deleteOrder(id); }
}
`,
  [`${J}/Prices.java`]: 'package shop;\nclass Prices {\n  long total(OrderForm form) { return round(1); }\n  long round(long x) { return x; }\n}\n',
  [`${J}/OrderMapper.java`]: 'package shop;\ninterface OrderMapper {\n  OrderView selectOrder(long id);\n  int insertOrder(OrderForm form);\n  int deleteOrder(long id);\n}\n',
  [`${J}/OrderForm.java`]: 'package shop;\nimport java.util.List;\nrecord OrderForm(List<OrderLine> lines) {}\n',
  [`${J}/OrderLine.java`]: 'package shop;\nclass OrderLine {\n  private String product;\n}\n',
  [`${J}/OrderView.java`]: 'package shop;\nclass OrderView {\n  private long id;\n}\n',
  [XML]: `<mapper namespace="shop.OrderMapper">
  <resultMap id="order" type="shop.OrderView"><id property="id" column="id"/></resultMap>
  <sql id="columns">id, status</sql>
  <select id="selectOrder" resultMap="order">select <include refid="columns"/> from orders where id = #{id}</select>
  <insert id="insertOrder">insert into orders (id) values (#{id})</insert>
  <delete id="deleteOrder">delete from orders where id = #{id}</delete>
</mapper>
`,
  'pom.xml': '<project/>\n',
}

function repository(content = files) {
  const { root, write } = tempProject(content)
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  const commit = (): string => (git('add', '-A'), git('commit', '-q', '-m', 'x'))
  commit()
  const change = (file: string, ...pairs: [string, string][]): void => write(file, pairs.reduce((text, [from, to]) => (expect(text).toContain(from), text.replace(from, to)), content[file] ?? ''))
  return { root, write, git, commit, change, impact: async (base = '') => (await analyzeAt(root)).impact(base) }
}
const apis = (i: Impact): string[] => i.apis.map((e) => [e.http, e.path, e.state, e.was && `was ${e.was}`, e.uncertain && 'uncertain', ...e.by.map((n) => i.code[n]?.label)].filter(Boolean).join(' '))
const code = (i: Impact): string[] => i.code.map((c) => [c.change, c.kind, c.label, c.detail && `(${c.detail})`, c.apis].filter((x) => x !== undefined).join(' '))

it('finds nothing when only comments, layout and order have changed', async () => {
  const p = repository()
  p.change(`${J}/OrderService.java`, ['  OrderView find(long id) { return mapper.selectOrder(id); }\n', ''], ['  void cancel(long id) { mapper.deleteOrder(id); }\n', '  /** Moved. */\n  void cancel( long id )\r\n  {\n    // gone\n    mapper.deleteOrder( id );\n  }\n  OrderView find(long id) { return mapper.selectOrder(id); }\n'])
  p.change(`${J}/Prices.java`, ['class Prices {\n', 'class Prices {\n  // One\n  /**\n   * Two: it\'s "open\n   */\n'])
  p.change(XML, ['  <sql', '  <!-- parts -->\n\n  <sql'], ['delete from orders where', 'delete from orders\n    where'])
  const found = await p.impact()
  expect([apis(found), code(found), found.others]).toEqual([[], [], []])
})

it('leads from a method, a helper and a constant to the APIs', async () => {
  const p = repository()
  p.change(`${J}/OrderService.java`, ['mapper.deleteOrder(id);', 'mapper.deleteOrder(id + 1);'], ['LIMIT = 10', 'LIMIT = 20'])
  p.change(`${J}/Prices.java`, ['return x;', 'return x + 1;'])
  const found = await p.impact()
  expect(code(found)).toEqual(['changed service OrderService (LIMIT) 1', 'changed service OrderService.cancel 1', 'changed class Prices.round 1'])
  expect(apis(found)).toEqual(['POST /orders OrderService Prices.round', 'DELETE /orders/{id} OrderService.cancel'])
  // The helper has no node; what calls it is marked instead, and its own details agree.
  expect(found.marks).toEqual({ changed: ['m:shop.OrderService#place(OrderForm)', 'm:shop.OrderService#cancel(long)'], near: [] })
  const a = await analyzeAt(p.root)
  expect(a.reach('m:shop.Prices#round(long)').map((e) => e.path)).toEqual(['/orders'])
  p.change(`${J}/OrderService.java`)
  expect((await p.impact()).marks).toEqual({ changed: [], near: ['m:shop.OrderService#place(OrderForm)'] })
})

it('follows SQL, the parts it includes and its result map', async () => {
  const p = repository()
  p.change(XML, ['id, status', 'id, status, total'])
  const part = await p.impact()
  expect(code(part)).toEqual(['changed sql <sql id="columns"> 1'])
  expect(apis(part)).toEqual(['GET /orders/{id} <sql id="columns">'])
  p.change(XML, ['column="id"', 'column="order_id"'], ['(#{id})', '(#{id} + 1)'])
  expect(apis(await p.impact())).toEqual(['POST /orders <insert id="insertOrder">', 'GET /orders/{id} <resultMap id="order">'])
})

it('counts a data type in the types that hold it', async () => {
  const p = repository()
  p.change(`${J}/OrderLine.java`, ['String product;', 'String product;\n  private int amount;'])
  const found = await p.impact()
  expect(code(found)).toEqual(['changed class OrderLine (amount) 1'])
  expect(apis(found)).toEqual(['POST /orders OrderLine'])
  p.change(`${J}/OrderLine.java`, ['String product;', 'String product;\n  void setProduct(String p) { product = p.trim(); }\n  boolean same(OrderLine o) { return o == this; }'])
  expect(code(await p.impact())).toEqual(['added class OrderLine.setProduct 1', 'added class OrderLine.same 0'])
})

it('finds data types inside methods, but does not spread them over calls that are not sure', async () => {
  const p = repository({
    [`${J}/Api.java`]: `package shop;
@RestController class Api {
  private final Step step;
  private final Report report;
  @GetMapping("/report") Map<String, Object> report() { return report.all(); }
  @GetMapping("/step") void step() { step.run(); }
}
`,
    [`${J}/Report.java`]: 'package shop;\n@Service class Report {\n  Map<String, Object> all() {\n    List<Row> rows = load();\n    return Map.of("rows", rows);\n  }\n}\n',
    [`${J}/Row.java`]: 'package shop;\nclass Row {\n  private long id;\n}\n',
    [`${J}/Step.java`]: 'package shop;\ninterface Step { void run(); }\n@Service class First implements Step { public void run() { Row r = null; } }\n@Service class Second implements Step { public void run() { } }\n',
  })
  p.write(`${J}/Row.java`, 'package shop;\nclass Row {\n  private long id;\n  private int no;\n}\n')
  const found = await p.impact()
  expect(apis(found)).toEqual(['GET /report Row'])
  expect(found.marks).toEqual({ changed: [], near: ['m:shop.Report#all()', 'm:shop.First#run()'] })
  p.write(`${J}/Step.java`, 'package shop;\ninterface Step { void run(); }\n@Service class First implements Step { public void run() { Row r = new Row(); } }\n@Service class Second implements Step { public void run() { } }\n')
  expect(apis(await p.impact())).toEqual(['GET /report Row', 'GET /step uncertain First.run'])
})

it('counts what runs before every handler of a controller', async () => {
  const p = repository({ ...files, [`${J}/OrderController.java`]: (files[`${J}/OrderController.java`] ?? '').replace('  @GetMapping', '  @ModelAttribute void check() { }\n  void other() { }\n  @GetMapping') })
  p.write(`${J}/OrderController.java`, (files[`${J}/OrderController.java`] ?? '').replace('  @GetMapping', '  @ModelAttribute void check() { orders.cancel(1); }\n  void other() { orders.cancel(2); }\n  @GetMapping'))
  const found = await p.impact()
  expect(code(found)).toEqual(['changed controller OrderController.check 3', 'changed controller OrderController.other 0'])
  expect(found.code[0]?.id).not.toMatch(/find|place|cancel/)
})

it('tells new, moved and removed APIs apart, and files that are not followed', async () => {
  const p = repository()
  p.change(`${J}/OrderController.java`, ['@GetMapping("/{id}")', '@GetMapping("/by-id/{id}")'], ['  @DeleteMapping("/{id}") void cancel(long id) { orders.cancel(id); }\n', '  @PutMapping("/{id}") void change(long id) { orders.find(id); }\n'])
  p.write(`${J}/PingController.java`, 'package shop;\n@RestController class PingController {\n  @GetMapping("/ping") String ping() { return "x"; }\n}\n')
  p.write('src/main/resources/application.yml', 'a: 1\n')
  p.write('pom.xml', '<project></project>\n')
  p.write('.codemap/notes.json', '{}')
  const found = await p.impact()
  expect(apis(found)).toEqual(['PUT /orders/{id} added OrderController.change', 'GET /ping added PingController', 'GET /orders/by-id/{id} moved was GET /orders/{id} OrderController.find'])
  expect(found.removed.map((e) => `${e.http} ${e.path}`)).toEqual(['DELETE /orders/{id}'])
  expect(code(found)).toEqual(['changed controller OrderController.find 1', 'added controller OrderController.change 1', 'removed controller OrderController.cancel 0', 'added controller PingController 1'])
  expect(found.others).toEqual(['pom.xml', 'src/main/resources/application.yml'])
})

it('compares a branch with where it left another one, also in a folder of the repository', async () => {
  const nested = Object.fromEntries(Object.entries(files).map(([f, text]) => [`서버/${f}`, text]))
  const p = repository(nested)
  p.git('checkout', '-q', '-b', 'topic')
  p.change(`서버/${J}/OrderService.java`, ['mapper.deleteOrder(id);', 'mapper.deleteOrder(id + 1);'])
  p.commit()
  p.git('checkout', '-q', 'main')
  p.change(`서버/${J}/Prices.java`, ['return x;', 'return x + 1;'])
  p.commit()
  p.git('checkout', '-q', 'topic')
  p.write('outside.txt', 'x')
  rmSync(join(p.root, `서버/${XML}`))
  const a = await analyzeAt(join(p.root, '서버'))
  const [last, branch] = [await a.impact(''), await a.impact('main')]
  expect(last.bases).toEqual(['main'])
  expect(code(last).every((c) => c.startsWith('removed sql'))).toBe(true)
  expect(code(branch)[0]).toBe('changed service OrderService.cancel 1')
  expect(code(branch)).toHaveLength(code(last).length + 1)
  expect(branch.others).toEqual([])
  await expect(a.impact('nope')).rejects.toMatchObject({ code: 'gitNoRef' })
  await expect(a.impact('--output=x')).rejects.toMatchObject({ code: 'gitNoRef' })
})

it('works before the first commit and explains itself outside a repository', async () => {
  const { root } = tempProject(files)
  const a = await analyzeAt(root)
  await expect(a.impact('')).rejects.toMatchObject({ code: 'gitNoRepository' })
  execFileSync('git', ['init', '-q'], { cwd: root })
  expect((await a.impact('')).apis.map((e) => e.state)).toEqual(['added', 'added', 'added'])
})

it('answers agents in text', async () => {
  const p = repository()
  p.change(`${J}/OrderService.java`, ['mapper.deleteOrder(id);', 'mapper.deleteOrder(id + 1);'])
  p.write('pom.xml', '<project></project>\n')
  const tool = createTools('en').find((x) => x.name === 'find_impact')
  const lines = (await tool?.run(await analyzeAt(p.root), {}))?.split('\n').slice(0, 6)
  expect(lines).toEqual([
    '## Affected endpoints: 1',
    '- DELETE /orders/{id}  [writes]  <- OrderService.cancel',
    '## Changed code: 1',
    '- [service, changed] OrderService.cancel  src/main/java/shop/OrderService.java:14  APIs: 1',
    '## Changed files that are not followed: 1',
    '- pom.xml',
  ])
  p.commit()
  expect(await tool?.run(await analyzeAt(p.root), {})).toMatch(/^There are no uncommitted changes/)
})
