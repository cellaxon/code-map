import { describe, expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { analyzeAt, tempProject } from './helpers/project'

/** A small shop: a handler, a service behind a trait, a repository, and SQL in the code and in a file. */
export const SHOP: Record<string, string> = {
  'Cargo.toml': '[package]\nname = "shop"',
  'migrations/1_init.sql': 'create table never_read (id int);',
  'queries/find.sql': 'select * from orders where id = $1',
  'src/main.rs': `mod orders; mod service; mod store;
use std::sync::Arc;
#[derive(Clone)]
pub struct App { pub orders: Arc<dyn service::Orders> }
#[tokio::main]
async fn main() {
    let app = axum::Router::new().nest("/orders", orders::router()).with_state(App { orders: todo!() });
    axum::serve(listener, app).await.unwrap();
}`,
  'src/orders.rs': `use axum::{extract::{Path, State}, routing::get, Json, Router};
use crate::App;
#[derive(serde::Deserialize)] pub struct NewOrder { pub name: String }
#[derive(serde::Serialize)] pub struct Order { pub id: i64, pub lines: Vec<Line> }
#[derive(serde::Serialize)] pub struct Line;
pub struct Failure;
pub fn router() -> Router<App> { Router::new().route("/", get(ping).post(place)).route("/{id}", get(show)) }
async fn ping() -> &'static str { "ok" }
async fn place(State(app): State<App>, Json(order): Json<NewOrder>) -> Result<Json<Order>, Failure> {
    Ok(Json(app.orders.place(order).await?))
}
async fn show(State(app): State<App>, Path(id): Path<i64>) -> impl IntoResponse {
    let order: Order = app.orders.show(id).await;
    Json(order)
}`,
  'src/service.rs': `use crate::{orders::{NewOrder, Order}, store::OrderStore};
#[async_trait] pub trait Orders: Send { async fn place(&self, order: NewOrder) -> anyhow::Result<Order>; async fn show(&self, id: i64) -> Order; }
pub struct OrderService { store: OrderStore }
#[async_trait] impl Orders for OrderService {
    async fn place(&self, order: NewOrder) -> anyhow::Result<Order> { check(&order); self.store.insert(&order.name).await }
    async fn show(&self, id: i64) -> Order { self.store.find(id).await }
}
fn check(order: &NewOrder) {}`,
  'src/store.rs': `use sqlx::PgPool; use crate::orders::Order;
pub struct OrderStore { db: PgPool }
impl OrderStore {
    pub async fn insert(&self, name: &str) -> anyhow::Result<Order> {
        let mut tx = self.db.begin().await?;
        let order = sqlx::query_as!(Order, "insert into orders (name) values ($1) returning *", name).fetch_one(&mut *tx).await?;
        sqlx::query("insert into history (order_id) values ($1)").bind(order.id).execute(&mut *tx).await?;
        Ok(order)
    }
    pub async fn find(&self, id: i64) -> Order { sqlx::query_file_as!(Order, "queries/find.sql", id).fetch_one(&self.db).await.unwrap() }
    pub async fn forgotten(&self) { sqlx::query("delete from orders").execute(&self.db).await; }
    pub async fn odd(&self, sql: &str) { sqlx::query(sql).execute(&self.db).await; self.thing.find(1); }
}`,
}
const shop = (more: Record<string, string> = {}): Promise<Analysis> => analyzeAt(tempProject({ ...SHOP, ...more }).root)
const path = (a: Analysis, id: string): string[] => a.flow(id).nodes.map((n) => `${n.kind} ${n.label}`)

describe('the map of an axum project', () => {
  it('leads from the address to the tables', async () => {
    const a = await shop()
    expect(a.summary.endpoints.map((e) => `${e.http} ${e.path} ${e.handler} ${e.writes ? 'writes' : e.data ? 'reads' : '-'}${e.uncertain ? ' ?' : ''}`)).toEqual(['GET /orders orders.ping -', 'POST /orders orders.place writes', 'GET /orders/{id} orders.show reads'])
    expect(path(a, 'ep:shop::orders#place')).toEqual([
      'endpoint POST /orders', 'controller orders.place', 'service OrderService.place', 'dao OrderStore.insert', 'sql INSERT orders', 'sql INSERT history', 'dto NewOrder', 'dto Order',
    ])
    const { nodes, edges } = a.flow('ep:shop::orders#place')
    expect(nodes.filter((n) => n.io).map((n) => `${n.io} ${n.label}`)).toEqual(['request NewOrder', 'response Order'])
    expect(nodes.find((n) => n.label === 'OrderStore.insert')).toMatchObject({ id: 'm:shop::store::OrderStore#insert', file: 'src/store.rs', line: 4, sub: 'shop::store', types: [{ label: 'Order' }] })
    expect(nodes.find((n) => n.label === 'INSERT history')).toMatchObject({ sub: 'query', file: 'src/store.rs', line: 7, op: 'write', tables: [{ name: 'history', op: 'write' }] })
    expect(edges.find((e) => e.to === 'm:shop::store::OrderStore#insert')).toEqual({ from: 'm:shop::service::OrderService#place', to: 'm:shop::store::OrderStore#insert', line: 5 })
    // "impl IntoResponse" says nothing, but the value does.
    expect(a.flow('ep:shop::orders#show').nodes.filter((n) => n.io).map((n) => n.label)).toEqual(['Order'])
    expect(a.flow('ep:shop::orders#show').nodes.find((n) => n.kind === 'sql')).toMatchObject({ label: 'SELECT orders', sub: 'find.sql', file: 'queries/find.sql', line: 1 })
    expect(a.table('table:orders')?.reach.map((r) => `${r.op} ${r.http} ${r.path}`)).toEqual(['write POST /orders', 'read GET /orders/{id}'])
  })

  it('finds the function around the cursor and the handlers of a file', async () => {
    const a = await shop()
    expect(a.methodAt('src/store.rs', 6)).toMatchObject({ label: 'OrderStore.insert', reach: [{ path: '/orders' }] })
    expect(a.entryMethods('src/orders.rs')).toEqual([{ name: 'ping', line: 8, start: 8 }, { name: 'place', line: 9, start: 9 }, { name: 'show', line: 12, start: 12 }])
  })

  it('lists what it does not know', async () => {
    const { gaps, stats } = (await shop()).summary
    expect(gaps.entryCandidates.map((c) => `${c.class} ${c.method} ${c.reaches.join()}`)).toEqual(['shop::store::OrderStore forgotten DELETE orders', 'shop::store::OrderStore odd query'])
    expect(gaps.files).toEqual([])
    // Not the migration.
    expect(stats.files).toBe(6)
  })

  it('shows statements that could not be read, and calls that may matter', async () => {
    const a = await shop({ 'src/orders.rs': SHOP['src/orders.rs']?.replace('{ "ok" }', '{ crate::store::OrderStore::odd(store(), "x") }') ?? '' })
    expect(a.flow('ep:shop::orders#ping').nodes.filter((n) => n.uncertain).map((n) => `${n.label} ${n.note} ${n.sub}`)).toEqual(['query sqlNotFound query', '?.find unknownReceiver OrderStore.find'])
  })

  it('leaves the SQL files of other projects alone', async () => {
    const a = await analyzeAt(tempProject({ 'pom.xml': '<project/>', 'src/main/resources/a.sql': 'select 1', 'rust/Cargo.toml': '[package]\nname="x"', 'rust/src/lib.rs': '', 'rust/q.sql': '' }).root)
    expect(a.summary.stats.files).toBe(3)
  })
})

describe('code that runs without being called', () => {
  const files = {
    'src/lib.rs': `pub mod auth;`,
    'src/main.rs': `use axum::{middleware::{from_fn, from_fn_with_state}, routing::get, Router}; use shop::auth::{self, CurrentUser, MaybeUser, Trace};
#[tokio::main] async fn main() { sqlx::query("delete from jobs").execute(&db).await; let app = Router::new().route("/me", get(me)).route("/open", get(open)).layer(from_fn(auth::plain)).layer(from_fn_with_state(state, auth::audit)); serve(app).await }
async fn me(user: CurrentUser, _: Trace) {} async fn open(user: Option<MaybeUser>) {}`,
    'src/auth.rs': `pub struct CurrentUser(pub i64); pub struct MaybeUser(Option<i64>); pub struct Unused; pub struct Trace;
impl FromRequestParts<App> for CurrentUser { type Rejection = (); async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, ()> { MaybeUser::from_request_parts(parts, app).await } }
impl FromRequestParts<App> for MaybeUser { async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, ()> { sqlx::query("select * from sessions").fetch_one(&app.db).await } }
impl FromRequestParts<App> for Trace { async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, ()> { Ok(Trace) } }
impl FromRequest<App> for Unused { async fn from_request(r: Request) -> Result<Self, ()> { sqlx::query("select * from other").fetch_one(&db).await } }
pub async fn plain(r: Request, next: Next) -> Response { next.run(r).await }
pub async fn audit(State(app): State<App>, r: Request, next: Next) -> Response { sqlx::query("insert into audit (id) values (1)").execute(&app.db).await; next.run(r).await }`,
  }

  it('is shown on its own if it leads to data', async () => {
    const a = await analyzeAt(tempProject({ 'Cargo.toml': '[package]\nname = "shop"', ...files }).root)
    expect(a.summary.endpoints.map((e) => `${e.http} ${e.path} ${e.handler} ${e.data}`)).toEqual([
      'GET /me shop(bin).me false', 'GET /open shop(bin).open false',
      'FILTER auth.audit auth.audit true', 'FILTER CurrentUser CurrentUser.from_request_parts true', 'FILTER MaybeUser MaybeUser.from_request_parts true',
      'STARTUP shop(bin).main shop(bin).main true',
    ])
    expect(path(a, 'ep:filter:shop::auth::CurrentUser#from_request_parts')).toEqual(['endpoint FILTER CurrentUser', 'class CurrentUser.from_request_parts', 'dao MaybeUser.from_request_parts', 'sql SELECT sessions'])
    // No parameter of a handler: nothing uses it.
    expect(a.summary.gaps.entryCandidates.map((c) => c.class)).toEqual(['shop::auth::Unused'])
    // What is taken out of the request is not what the caller sends.
    expect(a.flow('ep:shop(bin)#me').nodes.map((n) => n.label)).toEqual(['GET /me', 'shop(bin).me'])
  })
})
