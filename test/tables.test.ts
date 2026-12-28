import { expect, it } from 'vitest'
import { analyzeAt, tempProject } from './helpers/project'

const controller = (body: string, fields = 'M m;'): string => `package a;
import org.springframework.web.bind.annotation.*;
@RestController class C { ${fields}
${body}
}`

/** "table: endpoint op, …" for every table, and what each SQL item shows. */
async function tablesOf(files: Record<string, string>): Promise<{ tables: string[]; shown: (path: string) => string[] }> {
  const a = await analyzeAt(tempProject(files).root)
  const tables = a.graph
    .items()
    .filter((i) => i.kind === 'table')
    .map((i) => `${i.label}${i.uncertain ? '?' : ''}: ${a.table(i.id)?.reach.map((e) => `${e.path} ${e.op}`).sort().join(', ')}`)
    .sort()
  const shown = (path: string): string[] =>
    a.flow(a.summary.endpoints.find((e) => e.path === path)?.id ?? '').nodes.flatMap((n) => (n.tables ?? []).map((x) => `${n.label}: ${x.name}${x.op ? ` ${x.op}` : ''}${x.uncertain ? '?' : ''}`))
  return { tables, shown }
}

it('reads tables from mapper XML, also through includes, and tells reading from writing', async () => {
  const { tables, shown } = await tablesOf({
    'src/a/C.java': controller('@GetMapping("/find") Object f() { return m.find(); } @PostMapping("/save") void s() { m.save(); m.find(); } @GetMapping("/some") Object d() { return m.some("x"); }'),
    'src/a/M.java': 'package a; public interface M { Object find(); void save(); Object some(String t); }',
    'src/M.xml': `<mapper namespace="a.M">
  <sql id="from">from \${table} t join <include refid="b.Shared.detail"/> d on d.id = t.id</sql>
  <select id="find">select * <include refid="from"><property name="table" value="item"/></include> <where><if test="a != null">and t.a in (select a from picked)</if></where></select>
  <insert id="save"><selectKey keyProperty="id">select next from ids</selectKey>insert into shop.item (a) values (#{a})</insert>
  <select id="some">select * from \${name}</select>
</mapper>`,
    'src/Shared.xml': '<mapper namespace="b.Shared"><sql id="detail">item_detail</sql></mapper>',
  })
  // "item" and "shop.item" are one table; saving wins over the reading next to it.
  expect(tables).toEqual([
    'ids: /save read',
    'item: /find read, /save write',
    'item_detail: /find read, /save read',
    'picked: /find read, /save read',
    '${name}?: /some read',
  ].sort())
  expect(shown('/some')).toEqual(['<select id="some">: ${name} read?'])
})

it('reads tables from SQL in annotations, constants and texts put together in a method', async () => {
  const { tables } = await tablesOf({
    'src/a/C.java': controller(
      `@GetMapping("/a") void a() { m.a(); }
  @GetMapping("/b") void b() { m.b(); }
  @GetMapping("/c") void c() { m.c(); }
  @GetMapping("/d") void d() { String sql = "select * from " + Names.STOCK; sql += " join bin on 1 = 1"; jdbc.query(sql, row); }
  @GetMapping("/e") void e(boolean x) { StringBuilder sb = new StringBuilder("delete from "); sb.append("old_stock"); jdbc.update(sb.toString()); }
  @GetMapping("/f") void f(String given) { jdbc.update(given); }`,
      'M m; org.springframework.jdbc.core.JdbcTemplate jdbc;',
    ),
    'src/a/Names.java': 'package a; class Names { static final String STOCK = "stock"; static final String ALL = "select * from " + STOCK; }',
    'src/a/M.java': `package a; @Mapper public interface M {
  @Select(Names.ALL) Object a();
  @Update({"<script>", "update stock <set><if test='x'>x = 1</if></set>", "</script>"}) void b();
  @SelectProvider(type = P.class) Object c();
}`,
  })
  expect(tables).toEqual(['bin: /d read', 'old_stock: /e write', 'stock: /a read, /b write, /d read'])
})

it('says when the tables of a statement cannot be told', async () => {
  const a = await analyzeAt(
    tempProject({
      'src/a/C.java': controller('@GetMapping("/x") void x() { m.given(); } @GetMapping("/y") void y() { m.none(); }'),
      'src/a/M.java': 'package a; @Mapper public interface M { @Select("${sql}") Object given(); @Select("select 1") int none(); }',
    }).root,
  )
  const sql = (path: string) => a.flow(a.summary.endpoints.find((e) => e.path === path)?.id ?? '').nodes.find((n) => n.kind === 'sql')?.tables
  expect(sql('/x')).toBeUndefined()
  expect(sql('/y')).toEqual([])
})

it('finds the tables of entities, queries and EntityManager calls', async () => {
  const { tables } = await tablesOf({
    'src/a/C.java': controller(
      `@GetMapping("/find") Object a() { return orders.findById(1L); }
  @DeleteMapping("/drop") void b() { orders.deleteById(1L); }
  @GetMapping("/lines") Object c() { return orders.withLines(); }
  @GetMapping("/native") Object d() { return orders.raw(); }
  @PostMapping("/persist") void e(OrderLine line) { em.persist(line); }
  @GetMapping("/query") Object f() { return em.createQuery("select v from Voucher v where v.id in (select o.id from Order o) order by v.id"); }
  @GetMapping("/generic") Object g() { return orders.generic(); }`,
      'Orders orders; jakarta.persistence.EntityManager em;',
    ),
    'src/a/Orders.java': `package a; public interface Orders extends org.springframework.data.jpa.repository.JpaRepository<Order, Long> {
  @Query("select o from Order o join fetch o.lines l") Object withLines();
  @Query(value = "select * from audit_log", nativeQuery = true) Object raw();
  @Query("select e from #{#entityName} e") Object generic();
}`,
    'src/a/Order.java': 'package a; import jakarta.persistence.*; @Entity @Table(name = "orders") public class Order { @Id Long id; java.util.List<OrderLine> lines; }',
    'src/a/OrderLine.java': 'package a; import jakarta.persistence.*; @Entity public class OrderLine { @Id Long id; }',
    'src/a/Payment.java': 'package a; import jakarta.persistence.*; @Entity public class Payment { @Id Long id; }',
    'src/a/Voucher.java': 'package a; import jakarta.persistence.*; @Entity public class Voucher extends Payment { }',
  })
  expect(tables).toEqual([
    'audit_log: /native read',
    'order_line: /lines read, /persist write',
    'orders: /drop write, /find read, /generic read, /lines read, /query read',
    'payment: /query read',
  ])
})

it('finds the collections and indexes of stores without SQL', async () => {
  const { tables } = await tablesOf({
    'src/a/C.java': controller(
      `@GetMapping("/visit") Object a() { return visits.findById("1"); }
  @PostMapping("/visit") void b(Visit v) { visits.save(v); }
  @GetMapping("/product") Object c() { return products.byName("x"); }
  @GetMapping("/template") Object d() { return mongo.find(new Query(), Note.class); }
  @PutMapping("/template") void e(Note n) { mongo.updateFirst(new Query(), new Update(), Note.class); mongo.getConverter(); }
  @GetMapping("/search") Object f() { return elastic.search(query, Product.class); }
  @GetMapping("/session") Object g() { return sessions.findAll(); }`,
      'Visits visits; Products products; Sessions sessions; org.springframework.data.mongodb.core.MongoTemplate mongo; ElasticsearchOperations elastic;',
    ),
    'src/a/Visits.java': 'package a; public interface Visits extends org.springframework.data.mongodb.repository.MongoRepository<Visit, String> { }',
    'src/a/Products.java': 'package a; public interface Products extends ElasticsearchRepository<Product, Long> { @Query("{\\"match\\": {\\"name\\": \\"?0\\"}}") Object byName(String name); }',
    'src/a/Sessions.java': 'package a; public interface Sessions extends CrudRepository<LoginSession, Long> { }',
    'src/a/Visit.java': 'package a; @Document(collection = "visits") public class Visit { @Id String id; }',
    'src/a/Note.java': 'package a; @Document public class Note { @Id String id; }',
    'src/a/Product.java': 'package a; @Document(indexName = "product") public class Product { @Id Long id; }',
    'src/a/LoginSession.java': 'package a; @RedisHash("sessions") public class LoginSession { @Id Long id; }',
  })
  expect(tables).toEqual(['note: /template read, /template write', 'product: /product read, /search read', 'sessions: /session read', 'visits: /visit read, /visit write'])
})

it('does not take an entity in a request or a response for the use of its table', async () => {
  const { tables } = await tablesOf({
    'src/a/C.java': controller('@PostMapping("/x") Item x(@RequestBody Item i) { m.a(); return i; }'),
    'src/a/M.java': 'package a; @Mapper public interface M { @Select("select 1 from other") int a(); }',
    'src/a/Item.java': 'package a; import jakarta.persistence.*; @Entity public class Item { @Id Long id; }',
  })
  expect(tables).toEqual(['other: /x read'])
})
