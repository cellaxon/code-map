import { expect, it } from 'vitest'
import { ALTERNATIVE, distinctTables, tableUses } from '../src/core/sql-tables'

/** "orders, lines | log": read, then written. */
const tables = (sql: string): string => {
  const found = distinctTables(tableUses(sql))
  const of = (op: string): string => found.filter((t) => t.op === op).map((t) => t.name).join(', ')
  return `${of('read')} | ${of('write')}`
}

it.each([
  ['select * from orders', 'orders | '],
  ['SELECT o.id FROM shop.ORDERS o, customer c WHERE o.cid = c.id ORDER BY a, b', 'shop.ORDERS, customer | '],
  ['select * from orders as o left outer join order_line l on l.oid = o.id, coupon where x in (1, 2)', 'orders, order_line, coupon | '],
  ['select a, (select max(p.at) from payment p where p.oid = o.id) from (select * from orders where y = 1) o join "Order Item" i using (id)', 'payment, orders, Order Item | '],
  ['select * from (orders o join `line` l on o.id = l.oid) where exists (select 1 from [dbo].[log])', 'orders, line, dbo.log | '],
  ['select 1 from a union all select 2 from b minus select 3 from c', 'a, b, c | '],
  ['select * from a where id = 1 for update', 'a | '],
  ['select * from only (a), lateral (select * from b) x', 'a, b | '],
  ['select sysdate from dual', ' | '],
])('reads: %s', (sql, expected) => expect(tables(sql)).toBe(expected))

it.each([
  ['insert into orders (id, name) values (1, 2)', ' | orders'],
  ['insert into orders select a, b from cart, cart_line where x = 1', 'cart, cart_line | orders'],
  ['insert into t (a) values (1) on duplicate key update a = 2', ' | t'],
  ['insert into t (a) values (1) on conflict (a) do update set a = 2', ' | t'],
  ['insert all into a (x) values (1) into b (x) values (2) select * from c', 'c | a, b'],
  ['replace into t values (1)', ' | t'],
  ['update orders set a = 1, b = (select max(x) from log) where id = 1', 'log | orders'],
  ['update orders o join customer c on c.id = o.cid set o.a = 1', 'customer | orders'],
  ['update o set a = 1 from orders o inner join customer c on 1 = 1', 'customer | orders'],
  ['update orders set a = c.a from customer c where 1 = 1', 'customer | orders'],
  ['delete from orders where id in (select oid from cart)', 'cart | orders'],
  ['delete orders where id = 1', ' | orders'],
  ['delete o from orders o join customer c on 1 = 1 where 1 = 1', 'customer | orders'],
  ['delete from orders using customer where 1 = 1', 'customer | orders'],
  ['merge into orders t using (select * from cart) s on (t.id = s.id) when matched then update set a = 1 when not matched then insert (a) values (1)', 'cart | orders'],
  ['merge into orders t using cart s on (t.id = s.id) when matched then delete', 'cart | orders'],
  ['truncate table orders', ' | orders'],
  ['begin update a set x = 1; delete from b; insert into c values (1); end;', ' | a, b, c'],
])('writes: %s', (sql, expected) => expect(tables(sql)).toBe(expected))

it.each([
  ['extract(year from x)', "select extract(year from o.at), trim(both ' ' from name), substring(a from 1 for 2) from orders o", 'orders | '],
  ['is distinct from', 'select * from a where x is distinct from y', 'a | '],
  ['functions that return rows', 'select * from generate_series(1, 2) g, unnest(arr) u, table(f(1)) t, orders', 'orders | '],
  ['comments and strings', "select 'from nowhere' /* from c */ from a -- from d\n where x = 'it''s from b'", 'a | '],
  ['named queries', 'with recent as (select * from orders), top (a, b) as (select * from recent) select * from top join customer on 1 = 1', 'orders, customer | '],
  ['a named query before a change', 'with x as (select id from cart) delete from orders where id in (select id from x)', 'cart | orders'],
  ['written and read', 'insert into t select * from t', ' | t'],
])('is not misled by %s', (_, sql, expected) => expect(tables(sql)).toBe(expected))

it('keeps names that are only known while the program runs', () => {
  expect(tables('select * from ${tableName} where a = ?')).toBe('${tableName} | ')
  expect(tables('insert into LOG_${month} (a) values (?)')).toBe(' | LOG_${month}')
  expect(tables('select * from ${schema}.orders a join ${schema}.line b on 1 = 1')).toBe('orders, line | ')
})

it('takes every alternative', () => {
  expect(tables(`select * from a ${ALTERNATIVE} b x where 1 = 1`)).toBe('a, b | ')
  expect(tables(`select * from a x ${ALTERNATIVE} join b y on 1 = 1`)).toBe('a, b | ')
})
