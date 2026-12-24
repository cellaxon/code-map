import { expect, it } from 'vitest'
import { fill } from '../src/shared/messages'
import { analyzeAt, tempProject } from './helpers/project'

const listed = async (files: Record<string, string>): Promise<string[]> => {
  const { summary } = await analyzeAt(tempProject(files).root)
  return summary.endpoints.map((e) => `${e.path}${e.pathLiteral ? '' : ' ?'}`)
}

it('puts the text of constants into paths', async () => {
  const java = `package a;
import static b.Paths.ITEMS;
import static b.Paths.Nested.*;
import b.Paths;
@RestController @RequestMapping(Paths.ROOT)
class C extends Base {
  static final String OWN = "/own";
  @GetMapping(OWN) void own() {}
  @GetMapping({INHERITED, Paths.ROOT + "/twice"}) void inherited() {}
  @GetMapping(path = ITEMS + "/{id}") void imported() {}
  @GetMapping(DEEP) void star() {}
  @GetMapping(b.Paths.ITEMS + /* named in full */ "/full") void comment() {}
  @GetMapping(b.Paths.ITEMS + "/" + "full") void full() {}
}`
  const files = {
    'src/a/C.java': java,
    'src/a/Base.java': 'package a; class Base { protected static final String INHERITED = "/inherited"; }',
    'src/b/Paths.java': 'package b; public interface Paths { String VERSION = "/v1"; String ROOT = "/api" + VERSION; String ITEMS = "/items"; class Nested { public static final String DEEP = ITEMS + "/deep"; } }',
  }
  expect(await listed(files)).toEqual(['/api/v1/api/v1/twice', '/api/v1/full ?', '/api/v1/inherited', '/api/v1/items/{id}', '/api/v1/items/deep', '/api/v1/items/full', '/api/v1/own'])
})

it('leaves what it cannot know as it is written', async () => {
  const java = `package a;
@RestController
class C {
  static final String LOOP = POOL;
  static final String POOL = LOOP;
  static String changing = "/x";
  static final String CALL = make("/y");
  @GetMapping(LOOP) void loop() {}
  @GetMapping(changing) void changing() {}
  @GetMapping(CALL) void call() {}
  @GetMapping(lib.Api.PATH) void library() {}
  @GetMapping(lib.Api.PATH + "/end") void mixed() {}
}`
  expect(await listed({ 'src/a/C.java': java })).toEqual(['/CALL ?', '/changing ?', '/end ?', '/lib.Api.PATH ?', '/LOOP ?'])
})

it('chooses the word that goes with a number', () => {
  const text = '{n} {n|gap|gaps}, {other}'
  expect([0, 1, 2].map((n) => fill(text, { n }))).toEqual(['0 gaps, {other}', '1 gap, {other}', '2 gaps, {other}'])
})
