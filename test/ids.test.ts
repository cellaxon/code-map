import { expect, it } from 'vitest'
import { analyzeAt, tempProject } from './helpers/project'

const controller = (path: string, before = '') => `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
${before}    private S s;
    @GetMapping("${path}")
    public void go(java.util.List<String> names, int... rest) { s.run(1, "x"); s.run("x", 1); }
}
`
const service = `package a;
public class S {
    private org.springframework.jdbc.core.JdbcTemplate jdbc;
    void run(int a, String b) { jdbc.update("1"); }
    void run(String a, int b) { jdbc.update("2"); }
}
`
const nodeIds = async (root: string) => {
  const a = await analyzeAt(root)
  return a.summary.endpoints.map((e) => ({ endpoint: e.id, nodes: a.flow(e.id).nodes.map((n) => n.id) }))
}

it('uses parameter types, so overloads with the same number of arguments stay apart', async () => {
  const { root } = tempProject({ 'src/main/java/a/C.java': controller('/x'), 'src/main/java/a/S.java': service })
  expect(await nodeIds(root)).toEqual([
    {
      endpoint: 'ep:a.C#go(List,int[])',
      nodes: ['ep:a.C#go(List,int[])', 'm:a.C#go(List,int[])', 'm:a.S#run(int,String)', 'm:a.S#run(String,int)', 'jdbc:a.S#run(int,String):0', 'jdbc:a.S#run(String,int):0'],
    },
  ])
})

it('keeps every ID when the path changes and when lines are inserted', async () => {
  const { root, write } = tempProject({ 'src/main/java/a/C.java': controller('/x'), 'src/main/java/a/S.java': service })
  const before = await nodeIds(root)
  write('src/main/java/a/C.java', controller('/renamed/{id}', '\n    // moved\n\n'))
  write('src/main/java/a/S.java', service.replace('public class S {', 'public class S {\n    // a new line\n'))
  expect(await nodeIds(root)).toEqual(before)
})

it('gives controllers of the same name in different packages and modules different IDs', async () => {
  const c = controller('/x').replace(' s.run(1, "x"); s.run("x", 1); ', '')
  const { root } = tempProject({
    'one/src/main/java/a/C.java': c,
    'one/src/main/java/b/C.java': c.replace('package a;', 'package b;'),
    'two/src/main/java/a/C.java': c,
  })
  expect((await nodeIds(root)).map((e) => e.endpoint).sort()).toEqual(['ep:a.C#go(List,int[])', 'ep:a.C@two/src/main/java#go(List,int[])', 'ep:b.C#go(List,int[])'])
})
