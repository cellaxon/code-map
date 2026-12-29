import { describe, expect, it } from 'vitest'
import type { SqlText } from '../src/core/types'
import { analyzeAt, tempProject } from './helpers/project'

/** What the details show for each statement of an endpoint, by its label. */
async function sqlOf(files: Record<string, string>): Promise<Record<string, SqlText[]>> {
  const a = await analyzeAt(tempProject(files).root)
  return Object.fromEntries(a.summary.endpoints.flatMap((e) => a.flow(e.id).nodes.filter((n) => n.kind === 'sql' || n.kind === 'repository').map((n) => [n.label, a.sql(n.id)])))
}

const controller = (field: string, body: string): string => `package shop; import org.springframework.web.bind.annotation.*;
@RestController class OrderController { private final ${field};
  @GetMapping("/orders") Object list(String name) { ${body} } }`

describe('the SQL of a statement', () => {
  it('is that of the mapper file as it is written, with the parts that it includes', async () => {
    const found = await sqlOf({
      'src/OrderController.java': controller('OrderMapper mapper', 'return mapper.list(name);'),
      'src/OrderMapper.java': 'package shop; interface OrderMapper { Object list(String name); }',
      'src/OrderMapper.xml': `<mapper namespace="shop.OrderMapper">
  <sql id="columns">id, name</sql>
  <!-- all of them -->
  <select id="list" resultType="Order">
    select <include refid="columns"/>, <include refid="shop.Parts.total"/>
      from orders
    <where>
      <if test="name != null"><![CDATA[ name <> #{name} ]]></if>
    </where>
  </select>
</mapper>`,
      'src/Parts.xml': '<mapper namespace="shop.Parts"><sql id="total">(select sum(price) from items) total</sql></mapper>',
    })
    expect(found).toEqual({
      '<select id="list">': [
        { text: 'select <include refid="columns"/>, <include refid="shop.Parts.total"/>\n  from orders\n<where>\n  <if test="name != null"><![CDATA[ name <> #{name} ]]></if>\n</where>', file: 'src/OrderMapper.xml', line: 4 },
        { name: '<sql id="columns">', text: 'id, name', file: 'src/OrderMapper.xml', line: 2 },
        { name: '<sql id="total">', text: '(select sum(price) from items) total', file: 'src/Parts.xml', line: 1 },
      ],
    })
  })

  it('is put together from what an annotation or a call is given', async () => {
    const found = await sqlOf({
      'src/OrderController.java': controller('OrderRepository repo; private final OrderMapper mapper; private final JdbcTemplate jdbc', 'repo.named(name); repo.all(); repo.findByName(name); mapper.one(); jdbc.query("select * from " + (name == null ? "orders" : "old_orders") + " where name = " + name, r); return jdbc.queryForList(name);'),
      'src/OrderRepository.java': `package shop; interface OrderRepository extends JpaRepository<Order, Long> {
  @Query("select o from Order o " +
    "where o.name = :name") Object named(String name);
  @Query(value = """
      select *
        from orders
      """, nativeQuery = true) Object all();
  Object findByName(String name); }`,
      'src/OrderMapper.java': 'package shop; interface OrderMapper { String FROM = " from orders"; @Select("select id" + FROM) Object one(); }',
      'src/Order.java': 'package shop; @Entity class Order { Long id; }',
    })
    expect(found).toEqual({
      'OrderRepository.named': [{ jpql: true, text: 'select o from Order o where o.name = :name', file: 'src/OrderRepository.java', line: 2 }],
      'OrderRepository.all': [{ text: 'select *\n  from orders', file: 'src/OrderRepository.java', line: 4 }],
      'OrderRepository.findByName': [],
      '@Select': [{ text: 'select id from orders', file: 'src/OrderMapper.java', line: 1 }],
      'JdbcTemplate.query': [{ text: 'select * from orders /* or */ old_orders where name = ${name}', file: 'src/OrderController.java', line: 3 }],
      'JdbcTemplate.queryForList': [],
    })
  })

  it('is that of a Rust project, but never one that only stands for calls of a library', async () => {
    const found = await sqlOf({
      'Cargo.toml': '[package]\nname = "app"',
      'src/main.rs': `use axum::{routing::get, Router}; use sqlx::PgPool; use diesel::prelude::*;
diesel::table! { items (id) { id -> Int4, } }
fn main() { let app = Router::new().route("/orders", get(list)); }
async fn list(State(db): State<PgPool>, conn: &mut PgConnection) {
    sqlx::query("
        select *
          from orders
    ").fetch_all(&db).await;
    sqlx::query_file!("sql/marks.sql").fetch_all(&db).await;
    items::table.load(conn);
    let sql = SqlBuilder::select_from("logs").and_where("id = 1").sql().unwrap();
    sqlx::query(&sql).fetch_all(&db).await;
}`,
      'sql/marks.sql': '-- all marks\nselect * from marks\n',
    })
    expect(found).toEqual({
      'SELECT orders': [{ text: 'select *\n  from orders', file: 'src/main.rs', line: 5 }],
      'SELECT marks': [{ text: '-- all marks\nselect * from marks', file: 'sql/marks.sql', line: 1 }],
      'SELECT items': [],
      'SELECT logs': [],
    })
  })
})
