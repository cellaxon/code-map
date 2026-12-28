import { beforeAll, describe, expect, it } from 'vitest'
import type { Parser } from 'web-tree-sitter'
import { readCargo } from '../src/core/rust/cargo'
import { extractRust } from '../src/core/rust/extract'
import { asArguments } from '../src/core/rust/macro-text'
import type { Expr, FunctionData } from '../src/core/rust/model'
import { createRustParser } from '../src/core/rust/syntax'
import { wasmDir } from './helpers/project'

let parser: Parser
beforeAll(async () => {
  parser = await createRustParser(wasmDir)
})
const read = (source: string) => extractRust(parser, 'src/lib.rs', source)
const bodyOf = (body: string, params = 'p: Foo'): FunctionData => read(`async fn run(${params}) { ${body} }`).modules[0]?.functions.find((f) => f.name === 'run') as FunctionData
const callsOf = (f: FunctionData): string[] => f.calls.map((c) => `${c.ref ? '&' : ''}${c.path ?? `.${c.name}`}${c.macro ? '!' : ''}`)
/** An expression as text, with variables followed to where they come from. */
function show(f: FunctionData, e: Expr | undefined): string {
  if (!e) return '-'
  switch (e.k) {
    case 'local': {
      const l = f.locals[e.i]
      return l?.init ? show(f, l.init) : `${l?.name}:${l?.type?.name}`
    }
    case 'call': {
      const c = f.calls[e.i]
      return `${c?.on ? `${show(f, c.on)}.` : ''}${c?.path ?? c?.name}()`
    }
    case 'field':
      return `${show(f, e.of)}.${e.name}`
    case 'part':
      return `${show(f, e.of)}|${e.name}.${e.at}`
    case 'try':
      return `${show(f, e.of)}?`
    case 'given':
      return `(${show(f, { k: 'call', i: e.call })} gives ${e.arg}.${e.at})`
    case 'elem':
      return `${show(f, e.of)}[]`
    case 'text':
      return JSON.stringify(e.text)
    case 'join':
    case 'either':
    case 'tuple':
      return `${e.k}(${e.of.map((x) => show(f, x)).join(', ')})`
    case 'path':
      return e.path
    case 'type':
      return `<${e.type.name}>`
    default:
      return e.k
  }
}
const variable = (f: FunctionData, name: string): string => {
  const i = f.locals.findLastIndex((l) => l.name === name)
  return show(f, { k: 'local', i })
}

describe('declarations', () => {
  it('reads types, functions and impls with their lines', () => {
    const data = read(`use std::{sync::Arc, fmt::{self, Display as Show}};
pub use super::model::*;

#[derive(Debug, sqlx::FromRow)]
pub struct Order { pub id: i64, lines: Vec<Line> }
struct Wrapper(pub Arc<dyn Store + Send>, u8);
enum Shape { Dot, Round { size: u8 }, Pair(A, B) }
type Outcome<T> = Result<T, Error>;
const TABLE: &str = "orders";
#[async_trait]
pub trait Store: Base + Send { type Key; async fn find(&self, id: i64) -> Outcome<Order>; }

impl<T: Base> Store for Pg<T> where T: Other {
    type Key = i64;
    const NAME: &'static str = "pg";
    #[instrument(skip(self))]
    async fn find(&self, id: i64) -> Outcome<Order> { todo!() }
}
`)
    const [m] = data.modules
    expect(m?.uses).toEqual(new Map([['Arc', 'std::sync::Arc'], ['fmt', 'std::fmt'], ['Show', 'std::fmt::Display']]))
    expect(m?.globs).toEqual(['super::model'])
    expect(m?.items.map((i) => `${i.kind} ${i.name}:${i.line}`)).toEqual(['struct Order:5', 'struct Wrapper:6', 'enum Shape:7', 'type Outcome:8', 'const TABLE:9', 'trait Store:11'])
    expect(m?.items[0]).toMatchObject({ fields: new Map([['id', { name: 'i64' }], ['lines', { name: 'Vec', args: [{ name: 'Line' }] }]]), derives: ['Debug', 'FromRow'] })
    expect(m?.items[1]?.fields?.get('0')).toEqual({ name: 'Arc', args: [{ name: 'Store', dyn: true }] })
    expect(m?.items[2]?.variants).toEqual(new Map([['Dot', new Map()], ['Round', new Map([['size', { name: 'u8' }]])], ['Pair', new Map([['0', { name: 'A' }], ['1', { name: 'B' }]])]]))
    expect(m?.items[4]?.value).toEqual({ k: 'text', text: 'orders' })
    expect(m?.items[5]).toMatchObject({ supers: [{ name: 'Base' }], functions: [{ name: 'find', method: true, hasBody: false }] })
    expect(m?.impls[0]).toMatchObject({
      type: { name: 'Pg', args: [{ name: 'T' }] },
      trait: { name: 'Store' },
      bounds: new Map([['T', [{ name: 'Base' }, { name: 'Other' }]]]),
      types: new Map([['Key', { name: 'i64' }]]),
      consts: [{ name: 'NAME' }],
      functions: [{ name: 'find', line: 17, start: 16, endLine: 17, hasBody: true, params: [{ name: 'i64' }], ret: { name: 'Outcome' }, attributes: ['instrument'] }],
    })
  })

  it('keeps modules of a file apart and leaves tests out', () => {
    const data = read(`mod web; #[cfg(test)] mod checks; #[cfg(not(test))] mod live;
mod inner { pub fn a() {} mod deep { fn b() {} } }
#[cfg(test)] mod tests { fn no() {} }
#[test] fn no() {}
#[tokio::test] async fn no2() {}
#[sqlx::test] async fn no3() {}
fn yes() {}`)
    expect(data.modules.map((m) => `${m.path}: ${m.functions.map((f) => f.name).join()}`).sort()).toEqual([': yes', 'inner: a', 'inner::deep: b'])
    expect(data.modules[0]?.items.map((i) => i.name)).toEqual(['web', 'live', 'inner'])
    expect(data.testModules).toEqual(['checks'])
    expect(read('#![cfg(test)]\nfn no() {}').modules).toEqual([])
  })

  it('gives plain data', () => {
    const data = read(`fn a(State(s): State<App>) { let x = s.find(|y| y.go())?; format!("{x}"); }`)
    expect(structuredClone(data)).toStrictEqual(data)
  })
})

describe('function bodies', () => {
  it('follows variables through patterns', () => {
    const f = bodyOf(`
      let (a, b) = p.both().await?;
      if let Some(row) = p.find(1).await? { row.show(); }
      for item in &p.items { item.go(); }
      match p.kind() { Kind::Round { size, .. } => size.x(), Kind::Pair(_, y) | Kind::Other(y) => y.z(), k @ Kind::Dot => k.w() }
      let Order { id, line: l } = p.order;
    `)
    expect(variable(f, 'b')).toBe('p:Foo.both()?.1')
    expect(variable(f, 'row')).toBe('p:Foo.find()?|Some.0')
    expect(variable(f, 'item')).toBe('p:Foo.items[]')
    expect(variable(f, 'size')).toBe('p:Foo.kind()|Kind::Round.size')
    expect(variable(f, 'y')).toBe('p:Foo.kind()|Kind::Pair.1')
    expect(variable(f, 'l')).toBe('p:Foo.order|Order.line')
  })

  it('takes parameters apart and gives closures what the object holds', () => {
    const f = bodyOf('s.list().iter().map(|(k, v)| v.go()); s.sum(0, |x: Bar| x.go()); s.all().map_err(|e| e.go())', 'State(s): State<App>, Path((id, n)): Path<(i64, String)>')
    expect(f.params.map((t) => t.name)).toEqual(['State', 'Path'])
    expect(variable(f, 's')).toBe(':State|State.0')
    expect(variable(f, 'n')).toBe(':Path|Path.0.1')
    expect(variable(f, 'v')).toBe('(:State|State.0.list().iter().map() gives 0.0).1')
    expect(f.locals.find((l) => l.name === 'x')?.type).toEqual({ name: 'Bar' })
    expect(variable(f, 'e')).toBe('(:State|State.0.all().map_err() gives 0.0)')
  })

  it('tells variables of the same name apart, and values that were assigned later', () => {
    const f = bodyOf('let x = a(); { let x = b(); x.one(); } x.two(); let mut r = first(); r = r.more(); if p.is() { r = r.extra(); } r.end();')
    const on = (name: string): string => show(f, f.calls.find((c) => c.name === name)?.on)
    expect([on('one'), on('two')]).toEqual(['b()', 'a()'])
    expect(on('extra')).toBe('first().more()')
    expect(on('end')).toBe('either(first().more().extra(), first().more())')
  })

  it('notes functions that are handed on', () => {
    const f = bodyOf('p.list().map(convert); run_all(jobs::clean, Kind::new, Kind::A, LIMIT); let g = p; g(1);')
    expect(callsOf(f)).toEqual(['.list', '&convert', '.map', '&jobs::clean', '&Kind::new', 'run_all'])
  })

  it('knows what is declared inside', () => {
    const f = bodyOf('use crate::db::{self, load as get_it}; struct Row { id: i64 } const SQL: &str = "x"; fn help() {} let r: Row = get_it(SQL); db::save(); help();')
    expect(callsOf(f)).toEqual(['crate::db::load', 'crate::db::save', 'self::run::help'])
    expect(f.locals.find((l) => l.name === 'r')?.type).toEqual({ name: 'self::run::Row' })
    expect(show(f, f.calls[0]?.args[0])).toBe('self::run::SQL')
    expect(read('fn run() { fn help() {} struct Row; }').modules[0]).toMatchObject({ functions: [{ name: 'run::help' }, { name: 'run' }], items: [{ name: 'run::Row' }] })
  })

  it('makes a function of a closure that handles requests', () => {
    const m = read(`fn router() -> Router { let n = 1; Router::new().route("/a", get(|| async { ping() }).post(move |State(s): State<App>| async move { s.save(n) })) }`).modules[0]
    expect(m?.functions.map((f) => `${f.name}: ${callsOf(f).join()}`)).toEqual([
      'router::{closure}: ping',
      'router::{closure#2}: .save',
      'router: Router::new,&self::router::{closure},get,&self::router::{closure#2},.post,.route',
    ])
  })

  it('leaves a closure where it is when its function only has the name of a route', () => {
    const m = read('fn run(s: &S) { let get_it = s.lines().iter().any(|l| check(l)); s.map.get(|k| two(k)); let r = get(list); r.layer(x).post(|| async { three() }); }').modules[0]
    expect(m?.functions.map((f) => `${f.name}: ${callsOf(f).join()}`)).toEqual(['run::{closure}: three', 'run: .lines,.iter,check,.any,two,.get,&list,get,&x,.layer,&self::run::{closure},.post'])
  })

  it('reads paths with types in them', () => {
    const f = bodyOf('Vec::<u8>::with(1); <Pg as Store>::open(2); Self::make(3); p.rows::<Order>(4); load::<A, B>(5);')
    expect(callsOf(f)).toEqual(['Vec::with', 'Pg::open', 'Self::make', '.rows', 'load'])
    expect(f.calls.map((c) => c.types?.map((t) => t.name).join())).toEqual([undefined, undefined, undefined, 'Order', 'A,B'])
  })
})

describe('text', () => {
  const sql = (body: string): string => {
    const f = bodyOf(body)
    return show(f, f.calls.find((c) => c.name === 'query')?.args[0])
  }
  it('is put together from what is known', () => {
    expect(sql('query("a \\\n     b\\t\\"c\\"")')).toBe(JSON.stringify('a b\t"c"'))
    expect(sql('query(r#"select "x""#)')).toBe(JSON.stringify('select "x"'))
    expect(sql('let t = "orders"; query(&format!("select {{}} {} from {t} where {}", COLS, 1 + n()))')).toBe('join("select ", "{", "}", " ", COLS, " from ", "orders", " where ", join(<i32>, n()))')
    expect(sql('query(concat!("a", "b"))')).toBe('join("a", "b")')
    expect(sql('query(&("a".to_string() + "b"))')).toBe('join("a".to_string(), "b")')
    expect(sql('query(include_str!("x.sql"))')).toBe('file')
    expect(sql('query(if p.x { "a" } else { "b" })')).toBe('either("a", "b")')
  })

  it('may grow afterwards', () => {
    const f = bodyOf('let mut q = String::from("a"); q.push_str(" b"); if p.x { q += " c"; } write!(q, " {}", D).unwrap(); query(&q);')
    expect(f.locals.find((l) => l.name === 'q')?.more?.map((e) => show(f, e))).toEqual(['" b"', '" c"', 'join(" ", D)'])
  })
})

describe('macros', () => {
  it('are read as arguments, on the right lines', () => {
    const f = bodyOf(`
      info!(user = %p.name(), ?p, "x {}", p.count());
      Json(json!({ "a": p.one(), "b": { c: [p.two(), { "d": p.three() }] }, (p.key()): p.four(), }));
      sqlx::query_as!(Order, "select 1",
        p.id())
        .fetch_one(&p).await?;
      let (a, b) = tokio::try_join!(p.five(), p.six())?;
      tokio::select! { _ = p.seven() => { p.eight(); } x = p.nine() => p.ten(), }
      let v = vec![p.eleven(); 3];
    `)
    expect(callsOf(f).filter((c) => c !== 'Json')).toEqual(['.name', '.count', '.one', '.two', '.three', '.four', '.id', 'sqlx::query_as!', '.fetch_one', '.five', '.six', '.seven', '.eight', '.nine', '.ten', '.eleven'])
    const lines = Object.fromEntries(f.calls.map((c) => [c.name, c.line]))
    expect(lines).toMatchObject({ name: 2, four: 3, id: 5, query_as: 4, fetch_one: 6, eight: 8, eleven: 9 })
    expect(f.calls.find((c) => c.macro)).toMatchObject({ types: [{ name: 'Order' }], args: [{ k: 'text', text: 'select 1' }, { k: 'call' }] })
    expect(variable(f, 'b')).toBe('tuple(p:Foo.five()?, p:Foo.six()?)?.1')
    expect(variable(f, 'v')).toBe('list')
  })

  it('that hold statements are read as such, and others not at all', () => {
    expect(callsOf(bodyOf('cfg_if! { if #[cfg(unix)] { a(); } } my_macro! { let x = b(); x.go(); } rules! { << a() >> $ } matches!(p.x(), Some(1..=2) | None); println!("()");'))).toEqual(['b', '.go', '.x'])
  })

  it('declare constants', () => {
    expect(read('lazy_static! {\n  static ref POOL: Arc<Pool> = Arc::new(open());\n}').modules[0]?.items).toEqual([{ kind: 'const', name: 'POOL', line: 2, type: { name: 'Arc', args: [{ name: 'Pool' }] } }])
  })

  it('keeps strings, characters and lines as they are', () => {
    expect(asArguments('x', `"a => ;", ';', 'a, b => c;\n// d;\n[e; 2]`)).toBe(`"a => ;", ';', 'a, b , c,\n// d;\n[e; 2]`)
    expect(asArguments('json', `{\n"a{": f({ b }), "c": x["d"]\n}`)).toBe('(\n f({ b }),  x["d"]\n)')
  })
})

describe('Cargo.toml', () => {
  it('gives names and places', () => {
    const text = `[workspace]
members = ["a"]
[package]
name = "my-app" # not "this"
version.workspace = true
[lib]
name = "app_core"
path = "lib/main.rs"
[[bin]]
name = "tool"
path = "tools/x.rs"
[[test]]
name = "all"
path = "src/tests/mod.rs"
[dependencies]
db = { package = "my-db", path = "../db" }
serde = { version = "1", features = ["derive"] }
[dependencies.web]
package = "my-web"`
    expect(readCargo('crates/app/Cargo.toml', text)).toEqual({
      dir: 'crates/app',
      name: 'my_app',
      lib: { name: 'app_core', path: 'lib/main.rs' },
      bins: [{ name: 'tool', path: 'tools/x.rs' }],
      others: ['src/tests/mod.rs'],
      renamed: new Map([['db', 'my_db'], ['web', 'my_web']]),
    })
    expect(readCargo('Cargo.toml', '[workspace]\nmembers = ["a"]')).toBeNull()
  })
})
