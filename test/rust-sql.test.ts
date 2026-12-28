import { describe, expect, it } from 'vitest'
import { Statements } from '../src/core/rust/sql'
import { Texts } from '../src/core/rust/text'
import { rustProgram } from './helpers/rust'

/** The statements of a function: "api: label | tables (written ones with !)", or "api: ?" for one that could not be read. */
async function statementsOf(body: string, more = '', files: Record<string, string> = {}): Promise<string[]> {
  const { program, resolver } = await rustProgram({ 'src/lib.rs': `use sqlx::{query, query_as, PgPool, QueryBuilder};\n${more}\nasync fn run(db: &PgPool, id: i64, name: &str, all: bool) { ${body} }`, ...files })
  const statements = new Statements(program, resolver, new Texts(program, resolver))
  const f = program.functionById.get('app#run')
  return f ? resolver.calls(f).flatMap((c) => {
    const s = statements.of(c)
    return s ? [`${s.api}: ${s.sql === undefined ? '?' : `${s.label} | ${s.tables.map((t) => t.name + (t.op === 'write' ? '!' : '')).join()}`}`] : []
  }) : []
}

describe('statements', () => {
  it('are in macros and functions, however they are brought in', async () => {
    expect(await statementsOf(`
      sqlx::query!("insert into orders (id) values ($1)", id).execute(db).await?;
      sqlx::query_as!(Order, r#"select id as "id!" from orders o join items i on i.order_id = o.id"#).fetch_all(db).await?;
      query_as::<_, Order>("select * from orders where id = $1").bind(id).fetch_one(db).await?;
      query("delete from items").execute(db).await?;
      sqlx::query_scalar::<Postgres, i64>("select count(*) from orders").fetch_one(db).await?;
      sqlx::raw_sql("update orders set done = true").execute(db).await?;
      db.execute("truncate items").await?;
    `)).toEqual(['query!: INSERT orders | orders!', 'query_as!: SELECT orders | orders,items', 'query_as: SELECT orders | orders', 'query: DELETE items | items!', 'query_scalar: SELECT orders | orders', 'raw_sql: UPDATE orders | orders!', 'execute: TRUNCATE items | items!'])
  })

  it('are put together from constants, formats and helpers', async () => {
    const more = `const TABLE: &str = "orders"; const COLUMNS: &str = concat!("id", ", name"); struct Order; impl Order { const SELECT: &'static str = "select * from orders"; }
mod sql { pub const BASE: &str = "select 1 from base"; } fn base() -> String { "select * from ".to_owned() + TABLE }`
    expect(await statementsOf('query(&format!("select {COLUMNS} from {} where x = {id}", TABLE));', more)).toEqual(['query: SELECT orders | orders'])
    expect(await statementsOf('query(Order::SELECT); query(sql::BASE); query(&base()); let q = base() + " join items on 1 = 1"; query(&q);', more)).toEqual(['query: SELECT orders | orders', 'query: SELECT base | base', 'query: SELECT orders | orders', 'query: SELECT orders | orders,items'])
    expect(await statementsOf('query(&format!("select * from {name}"));')).toEqual(['query: SELECT ${name} | ${name}'])
  })

  it('are put together at compile time', async () => {
    expect(await statementsOf('query(ALL);', 'use constcat::concat; const TABLE: &str = "orders"; const ALL: &str = const_format::concatcp!("select * from ", TABLE, " where id > ", 5);')).toEqual(['query: SELECT orders | orders'])
  })

  it('belong to the caller of a function that runs what it is given', async () => {
    const more = `fn checked(sql: impl SqlSafeStr) -> Query { let sql = sql.into_sql_str(); check(&sql); sqlx::query(sql) } fn traced(what: &str, sql: &str) -> Query { checked(sql) }
struct Store { db: PgPool } impl Store { async fn all(&self, sql: &str) { self.db.fetch_all(sql).await } }`
    expect(await statementsOf('checked("delete from orders"); traced("x", "select * from items"); traced("y", name); let s = Store { db }; s.all("select * from marks").await; s.all("nothing").await;', more)).toEqual(['checked: DELETE orders | orders!', 'traced: SELECT items | items', 'traced: ?', 'all: SELECT marks | marks'])
    const { program, resolver } = await rustProgram({ 'src/lib.rs': `${more} fn run() { checked("delete from orders"); } fn unused(sql: &str) { sqlx::query(sql) }` })
    const statements = new Statements(program, resolver, new Texts(program, resolver))
    const counted = program.functions.filter((f) => resolver.calls(f).some((c) => statements.of(c))).map((f) => f.name)
    expect(counted.sort()).toEqual(['run', 'traced', 'unused'])
  })

  it('may differ by the type that a trait is for', async () => {
    const source = `trait Dialect { const ADD: &'static str; } struct Pg; impl Dialect for Pg { const ADD: &'static str = "insert into orders values ($1)"; } struct Lite; impl Dialect for Lite { const ADD: &'static str = "insert into orders values (?)"; }
trait Store { type Dialect: Dialect; fn run(&self) { sqlx::query(Self::Dialect::ADD) } } struct A; impl Store for A { type Dialect = Pg; } struct B; impl Store for B { type Dialect = Lite; }`
    const { program, resolver } = await rustProgram({ 'src/lib.rs': source })
    const statements = new Statements(program, resolver, new Texts(program, resolver))
    expect(program.functions.flatMap((f) => resolver.calls(f).flatMap((c) => statements.of(c)?.label ?? []))).toEqual(['INSERT orders'])
  })

  it('may be one of several, or grow', async () => {
    expect(await statementsOf('let q = if all { "select * from a" } else { "select * from b" }; query(q); query(match id { 1 => "delete from c", _ => "delete from d" });')).toEqual(['query: SELECT a | a,b', 'query: DELETE c | c!,d!'])
    expect(await statementsOf('let mut q = QueryBuilder::new("select * from orders o"); if all { q.push(" join items i on i.id = ").push_bind(id).push(" where exists (select 1 from marks)"); } q.build_query_as::<Order>().fetch_all(db).await?;')).toEqual(['QueryBuilder: SELECT orders | orders,items,marks'])
    expect(await statementsOf('let mut q = String::new(); q.push_str("update orders set a = 1"); query(&q);')).toEqual(['query: UPDATE orders | orders!'])
  })

  it('are read from files, relative to the crate or to the source', async () => {
    const files = { 'queries/find.sql': '-- all of them\nselect * from orders', 'src/local.sql': 'delete from items' }
    expect(await statementsOf('sqlx::query_file_as!(Order, "queries/find.sql", id); query(include_str!("local.sql")); sqlx::query_file!("queries/none.sql");', '', files)).toEqual(['query_file_as!: SELECT orders | orders', 'query: DELETE items | items!', 'query_file!: ?'])
  })

  it('that are not known are still counted, and other calls are not', async () => {
    expect(await statementsOf('query(name); map.execute("x"); graph.query("select"); self::query_other("select 1"); command.execute("ls").await;')).toEqual(['query: ?'])
  })

  it('are named after the table that they are about', async () => {
    expect(await statementsOf('query("select (select count(*) from likes) as n from posts"); query("with old as (select id from posts) delete from likes using old"); query("with x as (select 1) select * from x join posts on 1 = 1"); query("select now()"); query("listen changes");')).toEqual([
      'query: SELECT posts | likes,posts', 'query: DELETE likes | posts,likes!', 'query: SELECT posts | posts', 'query: SELECT | ', 'query: LISTEN | ',
    ])
  })
})
