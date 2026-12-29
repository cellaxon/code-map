import { expect, it } from 'vitest'
import { addEntryPoint, addLink, checkGap, confirmRecord } from '../src/core/record-edits'
import { openGaps } from '../src/core/types'
import { analyzeAt, tempProject } from './helpers/project'
import { apis, code, repository } from './helpers/repository'

const files: Record<string, string> = {
  'Cargo.toml': '[package]\nname = "shop"\n',
  'src/main.rs': `mod orders; mod auth; mod store; mod text;
#[tokio::main]
async fn main() {
    sqlx::query("delete from locks").execute(&db).await;
    axum::serve(listener, orders::router().layer(axum::middleware::from_fn(auth::audit))).await.unwrap();
}
`,
  'src/orders.rs': `use axum::{extract::{Path, State}, routing::{get, delete}, Json, Router};
use crate::{auth::User, store::Store, text};
#[derive(Debug, Clone, serde::Deserialize)]
pub struct NewOrder {
    pub name: String,
    pub lines: Vec<Line>,
}
#[derive(serde::Deserialize)]
pub struct Line { pub count: i32 }
#[derive(serde::Serialize)]
pub struct Order { pub id: i64 }
pub struct Row { pub id: i64 }
impl From<Row> for Order { fn from(r: Row) -> Self { Order { id: r.id } } }
const LIMIT: usize = 10;

pub fn router() -> Router<Store> {
    Router::new()
        .route("/orders", get(list).post(place))
        .route("/orders/{id}", delete(cancel))
}
async fn list(State(store): State<Store>) -> Json<Vec<Order>> { Json(store.all().await) }
async fn place(user: User, State(store): State<Store>, Json(order): Json<NewOrder>) -> Json<Order> {
    if order.lines.len() > LIMIT { panic!() }
    store.insert(&text::clean(&order.name)).await
}
async fn cancel(State(store): State<Store>, Path(id): Path<i64>) { store.remove(id).await }
#[cfg(test)]
mod tests { #[test] fn works() { assert_eq!(1, 1); } }
`,
  'src/auth.rs': `pub struct User(pub i64);
impl FromRequestParts<Store> for User { async fn from_request_parts(p: &mut Parts, s: &Store) -> Result<Self, ()> { Ok(User(1)) } }
pub async fn audit(r: Request, next: Next) -> Response { sqlx::query("insert into audit (id) values (1)").execute(&db).await; next.run(r).await }
`,
  'src/store.rs': `use crate::orders::{Order, Row};
const COLUMNS: &str = "id, name";
#[derive(Clone)]
pub struct Store { db: sqlx::PgPool }
impl Store {
    pub async fn all(&self) -> Vec<Order> { sqlx::query_as::<_, Row>(&format!("select {COLUMNS} from orders")).fetch_all(&self.db).await }
    pub async fn insert(&self, name: &str) -> Json<Order> { sqlx::query("insert into orders (name) values ($1)").bind(name).execute(&self.db).await }
    pub async fn remove(&self, id: i64) { sqlx::query_file!("sql/remove.sql", id).execute(&self.db).await; }
}
`,
  'src/text.rs': 'pub fn clean(s: &str) -> String { trim(s) }\nfn trim(s: &str) -> String { s.trim().into() }\n',
  'sql/remove.sql': 'delete from orders where id = $1\n',
  'tests/api.rs': '#[test] fn api() {}\n',
}

it('finds nothing when only comments, layout, order and tests have changed', async () => {
  const p = repository(files)
  p.change('src/orders.rs', ['#[derive(Debug, Clone, serde::Deserialize)]', '/// An order\n#[derive(serde::Deserialize, PartialEq)]'], ['async fn list(State(store): State<Store>) -> Json<Vec<Order>> { Json(store.all().await) }\n', ''], ['async fn cancel(State(store): State<Store>, Path(id): Path<i64>) {', "async fn list(State(store): State<Store>) -> Json<Vec<Order>> {\n    // It's all\n    Json(store.all().await)\n}\n#[inline] pub async fn cancel(\n    State(store): State<Store>,\n    Path(id): Path<i64>, /* the id */\n) {"], ['assert_eq!(1, 1)', 'assert_eq!(2, 2)'], ['use axum::{', 'use std::sync::Arc;\nuse axum::{'])
  p.change('sql/remove.sql', ['delete from orders where', '-- one\ndelete from orders\n  where'])
  p.change('tests/api.rs', ['{}', '{ panic!() }'])
  p.change('Cargo.toml', ['"\n', '"\nversion = "2.0.0"\n'])
  const found = await p.impact()
  expect([apis(found), code(found), found.others]).toEqual([[], [], ['Cargo.toml', 'tests/api.rs']])
})

it('leads from functions, constants and SQL to the APIs', async () => {
  const p = repository(files)
  p.change('src/text.rs', ['s.trim().into()', 's.trim().to_lowercase()'])
  p.change('src/orders.rs', ['LIMIT: usize = 10', 'LIMIT: usize = 20'])
  p.change('src/store.rs', ['"id, name"', '"id, name, status"'])
  p.change('sql/remove.sql', ['id = $1', 'id = $1 and open'])
  p.change('src/main.rs', ['from locks', 'from locks where old'])
  const found = await p.impact()
  expect(code(found)).toEqual(['changed sql remove.sql 1', 'changed dao shop.main 1', 'changed constant orders.LIMIT 1', 'changed constant store.COLUMNS 1', 'changed function text.trim 1'])
  expect(apis(found)).toEqual(['GET /orders store.COLUMNS', 'POST /orders orders.LIMIT text.trim', 'DELETE /orders/{id} remove.sql', 'STARTUP shop.main shop.main'])
  expect(found.code[0]).toMatchObject({ id: 'sql:sql/remove.sql', file: 'sql/remove.sql', line: 1 })
  expect(found.marks.changed).toContain('sql:sql/remove.sql')
})

it('follows types into those that hold them and to where they are made', async () => {
  const p = repository(files)
  p.change('src/orders.rs', ['pub count: i32', 'pub count: i64'], ['Order { id: r.id }', 'Order { id: r.id + 1 }'])
  const found = await p.impact()
  expect(code(found)).toEqual(['changed type Line (count) 1', 'changed function Order.from 2'])
  expect(apis(found)).toEqual(['GET /orders Order.from', 'POST /orders Line Order.from'])
  p.change('src/orders.rs', ['pub struct Row { pub id: i64 }', 'pub struct Row { pub id: i32 }'])
  const row = await p.impact()
  expect(code(row)).toEqual(['changed type Row (id) 1'])
  expect(apis(row)).toEqual(['GET /orders Row'])
})

it('leads from a table that Diesel is told about to the functions that use it', async () => {
  const p = repository({
    'Cargo.toml': files['Cargo.toml'] ?? '',
    'src/main.rs': `mod schema;
use axum::{routing::get, Router};
use diesel::prelude::*;
use crate::schema::{orders, users};
fn router() -> Router { Router::new().route("/orders", get(list)).route("/names", get(names)).route("/users", get(people)) }
async fn list() { orders::table.select(orders::id).load::<i32>(&mut conn()); }
async fn names() { use crate::schema::orders::dsl::*; orders.select(name).load::<String>(&mut conn()); }
async fn people() { users::table.select(users::id).load::<i32>(&mut conn()); }
`,
    'src/schema.rs': 'diesel::table! {\n    orders (id) {\n        id -> Int4,\n        name -> Text,\n    }\n}\ndiesel::table! {\n    users (id) {\n        id -> Int4,\n    }\n}\n',
  })
  p.change('src/schema.rs', ['name -> Text', 'name -> Nullable<Text>'])
  const found = await p.impact()
  expect(code(found)).toEqual(['changed type orders 2'])
  expect(apis(found)).toEqual(['GET /names orders', 'GET /orders orders'])
  expect(found.code[0]).toMatchObject({ file: 'src/schema.rs', line: 2 })
})

it('leads from a row of SeaORM to the functions that use its entity', async () => {
  const p = repository({
    'Cargo.toml': files['Cargo.toml'] ?? '',
    'src/main.rs': `mod order;
use axum::{routing::{get, post}, Router};
use crate::order::Entity as Order;
fn router() -> Router { Router::new().route("/orders", get(list).post(place)).route("/health", get(health)) }
async fn list() { Order::find().all(&db()).await; }
async fn place() { let new = order::ActiveModel { id: Set(1) }; new.insert(&db()).await; }
async fn health() {}
`,
    'src/order.rs': 'use sea_orm::entity::prelude::*;\n#[derive(Clone, DeriveEntityModel)]\n#[sea_orm(table_name = "orders")]\npub struct Model {\n    pub id: i64,\n    pub name: String,\n}\n',
  })
  p.change('src/order.rs', ['name: String', 'name: Option<String>'])
  const found = await p.impact()
  expect(code(found)).toEqual(['changed type Model (name) 2'])
  expect(apis(found)).toEqual(['GET /orders Model', 'POST /orders Model'])
})

it('tells which addresses are new, gone or different', async () => {
  const p = repository(files)
  p.change('src/orders.rs', ['.route("/orders/{id}", delete(cancel))', '.route("/v2/orders/{id}", delete(cancel)).route("/health", get(health))'], ['get(list).post(place)', 'get(list)'], ['#[cfg(test)]', 'async fn health() -> &\'static str { "ok" }\n#[cfg(test)]'])
  const found = await p.impact()
  expect(apis(found)).toEqual(['GET /health added orders.router orders.health', 'DELETE /v2/orders/{id} moved was DELETE /orders/{id} orders.router', 'STARTUP shop.main orders.router'])
  expect(found.removed.map((r) => `${r.http} ${r.path}`)).toEqual(['POST /orders'])
  expect(code(found)).toEqual(['changed function orders.router 3', 'added handler orders.health 1'])
})

it('counts what is taken out of the request, and new and removed files as a whole', async () => {
  const p = repository(files)
  p.change('src/auth.rs', ['Ok(User(1))', 'Ok(User(2))'])
  p.write('src/prices.rs', 'pub struct Price; impl Price { pub fn of() {} }\npub fn total() {}\n')
  p.change('src/main.rs', ['mod text;', 'mod text; mod prices;'])
  const found = await p.impact()
  expect(code(found)).toEqual(['changed function User.from_request_parts 1', 'added module prices 0'])
  expect(apis(found)).toEqual(['POST /orders User.from_request_parts'])
})

it('keeps records that point at Rust code', async () => {
  const { root, write } = tempProject({
    ...files,
    'src/text.rs': `${files['src/text.rs']}pub trait Clock { fn now(&self); }\npub struct Real; pub struct Fake;\nimpl Clock for Real { fn now(&self) { crate::store::purge() } }\nimpl Clock for Fake { fn now(&self) {} }\npub fn plugin() {\n    let tool = registry.load("purge");\n    tool.purge(1);\n}\n`,
    'src/store.rs': `${files['src/store.rs']}pub async fn purge() { sqlx::query("delete from orders").execute(&db).await; }\npub async fn job() { purge().await }\npub struct Tool; impl Tool { pub async fn purge(&self, x: i32) { sqlx::query("delete from tools").execute(&db).await; } }\n`,
    'src/orders.rs': (files['src/orders.rs'] ?? '').replace('{ store.remove(id).await }', '{ store.remove(id).await; text::plugin(); }'),
  })
  const a = await analyzeAt(root)
  const link = addLink(a, { fromClass: 'text', fromMethod: 'plugin', toClass: 'Tool', toMethod: 'purge', line: 9 })
  const entry = addEntryPoint(a, { type: 'scheduler', name: 'nightly', class: 'shop::store', method: 'job' })
  expect([link.from, link.to, entry.method]).toEqual(['shop::text#plugin', 'shop::store::Tool#purge', 'shop::store#job'])
  expect(() => addLink(a, { fromClass: 'text', fromMethod: 'plugin', toClass: 'Clock', toMethod: 'now', line: 9 })).toThrow()

  const b = await analyzeAt(root)
  expect(b.records.map((r) => r.status)).toEqual(['ok', 'ok'])
  expect(b.flow('ep:shop::orders#cancel').nodes.map((n) => n.label)).toContain('DELETE tools')
  expect(b.summary.endpoints.filter((e) => e.source).map((e) => `${e.http} ${e.path}`)).toEqual(['SCHEDULER nightly'])

  write('src/store.rs', `// moved\n${files['src/store.rs']}pub async fn purge() { }\npub async fn job() { purge().await; purge().await }\n`)
  const c = await analyzeAt(root)
  expect(c.records.map((r) => r.status)).toEqual(['broken', 'stale'])
  confirmRecord(c, entry.id)
  expect((await analyzeAt(root)).records.map((r) => r.status)).toEqual(['broken', 'ok'])
})

it('lets someone say that a gap in Rust code needs nothing', async () => {
  const { root } = tempProject({ ...files, 'src/store.rs': `${files['src/store.rs']}pub async fn job() { sqlx::query("delete from jobs").execute(&db).await; }\n` })
  const a = await analyzeAt(root)
  const [gap] = a.summary.gaps.entryCandidates
  expect(gap?.method).toBe('job')
  checkGap(a, { file: gap?.file ?? '', line: gap?.line ?? 0, note: 'by hand' })
  const { gaps } = (await analyzeAt(root)).summary
  expect(openGaps(gaps)).toBe(0)
})
