import { describe, expect, it } from 'vitest'
import { rustProgram } from './helpers/rust'

/** What the calls of a function lead to: IDs, "?" for an unknown receiver, or the path of something of a library. */
async function callsOf(files: Record<string, string> | string, id: string): Promise<string[]> {
  const { program, resolver } = await rustProgram(typeof files === 'string' ? { 'src/lib.rs': files } : files)
  const f = program.functionById.get(id)
  if (!f) throw new Error(`no ${id} in ${[...program.functionById.keys()].join(' ')}`)
  return resolver.calls(f).flatMap((c) => (c.targets.length ? [`${c.targets.map((t) => t.id).join(' | ')}${c.doubt ? ` (${c.doubt})` : ''}${c.noImpl ? ' (none)' : ''}`] : c.unknownReceiver ? [`?.${c.name}`] : []))
}

describe('crates and modules', () => {
  it('finds functions through modules, use, aliases and re-exports', async () => {
    const files = {
      'Cargo.toml': '[workspace]\nmembers = ["crates/*"]',
      'crates/web/Cargo.toml': '[package]\nname = "my-web"\n[dependencies]\ndb = { package = "my-db", path = "../db" }',
      'crates/web/src/main.rs': 'mod api; mod util; use util::*; use db::orders as store;\nfn main() { api::list(); store::all(); db::ping(); helper(); crate::api::v1::one(); my_web_none(); }',
      'crates/web/src/api/mod.rs': 'pub mod v1; use super::util::{self, helper as h};\npub fn list() { self::v1::one(); h(); util::other(); super::main(); }',
      'crates/web/src/api/v1.rs': 'pub fn one() {}',
      'crates/web/src/util.rs': 'pub fn helper() {} pub fn other() {}',
      'crates/db/Cargo.toml': '[package]\nname = "my-db"',
      'crates/db/src/lib.rs': 'pub mod orders; pub use orders::check as ping;',
      'crates/db/src/orders.rs': 'pub fn all() {} pub fn check() {}',
    }
    expect(await callsOf(files, 'my_web#main')).toEqual(['my_web::api#list', 'my_db::orders#all', 'my_db::orders#check', 'my_web::util#helper', 'my_web::api::v1#one'])
    expect(await callsOf(files, 'my_web::api#list')).toEqual(['my_web::api::v1#one', 'my_web::util#helper', 'my_web::util#other', 'my_web#main'])
  })

  it('finds names through modules that bring in each other', async () => {
    const files = {
      'src/lib.rs': 'mod a; mod b; mod c; mod shape; pub use a::*; pub use b::*; pub use c::*; use shape::Shape::*;\nfn start() { one(); two(); three(); nowhere(); take(Round); deep::four(); }\nfn take(s: shape::Shape) {}',
      'src/a.rs': 'use super::*; use crate::b::*; pub fn one() { two(); three(); }',
      'src/b.rs': 'use super::*; use crate::c::*; use crate::a::*; pub fn two() { one(); three(); }',
      'src/c.rs': 'use super::*; use crate::a::*; use crate::b::*; pub fn three() { one(); two(); }  pub mod deep { use super::*; pub fn four() { one(); } }',
      'src/shape.rs': 'pub enum Shape { Round }',
    }
    expect(await callsOf(files, 'app#start')).toEqual(['app::a#one', 'app::b#two', 'app::c#three', 'app#take', 'app::c::deep#four'])
    expect(await callsOf(files, 'app::a#one')).toEqual(['app::b#two', 'app::c#three'])
    expect(await callsOf(files, 'app::c::deep#four')).toEqual(['app::a#one'])
  })

  it('finds names of a whole crate that is brought in', async () => {
    const files = {
      'web/Cargo.toml': '[package]\nname = "web"\n[dependencies]\nstore = { package = "my-store", path = "../store" }',
      'web/src/lib.rs': 'mod http; use http::*; use store::*; fn start() { list(); send(); Mailer.post(); }',
      'web/src/http.rs': 'pub use my_mail::*;',
      'store/Cargo.toml': '[package]\nname = "my-store"',
      'store/src/lib.rs': 'pub fn list() {}',
      'mail/Cargo.toml': '[package]\nname = "my-mail"',
      'mail/src/lib.rs': 'pub fn send() {} pub struct Mailer; impl Mailer { pub fn post(&self) {} }',
    }
    expect(await callsOf(files, 'web#start')).toEqual(['my_store#list', 'my_mail#send', 'my_mail::Mailer#post'])
  })

  it('tells a module from a function of the same name', async () => {
    const files = { 'src/lib.rs': 'mod orders; use orders::{list, show}; fn start() { list(); show::other(); wrap(show); }  fn wrap<T>(t: T) {}', 'src/orders.rs': 'mod list; pub mod show; pub use self::{list::handler as list, show::handler as show};', 'src/orders/list.rs': 'pub fn handler() {}', 'src/orders/show.rs': 'pub fn handler() {} pub fn other() {}' }
    expect(await callsOf(files, 'app#start')).toEqual(['app::orders::list#handler', 'app::orders::show#other', 'app::orders::show#handler', 'app#wrap'])
  })

  it('is not held up by a module that brings in all of many others', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `m${i}`)
    const files = Object.fromEntries(names.map((n) => [`src/${n}.rs`, `pub fn of_${n}() {}`]))
    const lib = `${names.map((n) => `mod ${n}; pub use ${n}::*;`).join(' ')} struct A; impl Default for A { fn default() -> Self { missing(); lost::missing(); of_m11(); A } }`
    const started = performance.now()
    expect(await callsOf({ 'src/lib.rs': lib, ...files }, 'app::A#default')).toEqual(['app::m11#of_m11'])
    expect(performance.now() - started).toBeLessThan(5000)
  })

  it('keeps a library and the programs beside it apart', async () => {
    const files = {
      'src/lib.rs': 'pub mod jobs; pub fn run() {}',
      'src/main.rs': 'mod cli; fn main() { app::run(); cli::parse(); }',
      'src/cli.rs': 'pub fn parse() { crate::main(); }',
      'src/jobs.rs': 'pub fn a() { crate::run(); }',
      'src/bin/tool.rs': 'fn main() { app::jobs::a(); }',
      'build.rs': 'fn main() {}',
      'src/tests_only.rs': 'fn x() {}',
    }
    const { program } = await rustProgram(files)
    expect([...program.modules.keys()].sort()).toEqual(['app', 'app(bin)', 'app(bin)::cli', 'app(tool)', 'app::jobs', 'app::tests_only'])
    expect(await callsOf(files, 'app(bin)#main')).toEqual(['app#run', 'app(bin)::cli#parse'])
    expect(await callsOf(files, 'app(bin)::cli#parse')).toEqual(['app(bin)#main'])
    expect(await callsOf(files, 'app(tool)#main')).toEqual(['app::jobs#a'])
  })

  it('leaves out modules that are only for tests', async () => {
    const { program } = await rustProgram({ 'src/lib.rs': '#[cfg(test)] mod checks; mod a;', 'src/checks.rs': 'mod deep;', 'src/checks/deep.rs': '', 'src/a.rs': '#[cfg(test)] mod t;', 'src/a/t.rs': '', 'src/a/u.rs': '' })
    expect([...program.modules.keys()].sort()).toEqual(['app', 'app::a', 'app::a::u'])
  })

  it('reads a folder without a Cargo.toml as one crate', async () => {
    const { program } = await rustProgram({ 'x/Cargo.toml': '[workspace]', 'shop/src/main.rs': 'mod a;', 'shop/src/a.rs': 'fn f() {}' })
    expect([...program.functionById.keys()]).toEqual(['shop::a#f'])
  })
})

describe('IDs', () => {
  it('name the trait only where a type has several functions of one name', async () => {
    const { program } = await rustProgram({
      'src/lib.rs': `struct A; impl A { fn new() {} } impl Display for A { fn fmt(&self) {} } impl fmt::Debug for A { fn fmt(&self) {} } impl Run for A { fn run(&self) {} }
impl From<X> for A { fn from(x: X) {} } impl From<Y> for A { fn from(y: Y) {} } #[cfg(unix)] fn os() {} #[cfg(windows)] fn os() {} impl Extra for sqlx::PgPool { fn more(&self) {} }`,
    })
    expect([...program.functionById.keys()].sort()).toEqual(['app#os', 'app#os@2', 'app::A#fmt@Debug', 'app::A#fmt@Display', 'app::A#from@From<X>', 'app::A#from@From<Y>', 'app::A#new', 'app::A#run', 'app::PgPool#more'])
  })
})

describe('calls on a value', () => {
  const types = `use std::sync::Arc; use std::collections::HashMap;
pub struct App { pub orders: Arc<Orders>, pub all: Vec<Item>, by: HashMap<i64, Item>, pair: (i64, Item) }
#[derive(Clone)] pub struct Orders { inner: Inner }
pub struct Item(pub Inner); pub struct Inner; pub enum Kind { One(Item), Two { of: Item } }
impl Inner { pub fn go(&self) {} pub fn next_one(&self) -> Option<Inner> { None } }
impl Item { pub fn new() -> Self { Self(Inner) } pub fn go(&self) {} pub fn inner(self) -> Inner { self.0 } }
impl Orders { pub async fn find(&self, id: i64) -> Result<Item> { todo!() } pub fn list(&self) -> Outcome<Vec<Item>> { todo!() } }
impl App { pub fn go(&self) {} }
type Outcome<T> = anyhow::Result<T>;
const GLOBAL: Item = Item(Inner);
`
  const run = (body: string, params = 'app: &App'): Promise<string[]> => callsOf(`${types}\nasync fn run(${params}) { ${body} }`, 'app#run').then((c) => c.map((x) => x.replaceAll('app::', '')))

  it('follows fields, pointers, results and patterns', async () => {
    expect(await run('app.orders.clone().find(1).await?.go();')).toEqual(['Orders#find', 'Item#go'])
    expect(await run('app.pair.1.go(); app.all[0].go(); app.orders.inner.go(); GLOBAL.go(); Item::new().inner().go();')).toEqual(['Item#go', 'Item#go', 'Inner#go', 'Item#go', 'Item#new', 'Item#inner', 'Inner#go'])
    expect(await run('if let Ok(list) = app.orders.list() { for Item(x) in list { x.go(); } }')).toEqual(['Orders#list', 'Inner#go'])
    expect(await run('match kind { Kind::One(a) => a.go(), Kind::Two { of } => of.go() }', 'kind: Kind')).toEqual(['Item#go', 'Item#go'])
    expect(await run('let App { orders, .. } = app; orders.list();')).toEqual(['Orders#list'])
    expect(await run('app.0.go(); s.go();', 'State(s): State<Arc<App>>, app: axum::Extension<App>')).toEqual(['App#go', 'App#go'])
  })

  it('knows enough of the standard library to get through it', async () => {
    expect(await run('app.all.iter().filter(|x| x.go()).map(|x| x.inner()).for_each(|i| i.go());')).toEqual(['Item#go', 'Item#inner', 'Inner#go'])
    expect(await run('app.by.get(&1).map(|x| x.go()); for (_, v) in &app.by { v.go(); } app.by.values().next().unwrap().go();')).toEqual(['Item#go', 'Item#go', 'Item#go'])
    expect(await run('let v = app.all.iter().enumerate().collect::<Vec<_>>(); v[0].1.go();')).toEqual(['Item#go'])
    expect(await run('let m = Arc::new(Mutex::new(Item::new())); m.lock().unwrap().go(); tokio::spawn(async move { m.lock().await.go() });')).toEqual(['Item#new', 'Item#go', 'Item#go'])
    expect(await run('let (a, b) = tokio::try_join!(app.orders.find(1), app.orders.list())?; a.go(); b.iter().for_each(|x| x.go());')).toEqual(['Orders#find', 'Orders#list', 'Item#go', 'Item#go'])
    expect(await run('let row = sqlx::query_as::<_, Item>("x").bind(1).fetch_optional(&db).await?.ok_or(1)?; row.go(); let all = sqlx::query_as!(Item, "x").fetch_all(&db).await?; all[0].go();')).toEqual(['Item#go', 'Item#go'])
  })

  it('takes the types of closures from the function that gets them', async () => {
    expect(await callsOf(`${types} fn each<F: Fn(&Item, i32) -> bool>(f: F) {} fn other(f: impl FnOnce(Inner)) {} fn run() { each(|x, _| x.go()); other(|i| i.go()); }`, 'app#run')).toEqual(['app::Item#go', 'app#each', 'app::Inner#go', 'app#other'])
  })

  it('counts functions that are handed on, but not the ones given to a router', async () => {
    expect(await callsOf(`${types} fn one(x: &Item) {} fn page() {} fn run(app: App) { app.all.iter().for_each(one); app.all.iter().map(Item::go); Router::new().route("/", get(page)).layer(from_fn(page)); }`, 'app#run')).toEqual(['app#one', 'app::Item#go', 'app#page', 'app#page'])
    // Not the "any" of a router.
    expect(await callsOf(`${types} fn is_open(x: &Item) -> bool { true } fn run(app: App) { app.all.iter().any(is_open); }`, 'app#run')).toEqual(['app#is_open'])
  })

  it('says so only if the receiver is not known', async () => {
    expect(await run('x.go(); lib::thing().go(); app.name().go(); app.missing.go(); serde_json::from_str::<Item>("")?.go();', 'x: impl Any, app: App')).toEqual(['?.go', '?.go', '?.go', 'Item#go'])
  })

  it('takes a value out of what a library wraps it in, whatever the project adds to that', async () => {
    const more = `trait Named { fn name(&self) -> String; } impl<T> Named for State<T> { fn name(&self) -> String { todo!() } } impl<T> Named for Json<T> { fn name(&self) -> String { todo!() } }`
    expect(await callsOf(`${types} ${more} fn run(state: State<Arc<App>>, Json(item): Json<Item>) { state.0.orders.list(); item.go(); state.name(); }`, 'app#run')).toEqual(['app::Orders#list', 'app::Item#go', 'app::State#name'])
  })

  it('is not misled by a variable that is called raw', async () => {
    expect(await run('let raw = Item::new(); show(&raw); raw.go(); take(&raw const app);')).toEqual(['Item#new', 'Item#go'])
  })

  it('takes a function that is not written for one that a derive has added', async () => {
    const more = '#[derive(Clone, Builder)] struct Made { x: i64 } impl Made { fn go(&self) {} }'
    expect(await callsOf(`${more} fn run() { Made::builder().x(1).build().go(); }`, 'app#run')).toEqual(['app::Made#go'])
  })

  it('looks through Deref and extension traits', async () => {
    const source = `struct Pool(Inner); struct Inner; impl Inner { fn go(&self) {} } impl std::ops::Deref for Pool { type Target = Inner; fn deref(&self) -> &Inner { &self.0 } }
trait Extra<T> { fn or_none(self) -> Result<T>; } impl<T, E> Extra<T> for Result<T, E> { fn or_none(self) -> Result<T> { todo!() } }
fn open() -> Result<Pool> { todo!() } fn run() { open().or_none().unwrap().go(); sqlx::query("x").execute(&db).await.or_none(); }`
    expect(await callsOf(source, 'app#run')).toEqual(['app#open', 'app::Result#or_none', 'app::Inner#go', 'app::Result#or_none'])
  })
})

describe('traits', () => {
  const source = (more: string): string => `use std::sync::Arc;
pub trait Store: Base { fn find(&self); fn twice(&self) { self.find(); } } pub trait Base { fn close(&self) {} }
pub struct Pg; impl Store for Pg { fn find(&self) {} } impl Base for Pg {}
struct Service { store: Arc<dyn Store> } struct Of<S> { store: S }
impl Service { fn run(&self) { self.store.find(); self.store.twice(); self.store.close(); } }
impl<S: Store + Clone> Of<S> { fn run(&self) { self.store.find(); S::find(&self.store); Store::find(&self.store); } }
fn plain<T>(t: T) where T: Store { t.find(); } fn any(t: &dyn Store) { t.find(); }
fn sure(p: Pg) { p.find(); p.twice(); Pg::find(&p); Store::find(&p); }
${more}`

  it('lead to the one type that has them', async () => {
    for (const [id, calls] of Object.entries({
      'app::Service#run': ['app::Pg#find', 'app::Store#twice', 'app::Base#close'],
      'app::Of#run': ['app::Pg#find', 'app::Pg#find', 'app::Pg#find'],
      'app#plain': ['app::Pg#find'],
      'app#any': ['app::Pg#find'],
      'app#sure': ['app::Pg#find', 'app::Store#twice', 'app::Pg#find', 'app::Pg#find'],
      'app::Store#twice': ['app::Pg#find'],
    }))
      expect(await callsOf(source(''), id), id).toEqual(calls)
  })

  it('lead to each of several, with the field that decides', async () => {
    const files = { 'src/lib.rs': source('struct Mem; impl Store for Mem { fn find(&self) {} fn twice(&self) {} }') }
    expect(await callsOf(files, 'app::Service#run')).toEqual(['app::Pg#find | app::Mem#find (multipleImpl)', 'app::Store#twice | app::Mem#twice (multipleImpl)', 'app::Base#close'])
    expect(await callsOf(files, 'app#sure')).toEqual(['app::Pg#find', 'app::Store#twice', 'app::Pg#find', 'app::Pg#find'])
    const { program, resolver } = await rustProgram(files)
    const [find] = resolver.calls(program.functionById.get('app::Service#run') as never)
    expect([find?.choice?.key, [...(find?.choice?.methods ?? [])].map(([o]) => o.id)]).toEqual(['app::Service.store', ['app::Pg', 'app::Mem']])
  })

  it('may have nothing behind them', async () => {
    expect(await callsOf('trait Far { fn go(&self); } fn run(f: &dyn Far) { f.go(); }', 'app#run')).toEqual(['app::Far#go (none)'])
  })
})
