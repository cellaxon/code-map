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
