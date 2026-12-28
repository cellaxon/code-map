import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Parser } from 'web-tree-sitter'
import { extractJava } from '../src/core/java/extract-java'
import { extractMapper } from '../src/core/java/extract-mapper'
import { createJavaParser } from '../src/core/java/syntax'
import { analyzeAt, tempProject, wasmDir } from './helpers/project'

let parser: Parser
beforeAll(async () => {
  parser = await createJavaParser(wasmDir)
})
const methodOf = (body: string) => extractJava(parser, 'A.java', `class A { void run(Foo p) { ${body} } }`).classes[0]?.methods[0]

describe('Java extraction', () => {
  it('gives plain data for every fixture', () => {
    const files = readdirSync('test/fixtures', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.java'))
    expect(files.length).toBeGreaterThan(30)
    for (const f of files) {
      const data = extractJava(parser, f, readFileSync(join('test/fixtures', f), 'utf8'))
      expect(structuredClone(data)).toEqual(data)
      expect(JSON.parse(JSON.stringify(data))).toEqual(data)
    }
  })

  it('tells variables of the same name in different scopes apart', () => {
    const m = methodOf('for (Bar x : p.bars()) { x.a(); } for (Baz x : p.bazs()) { x.b(); }')
    const receiver = (name: string) => {
      const obj = m?.calls.find((c) => c.name === name)?.obj
      return obj?.k === 'local' ? m?.locals[obj.i]?.type : undefined
    }
    expect([receiver('a'), receiver('b')]).toEqual(['Bar', 'Baz'])
  })

  it('records the call a lambda parameter comes from', () => {
    const m = methodOf('p.all().forEach((k, v) -> v.go());')
    const go = m?.calls.find((c) => c.name === 'go')
    const each = m?.calls.findIndex((c) => c.name === 'forEach')
    expect(go?.obj?.k === 'local' && m?.locals[go.obj.i]).toEqual({ name: 'v', type: '', lambda: { call: each, pos: 1 } })
  })

  it('keeps imports apart by kind', () => {
    const data = extractJava(parser, 'A.java', 'package a.b; import x.Y; import z.*; import static q.R.s; import static t.U.*; class A {}')
    expect(data).toMatchObject({ pkg: 'a.b', imports: { Y: 'x.Y' }, stars: ['z'], statics: { s: 'q.R' }, staticStars: ['t.U'] })
  })

  it('reports where the grammar gave up', () => {
    expect(extractJava(parser, 'A.java', 'class A {\n void a() {}\n void b( { int = ;\n}').syntaxErrorLine).toBeGreaterThanOrEqual(3)
  })
})

describe('mapper extraction', () => {
  it('reads tags over several lines, either quote, and skips comments and CDATA', () => {
    const xml = [
      `<mapper`, `  namespace='a.M'>`, `<!-- <select id="no">`, `</select> -->`, `<select`, `  resultType="x"`, `  id="one">select 1 <![CDATA[ <update id="no2"> ]]></select>`, `<delete id='two' />`, `</mapper>`,
    ].join('\r\n')
    expect(extractMapper('M.xml', xml)).toEqual({
      file: 'M.xml',
      namespace: 'a.M',
      elements: [
        { key: 'statement:a.M.one', tag: 'select', id: 'one', line: 5, uses: [] },
        { key: 'statement:a.M.two', tag: 'delete', id: 'two', line: 8, uses: [] },
      ],
      statements: [
        { id: 'one', tag: 'select', line: 5, sql: expect.stringMatching(/^select 1 /) },
        { id: 'two', tag: 'delete', line: 8, sql: '' },
      ],
      fragments: [],
    })
  })

  it('ignores other XML', () => {
    expect(extractMapper('a.xml', '<beans><mapper-config/></beans>')).toBeNull()
  })
})

it('is not confused by Java names that JavaScript objects also have', async () => {
  const { root } = tempProject({
    'src/a/C.java': `package a;
import org.springframework.web.bind.annotation.*;
@RestController class C {
  @GetMapping("/text") String get() { hasOwnProperty(); valueOf(); return toString(); }
  constructor field;
  @GetMapping("/type") constructor type() { return field.toString(); }
}`,
  })
  expect((await analyzeAt(root)).summary.endpoints.map((e) => e.path)).toEqual(['/text', '/type'])
})
