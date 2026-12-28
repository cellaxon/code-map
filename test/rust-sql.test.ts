import { describe, expect, it } from 'vitest'
import { Statements } from '../src/core/rust/sql'
import { rustProgram, textsOf } from './helpers/rust'

/** The statements of a function: "api: label | tables (written ones with !)", or "api: ?" for one that could not be read. */
async function statementsOf(body: string, more = '', files: Record<string, string> = {}): Promise<string[]> {
  const { program, resolver } = await rustProgram({ 'src/lib.rs': `use sqlx::{query, query_as, PgPool, QueryBuilder};\n${more}\nasync fn run(db: &PgPool, id: i64, name: &str, all: bool) { ${body} }`, ...files })
  const statements = new Statements(program, resolver, textsOf(program, resolver))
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
    const statements = new Statements(program, resolver, textsOf(program, resolver))
    const counted = program.functions.filter((f) => resolver.calls(f).some((c) => statements.of(c))).map((f) => f.name)
    expect(counted.sort()).toEqual(['run', 'traced', 'unused'])
  })

  it('may differ by the type that a trait is for', async () => {
    const source = `trait Dialect { const ADD: &'static str; } struct Pg; impl Dialect for Pg { const ADD: &'static str = "insert into orders values ($1)"; } struct Lite; impl Dialect for Lite { const ADD: &'static str = "insert into orders values (?)"; }
trait Store { type Dialect: Dialect; fn run(&self) { sqlx::query(Self::Dialect::ADD) } } struct A; impl Store for A { type Dialect = Pg; } struct B; impl Store for B { type Dialect = Lite; }`
    const { program, resolver } = await rustProgram({ 'src/lib.rs': source })
    const statements = new Statements(program, resolver, textsOf(program, resolver))
    expect(program.functions.flatMap((f) => resolver.calls(f).flatMap((c) => statements.of(c)?.label ?? []))).toEqual(['INSERT orders'])
  })

  it('may be one of several, or grow', async () => {
    expect(await statementsOf('let q = if all { "select * from a" } else { "select * from b" }; query(q); query(match id { 1 => "delete from c", _ => "delete from d" });')).toEqual(['query: SELECT a / b | a,b', 'query: DELETE c / d | c!,d!'])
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

describe('statements put together with sql_builder', () => {
  const use = 'use sql_builder::{prelude::*, SqlBuilder};'

  it('are read from the calls that make them', async () => {
    expect(await statementsOf(`
      let sql = SqlBuilder::select_from("orders as o").fields(&["o.id", "(select max(at) from visits) as last"]).left().join("items").on_eq("items.order_id", "o.id").and_where("o.id in (select id from marks)").sql()?;
      query(&sql).fetch_all(db).await?;
      let mut b = SqlBuilder::update_table("orders");
      b.set_str("name", name);
      if all { b.and_where_eq("id", "?".bind(&id)); }
      let sql = b.sql().map_err(|e| wrong(e))?;
      query(&sql).execute(db).await?;
      query(&SqlBuilder::insert_into("items").field("id").values(&["1"]).sql()?);
      query(&SqlBuilder::delete_from("items").and_where_in("id", &ids).sql().unwrap());
    `, use)).toEqual(['query: SELECT orders | visits,orders,items,marks', 'query: UPDATE orders | orders!', 'query: INSERT items | items!', 'query: DELETE items | items!'])
  })

  it('may go through functions of the project', async () => {
    const more = `${use}
fn list(table: &str, only: &Only) -> SqlBuilder { let b = SqlBuilder::select_from(&format!("{} as x", table)).fields(&["*"]).clone(); filter(b, only) }
fn filter(mut b: SqlBuilder, only: &Only) -> SqlBuilder { b.join("items").on("1 = 1"); if only.marked { b.join("marks").on("1 = 1"); } b }
fn confine(b: &mut SqlBuilder, id: i64) { b.and_where("exists (select 1 from access)"); }`
    expect(await statementsOf(`let mut b = list("orders", &only); confine(&mut b, id); let copy = b.clone(); b.join("later").on("1 = 1"); query(&b.query()?); query(&format!("{} union all {}", copy.subquery()?, list("archive", &only).subquery()?));`, more)).toEqual([
      'query: SELECT orders | orders,items,marks,later,access',
      'query: SELECT orders | orders,items,marks,access,archive',
    ])
  })

  it('belong to the function that hands them on', async () => {
    const more = `${use} async fn rows(db: &PgPool, b: &SqlBuilder) { let sql = b.sql().map_err(|e| wrong(e))?; query(&sql).fetch_all(db).await }
fn known(kind: &str) -> Option<&'static str> { match kind { "a" => Some("select * from marks"), _ => None } }`
    expect(await statementsOf('rows(db, &SqlBuilder::select_from("orders")).await; let b = SqlBuilder::select_from("items"); rows(db, &b).await; let Some(sql) = known(name) else { return }; query(sql);', more)).toEqual(['rows: SELECT orders | orders', 'rows: SELECT items | items', 'query: SELECT marks | marks'])
  })

  it('stay unknown if nothing says what they are about', async () => {
    expect(await statementsOf('let sql = given.sql()?; query(&sql);', `${use} struct SqlText; `)).toEqual(['query: ?'])
    expect(await statementsOf('query(&SqlBuilder::select_from(name).sql()?);', use)).toEqual(['query: SELECT ${name} | ${name}'])
  })
})

describe('text', () => {
  it('may come from the caller, a list or a constant of each type', async () => {
    const more = `fn all_of(table: &str) -> String { format!("select * from {table}") }
trait Kind { const TABLE: &'static str; fn all(db: &PgPool) { query(&format!("select * from {}", Self::TABLE)) } } struct A; impl Kind for A { const TABLE: &'static str = "orders"; } struct B; impl Kind for B { const TABLE: &'static str = "items"; }`
    expect(await statementsOf('query(&all_of("orders")); for t in ["items", "marks"] { query(&format!("delete from {t}")); } let mut parts = vec!["select * from orders"]; parts.push("join items on 1 = 1"); query(&parts.join(" "));', more)).toEqual(['query: SELECT orders | orders', 'query: DELETE items / marks | items!,marks!', 'query: SELECT orders | orders,items'])
    expect(await statementsOf('for (what, sql) in [(1, "select * from orders"), (2, "select * from items")] { query(sql); }')).toEqual(['query: SELECT orders / items | orders,items'])
    const made = `static ALL: LazyLock<String> = LazyLock::new(|| { let each = TABLES.iter().map(|t| format!("select 1 from {t}")); each.collect::<Vec<_>>().join(" union ") }); const TABLES: &[&str] = &["orders", "items"];
lazy_static! { static ref ONE: String = one("marks");\n pub static ref OTHER: Store = Store::new(); } fn one(t: &str) -> String { format!("select * from {}", t) }`
    expect(await statementsOf('let names = |sql: &str| async move { query(sql).fetch_all(db).await }; names("select * from orders").await?; names("select * from items").await?;')).toEqual(['query: SELECT orders / items | orders,items'])
    expect(await statementsOf('query(&ALL); query(ONE.as_str());', made)).toEqual(['query: SELECT orders | orders,items', 'query: SELECT marks | marks'])
    expect(await statementsOf('let (sql, x) = if all { ("select * from orders", 1) } else { ("select * from items", 2) }; query(sql);')).toEqual(['query: SELECT orders / items | orders,items'])
    const { program, resolver } = await rustProgram({ 'src/lib.rs': `use sqlx::query; ${more}` })
    const statements = new Statements(program, resolver, textsOf(program, resolver))
    expect(program.functions.flatMap((f) => resolver.calls(f).flatMap((c) => statements.of(c)?.tables.map((t) => t.name) ?? []))).toEqual(['orders', 'items'])
  })
})

describe('statements put together with sea-query', () => {
  const names = `use sea_query::{Alias, CommonTableExpression, Expr, PostgresQueryBuilder, Query, enum_def}; use sea_query_binder::SqlxBinder;
#[derive(sea_query::Iden)] enum Orders { Table, Id } #[derive(Iden)] #[iden = "line_items"] enum Items { Table, #[iden = "item_id"] Id } #[derive(Iden)] enum Marks { #[iden = "order_marks"] Table, Id } #[enum_def] struct UserAccess { id: i64 }`

  it('are read from the calls that make them', async () => {
    expect(await statementsOf(`
      let (sql, values) = Query::select().column(Orders::Id).from(Orders::Table).left_join(Items::Table, Expr::col(Items::Id).eq(1)).and_where(Expr::exists(Query::select().from(Marks::Table).take())).build_sqlx(PostgresQueryBuilder);
      sqlx::query_as_with::<_, Order, _>(&sql, values).fetch_all(db).await?;
      let mut q = Query::update();
      q.table(Orders::Table).value(Orders::Id, 1);
      if all { q.and_where(Expr::col(Orders::Id).in_subquery(Query::select().from(UserAccessIden::Table).take())); }
      let (sql, values) = q.build_sqlx(PostgresQueryBuilder);
      sqlx::query_with(&sql, values).execute(db).await?;
      query(&Query::insert().into_table((Alias::new("app"), Alias::new("logs"))).to_string(PostgresQueryBuilder));
      let sql = Query::delete().from_table(Items::Table).to_owned().to_string(PostgresQueryBuilder);
      query(&sql);
    `, names)).toEqual(['query_as_with: SELECT orders | orders,line_items,order_marks', 'query_with: UPDATE orders | orders!,user_access', 'query: INSERT logs | logs!', 'query: DELETE line_items | line_items!'])
  })

  it('may hold named queries, and go through functions and traits of the project', async () => {
    const more = `${names}
trait Filter { fn condition(&self) -> impl IntoCondition; } struct Mine; struct Marked;
impl Filter for Mine { fn condition(&self) -> impl IntoCondition { Condition::all().add_option(self.user().map(|u| Expr::col(Orders::Id).in_subquery(Query::select().from(Items::Table).take()))) } }
impl Filter for Marked { fn condition(&self) -> impl IntoCondition { Expr::exists(Query::select().from(Marks::Table).take()) } }
trait Ext { fn only<F: Filter>(&mut self, f: F) -> &mut Self; }
impl Ext for sea_query::SelectStatement { fn only<F: Filter>(&mut self, f: F) -> &mut Self { let c = f.condition(); self.cond_where(c) } } impl Ext for sea_query::DeleteStatement { fn only<F: Filter>(&mut self, f: F) -> &mut Self { self.cond_where(f.condition()) } }
fn orders() -> SelectStatement { Query::select().from(Orders::Table).take() }
async fn load(db: &PgPool, q: SelectStatement) { let (sql, values) = q.build_sqlx(PostgresQueryBuilder); sqlx::query_with(&sql, values).fetch_all(db).await }`
    expect(await statementsOf(`
      let mine = Mine; let (sql, values) = orders().only(mine).build_sqlx(PostgresQueryBuilder); sqlx::query_with(&sql, values);
      let (sql, values) = Query::delete().from_table(Orders::Table).only(Marked).build_sqlx(PostgresQueryBuilder); sqlx::query_with(&sql, values);
      let part = CommonTableExpression::new().query(orders()).table_name(Alias::new("part")).to_owned();
      let (sql, values) = Query::with().cte(part).query(Query::select().from(Alias::new("part")).take()).build_sqlx(PostgresQueryBuilder); sqlx::query_with(&sql, values);
      load(db, orders()).await?;
    `, more)).toEqual(['query_with: SELECT orders | orders,line_items', 'query_with: DELETE orders | orders!,order_marks', 'query_with: SELECT orders | orders', 'load: SELECT orders | orders'])
  })

  it('stay unknown if their start is not known', async () => {
    expect(await statementsOf('let (sql, values) = given.build_sqlx(PostgresQueryBuilder); sqlx::query_with(&sql, values);', names)).toEqual(['query_with: ?'])
    expect(await statementsOf('let (sql, values) = Query::select().from(table_of(name)).build_sqlx(PostgresQueryBuilder); sqlx::query_with(&sql, values);', names)).toEqual(['query_with: SELECT ${table} | ${table}'])
  })
})
