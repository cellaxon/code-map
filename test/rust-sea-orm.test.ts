import { describe, expect, it } from 'vitest'
import { analyzeAt, tempProject } from './helpers/project'
import { rustProgram, statementsIn } from './helpers/rust'

const ENTITIES = {
  'src/entity/mod.rs': 'pub mod customer; pub mod line; pub mod order; pub mod order_tag; pub mod tag;\npub mod prelude { pub use super::customer::Entity as Customer; pub use super::order::Entity as Order; }',
  'src/entity/order.rs': `use sea_orm::entity::prelude::*;
#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(schema_name = "shop", table_name = "orders")]
pub struct Model {
    #[sea_orm(primary_key)]
    pub id: i64,
    pub name: String,
    pub customer_id: i64,
}
#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {
    /// Who has bought it.
    #[sea_orm(
        belongs_to = "super::customer::Entity",
        from = "Column::CustomerId",
        to = "super::customer::Column::Id"
    )]
    Customer,
    #[sea_orm(has_many = "super::line::Entity")]
    Line,
}
impl Related<super::customer::Entity> for Entity { fn to() -> RelationDef { Relation::Customer.def() } }
impl Related<super::tag::Entity> for Entity {
    fn to() -> RelationDef { super::order_tag::Relation::Tag.def() }
    fn via() -> Option<RelationDef> { Some(super::order_tag::Relation::Order.def().rev()) }
}
impl ActiveModelBehavior for ActiveModel {}
impl Model { pub fn describe(&self) {} }
impl Entity { pub fn open(name: &str) -> Select<Entity> { let mut q = Self::find().filter(Column::Name.eq(name)); q = q.inner_join(super::customer::Entity); q } }
pub struct Lines;
impl Linked for Lines { type FromEntity = Entity; type ToEntity = super::line::Entity; fn link(&self) -> Vec<RelationDef> { vec![Relation::Line.def()] } }`,
  // As older versions write it.
  'src/entity/customer.rs': `use sea_orm::entity::prelude::*;
#[derive(Copy, Clone, Default, Debug, DeriveEntity)] pub struct Entity;
impl EntityName for Entity { fn table_name(&self) -> &str { "customers" } }
#[derive(Clone, Debug, PartialEq, DeriveModel, DeriveActiveModel)] pub struct Model { pub id: i64, pub email: String }
#[derive(Copy, Clone, Debug, EnumIter)] pub enum Relation { Order }
impl RelationTrait for Relation { fn def(&self) -> RelationDef { match self { Self::Order => Entity::has_many(super::order::Entity).into() } } }`,
  'src/entity/line.rs': '#[derive(DeriveEntityModel)] #[sea_orm(table_name = "lines")] pub struct Model { pub id: i64, pub order_id: i64 } #[derive(DeriveRelation)] pub enum Relation { #[sea_orm(belongs_to = "super::order::Entity")] Order }',
  'src/entity/tag.rs': '#[derive(DeriveEntityModel)] #[sea_orm(table_name = "tags")] pub struct Model { pub id: i64 } #[derive(DeriveRelation)] pub enum Relation {}',
  'src/entity/order_tag.rs': '#[derive(DeriveEntityModel)] #[sea_orm(table_name = "order_tags")] pub struct Model { pub order_id: i64, pub tag_id: i64 } #[derive(DeriveRelation)] pub enum Relation { #[sea_orm(belongs_to = "super::order::Entity")] Order, #[sea_orm(belongs_to = "super::tag::Entity")] Tag }',
}
const HEAD = `mod entity; use entity::{customer, line, order, order_tag, prelude::*, tag}; use sea_orm::{*, sea_query::{Expr, Query}};\n`

/** The statements of a function: "api: label | tables (written ones with !)", or "api: ?" for one that could not be read. */
async function statementsOf(body: string, more = ''): Promise<string[]> {
  const { program, resolver } = await rustProgram({ ...ENTITIES, 'src/lib.rs': `${HEAD}${more}\nasync fn run(db: &DatabaseConnection, id: i64, name: &str, all: bool) { ${body} }` })
  const statements = statementsIn(program, resolver)
  return resolver.calls(program.functionById.get('app#run')!).flatMap((c) => {
    const s = statements.of(c)
    return s ? [`${s.api}: ${s.sql === undefined ? '?' : `${s.label} | ${s.tables.map((t) => t.name + (t.op === 'write' ? '!' : '')).join()}`}`] : []
  })
}

describe('queries of SeaORM', () => {
  it('say which entities they start from and join', async () => {
    expect(await statementsOf(`
      let found = order::Entity::find().filter(order::Column::Id.eq(id)).one(db).await?;
      let all = Order::find_by_id(id).find_also_related(customer::Entity).all(db).await?;
      let n = Customer::find().count(db).await?;
      let pages = Order::find().join(JoinType::InnerJoin, order::Relation::Line.def()).paginate(db, 50); let list = pages.fetch_page(0).await?; pages.num_items().await?;
      order::Entity::find().find_with_related(tag::Entity).all(db).await?;
      Order::find().join_rev(JoinType::LeftJoin, customer::Relation::Order.def()).into_tuple::<(i64, String)>().all(db).await?;
      Customer::find().join_rev(JoinType::InnerJoin, order::Entity::belongs_to(customer::Entity).from(order::Column::CustomerId).to(customer::Column::Id).into()).count(db).await?;
      Order::find().find_also_linked(order::Lines).all(db).await?;
      let rows = Order::find().all(db).await?; let none = rows.iter().all(|r| r.id > 0); let lines = rows.load_many(line::Entity, db).await?;
      let row = found.unwrap(); row.find_related(tag::Entity).all(db).await?; row.find_related(customer::Entity).all(db).await?; row.find_linked(order::Lines).count(db).await?;
    `)).toEqual([
      'one: SELECT shop.orders | shop.orders', 'all: SELECT shop.orders | shop.orders,customers', 'count: SELECT customers | customers', 'paginate: SELECT shop.orders | shop.orders,lines',
      'all: SELECT shop.orders | shop.orders,order_tags,tags', 'all: SELECT shop.orders | shop.orders,customers', 'count: SELECT customers | customers,shop.orders', 'all: SELECT shop.orders | shop.orders,lines', 'all: SELECT shop.orders | shop.orders', 'load_many: SELECT lines | lines',
      'all: SELECT tags | tags,order_tags', 'all: SELECT customers | customers', 'count: SELECT lines | lines,shop.orders',
    ])
  })

  it('write with an entity, a row or a builder', async () => {
    expect(await statementsOf(`
      let new = order::ActiveModel { name: Set(name.to_owned()), ..Default::default() };
      let row = new.insert(db).await?;
      Order::insert(order::ActiveModel { id: Set(id) }).on_conflict(OnConflict::new()).exec(db).await?;
      let mut active: order::ActiveModel = row.into(); active.name = Set("x".into()); active.update(db).await?;
      let found = Customer::find_by_id(id).one(db).await?.unwrap(); let mut change = found.clone().into_active_model(); change.save(db).await?; found.delete(db).await?;
      Order::update_many().col_expr(order::Column::Name, Expr::value("x")).filter(order::Column::Id.in_subquery(Query::select().column(line::Column::OrderId).from(line::Entity).to_owned())).exec(db).await?;
      line::Entity::delete_many().filter(line::Column::OrderId.in_subquery(Order::find().select_only().into_query())).exec(db).await?;
      tag::Entity::delete_by_id(id).exec(db).await?;
      Insert::many([order_tag::ActiveModel { order_id: Set(1) }]).exec_without_returning(db).await?;
    `)).toEqual([
      'insert: INSERT shop.orders | shop.orders!', 'exec: INSERT shop.orders | shop.orders!', 'update: UPDATE shop.orders | shop.orders!', 'one: SELECT customers | customers', 'save: UPDATE customers | customers!', 'delete: DELETE customers | customers!',
      'exec: UPDATE shop.orders | shop.orders!,lines', 'exec: DELETE lines | lines!,shop.orders', 'exec: DELETE tags | tags!', 'exec_without_returning: INSERT order_tags | order_tags!',
    ])
  })

  it('may be SQL', async () => {
    expect(await statementsOf(`
      Row::find_by_statement(Statement::from_sql_and_values(DbBackend::Postgres, "select * from marks where id = $1", [id.into()])).one(db).await?;
      Order::find().from_raw_sql(Statement::from_string(db.get_database_backend(), "select * from old_orders".to_owned())).all(db).await?;
      db.execute(Statement::from_string(db.get_database_backend(), format!("delete from {} where x", "marks"))).await?;
      let stmt = Query::select().from(line::Entity).left_join(Customer, Expr::cust("1 = 1")).to_owned(); db.query_all(db.get_database_backend().build(&stmt)).await?;
      db.execute_unprepared("truncate marks").await?;
      db.query_one(name).await?;
    `, '#[derive(FromQueryResult)] struct Row { id: i64 }')).toEqual(['one: SELECT marks | marks', 'all: SELECT old_orders | old_orders', 'execute: DELETE marks | marks!', 'query_all: SELECT lines | lines,customers', 'execute_unprepared: TRUNCATE marks | marks!', 'query_one: ?'])
  })

  it('may be put together in several places', async () => {
    const more = `struct Store { db: DatabaseConnection }
impl Store { async fn page<T>(&self, q: Select<T>) -> Vec<T::Model> { q.limit(10).all(&self.db).await } async fn send(&self, s: Statement) { self.db.execute(s).await } }
fn tagged(all: bool) -> Select<Order> { let mut q = Order::find(); if all { q = q.left_join(tag::Entity); } q }`
    expect(await statementsOf(`
      Order::open(name).one(db).await?;
      let mut q = tagged(all); if id > 0 { q = q.filter(Condition::any().add(order::Column::CustomerId.in_subquery(Query::select().from(customer::Entity).to_owned()))); } q.all(db).await?;
      let s = Store { db }; s.page(Customer::find().inner_join(order::Entity)).await?; s.send(Statement::from_string(DbBackend::Sqlite, "delete from marks")).await?;
      let tx = db.begin().await?; let t = Order::find().one(&tx).await?; tx.commit().await?;
    `, more)).toEqual(['one: SELECT shop.orders | shop.orders,customers', 'all: SELECT shop.orders | shop.orders,order_tags,tags,customers', 'page: SELECT customers | customers,shop.orders', 'send: DELETE marks | marks!', 'one: SELECT shop.orders | shop.orders'])
  })

  it('are not left out when the entity is not known', async () => {
    const { program, resolver } = await rustProgram({ ...ENTITIES, 'src/lib.rs': `${HEAD}async fn list<E: EntityTrait>(db: &DatabaseConnection) -> Vec<E::Model> { E::find().filter(1).all(db).await }` })
    const statements = statementsIn(program, resolver)
    expect(resolver.calls(program.functionById.get('app#list')!).flatMap((c) => statements.of(c) ?? [])).toMatchObject([{ api: 'all', tables: [] }])
  })

  it('may be handed to functions that know nothing of the entity', async () => {
    const more = `struct Store { db: DatabaseConnection }
struct Count { n: i64 }
impl Store {
  async fn remove<M>(&self, row: Option<M>) where M: ModelTrait { row.ok_or(Missing)?.delete(&self.db).await?; }
  async fn count(&self, s: Statement) -> i64 { Count::find_by_statement(s).one(&self.db).await? }
  async fn script(&self, sql: &str) { self.db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_owned())).await?; }
  async fn send(&self, s: SelectStatement) { let builder = self.db.get_database_backend(); self.db.execute(builder.build(&s)).await?; }
}
fn paged<Q: QuerySelect, I>(q: Q, limit: u64, from: Option<I>) -> (Q, bool) { (q.limit(limit), true) }
fn recent<Q>(mut q: Q) -> Q where Q: QueryFilter { q = q.filter(1); q }`
    expect(await statementsOf(`
      let s = Store { db }; let found = Order::find_by_id(id).one(db).await?;
      s.remove(found).await?;
      s.count(Statement::from_string(DbBackend::Sqlite, "select count(*) as n from marks")).await?;
      s.script("delete from marks").await?;
      s.send(Query::select().from(line::Entity).to_owned()).await?;
      let (q, more) = paged(Order::find().inner_join(customer::Entity), 5, None); let rows = recent(q).all(db).await?;
      let stmt = Table::truncate().table(line::Entity).to_owned(); let backend = db.get_database_backend(); db.execute(backend.build(&stmt)).await?;
    `, more)).toEqual([
      'one: SELECT shop.orders | shop.orders', 'remove: DELETE shop.orders | shop.orders!', 'count: SELECT marks | marks', 'script: DELETE marks | marks!', 'send: SELECT lines | lines',
      'all: SELECT shop.orders | shop.orders,customers', 'execute: TRUNCATE lines | lines!',
    ])
  })

  it('give rows whose functions are known', async () => {
    const { program, resolver } = await rustProgram({ ...ENTITIES, 'src/lib.rs': `${HEAD}
async fn run(db: &DatabaseConnection) { let one = Order::find().one(db).await?.unwrap(); one.describe(); for (o, c) in Order::find().find_also_related(customer::Entity).all(db).await? { o.describe(); }
  let page = Order::find().paginate(db, 5); for o in page.fetch().await? { o.describe(); } let made = order::ActiveModel {}.insert(db).await?; made.describe(); one.find_related(customer::Entity).one(db).await?; }` })
    const calls = resolver.calls(program.functionById.get('app#run')!)
    expect(calls.filter((c) => c.name === 'describe').map((c) => c.targets.map((t) => t.id))).toEqual(Array.from({ length: 4 }, () => ['app::entity::order::Model#describe']))
    expect(calls.filter((c) => c.unknownReceiver).map((c) => c.name)).toEqual([])
  })

  it('lead from an API to its tables, without a text', async () => {
    const a = await analyzeAt(
      tempProject({
        ...ENTITIES,
        'Cargo.toml': '[package]\nname = "app"',
        'src/main.rs': `${HEAD}use axum::{extract::State, routing::get, Router};
fn main() { let app = Router::new().route("/orders", get(list)); }
struct M1;
impl MigrationTrait for M1 { async fn up(&self, manager: &SchemaManager) { manager.get_connection().execute_unprepared("update orders set name = ''").await?; } }
async fn list(State(db): State<DatabaseConnection>) -> Json<Vec<order::Model>> { Json(Order::find().find_also_related(Customer).all(&db).await.unwrap()) }`,
      }).root,
    )
    const { nodes } = a.flow(a.summary.endpoints[0]?.id ?? '')
    const sql = nodes.find((n) => n.kind === 'sql')
    expect(sql).toMatchObject({ label: 'SELECT shop.orders', op: 'read', tables: [{ name: 'shop.orders', op: 'read' }, { name: 'customers', op: 'read' }] })
    expect(a.sql(sql?.id ?? '')).toEqual([])
    expect(nodes.some((n) => n.kind === 'dto' && n.label === 'Model')).toBe(true)
    expect(a.summary.gaps).toMatchObject({ uncertain: [], entryCandidates: [] })
  })
})
