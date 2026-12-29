import { describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { analyzeAt, tempProject } from './helpers/project'

const ENTITIES = {
  'src/shop/Order.java': `package shop; import jakarta.persistence.*; import java.util.List;
@Entity @Table(name = "orders") public class Order { @Id Long id; String name; @ManyToOne Customer customer; @OneToMany List<OrderLine> lines; @Embedded Address address;
  public void cancel(JdbcTemplate jdbc) { jdbc.update("delete from marks"); } }`,
  'src/shop/OrderLine.java': 'package shop; @Entity public class OrderLine { Long id; Order order; Product product; }',
  'src/shop/Customer.java': 'package shop; @Entity @Table(name = "customers") public class Customer { Long id; String email; }',
  'src/shop/Product.java': 'package shop; @Entity @Table(name = "products") public class Product { Long id; @Entity @Table(name = "prices") public static class Price { Long id; Product product; } }',
  'src/shop/Address.java': 'package shop; @Embeddable public class Address { String city; }',
}
const IMPORTS = `package shop.data; import com.querydsl.core.*; import com.querydsl.core.types.*; import com.querydsl.core.types.dsl.*; import com.querydsl.jpa.*; import com.querydsl.jpa.impl.*;
import org.springframework.stereotype.*; import org.springframework.web.bind.annotation.*; import java.util.*; import shop.*;
import static shop.QOrder.order; import static shop.QOrderLine.orderLine; import static shop.QCustomer.*;
`
/** An endpoint /x for each method, each with one statement or more. */
const queries = (body: string, more: Record<string, string> = {}, head = ''): Promise<Analysis> => {
  const names = [...body.matchAll(/^ {2}public [^(=]*?(\w+)\(/gm)].map((m) => m[1] as string)
  const calls = names.map((n) => {
    const params = new RegExp(`\\b${n}\\(([^)]*)\\)`).exec(body)?.[1] ?? ''
    return `  @GetMapping("/${n}") Object ${n}(${params}) { return orders.${n}(${params.split(',').map((p) => p.trim().split(' ').at(-1)).join(', ')}); }`
  })
  return analyzeAt(
    tempProject({
      ...ENTITIES,
      'src/shop/web/OrderController.java': `package shop.web; import org.springframework.web.bind.annotation.*; import shop.*; import shop.data.*;\n@RestController class OrderController { private final OrderQueries orders;\n${calls.join('\n')}\n}`,
      'src/shop/data/OrderQueries.java': `${IMPORTS}@Repository public class OrderQueries ${head}{ private final JPAQueryFactory factory; private final EntityManager em;\n${body}\n}`,
      ...more,
    }).root,
  )
}
const statements = (a: Analysis): Record<string, string[]> =>
  Object.fromEntries(
    a.summary.endpoints.map((e) => [
      e.path.slice(1),
      a
        .flow(e.id)
        .nodes.filter((n) => n.kind === 'sql')
        .map((n) => `${n.label}: ${(n.tables ?? []).map((t) => `${t.name} ${t.op}`).join(', ')}`),
    ]),
  )
const gaps = (a: Analysis): string[] => a.summary.gaps.uncertain.map((g) => `${g.note} ${g.label}`)

describe('queries of QueryDSL', () => {
  it('work on the tables of the entities that the Q classes are made for', async () => {
    const a = await queries(`
  public List<Order> all() { return factory.selectFrom(order).fetch(); }
  public List<Order> joined(String email) { QCustomer c = new QCustomer("c"); return factory.selectFrom(order).leftJoin(order.customer, c).fetchJoin().join(order.lines, orderLine).where(c.email.eq(email)).fetch(); }
  public Customer one(long id) { return factory.select(customer).from(QOrder.order).join(QOrder.order.customer, customer).where(order.id.eq(id)).fetchOne(); }
  public List<Tuple> theta() { return factory.select(order.id, customer.email).from(order, customer).fetch(); }
  public long nested() { QProduct_Price price = QProduct_Price.price; return new JPAQuery<Product.Price>(em).from(price).fetchCount(); }
  public long rename(String name) { return factory.update(order).set(order.name, name).where(order.id.eq(1L)).execute(); }
  public long clear() { return new JPADeleteClause(em, orderLine).execute(); }
  public long copy() { return factory.insert(order).columns(order.name).select(JPAExpressions.select(customer.email).from(customer)).execute(); }`)
    expect(statements(a)).toEqual({
      all: ['JPAQuery.fetch: orders read'],
      joined: ['JPAQuery.fetch: orders read, customers read, order_line read'],
      one: ['JPAQuery.fetchOne: orders read, customers read'],
      theta: ['JPAQuery.fetch: orders read, customers read'],
      nested: ['JPAQuery.fetchCount: prices read'],
      rename: ['JPAUpdateClause.execute: orders write'],
      clear: ['JPADeleteClause.execute: order_line write'],
      copy: ['JPAInsertClause.execute: orders write, customers read'],
    })
    expect(gaps(a)).toEqual([])
  })

  it('are followed through variables, helpers and subqueries', async () => {
    const a = await queries(`
  public List<Order> two() { JPAQueryFactory own = new JPAQueryFactory(em); own.selectFrom(customer).fetchFirst(); return own.selectFrom(order).fetch(); }
  public List<Order> steps(String email, boolean lines) {
    JPAQuery<Order> query = factory.selectFrom(order);
    if (email != null) query.join(order.customer, customer).where(customer.email.eq(email));
    if (lines) query = query.leftJoin(order.lines, orderLine);
    return query.orderBy(order.id.desc()).fetch(); }
  public List<Order> later(boolean lines) { JPAQuery<Order> query; if (lines) query = base().join(order.lines, orderLine); else query = base(); addCustomer(query); return query.fetch(); }
  public List<Order> inside() { return factory.selectFrom(order).where(order.id.in(JPAExpressions.select(orderLine.order.id).from(orderLine))).fetch(); }
  public List<Order> condition(String email) { return factory.selectFrom(order).where(order.name.isNotNull(), bought(email)).fetch(); }
  public List<Order> built(String email) { BooleanBuilder where = new BooleanBuilder(); if (email != null) { where.and(bought(email)); } return base().where(where).fetch(); }
  public Page<Order> paged(Pageable page) { JPAQuery<Long> count = factory.select(orderLine.count()).from(orderLine); return PageableExecutionUtils.getPage(base().fetch(), page, count::fetchOne); }
  private JPAQuery<Order> base() { return factory.selectFrom(order); }
  private void addCustomer(JPAQuery<Order> query) { query.join(order.customer, customer); }
  private BooleanExpression bought(String email) { return email == null ? null : JPAExpressions.selectOne().from(customer).where(customer.email.eq(email)).exists(); }`)
    expect(statements(a)).toEqual({
      two: ['JPAQuery.fetchFirst: customers read', 'JPAQuery.fetch: orders read'],
      steps: ['JPAQuery.fetch: orders read, customers read, order_line read'],
      later: ['JPAQuery.fetch: orders read, order_line read, customers read'],
      inside: ['JPAQuery.fetch: orders read, order_line read'],
      condition: ['JPAQuery.fetch: orders read, customers read'],
      built: ['JPAQuery.fetch: orders read, customers read'],
      paged: ['JPAQuery.fetch: orders read', 'JPAQuery.fetchOne: order_line read'],
    })
    expect(gaps(a)).toEqual([])
  })

  it('belong to the call when a method runs what it is given', async () => {
    const a = await queries(
      `
  public List<Order> generic() { return finder.all(order); }
  public Order first() { return finder.one(QCustomer.customer, "x") == null ? null : finder.one(order, "y"); }
  public Page<Order> lambda(Pageable page) { return finder.page(page, q -> q.selectFrom(order).join(order.customer, customer), q -> q.select(order.count()).from(order)); }
  public List<Order> given() { return finder.run(factory.selectFrom(order)); }
  private Finder finder;`,
      {
        'src/shop/data/Finder.java': `${IMPORTS}@Component public class Finder { private final JPAQueryFactory factory;
  public <T> List<T> all(EntityPath<T> path) { return factory.selectFrom(path).fetch(); }
  public <T> T one(EntityPath<T> path, String name) { return only(path); }
  private <T> T only(EntityPath<T> path) { JPAQuery<T> query = factory.selectFrom(path); return query.fetchOne(); }
  public <T> List<T> run(JPAQuery<T> query) { return query.offset(1).fetch(); }
  public <T> Page<T> page(Pageable page, Function<JPAQueryFactory, JPAQuery<T>> content, Function<JPAQueryFactory, JPAQuery<Long>> count) {
    JPAQuery<T> query = content.apply(factory); return new PageImpl<>(query.fetch(), page, count.apply(factory).fetchOne()); } }`,
      },
    )
    expect(statements(a)).toEqual({
      generic: ['JPAQuery.fetch: orders read'],
      first: ['JPAQuery.fetchOne: customers read', 'JPAQuery.fetchOne: orders read'],
      lambda: ['JPAQuery.fetch: orders read, customers read'],
      given: ['JPAQuery.fetch: orders read'],
    })
    expect(gaps(a)).toEqual([])
  })

  it('may come from the base class of Spring Data or one of the project', async () => {
    const support = await queries(
      `
  public List<Order> all() { return from(order).join(order.customer, customer).fetch(); }
  public Page<Order> paged(Pageable page) { JPQLQuery<Order> query = from(order); return new PageImpl<>(getQuerydsl().applyPagination(page, query).fetch()); }
  public long rename() { return update(order).set(order.name, "x").execute(); }`,
      {},
      'extends QuerydslRepositorySupport ',
    )
    expect(statements(support)).toEqual({ all: ['JPQLQuery.fetch: orders read, customers read'], paged: ['JPQLQuery.fetch: orders read'], rename: ['UpdateClause.execute: orders write'] })
    const own = await queries('\n  public List<Order> all() { return selectFrom(order).join(order.lines, orderLine).fetch(); }\n  public long count() { return total(); }', {
      'src/shop/data/Base.java': `${IMPORTS}public abstract class Base<E> { protected JPAQueryFactory factory; protected EntityPath<E> path;
  protected <T> JPAQuery<T> selectFrom(EntityPath<T> from) { return factory.selectFrom(from); }
  protected long total() { return factory.selectFrom(path).fetchCount(); } }`,
    }, 'extends Base<Order> ')
    expect(statements(own)).toEqual({ all: ['JPAQuery.fetch: orders read, order_line read'], count: ['JPAQuery.fetchCount: orders read'] })
  })

  it('are found behind a repository that has a part written by hand', async () => {
    const a = await analyzeAt(
      tempProject({
        ...ENTITIES,
        'src/shop/web/OrderController.java': `package shop.web; import org.springframework.web.bind.annotation.*; import shop.*; import shop.data.*;
@RestController class OrderController { private final OrderRepository orders;
  @GetMapping("/search") Object search(String name) { return orders.search(name); }
  @GetMapping("/named") Object named(String name) { return orders.findByName(name); } }`,
        'src/shop/data/OrderRepository.java': `${IMPORTS}public interface OrderRepository extends JpaRepository<Order, Long>, OrderSearch { List<Order> findByName(String name); }`,
        'src/shop/data/OrderSearch.java': `${IMPORTS}public interface OrderSearch { List<Order> search(String name); }`,
        'src/shop/data/OrderSearchImpl.java': `${IMPORTS}public class OrderSearchImpl implements OrderSearch { private final JPAQueryFactory factory;
  public List<Order> search(String name) { return factory.selectFrom(order).join(order.customer, customer).fetch(); } }`,
      }).root,
    )
    expect(statements(a)).toEqual({ search: ['JPAQuery.fetch: orders read, customers read'], named: [] })
    expect(a.summary.gaps.entryCandidates.map((c) => c.class)).toEqual(['shop.Order'])
    expect(gaps(a)).toEqual([])
  })

  it('tell what is done with their results', async () => {
    const a = await queries(`
  public void cancel(long id) { for (Order o : factory.selectFrom(order).fetch()) o.cancel(jdbc); }
  public void one() { factory.selectFrom(order).fetchOne().cancel(jdbc); }
  public void each() { factory.selectFrom(order).stream().forEach(o -> o.cancel(jdbc)); }
  private JdbcTemplate jdbc;
  public List<OrderView> views() { var views = factory.select(new QOrderView(order.id)).from(order).fetch(); views.forEach(v -> v.log(jdbc)); return views; }
  public List<OrderView> projected() { return factory.select(Projections.constructor(OrderView.class, order.id)).from(order).fetch().stream().map(v -> v.log(jdbc)).toList(); }`, {
      'src/shop/data/OrderView.java': 'package shop.data; public class OrderView { @QueryProjection public OrderView(Long id) { } OrderView log(JdbcTemplate jdbc) { jdbc.update("delete from marks"); return this; } }',
    })
    const labels = (path: string): string[] => a.flow(a.summary.endpoints.find((e) => e.path === path)?.id ?? '').nodes.map((n) => n.label)
    for (const path of ['/cancel', '/one', '/each']) expect(labels(path)).toContain('Order.cancel')
    expect(labels('/views')).toContain('OrderView.log')
    expect(labels('/projected')).toContain('OrderView.log')
    expect(gaps(a)).toEqual([])
  })

  it('lead from a table to its APIs, and show no text', async () => {
    const a = await queries('\n  public List<Order> all() { return factory.selectFrom(order).join(order.customer, customer).fetch(); }')
    const customers = a.graph.items().find((i) => i.kind === 'table' && i.label === 'customers')
    expect(a.table(customers?.id ?? '')?.reach.map((e) => `${e.path} ${e.op}`)).toEqual(['/all read'])
    const sql = a.flow(a.summary.endpoints[0]?.id ?? '').nodes.find((n) => n.kind === 'sql')
    expect(sql).toMatchObject({ note: 'querydsl', op: 'read' })
    expect(a.sql(sql?.id ?? '')).toEqual([])
  })
})
