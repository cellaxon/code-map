import { expect, it } from 'vitest'
import { analyzeAt, tempProject } from './helpers/project'

const java = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([name, body]) => [`src/a/${name}.java`, `package a;\nimport jakarta.persistence.*;\nimport java.util.*;\nimport org.springframework.web.bind.annotation.*;\nimport org.springframework.data.jpa.repository.*;\n${body}`]))

/** "table: endpoint op" for every table; "+" marks a table that only changes along with another one. */
async function tablesOf(files: Record<string, string>): Promise<string[]> {
  const a = await analyzeAt(tempProject(java(files)).root)
  return a.graph
    .items()
    .filter((i) => i.kind === 'table')
    .map((i) => `${i.label}: ${a.table(i.id)?.reach.map((e) => `${e.path} ${e.op}${e.along ? '+' : ''}`).sort().join(', ')}`)
    .sort()
}

const ORDERS = 'public interface Orders extends JpaRepository<Order, Long> { @Modifying @Query("delete from Order o") void wipe(); void deleteByName(String name); }'
const CONTROLLER = `@RestController class C { Orders orders; EntityManager em;
  @GetMapping("/find") Object find() { return orders.findById(1L); }
  @PostMapping("/save") void save(Order o) { orders.save(o); }
  @PostMapping("/persist") void persist(Order o) { em.persist(o); }
  @PostMapping("/merge") void merge(Order o) { em.merge(o); }
  @DeleteMapping("/remove") void remove() { orders.deleteById(1L); }
  @DeleteMapping("/named") void named() { orders.deleteByName("x"); }
  @DeleteMapping("/bulk") void bulk() { orders.deleteAllInBatch(); }
  @DeleteMapping("/query") void query() { orders.wipe(); }
}`

it('passes a change on as far as the cascade types say', async () => {
  expect(
    await tablesOf({
      C: CONTROLLER,
      Orders: ORDERS,
      Order: `@Entity @Table(name = "orders") public class Order extends Base {
  @OneToMany(mappedBy = "order", cascade = CascadeType.ALL) List<Line> lines;
  @OneToOne(cascade = {CascadeType.PERSIST, CascadeType.REFRESH}) Address address;
  @ManyToOne Customer customer; }`,
      // Getters may hold the annotations, and a base class may bring relations.
      Base: '@MappedSuperclass public class Base { Set<Remark> remarks; @OneToMany(mappedBy = "order", cascade = CascadeType.REMOVE) public Set<Remark> getRemarks() { return remarks; } }',
      Line: '@Entity public class Line { @ManyToOne Order order; @OneToMany(mappedBy = "line", cascade = CascadeType.MERGE) List<Part> parts; }',
      Part: '@Entity public class Part { @ManyToOne(cascade = CascadeType.ALL) Line line; }',
      Remark: '@Entity public class Remark { @ManyToOne Order order; }',
      Address: '@Entity public class Address { }',
      Customer: '@Entity public class Customer { }',
    }),
  ).toEqual([
    'address: /persist write+, /save write+',
    'line: /merge write+, /named write+, /persist write+, /remove write+, /save write+',
    'orders: /bulk write, /find read, /merge write, /named write, /persist write, /query write, /remove write, /save write',
    'part: /merge write+, /save write+',
    'remark: /named write+, /remove write+',
  ])
})

it('changes join tables and collections with their owner, without any cascade', async () => {
  expect(
    await tablesOf({
      C: CONTROLLER,
      Orders: ORDERS,
      Order: `@Entity(name = "PurchaseOrder") @Table(name = "orders") public class Order {
  @ManyToMany List<Tag> tags;
  @ManyToMany @JoinTable(name = "order_shop", schema = "sales") Set<Shop> shops;
  @ManyToMany(mappedBy = "orders") Set<Coupon> coupons;
  @OneToMany List<Event> events;
  @OneToMany @JoinColumn(name = "order_id") List<Note> notes;
  @ElementCollection Set<String> phoneNumbers;
  @Embedded Extra extra; }`,
      Extra: '@Embeddable public class Extra { @ElementCollection @CollectionTable(name = Extra.TABLE) List<String> lines; static final String TABLE = "order_extra"; }',
      Tag: '@Entity public class Tag { }',
      Shop: '@Entity public class Shop { }',
      Coupon: '@Entity public class Coupon { @ManyToMany Set<Order> orders; }',
      Event: '@Entity public class Event { }',
      Note: '@Entity public class Note { }',
    }),
  ).toEqual(
    ['note', 'order_extra', 'orders_events', 'orders_tags', 'purchase_order_phone_numbers', 'sales.order_shop']
      .map((t) => `${t}: /merge write+, /named write+, /persist write+, /remove write+, /save write+`)
      .concat('orders: /bulk write, /find read, /merge write, /named write, /persist write, /query write, /remove write, /save write')
      .sort(),
  )
})

it('removes orphans, and what goes with them, when their owner is saved', async () => {
  expect(
    await tablesOf({
      C: `@RestController class C { Orders orders; Lines lines; @PostMapping("/save") void save(Order o) { orders.save(o); } @PostMapping("/both") void both(Order o) { orders.save(o); lines.save(new Line()); } }`,
      Orders: ORDERS,
      Lines: 'public interface Lines extends JpaRepository<Line, Long> { }',
      Order: '@Entity @Table(name = "orders") public class Order { @OneToMany(mappedBy = "order", orphanRemoval = true) List<Line> lines; }',
      Line: '@Entity public class Line { @ManyToOne Order order; @OneToOne(cascade = CascadeType.REMOVE) Label label; @OneToOne(cascade = CascadeType.MERGE) Box box; }',
      Label: '@Entity public class Label { }',
      Box: '@Entity public class Box { }',
    }),
    // Saved on its own as well, a table does not only change along with the other one.
  ).toEqual(['box: /both write+', 'label: /both write+, /save write+', 'line: /both write, /save write+', 'orders: /both write, /save write'])
})
