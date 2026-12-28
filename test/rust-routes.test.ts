import { describe, expect, it } from 'vitest'
import { routesOf, rustProgram } from './helpers/rust'
import { Routes } from '../src/core/rust/routes'
import { Texts } from '../src/core/rust/text'

const USE = 'use axum::{Router, routing::{get, post, any, on, get_service, MethodFilter}, extract::State};\nasync fn a() {} async fn b() {} async fn c() {} async fn d() {}\n'
const lib = (source: string): Record<string, string> => ({ 'src/lib.rs': USE + source })
/** Short: without the crate. */
const routes = async (source: string): Promise<string[]> => (await routesOf(lib(source))).map((r) => r.replace('app#', '')).sort()

describe('addresses', () => {
  it('come from one router', async () => {
    expect(await routes('fn main() { let app = Router::new().route("/a", get(a).post(b)).route("/:id", axum::routing::delete(c)).route("/any", any(d)).layer(TraceLayer::new()); axum::serve(listener, app.into_make_service()).await; }')).toEqual([
      'ANY /any <- d', 'DELETE /:id <- c', 'GET /a <- a', 'POST /a <- b',
    ])
  })

  it('are put together over modules and functions', async () => {
    const files = {
      'src/main.rs': `mod orders; mod admin; use axum::Router; use axum::routing::get;
const V: &str = "/v1"; async fn health() {}
fn app(state: AppState) -> Router { Router::new().route("/health", get(health)).nest("/api", api()).with_state(state) }
fn api() -> Router<AppState> { let r = Router::new().nest(V, orders::router()); let r = r.merge(admin::Admin::router()); r }
#[tokio::main] async fn main() { let app = app(state).layer(cors()); axum::serve(l, app).await.unwrap(); }`,
      'src/orders.rs': `use axum::{Router, routing};
pub fn router() -> Router<AppState> { let one = routing::get(show).put(change); Router::new().route("/", routing::get(list)).route(&format!("{}/{{id}}", BASE), one) }
const BASE: &str = "/orders"; async fn list() {} async fn show() {} async fn change() {}`,
      'src/admin.rs': 'pub struct Admin; impl Admin { pub fn router() -> axum::Router<AppState> { axum::Router::new().route("/admin", axum::routing::post(Self::act)) } async fn act() {} }',
    }
    expect((await routesOf(files)).sort()).toEqual([
      'GET /api/v1 <- app::orders#list', 'GET /api/v1/orders/{id} <- app::orders#show', 'GET /health <- app#health', 'POST /api/admin <- app::admin::Admin#act', 'PUT /api/v1/orders/{id} <- app::orders#change',
    ])
  })

  it('of a router that is put in twice, given to a function, or changed on the way', async () => {
    expect(await routes('fn api() -> Router { Router::new().route("/a", get(a)) } fn app() -> Router { let api = api(); Router::new().nest("/v1", api.clone()).nest("/v2", api) }')).toEqual(['GET /v1/a <- a', 'GET /v2/a <- a'])
    expect(await routes('fn extra(app: Router, on: bool) -> Router { app.route("/b", get(b)) } fn app() -> Router { extra(Router::new().route("/a", get(a)), true) }')).toEqual(['GET /a <- a', 'GET /b <- b'])
    expect(await routes('fn app(debug: bool) -> Router { let mut app = Router::new().route("/a", get(a)); if debug { app = app.route("/b", get(b)); } match debug { true => app.route("/c", get(c)), false => app } }')).toEqual(['GET /a <- a', 'GET /b <- b', 'GET /c <- c'])
    expect(await routes('fn build() -> (Router, State) { (Router::new().route("/a", get(a)), state) } async fn main() { let (app, state) = build(); let app = app.route("/b", get(b)); }')).toEqual(['GET /a <- a', 'GET /b <- b'])
  })

  it('are read from the routers of aide', async () => {
    expect(await routes('use aide::axum::{ApiRouter, routing::{get_with, post_with, api_get}}; fn more() -> ApiRouter<S> { ApiRouter::new().api_route("/b/{id}", get_with(b, |op| op.id("b")).post_with(c, docs)) } fn app() -> Router { ApiRouter::new().api_route("/a", get(a)).route("/d", axum::routing::delete(d)).nest_api_service("/x", more()).finish_api(&mut api) }')).toEqual([
      'DELETE /d <- d', 'GET /a <- a', 'GET /x/b/{id} <- b', 'POST /x/b/{id} <- c',
    ])
  })

  it('are read from the attributes of handlers for utoipa-axum', async () => {
    const handlers = `#[utoipa::path(get, path = "/items/{id}", responses((status = 200, body = Item)))] async fn show() {}
#[utoipa::path(method(put, patch), path = "", context_path = "/items", tag = "x")] async fn change() {}
#[cfg_attr(feature = "docs", utoipa::path(delete, path = "/items/{id}"))] async fn remove() {} async fn bare() {}`
    expect(await routes(`${handlers} fn app() -> Router { let (router, api) = OpenApiRouter::with_openapi(doc()).routes(routes!(show, remove)).nest("/v1", OpenApiRouter::new().routes(utoipa_axum::routes!(change)).routes(routes!(bare))).split_for_parts(); router.route("/a", get(a)) }`)).toEqual([
      'ANY /v1/${path} <- bare ?', 'DELETE /items/{id} <- remove', 'GET /a <- a', 'GET /items/{id} <- show', 'PATCH /v1/items <- change', 'PUT /v1/items <- change',
    ])
  })

  it('of parts that depend on how the program is built', async () => {
    expect(await routes('fn app() -> Router { Router::new().nest("/x", { #[cfg(feature = "x")] { Router::new().route("/a", get(a)) } #[cfg(not(feature = "x"))] { Router::new() } }).nest("/y", more()) } fn more() -> Router { let r = Router::new(); #[cfg(feature = "x")] { return r.route("/b", get(b)); } #[cfg(not(feature = "x"))] { r } }')).toEqual(['GET /x/a <- a', 'GET /y/b <- b'])
  })

  it('are there once if a prefix is only put before them when there is one', async () => {
    expect(await routes('fn app(at: &str) -> Router { let r = Router::new().route("/", get(a)).route("/b", get(b)); if at.is_empty() { r } else { Router::new().nest(at, r) } }')).toEqual(['GET / <- a', 'GET /b <- b'])
  })

  it('belong to the type that a general function is given', async () => {
    const source = `trait Service { const NAME: &'static str; fn more(&self) -> Router { Router::new() } }
struct One; impl Service for One { const NAME: &'static str = "one"; fn more(&self) -> Router { Router::new().route("/a", get(a)) } } struct Two; impl Service for Two { const NAME: &'static str = "two"; }
struct Three; impl Service for Three { const NAME: &'static str = "three"; fn more(&self) -> Router { Router::new().route("/b", get(b)) } }
fn of<T: Service + 'static>(service: T) -> Router { let more = service.more(); Router::new().route("/all", get(c)).merge(more) }
fn app() -> Router { Router::new().nest("/one", of(One)).nest("/two", of(Two)).nest("/three", of(Three)) }`
    expect(await routes(source)).toEqual(['GET /one/a <- a', 'GET /one/all <- c', 'GET /three/all <- c', 'GET /three/b <- b', 'GET /two/all <- c'])
  })

  it('may be constants of the type that they are asked of', async () => {
    const source = `trait Page { const PATH: &'static str; fn at() -> String { format!("/pages{}", Self::PATH) } } struct Home; impl Page for Home { const PATH: &'static str = "/home"; } struct About; impl Page for About { const PATH: &'static str = "/about"; }
trait Link { fn route() -> &'static str; } impl<T: Page> Link for T { fn route() -> &'static str { T::PATH } }
fn app() -> Router { Router::new().route(Home::PATH, get(a)).route(&Home::at(), get(b)).route(About::route(), get(c)) }`
    expect(await routes(source)).toEqual(['GET /about <- c', 'GET /home <- a', 'GET /pages/home <- b'])
  })

  it('of several servers and of what nobody uses', async () => {
    expect(await routes('async fn main() { let one = Router::new().route("/a", get(a)); let two = Router::new().route("/b", get(b)); serve(one); serve(two); } pub fn left_over() -> Router { Router::new().route("/c", get(c)) }')).toEqual(['GET /a <- a', 'GET /b <- b', 'GET /c <- c'])
  })

  it('that are not known say so', async () => {
    expect(await routes('fn app(at: &str) -> Router { Router::new().route(at, get(a)).route(&format!("/x/{at}"), get(b)).route(crate::X, get(c)) }')).toEqual(['GET /${crate::X} <- c ?', 'GET /${path} <- a ?', 'GET /x/${at} <- b ?'])
  })

  it('may be answered by something else than a plain function', async () => {
    expect(await routes('fn app() -> Router { let index = get(|| async { "x" }); Router::new().route("/", index).route("/f", on(MethodFilter::GET.or(MethodFilter::POST), a)).route("/l", get(b.layer(x()))).route("/w", get(wrap(c))).fallback(d).route_service("/s", ServeDir::new("x")) }')).toEqual([
      'ANY /* <- d', 'GET / <- app::{closure}', 'GET /f <- a', 'GET /l <- b', 'GET /w <- c', 'POST /f <- a',
    ])
    const { program, resolver } = await rustProgram(lib('fn app() -> Router { Router::new().route("/m", get(metrics_lib::render)) }'))
    const found = new Routes(program, resolver, new Texts(program, resolver))
    expect([found.find().map((e) => e.method.id), found.unknown.map((f) => f.name)]).toEqual([['app#app::metrics_lib::render'], ['render']])
  })
})

it('gives an endpoint the ID of its function, with the address only where that is not enough', async () => {
  const { program, resolver } = await rustProgram(lib('fn app() -> Router { Router::new().route("/a", get(a)).route("/b", get(b)).route("/b2", get(b)) }'))
  expect(new Routes(program, resolver, new Texts(program, resolver)).find().map((e) => e.id)).toEqual(['ep:app#a', 'ep:app#b GET /b', 'ep:app#b GET /b2'])
})

it('manages a router of a thousand addresses', async () => {
  const chain = Array.from({ length: 1000 }, (_, i) => `.route("/r${i}", get(a))`).join('\n')
  expect(await routes(`fn app() -> Router { Router::new()${chain} }`)).toHaveLength(1000)
})
